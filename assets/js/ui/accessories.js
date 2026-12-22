// Akcesoria do selfie (czapka, poroże, okulary…): wykrycie twarzy w przeglądarce (MediaPipe, lokalnie,
// zdjęcie nigdzie nie wychodzi), automatyczne dopasowanie, a potem ręczna poprawka (przesuwanie i skala,
// bez obracania). Gotowe zdjęcie z akcesorium jest „wypalane” w obrazek, więc TV pokazuje dokładnie to,
// co gracz ustawił na telefonie.

const BASE = new URL('../../', import.meta.url).href; // …/swieta/assets/
const IMG = (id) => `${BASE}images/akcesoria/${id}.webp`;

/**
 * kind: hat | band (na głowę), glasses (soczewki na oczy), beard (otwór ust na usta), nose, neck.
 * a: punkt zaczepienia w obrazku (ułamki szer./wys.), s: szerokość względem twarzy (albo rozstawu oczu).
 */
export const ACCESSORIES = [
  { id: 'czapka', name: 'Czapka Mikołaja', kind: 'hat', a: [0.56, 0.74], s: 1.5 },
  { id: 'rogi', name: 'Poroże renifera', kind: 'band', a: [0.5, 0.56], s: 1.7 },
  { id: 'okulary-czapka', name: 'Okulary z czapką', kind: 'glasses', lenses: [[0.265, 0.671], [0.681, 0.673]], k: 1.05 },
  { id: 'okulary-choinki', name: 'Okulary choinki', kind: 'glasses', lenses: [[0.269, 0.776], [0.739, 0.778]], k: 1.05 },
  { id: 'okulary-mikolaje', name: 'Okulary Mikołaje', kind: 'glasses', lenses: [[0.252, 0.743], [0.734, 0.745]], k: 1.05 },
  { id: 'okulary-sniezynki', name: 'Okulary śnieżynki', kind: 'glasses', lenses: [[0.261, 0.663], [0.739, 0.662]], k: 1.05 },
  { id: 'czapka-elfa', name: 'Czapka elfa', kind: 'hat', a: [0.56, 0.86], s: 1.35 },
  { id: 'cylinder', name: 'Cylinder bałwana', kind: 'hat', a: [0.5, 0.82], s: 1.3 },
  { id: 'tiara', name: 'Tiara śnieżynki', kind: 'hat', a: [0.5, 0.9], s: 1.1 },
  { id: 'broda', name: 'Broda Mikołaja', kind: 'beard', a: [0.5, 0.33], s: 1.3 },
  { id: 'nos', name: 'Czerwony nosek', kind: 'nose', a: [0.5, 0.5], s: 0.55 },
  { id: 'marchewka', name: 'Nos bałwana', kind: 'nose', a: [0.06, 0.5], s: 1.15 },
  { id: 'mucha', name: 'Muszka', kind: 'neck', a: [0.5, 0.5], s: 0.75 },
];
export const accessoryUrl = IMG;
export const accessoryById = (id) => ACCESSORIES.find((a) => a.id === id) || null;

const imgCache = new Map();
export function loadImage(src) {
  if (!imgCache.has(src)) {
    imgCache.set(src, new Promise((ok, err) => { const i = new Image(); i.onload = () => ok(i); i.onerror = err; i.src = src; }));
  }
  return imgCache.get(src);
}

// ——— Wykrywanie twarzy (ładowane dopiero, gdy ktoś wybierze akcesorium) ———
let detectorP = null;
function detector() {
  if (!detectorP) {
    detectorP = (async () => {
      const vision = await import(`${BASE}vendor/mediapipe/vision_bundle.mjs`);
      const files = await vision.FilesetResolver.forVisionTasks(`${BASE}vendor/mediapipe`);
      return vision.FaceDetector.createFromOptions(files, {
        baseOptions: { modelAssetPath: `${BASE}vendor/mediapipe/blaze_face_short_range.tflite` },
        runningMode: 'IMAGE',
        minDetectionConfidence: 0.4,
      });
    })().catch((e) => { detectorP = null; throw e; });
  }
  return detectorP;
}

/** Twarz na kwadratowym zdjęciu o boku size: oczy, nos, usta, prostokąt. null = nie znaleziono. */
export async function detectFace(img, size) {
  try {
    const det = await detector();
    const c = document.createElement('canvas');
    c.width = size; c.height = size;
    c.getContext('2d').drawImage(img, 0, 0, size, size);
    const r = det.detect(c);
    const d = (r?.detections || []).sort((a, b) => b.boundingBox.width - a.boundingBox.width)[0];
    if (!d || d.keypoints?.length < 4) return null;
    const k = d.keypoints.map((p) => ({ x: p.x * size, y: p.y * size }));
    const b = d.boundingBox;
    // MediaPipe: 0 prawe oko (po lewej na zdjęciu), 1 lewe oko, 2 nos, 3 usta
    const [e1, e2] = [k[0], k[1]].sort((a, b2) => a.x - b2.x);
    return { eyes: [e1, e2], nose: k[2], mouth: k[3], box: { x: b.originX, y: b.originY, w: b.width, h: b.height }, found: true };
  } catch (e) {
    console.warn('wykrywanie twarzy', e);
    return null;
  }
}

/** Twarz „na oko”, gdy wykrywanie nie zadziała: selfie zwykle ma twarz pośrodku. */
export function guessFace(size) {
  const u = size / 100;
  return { eyes: [{ x: 38 * u, y: 45 * u }, { x: 62 * u, y: 45 * u }], nose: { x: 50 * u, y: 57 * u }, mouth: { x: 50 * u, y: 68 * u }, box: { x: 25 * u, y: 28 * u, w: 50 * u, h: 52 * u }, found: false };
}

/** Położenie akcesorium: lewy górny róg i szerokość (w pikselach zdjęcia). Bez obracania. */
export function placeAccessory(acc, img, face) {
  const ratio = img.naturalHeight / img.naturalWidth;
  const fw = face.box.w;
  const eyeD = Math.hypot(face.eyes[1].x - face.eyes[0].x, face.eyes[1].y - face.eyes[0].y) || fw * 0.45;
  const eyeMid = { x: (face.eyes[0].x + face.eyes[1].x) / 2, y: (face.eyes[0].y + face.eyes[1].y) / 2 };
  if (acc.kind === 'glasses') {
    const [l1, l2] = acc.lenses;
    const w = (eyeD / (l2[0] - l1[0])) * (acc.k || 1);
    const ax = (l1[0] + l2[0]) / 2;
    const ay = (l1[1] + l2[1]) / 2;
    return { x: eyeMid.x - ax * w, y: eyeMid.y - ay * w * ratio, w };
  }
  let target;
  let w = fw * acc.s;
  const faceH = face.box.h;
  if (acc.kind === 'hat') target = { x: face.box.x + fw / 2, y: eyeMid.y - faceH * 0.42 };
  else if (acc.kind === 'band') target = { x: face.box.x + fw / 2, y: eyeMid.y - faceH * 0.5 };
  else if (acc.kind === 'beard') target = { x: face.mouth.x, y: face.mouth.y };
  else if (acc.kind === 'nose') { target = { x: face.nose.x, y: face.nose.y }; w = eyeD * acc.s; }
  else if (acc.kind === 'neck') target = { x: face.mouth.x, y: face.mouth.y + (face.mouth.y - face.nose.y) * 3.2 };
  else target = { x: eyeMid.x, y: eyeMid.y };
  return { x: target.x - acc.a[0] * w, y: target.y - acc.a[1] * w * ratio, w };
}

/** Zdjęcie z akcesorium (JPEG, mały rozmiar na TV). base: obraz kwadratowy, pos w pikselach base. */
export function composePhoto(base, accImg, pos, baseSize, outSize = 320, maxLen = 52000) {
  const c = document.createElement('canvas');
  c.width = outSize; c.height = outSize;
  const g = c.getContext('2d');
  g.drawImage(base, 0, 0, outSize, outSize);
  // Jeden dodatek albo kilka (tablice obrazków i położeń, w kolejności rysowania).
  const imgs = Array.isArray(accImg) ? accImg : accImg ? [accImg] : [];
  const poss = Array.isArray(pos) ? pos : pos ? [pos] : [];
  const k = outSize / baseSize;
  imgs.forEach((im, i) => { const p = poss[i]; if (im && p) g.drawImage(im, p.x * k, p.y * k, p.w * k, p.w * k * (im.naturalHeight / im.naturalWidth)); });
  let q = 0.8;
  let data = c.toDataURL('image/jpeg', q);
  while (data.length > maxLen && q > 0.3) { q -= 0.1; data = c.toDataURL('image/jpeg', q); }
  return data;
}
