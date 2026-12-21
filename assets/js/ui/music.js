// Muzyka w tle: autorska, generowana na żywo (Web Audio) – świąteczna pozytywka z dzwoneczkami.
// Bez plików i bez cudzych melodii. Ściszana, gdy mówi Karol.
import { audioContext } from './audio.js';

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
  }

  level() { return this.volume * (this.ducked ? 0.25 : 1) * 0.5; }

  start() {
    const c = audioContext();
    if (!c || this.on) return;
    this.on = true;
    this.out = c.createGain();
    this.out.gain.value = 0.0001;
    this.out.connect(c.destination);
    this.out.gain.exponentialRampToValueAtTime(Math.max(0.0001, this.level()), c.currentTime + 1.5);
    this.next = c.currentTime + 0.1;
    this.step = 0;
    this.timer = setInterval(() => this.schedule(), 100);
  }

  stop() {
    if (!this.on) return;
    this.on = false;
    clearInterval(this.timer);
    const c = audioContext();
    const out = this.out;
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
