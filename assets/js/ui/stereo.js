// Test dwóch mikrofonów: czy wejście audio telefonu daje dwa osobne kanały (lewy/prawy).
// RØDE w trybie Split: nadajnik 1 → kanał lewy, nadajnik 2 → kanał prawy.

export const STEREO_CONSTRAINTS = {
  channelCount: { ideal: 2 },
  echoCancellation: false,
  noiseSuppression: false,
  autoGainControl: false,
};

export async function listInputs() {
  if (!navigator.mediaDevices?.enumerateDevices) return [];
  return (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'audioinput');
}

/**
 * Otwiera mikrofon i co klatkę podaje poziomy kanałów.
 * onLevel({ l, r, channels, separated, label }) – l/r w zakresie 0..1.
 */
export async function startStereoMeter(deviceId, onLevel) {
  const audio = { ...STEREO_CONSTRAINTS, ...(deviceId ? { deviceId: { exact: deviceId } } : {}) };
  const stream = await navigator.mediaDevices.getUserMedia({ audio });
  const track = stream.getAudioTracks()[0];
  const settings = track.getSettings?.() || {};
  const ctx = new (window.AudioContext || window.webkitAudioContext)();
  const src = ctx.createMediaStreamSource(stream);
  const channels = settings.channelCount ?? null; // ile kanałów zgłasza urządzenie (null = przeglądarka nie mówi)
  const split = ctx.createChannelSplitter(2);
  src.connect(split);
  const mk = () => { const a = ctx.createAnalyser(); a.fftSize = 1024; return a; };
  const aL = mk();
  const aR = mk();
  split.connect(aL, 0);
  split.connect(aR, 1);
  const bufL = new Float32Array(aL.fftSize);
  const bufR = new Float32Array(aR.fftSize);
  let separated = false;
  let identical = 0;
  let frames = 0;
  let raf = 0;
  const rms = (b) => Math.sqrt(b.reduce((s, x) => s + x * x, 0) / b.length);
  const tick = () => {
    aL.getFloatTimeDomainData(bufL);
    aR.getFloatTimeDomainData(bufR);
    const l = Math.min(1, rms(bufL) * 6);
    const r = Math.min(1, rms(bufR) * 6);
    // „Rozdzielone”: wyraźny dźwięk w jednym kanale przy ciszy w drugim.
    if (Math.max(l, r) > 0.08) {
      frames += 1;
      if (Math.max(l, r) > 5 * Math.max(0.005, Math.min(l, r))) separated = true;
      let diff = 0;
      for (let i = 0; i < bufL.length; i++) diff += Math.abs(bufL[i] - bufR[i]);
      if (diff / bufL.length < 0.002) identical += 1;
    }
    onLevel({ l, r, channels, separated, mono: frames > 20 && identical / frames > 0.9, label: track.label || '' });
    raf = requestAnimationFrame(tick);
  };
  tick();
  return {
    channels,
    label: track.label,
    stop() { cancelAnimationFrame(raf); stream.getTracks().forEach((t) => t.stop()); ctx.close(); },
  };
}
