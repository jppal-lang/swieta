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
