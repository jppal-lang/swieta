// Dźwięki syntezowane w Web Audio (bez plików i bez cudzych nagrań),
// synteza mowy (speechSynthesis) i rozpoznawanie mowy (Web Speech API).

let ctx = null;
export function audioContext() {
  if (!ctx) {
    const AC = globalThis.AudioContext || globalThis.webkitAudioContext;
    if (!AC) return null;
    ctx = new AC();
  }
  if (ctx.state === 'suspended') ctx.resume().catch(() => {});
  return ctx;
}

function tone(c, { freq, type = 'sine', start = 0, dur = 0.2, gain = 0.2, slide = null, out }) {
  const o = c.createOscillator();
  const g = c.createGain();
  o.type = type;
  const t0 = c.currentTime + start;
  o.frequency.setValueAtTime(freq, t0);
  if (slide) o.frequency.exponentialRampToValueAtTime(slide, t0 + dur);
  g.gain.setValueAtTime(0.0001, t0);
  g.gain.exponentialRampToValueAtTime(gain, t0 + 0.015);
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  o.connect(g).connect(out);
  o.start(t0);
  o.stop(t0 + dur + 0.05);
}

let noiseBuf = null;
function noise(c, { start = 0, dur = 0.1, gain = 0.2, type = 'bandpass', freq = 1800, q = 0.8, out }) {
  if (!noiseBuf) { noiseBuf = c.createBuffer(1, c.sampleRate, c.sampleRate); const d = noiseBuf.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1; }
  const src = c.createBufferSource(); src.buffer = noiseBuf;
  const f = c.createBiquadFilter(); f.type = type; f.frequency.value = freq; f.Q.value = q;
  const g = c.createGain(); const t0 = c.currentTime + start;
  g.gain.setValueAtTime(gain, t0); g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  src.connect(f).connect(g).connect(out); src.start(t0); src.stop(t0 + dur + 0.05);
}
const SOUNDS = {
  // Jan 26.12: werbel przy napięciu (TV gra go w pętli) i talerz z fanfarą przy ogłoszeniu
  snare(c, out) { noise(c, { dur: 0.09, gain: 0.5, freq: 1900, q: 0.7, out }); tone(c, { freq: 190, type: 'triangle', dur: 0.06, gain: 0.12, out }); },
  crash(c, out) {
    noise(c, { dur: 2.2, gain: 0.55, type: 'highpass', freq: 5200, q: 0.5, out });
    noise(c, { dur: 0.35, gain: 0.5, freq: 900, q: 0.6, out });
    tone(c, { freq: 65, type: 'sine', dur: 0.5, gain: 0.35, slide: 40, out });
    [523.25, 659.25, 783.99, 1046.5].forEach((f) => tone(c, { freq: f, type: 'triangle', start: 0.05, dur: 1.4, gain: 0.12, out }));
    [1046.5, 1318.5, 1568, 2093].forEach((f, i) => tone(c, { freq: f, type: 'sine', start: 0.25 + i * 0.07, dur: 0.9, gain: 0.07, out }));
  },
  tick(c, out) { tone(c, { freq: 1500, type: 'square', start: 0, dur: 0.05, gain: 0.08, out }); },
  buzzer(c, out) {
    tone(c, { freq: 140, type: 'square', start: 0, dur: 0.7, gain: 0.25, out });
    tone(c, { freq: 147, type: 'sawtooth', start: 0, dur: 0.7, gain: 0.15, out });
  },
  timeup(c, out) { [660, 520, 380].forEach((f, i) => tone(c, { freq: f, type: 'square', start: i * 0.18, dur: 0.22, gain: 0.18, out })); },
  hit(c, out) {
    [880, 1318.5, 1760].forEach((f, i) => tone(c, { freq: f, type: 'triangle', start: i * 0.07, dur: 0.5, gain: 0.22, out }));
    tone(c, { freq: 2637, type: 'sine', start: 0.21, dur: 0.6, gain: 0.08, out });
  },
  top(c, out) {
    SOUNDS.hit(c, out);
    [1046.5, 1318.5, 1568, 2093].forEach((f, i) => tone(c, { freq: f, type: 'sine', start: 0.35 + i * 0.06, dur: 0.4, gain: 0.1, out }));
  },
  miss(c, out) {
    tone(c, { freq: 140, type: 'sawtooth', dur: 0.75, gain: 0.25, out });
    tone(c, { freq: 147, type: 'square', dur: 0.75, gain: 0.12, out });
  },
  steal(c, out) {
    [220, 233, 220, 233, 247].forEach((f, i) => tone(c, { freq: f, type: 'triangle', start: i * 0.18, dur: 0.17, gain: 0.18, out }));
  },
  switch(c, out) {
    tone(c, { freq: 400, type: 'sine', dur: 0.35, gain: 0.15, slide: 1200, out });
  },
  round(c, out) {
    [523.25, 659.25, 783.99, 1046.5].forEach((f, i) => tone(c, { freq: f, type: 'triangle', start: i * 0.12, dur: 0.35, gain: 0.18, out }));
  },
  reveal(c, out) {
    tone(c, { freq: 600, type: 'sine', dur: 0.12, gain: 0.08, slide: 900, out });
  },
  win(c, out) {
    const seq = [523.25, 523.25, 659.25, 783.99, 659.25, 783.99, 1046.5];
    seq.forEach((f, i) => {
      tone(c, { freq: f, type: 'triangle', start: i * 0.16, dur: 0.3, gain: 0.2, out });
      tone(c, { freq: f / 2, type: 'sine', start: i * 0.16, dur: 0.3, gain: 0.1, out });
    });
    [1568, 2093, 2637].forEach((f, i) => tone(c, { freq: f, type: 'sine', start: 1.2 + i * 0.05, dur: 1.2, gain: 0.07, out }));
  },
  bells(c, out) {
    [1318.5, 1568, 1318.5, 1174.7, 1318.5].forEach((f, i) => tone(c, { freq: f, type: 'sine', start: i * 0.14, dur: 0.6, gain: 0.1, out }));
  },
};

export function playSfx(name, volume = 0.8) {
  const c = audioContext();
  if (!c || !SOUNDS[name]) return false;
  const out = c.createGain();
  out.gain.value = volume;
  out.connect(c.destination);
  SOUNDS[name](c, out);
  return true;
}

// ——— Synteza mowy ———

export function polishVoice() {
  const synth = globalThis.speechSynthesis;
  if (!synth) return null;
  const voices = synth.getVoices();
  const pl = voices.filter((v) => v.lang?.toLowerCase().startsWith('pl'));
  return pl.find((v) => /natural|neural|online|google/i.test(v.name)) || pl[0] || null;
}

export function ttsStatus() {
  if (!globalThis.speechSynthesis) return 'unsupported';
  return polishVoice() ? 'ok' : 'no-polish-voice';
}

export function onVoicesReady(fn) {
  const synth = globalThis.speechSynthesis;
  if (!synth) return fn();
  if (synth.getVoices().length) fn();
  synth.addEventListener?.('voiceschanged', fn);
}

/** Czyta tekst po polsku. Zwraca Promise rozwiązywany po zakończeniu (lub od razu, gdy brak głosu). */
export function speak(text, { rate = 1, volume = 1, onStart, onEnd } = {}) {
  const synth = globalThis.speechSynthesis;
  const voice = polishVoice();
  if (!synth || !voice || !text) { onEnd?.(); return Promise.resolve(false); }
  synth.cancel();
  return new Promise((resolve) => {
    const u = new SpeechSynthesisUtterance(text.replace(/[„”"]/g, ''));
    u.lang = voice.lang || 'pl-PL';
    u.voice = voice;
    u.rate = Math.min(1.6, Math.max(0.6, rate));
    u.pitch = 1;
    u.volume = volume;
    // Chrome potrafi "zawiesić" długie wypowiedzi — pilnujemy limitu czasu.
    const guard = setTimeout(() => { onEnd?.(); resolve(true); }, 2000 + text.length * 120 / u.rate);
    u.onstart = () => onStart?.();
    u.onend = u.onerror = () => { clearTimeout(guard); onEnd?.(); resolve(true); };
    synth.speak(u);
  });
}

export function stopSpeaking() { globalThis.speechSynthesis?.cancel(); }

// ——— Rozpoznawanie mowy ———

export function recognitionCtor() {
  return globalThis.SpeechRecognition || globalThis.webkitSpeechRecognition || null;
}

/** 'local' | 'local-downloadable' | 'cloud' | 'unsupported' */
export async function recognitionMode() {
  const SR = recognitionCtor();
  if (!SR) return 'unsupported';
  if (typeof SR.available === 'function') {
    try {
      const a = await SR.available({ langs: ['pl-PL'], processLocally: true });
      if (a === 'available') return 'local';
      if (a === 'downloadable' || a === 'downloading') return 'local-downloadable';
    } catch { /* starsze API */ }
  }
  return 'cloud';
}

export async function installLocalRecognition() {
  const SR = recognitionCtor();
  if (!SR?.install) return false;
  try { return await SR.install({ langs: ['pl-PL'], processLocally: true }); } catch { return false; }
}

/**
 * Jedno nasłuchiwanie. Zwraca {stop, result:Promise<string>}.
 * @param {{local:boolean, onInterim?:(t:string)=>void}} opts
 */
export function listenOnce({ local = false, onInterim } = {}) {
  const SR = recognitionCtor();
  if (!SR) return { stop() {}, result: Promise.reject(new Error('Rozpoznawanie mowy niedostępne w tej przeglądarce.')) };
  const rec = new SR();
  rec.lang = 'pl-PL';
  rec.interimResults = true;
  rec.continuous = false;
  rec.maxAlternatives = 3;
  if (local && 'processLocally' in rec) rec.processLocally = true;
  let finalText = '';
  const result = new Promise((resolve, reject) => {
    rec.onresult = (e) => {
      let interim = '';
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const r = e.results[i];
        if (r.isFinal) finalText += r[0].transcript;
        else interim += r[0].transcript;
      }
      onInterim?.((finalText + ' ' + interim).trim());
    };
    rec.onerror = (e) => {
      const map = {
        'not-allowed': 'Brak zgody na mikrofon.',
        'no-speech': 'Nie usłyszałem odpowiedzi.',
        network: 'Brak połączenia z usługą rozpoznawania mowy.',
        'audio-capture': 'Nie znaleziono mikrofonu.',
        'language-not-supported': 'Język polski nie jest obsługiwany w tym trybie.',
        aborted: 'Przerwano.',
      };
      reject(new Error(map[e.error] || 'Błąd rozpoznawania mowy: ' + e.error));
    };
    rec.onend = () => resolve(finalText.trim());
  });
  try { rec.start(); } catch (e) { return { stop() {}, result: Promise.reject(e) }; }
  return { stop: () => { try { rec.stop(); } catch { /* */ } }, result };
}

/**
 * Ciągłe nasłuchiwanie (finał): mikrofon zostaje włączony, a gdy przeglądarka sama go wyłączy po ciszy,
 * od razu włącza się ponownie. onFinal(tekst) dla każdej skończonej wypowiedzi. Zwraca { stop, active }.
 */
export function listenContinuous({ onFinal, onInterim, onError } = {}) {
  const SR = recognitionCtor();
  if (!SR) return null;
  let on = true;
  let rec = null;
  let fails = 0;
  const begin = () => {
    if (!on) return;
    rec = new SR();
    rec.lang = 'pl-PL';
    rec.interimResults = true;
    rec.continuous = true;
    rec.maxAlternatives = 1;
    rec.onresult = (e) => {
      fails = 0;
      let interim = '';
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const r = e.results[i];
        if (r.isFinal) { const t = r[0].transcript.trim(); if (t) onFinal?.(t); } else interim += r[0].transcript;
      }
      onInterim?.(interim.trim());
    };
    rec.onerror = (e) => {
      if (e.error === 'not-allowed' || e.error === 'service-not-allowed' || e.error === 'audio-capture') { on = false; onError?.(e.error); }
      else if (e.error !== 'no-speech' && e.error !== 'aborted') fails++;
    };
    rec.onend = () => { if (on && fails < 6) setTimeout(begin, fails ? 400 : 120); else if (on) { on = false; onError?.('stopped'); } };
    try { rec.start(); } catch { setTimeout(begin, 500); }
  };
  begin();
  return { stop: () => { on = false; try { rec?.abort(); } catch { /* */ } }, get active() { return on; } };
}
