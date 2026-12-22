// Świetlna tablica jak w teleturnieju: tekst z żółtych punktów na matrycy (canvas, bez bibliotek).
// Litery 5×7 + dwa rzędy na kreski i kropki (Ś, Ż…) i jeden na ogonki (Ą, Ę).

const F = {
  A: '7e1111117e', B: '7f49494936', C: '3e41414122', D: '7f4141221c', E: '7f49494941', F: '7f09090901', G: '3e4149497a', H: '7f0808087f',
  I: '00417f4100', J: '2040413f01', K: '7f08142241', L: '7f40404040', M: '7f020c027f', N: '7f0408107f', O: '3e4141413e', P: '7f09090906',
  Q: '3e4151215e', R: '7f09192946', S: '4649494931', T: '01017f0101', U: '3f4040403f', V: '1f2040201f', W: '3f4038403f', X: '6314081463',
  Y: '0708700807', Z: '6151494543', Ł: '7f48444040',
  0: '3e4141413e', 1: '00427f4000', 2: '4261514946', 3: '2141454b31', 4: '1814127f10', 5: '2745454539', 6: '3c4a494930', 7: '0171090503', 8: '3649494936', 9: '064949291e',
  '-': '0808080808', '.': '0060600000', ',': '0050300000', '!': '00005f0000', '?': '0201510906', ':': '0036360000', "'": '0005030000', '/': '2010080402',
  '&': '3649552250', '(': '001c224100', ')': '0041221c00', '+': '08083e0808', '"': '0007000700', '%': '2313086462', '×': '2214081422',
};
const ACUTE = [[2, 1], [3, 0]];
const MARKS = { Ć: ['C', ACUTE], Ń: ['N', ACUTE], Ó: ['O', ACUTE], Ś: ['S', ACUTE], Ź: ['Z', ACUTE], Ż: ['Z', [[2, 0]]], Ą: ['A', [[4, 9]]], Ę: ['E', [[3, 9], [4, 9]]] };
const cache = new Map();

/** Punkty litery: { w: szerokość, d: [[kolumna, rząd]…] } na siatce o wysokości 10 (litera w rzędach 2–8). */
function glyph(ch) {
  if (cache.has(ch)) return cache.get(ch);
  let base = ch; let extra = [];
  if (MARKS[ch]) [base, extra] = MARKS[ch];
  else if (!F[ch]) {
    if (/[–—]/.test(ch)) base = '-';
    else if (/[„”“]/.test(ch)) base = '"';
    else base = ch.normalize('NFD').charAt(0);
  }
  const hex = F[base];
  let out = null;
  if (hex) {
    const d = [];
    for (let c = 0; c < 5; c++) {
      const col = parseInt(hex.slice(c * 2, c * 2 + 2), 16);
      for (let r = 0; r < 7; r++) if (col & (1 << r)) d.push([c, r + 2]);
    }
    d.push(...extra);
    const min = Math.min(...d.map((x) => x[0])); const max = Math.max(...d.map((x) => x[0]));
    out = { w: max - min + 1, d: d.map(([c, r]) => [c - min, r]) };
  }
  cache.set(ch, out);
  return out;
}

/** Układa napis w punkty; zwraca szerokość w kolumnach i listę punktów. */
export function layoutText(text) {
  const dots = [];
  let x = 0;
  for (const ch of String(text ?? '').toUpperCase()) {
    if (ch === ' ') { x += 3; continue; }
    const g = glyph(ch);
    if (!g) continue;
    for (const [c, r] of g.d) dots.push([x + c, r]);
    x += g.w + 1;
  }
  return { w: Math.max(0, x - 1), dots };
}

const sprites = new Map();
function sprite(color, p) {
  const key = color + p.toFixed(2);
  if (sprites.has(key)) return sprites.get(key);
  if (sprites.size > 80) sprites.clear();
  const s = Math.ceil(p * 3);
  const c = document.createElement('canvas');
  c.width = c.height = s;
  const g = c.getContext('2d');
  const halo = g.createRadialGradient(s / 2, s / 2, p * 0.2, s / 2, s / 2, p * 1.4);
  halo.addColorStop(0, color + '66'); halo.addColorStop(1, color + '00');
  g.fillStyle = halo; g.fillRect(0, 0, s, s);
  g.fillStyle = color; g.beginPath(); g.arc(s / 2, s / 2, p * 0.45, 0, 7); g.fill();
  g.fillStyle = 'rgba(255,255,255,.55)'; g.beginPath(); g.arc(s / 2 - p * 0.08, s / 2 - p * 0.1, p * 0.2, 0, 7); g.fill();
  sprites.set(key, c);
  return c;
}

const calm = () => globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
export const AMBER = '#ffcf33';

/**
 * Jeden rząd matrycy na elemencie canvas.
 * draw({ cells, rows, dim }, animate): cells = [{ text, from, to, align, color, leader }], from/to jako ułamek szerokości.
 * leader: rząd punktów zamiast treści (nieodsłonięta odpowiedź).
 */
export class LedRow {
  constructor(canvas, { rows = 10, unlit = true } = {}) {
    this.canvas = canvas; this.rows = rows; this.unlit = unlit; this.spec = null; this.key = ''; this.raf = 0;
    if (globalThis.ResizeObserver) new ResizeObserver(() => this.paint(1)).observe(canvas);
  }

  draw(spec, animate = false) {
    const key = JSON.stringify(spec);
    if (key === this.key) return;
    this.key = key; this.spec = spec;
    cancelAnimationFrame(this.raf);
    if (!animate || calm()) { this.paint(1); return; }
    const t0 = performance.now();
    const step = (now) => {
      const k = Math.min(1, (now - t0) / 850);
      this.paint(k);
      if (k < 1) this.raf = requestAnimationFrame(step);
    };
    this.raf = requestAnimationFrame(step);
  }

  paint(k) {
    const cv = this.canvas;
    const ratio = Math.min(2, globalThis.devicePixelRatio || 1);
    const w = Math.round(cv.clientWidth * ratio); const h = Math.round(cv.clientHeight * ratio);
    if (!w || !h || !this.spec) return;
    if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; }
    const g = cv.getContext('2d');
    g.clearRect(0, 0, w, h);
    const R = this.rows; const skip = R === 7 ? 2 : 0;
    let p = h / (R + 0.6);
    const laid = this.spec.cells.map((c) => ({ ...c, ...layoutText(c.text) }));
    // Za długi napis: cały rząd dostaje gęstszą matrycę, zamiast ucinać litery.
    for (const c of laid) if (!c.leader && c.w) p = Math.min(p, (w * ((c.to ?? 1) - (c.from ?? 0))) / (c.w + 1));
    const cols = Math.floor(w / p);
    const ox = (w - cols * p) / 2 + p / 2; const oy = (h - R * p) / 2 + p / 2;
    if (this.unlit) {
      g.fillStyle = 'rgba(120,150,235,.13)';
      g.beginPath();
      for (let r = 0; r < R; r++) for (let c = 0; c < cols; c++) { const x = ox + c * p; const y = oy + r * p; g.moveTo(x + p * 0.3, y); g.arc(x, y, p * 0.3, 0, 7); }
      g.fill();
    }
    const front = k * (cols + 14);
    for (const c of laid) {
      const a = Math.round((c.from ?? 0) * cols); const b = Math.round((c.to ?? 1) * cols);
      const spr = sprite(c.color || AMBER, p); const hot = sprite('#ffffff', p);
      const x0 = c.align === 'r' ? b - c.w : c.align === 'c' ? a + Math.round((b - a - c.w) / 2) : a;
      const dots = c.leader ? Array.from({ length: Math.max(0, Math.floor((b - a) / 3)) }, (_, i) => [i * 3, 8]) : c.dots;
      g.globalAlpha = c.leader ? 0.55 : c.alpha ?? 1;
      for (const [dx, r] of dots) {
        const col = (c.leader ? a : x0) + dx;
        if (k < 1 && c.sweep !== false && col > front) continue;
        const s = k < 1 && c.sweep !== false && front - col < 12 ? hot : spr;
        g.drawImage(s, ox + col * p - s.width / 2, oy + (r - skip) * p - s.height / 2);
      }
    }
    g.globalAlpha = 1;
  }
}

/** Licznik na matrycy: przy zmianie wartości przelicza punkty w górę albo w dół. */
export class LedNumber {
  constructor(canvas, { align = 'c', color = AMBER } = {}) {
    this.led = new LedRow(canvas, { rows: 7 }); this.value = null; this.align = align; this.color = color; this.timer = 0;
  }
  show(v) { this.led.draw({ cells: [{ text: String(v), align: this.align, color: this.color }] }); }
  set(v, animate = true) {
    if (v === this.value) return;
    const from = this.value; this.value = v;
    clearInterval(this.timer);
    if (!animate || calm() || typeof v !== 'number' || typeof from !== 'number') { this.show(v); return; }
    const t0 = performance.now(); const ms = Math.min(1100, 260 + Math.abs(v - from) * 14);
    this.timer = setInterval(() => {
      const k = Math.min(1, (performance.now() - t0) / ms);
      this.show(Math.round(from + (v - from) * (1 - (1 - k) ** 3)));
      if (k >= 1) clearInterval(this.timer);
    }, 45);
  }
}
