// Generowanie QR (qrcode-generator, MIT) i skanowanie kamerą (BarcodeDetector lub jsQR, Apache-2.0).
import qrcode from '../../vendor/qrcode.js';

/** Zwraca element <svg> z kodem QR. */
export function qrSvg(text, { ecc = 'M', margin = 3 } = {}) {
  const qr = qrcode(0, ecc);
  qr.addData(text, 'Byte');
  qr.make();
  const n = qr.getModuleCount();
  const size = n + margin * 2;
  let d = '';
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) if (qr.isDark(y, x)) d += `M${x + margin},${y + margin}h1v1h-1z`;
  }
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', `0 0 ${size} ${size}`);
  svg.setAttribute('shape-rendering', 'crispEdges');
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', 'Kod QR');
  svg.classList.add('qr');
  svg.dataset.version = String((n - 17) / 4);
  svg.innerHTML = `<rect width="${size}" height="${size}" fill="#fff"/><path d="${d}" fill="#000"/>`;
  return svg;
}

let jsQRPromise = null;
function loadJsQR() {
  if (globalThis.jsQR) return Promise.resolve(globalThis.jsQR);
  if (!jsQRPromise) {
    jsQRPromise = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = new URL('../../vendor/jsQR.js', import.meta.url).href;
      s.onload = () => resolve(globalThis.jsQR);
      s.onerror = () => reject(new Error('Nie udało się wczytać czytnika QR.'));
      document.head.appendChild(s);
    });
  }
  return jsQRPromise;
}

/**
 * Uruchamia kamerę w podanym <video> i szuka kodu QR.
 * @returns {{stop:()=>void, result:Promise<string>}}
 */
export function scanQr(video, { facingMode = 'environment', accept = () => true } = {}) {
  let stopped = false;
  let stream = null;
  const stop = () => {
    stopped = true;
    stream?.getTracks().forEach((t) => t.stop());
    video.srcObject = null;
  };
  const result = (async () => {
    if (!navigator.mediaDevices?.getUserMedia) throw new Error('Ta przeglądarka nie daje dostępu do kamery (wymagane HTTPS).');
    try {
      stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode, width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false });
    } catch (e) {
      throw new Error(e.name === 'NotAllowedError' ? 'Brak zgody na użycie kamery.' : 'Nie znaleziono kamery.');
    }
    if (stopped) { stop(); throw new Error('Przerwano.'); }
    video.srcObject = stream;
    video.setAttribute('playsinline', '');
    video.muted = true;
    await video.play().catch(() => {});

    let detector = null;
    if ('BarcodeDetector' in globalThis) {
      try {
        const formats = await globalThis.BarcodeDetector.getSupportedFormats();
        if (formats.includes('qr_code')) detector = new globalThis.BarcodeDetector({ formats: ['qr_code'] });
      } catch { detector = null; }
    }
    const jsQR = detector ? null : await loadJsQR();
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d', { willReadFrequently: true });

    while (!stopped) {
      await new Promise((r) => setTimeout(r, 180));
      if (video.readyState < 2) continue;
      let text = null;
      try {
        if (detector) {
          const codes = await detector.detect(video);
          text = codes[0]?.rawValue || null;
        } else {
          const w = video.videoWidth;
          const h = video.videoHeight;
          const scale = Math.min(1, 800 / Math.max(w, h));
          canvas.width = Math.round(w * scale);
          canvas.height = Math.round(h * scale);
          ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
          const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
          text = jsQR(img.data, img.width, img.height, { inversionAttempts: 'attemptBoth' })?.data || null;
        }
      } catch { text = null; }
      if (text && accept(text)) { stop(); return text; }
    }
    throw new Error('Przerwano.');
  })();
  return { stop, result };
}

/** Wyciąga kod połączenia z treści QR (URL z #p=… albo sam kod). */
export function extractCode(text) {
  const t = String(text || '').trim();
  const m = /[#&?]p=([A-Za-z0-9_-]+)/.exec(t);
  if (m) return m[1];
  const a = /[#&?]a=([A-Za-z0-9_-]+)/.exec(t);
  if (a) return a[1];
  return t.replace(/\s+/g, '');
}
