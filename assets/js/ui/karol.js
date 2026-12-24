import { READY, available } from '../core/karolface.js';

// Karol na scenie: gotowe pozy (render 3D) przełączane tak, że mruga, mówi, cieszy się i martwi.
const DIR = new URL('../../images/show/', import.meta.url).href;
export const POSES = ['smile', 'talk1', 'talk2', 'blink', 'happy', 'sad', 'wave'];

export class Karol {
  constructor(box) {
    this.box = box; this.speaking = false; this.mood = null; this.idle = 'smile'; this.imgs = {};
    for (const p of POSES) {
      const i = new Image();
      i.src = `${DIR}karol-${p}.webp`; i.alt = ''; i.dataset.pose = p; i.decoding = 'async';
      box.appendChild(i);
      this.imgs[p] = i;
    }
    this.set('smile');
    const calm = globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    if (!calm) this.blinkLoop();
  }
  set(p) { if (this.pose === p) return; this.pose = p; for (const k of POSES) this.imgs[k].classList.toggle('on', k === p); }
  rest() { this.set(this.mood || this.idle); }
  setIdle(p) { this.idle = p; if (!this.speaking && !this.mood) this.rest(); }
  blinkLoop() {
    setTimeout(() => {
      if (!this.speaking && this.pose === 'smile') { this.set('blink'); setTimeout(() => { if (this.pose === 'blink') this.rest(); }, 140); }
      this.blinkLoop();
    }, 2200 + Math.random() * 3200);
  }
  react(mood, ms = 2000) {
    clearTimeout(this.moodT);
    this.mood = mood;
    this.box.classList.remove('hop'); void this.box.offsetWidth;
    if (mood === 'happy') this.box.classList.add('hop');
    this.rest();
    this.moodT = setTimeout(() => { this.mood = null; if (!this.speaking) this.rest(); }, ms);
  }
  face() {} // Karol 3D nie zmienia min do kwestii
  speak(on) {
    if (on === this.speaking) return;
    this.speaking = on;
    clearTimeout(this.talkT);
    if (!on) { this.rest(); return; }
    const step = () => {
      if (!this.speaking) return;
      if (!this.mood) this.set(['talk1', 'talk2', 'talk1', 'smile'][Math.floor(Math.random() * 4)]);
      this.talkT = setTimeout(step, 100 + Math.random() * 90);
    };
    step();
  }
}

/** Karol ze zdjęć w okrągłym kadrze. Mina trzyma się całej kwestii i wraca do spokojnej chwilę po niej. */
export class PhotoKarol {
  constructor(box) {
    this.box = box; this.speaking = false; this.line = null; this.mood = null; this.idle = 'neutralna'; this.imgs = {};
    box.classList.add('photo');
    for (const f of READY) {
      const i = new Image();
      i.src = new URL(`../../images/karol/${f}.webp`, import.meta.url).href; i.alt = ''; i.dataset.pose = f; i.decoding = 'async';
      box.appendChild(i);
      this.imgs[f] = i;
    }
    this.rest();
    if (READY.includes('mrugniecie') && !globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches) this.blinkLoop();
  }
  set(f) {
    const p = available(f);
    if (this.pose === p) return;
    this.pose = p;
    for (const k of READY) this.imgs[k].classList.toggle('on', k === p);
  }
  rest() { this.set(this.mood || this.line || this.idle); }
  setIdle(p) { this.idle = { wave: 'powitanie', happy: 'radosc' }[p] || 'neutralna'; this.rest(); }
  /** Mina do nowej kwestii; gdy głos jest wyłączony, sama mija po kilku sekundach. */
  face(f) {
    clearTimeout(this.lineT); clearTimeout(this.moodT);
    this.mood = null; this.line = f;
    this.rest();
    this.lineT = setTimeout(() => { if (!this.speaking) this.calm(); }, 6000);
  }
  calm() { this.line = null; this.rest(); }
  react(mood, ms = 2000) {
    clearTimeout(this.moodT);
    this.mood = mood === 'happy' ? (ms > 5000 ? 'triumf' : 'radosc') : 'smutek';
    this.rest();
    this.moodT = setTimeout(() => { this.mood = null; this.rest(); }, ms);
  }
  speak(on) {
    if (on === this.speaking) return;
    this.speaking = on;
    clearTimeout(this.lineT);
    if (!on) this.lineT = setTimeout(() => this.calm(), 1200);
  }
  blinkLoop() {
    setTimeout(() => {
      if (this.pose === 'neutralna') { this.set('mrugniecie'); setTimeout(() => this.rest(), 130); }
      this.blinkLoop();
    }, 2600 + Math.random() * 3200);
  }
}

export const createKarol = (box) => (READY.includes('neutralna') ? new PhotoKarol(box) : new Karol(box));
