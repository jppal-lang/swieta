// Światła studia: żarówki ze zdjęć sceny naprawdę świecą (biegną, przygasają, błyskają), do tego snopy reflektorów.
// Położenie żarówek w procentach sceny 16:9, odczytane z obrazów scena-poczekalnia.jpg i scena-plansza.jpg.
const BULBS = {
  lobby: [[13.6,40.8],[13.8,35.4],[14.7,30.8],[15.9,26.6],[17.6,22.8],[19.5,19.7],[21.7,17.0],[23.7,15.1],[25.6,13.9],[28.0,12.7],[30.2,11.9],[69.6,12.0],[71.9,12.7],[71.3,14.0],[74.5,14.0],[76.1,15.1],[78.5,17.4],[80.5,19.9],[82.3,22.9],[83.9,26.6],[85.3,30.8],[86.1,35.4],[86.3,40.8],[85.7,46.1],[84.8,50.2],[83.6,53.2],[82.2,56.4],[83.0,57.5],[80.7,59.2],[78.8,61.6],[76.5,64.0],[74.9,65.1],[72.2,66.5],[66.3,67.4],[63.2,67.4],[60.1,67.4],[58.2,67.4],[56.9,67.4],[54.8,67.4],[50.0,67.3],[45.3,67.3],[43.2,67.4],[41.9,67.4],[40.0,67.3],[37.0,67.4],[34.0,67.4],[27.7,66.5],[25.1,65.1],[23.4,63.9],[21.2,61.7],[19.4,59.4],[17.6,56.5],[16.1,53.2],[15.1,50.2],[14.1,46.0]],
  board: [[13.4,39.4],[13.4,33.5],[13.7,28.2],[14.6,25.2],[17.7,22.5],[21.0,22.4],[24.2,22.4],[27.4,22.4],[30.6,22.4],[33.9,22.4],[37.1,22.4],[40.3,22.4],[38.1,15.6],[40.5,13.8],[43.5,22.4],[43.0,12.6],[46.7,22.4],[50.0,22.4],[53.2,22.4],[56.9,12.6],[56.4,22.4],[59.5,13.8],[61.9,15.5],[59.6,22.4],[62.8,22.4],[66.1,22.4],[69.3,22.4],[72.5,22.4],[75.8,22.4],[79.0,22.4],[82.3,22.5],[86.2,24.5],[85.3,25.2],[86.3,28.2],[86.6,33.5],[86.6,39.4],[86.7,45.2],[86.6,51.2],[86.6,57.0],[86.6,63.0],[86.2,68.9],[85.4,68.7],[82.3,71.9],[79.0,72.0],[75.8,72.0],[72.5,72.0],[69.3,72.0],[66.1,72.0],[62.8,72.0],[59.6,72.0],[56.4,72.0],[53.2,72.0],[50.0,72.0],[46.7,72.0],[43.5,72.0],[40.3,72.0],[37.1,72.0],[33.9,72.0],[30.7,72.0],[27.4,72.0],[24.2,72.0],[21.0,72.0],[17.7,71.9],[14.6,68.7],[13.4,63.0],[13.4,57.0],[13.4,51.2],[13.4,45.2]],
};
const still = () => globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

function disc(inner, outer, size = 64) {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d');
  const r = g.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  r.addColorStop(0, inner); r.addColorStop(0.28, inner); r.addColorStop(1, outer);
  g.fillStyle = r; g.fillRect(0, 0, size, size);
  return c;
}

/** Nastroje: idle (spokojny bieg), dim (czytanie pytania), hit, miss, steal, win. Zwraca jasność 0–1 żarówki i. */
const MOODS = {
  idle: (i, n, t) => ((i + Math.floor(t / 420)) % 3 === 0 ? 0.28 : 0.72),
  dim: (i, n, t) => 0.16 + 0.1 * Math.sin(t / 900 + i),
  hit: (i, n, t) => { const h = (t / 700) % 1; const d = Math.abs(((i / n - h) % 1 + 1) % 1); return d < 0.3 || (d > 0.5 && d < 0.8) ? 1 : 0.2; },
  miss: (i, n, t) => (Math.floor(t / 130) % 2 ? 1 : 0.05),
  steal: (i, n, t) => 0.55 + 0.45 * Math.sin(t / 170 + (i % 2) * Math.PI),
  win: (i, n, t) => (Math.sin(i * 12.9 + Math.floor(t / 110) * 78.2) > 0 ? 1 : 0.15),
};

export class StageLights {
  constructor(canvas) {
    this.cv = canvas; this.scene = 'lobby'; this.base = 'idle'; this.flash = null; this.t0 = performance.now();
    this.glow = disc('rgba(255,236,180,.95)', 'rgba(255,170,40,0)');
    this.red = disc('rgba(255,90,80,1)', 'rgba(255,20,20,0)');
    this.dark = disc('rgba(74,34,2,.95)', 'rgba(74,34,2,0)');
    if (still()) return;
    this.timer = setInterval(() => { if (!document.hidden) requestAnimationFrame(() => this.paint()); }, 70);
  }
  setScene(s) { this.scene = s; }
  setBase(m) { this.base = m; }
  play(mood, ms) { this.flash = { mood, from: performance.now(), until: performance.now() + ms }; }
  paint() {
    const now = performance.now();
    if (this.flash && now > this.flash.until) this.flash = null;
    const mood = this.flash?.mood || this.base;
    const t = now - (this.flash?.from ?? this.t0);
    const w = 960; const h = 540;
    if (this.cv.width !== w) { this.cv.width = w; this.cv.height = h; }
    const g = this.cv.getContext('2d');
    g.clearRect(0, 0, w, h);
    const list = BULBS[this.scene]; const n = list.length;
    list.forEach(([x, y], i) => {
      const v = Math.max(0, Math.min(1, MOODS[mood](i, n, t)));
      const cx = x * w / 100; const cy = y * h / 100;
      if (v < 0.5) { g.globalAlpha = 1 - v * 2; g.drawImage(this.dark, cx - 11, cy - 11, 22, 22); } else {
        const s = 26 + 34 * (v - 0.5) * 2;
        g.globalAlpha = 0.35 + 0.65 * (v - 0.5) * 2;
        g.drawImage(mood === 'miss' ? this.red : this.glow, cx - s / 2, cy - s / 2, s, s);
      }
    });
    g.globalAlpha = 1;
  }
}
