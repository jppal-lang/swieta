// Muzyka w tle. Utwory Jana z Suno (assets/audio/muzyka/*.mp3) grają w swoich częściach gry,
// np. czołówka w poczekalni i przy powitaniu. Gdzie nie ma utworu (albo plik się nie wczyta),
// gra autorska pozytywka generowana na żywo (Web Audio). Wszystko ściszane, gdy mówi Karol.
import { audioContext } from './audio.js';

const file = (n) => new URL(`../../audio/muzyka/${n}.mp3`, import.meta.url).href;
const TRACKS = { czolowka: file('czolowka'), tlo: file('tlo'), final: file('final'), wygrana: file('wygrana') };
const ONCE = new Set(['wygrana']); // fanfara gra raz, potem cisza
const STINGS = { pojedynek: file('pojedynek') }; // krótkie wstawki grane raz, nad podkładem
// Nagrania są głośniejsze od pozytywki; podkład pod pytania cichszy, żeby Karol był wyraźny.
const TRACK_LEVEL = { czolowka: 0.55, tlo: 0.35, final: 0.45, wygrana: 0.55 };

// Akordy (I–vi–IV–V w D-dur), po 2 takty na akord, 96 BPM.
const CHORDS = [
  [62, 66, 69], [59, 62, 66], [55, 59, 62], [57, 61, 64],
  [62, 66, 69], [59, 62, 66], [55, 59, 62], [57, 61, 64, 67],
];
const MELODY = [ // [krok ósemkowy w 2 taktach, półton względem prymy akordu (+12)]
  [0, 12], [2, 16], [4, 19], [6, 16], [8, 24], [11, 19], [12, 16], [14, 12],
];
const BPM = 96;
const midi = (n) => 440 * Math.pow(2, (n - 69) / 12);

class Music {
  constructor() {
    this.on = false;
    this.volume = 0.35;
    this.ducked = false;
    this.step = 0;
    this.timer = null;
    this.out = null;
    this.next = 0;
    this.track = null;   // nazwa utworu, który ma grać (null = pozytywka)
    this.el = null;      // <audio> z utworem
    this.failed = new Set();
    this.st = null;      // grająca wstawka { el, out }
  }

  /** Wstawka grana raz (np. przy wywołaniu pary do pojedynku); podkład w tym czasie milknie. */
  sting(name) {
    const c = audioContext();
    if (!c || !this.on || !STINGS[name] || this.failed.has(name)) return;
    this.endSting(true);
    const el = new Audio(STINGS[name]);
    el.crossOrigin = 'anonymous';
    const out = c.createGain();
    out.gain.value = Math.max(0.0001, this.stingLevel());
    out.connect(c.destination);
    try { c.createMediaElementSource(el).connect(out); } catch { el.volume = 0.5; }
    this.st = { el, out };
    el.addEventListener('ended', () => { if (this.st?.el === el) this.endSting(); }, { once: true });
    el.addEventListener('error', () => { this.failed.add(name); if (this.st?.el === el) this.endSting(); }, { once: true });
    el.play().catch(() => { if (this.st?.el === el) this.endSting(); });
    this.apply();
  }

  /** Wycisza wstawkę (krótko, bez trzasku) i przywraca podkład. */
  endSting(now = false) {
    const st = this.st;
    if (!st) return;
    this.st = null;
    const c = audioContext();
    if (c) {
      st.out.gain.cancelScheduledValues(c.currentTime);
      st.out.gain.setValueAtTime(Math.max(0.0001, st.out.gain.value), c.currentTime);
      st.out.gain.exponentialRampToValueAtTime(0.0001, c.currentTime + (now ? 0.05 : 0.6));
    }
    setTimeout(() => { st.el.pause(); st.el.removeAttribute('src'); st.out.disconnect(); }, now ? 100 : 700);
    this.apply();
  }

  stingLevel() { return this.volume * (this.ducked ? 0.45 : 1) * 0.6; }

  /** Wybiera utwór dla bieżącej części gry; nieznany albo zepsuty = pozytywka. */
  setTrack(name) {
    const want = name && TRACKS[name] && !this.failed.has(name) ? name : null;
    if (want === this.track) return;
    const wasOn = this.on;
    if (wasOn) this.stop();
    this.track = want;
    if (wasOn) this.start();
  }

  level() { return this.st ? 0.0001 : this.volume * (this.ducked ? 0.25 : 1) * (this.track ? TRACK_LEVEL[this.track] : 0.5); }

  start() {
    const c = audioContext();
    if (!c || this.on) return;
    this.on = true;
    this.out = c.createGain();
    this.out.gain.value = 0.0001;
    this.out.connect(c.destination);
    this.out.gain.exponentialRampToValueAtTime(Math.max(0.0001, this.level()), c.currentTime + 1.5);
    if (this.track) { this.playTrack(c); return; }
    this.next = c.currentTime + 0.1;
    this.step = 0;
    this.timer = setInterval(() => this.schedule(), 100);
  }

  playTrack(c) {
    const name = this.track;
    const el = new Audio(TRACKS[name]);
    el.loop = !ONCE.has(name);
    el.preload = 'auto';
    el.crossOrigin = 'anonymous';
    this.el = el;
    try { c.createMediaElementSource(el).connect(this.out); } catch { el.volume = 0.5; }
    el.addEventListener('error', () => {
      if (this.el !== el) return;
      this.failed.add(name); // plik się nie wczytał – wracamy do pozytywki
      this.stop(); this.track = null; this.start();
    }, { once: true });
    el.play().catch(() => { /* przeglądarka wstrzymała – spróbuje przy następnej zmianie */ });
  }

  stop() {
    this.endSting(true);
    if (!this.on) return;
    this.on = false;
    clearInterval(this.timer);
    const c = audioContext();
    const out = this.out;
    const el = this.el;
    this.el = null;
    if (el) setTimeout(() => { el.pause(); el.removeAttribute('src'); el.load(); }, 900);
    if (c && out) {
      out.gain.cancelScheduledValues(c.currentTime);
      out.gain.setValueAtTime(out.gain.value, c.currentTime);
      out.gain.exponentialRampToValueAtTime(0.0001, c.currentTime + 0.8);
      setTimeout(() => out.disconnect(), 1200);
    }
    this.out = null;
  }

  setVolume(v) { this.volume = Math.max(0, Math.min(1, Number(v) || 0)); this.apply(); }
  duck(on) { if (this.ducked !== !!on) { this.ducked = !!on; this.apply(); } }

  apply() {
    const c = audioContext();
    if (c && this.st) {
      const g = this.st.out.gain;
      g.cancelScheduledValues(c.currentTime);
      g.setValueAtTime(Math.max(0.0001, g.value), c.currentTime);
      g.exponentialRampToValueAtTime(Math.max(0.0001, this.stingLevel()), c.currentTime + 0.3);
    }
    if (!c || !this.out) return;
    this.out.gain.cancelScheduledValues(c.currentTime);
    this.out.gain.setValueAtTime(Math.max(0.0001, this.out.gain.value), c.currentTime);
    this.out.gain.exponentialRampToValueAtTime(Math.max(0.0001, this.level()), c.currentTime + 0.4);
  }

  note(c, t, freq, dur, gain, type = 'sine') {
    const o = c.createOscillator();
    const g = c.createGain();
    o.type = type;
    o.frequency.value = freq;
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(gain, t + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g).connect(this.out);
    o.start(t);
    o.stop(t + dur + 0.05);
  }

  bell(c, t, gain) {
    // Dzwoneczki sań: krótki szum przez filtr górnoprzepustowy.
    const len = Math.floor(c.sampleRate * 0.08);
    const buf = c.createBuffer(1, len, c.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / len);
    const src = c.createBufferSource();
    src.buffer = buf;
    const f = c.createBiquadFilter();
    f.type = 'highpass';
    f.frequency.value = 7000;
    const g = c.createGain();
    g.gain.value = gain;
    src.connect(f).connect(g).connect(this.out);
    src.start(t);
  }

  schedule() {
    const c = audioContext();
    if (!c || !this.out) return;
    const eighth = 60 / BPM / 2;
    while (this.next < c.currentTime + 0.4) {
      const t = this.next;
      const bar2 = this.step % 16; // ósemki w 2 taktach
      const chord = CHORDS[Math.floor(this.step / 16) % CHORDS.length];
      if (bar2 === 0) {
        this.note(c, t, midi(chord[0] - 24), eighth * 15, 0.22, 'triangle');
        chord.forEach((n) => this.note(c, t, midi(n), eighth * 15, 0.035, 'sine'));
      }
      if (bar2 === 8) this.note(c, t, midi(chord[0] - 17), eighth * 7, 0.16, 'triangle');
      const m = MELODY.find(([s]) => s === bar2);
      if (m) {
        const f = midi(chord[0] + m[1]);
        this.note(c, t, f, eighth * 3, 0.07, 'sine');
        this.note(c, t, f * 4, eighth * 1.5, 0.012, 'sine'); // połysk pozytywki
      }
      if (bar2 % 2 === 1) this.bell(c, t, bar2 % 4 === 3 ? 0.05 : 0.025);
      this.step++;
      this.next += eighth;
    }
  }
}

export const music = new Music();
