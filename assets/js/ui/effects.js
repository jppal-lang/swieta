// Lekkie efekty: padający śnieg i konfetti (canvas, bez bibliotek).
const reduced = () => globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

export function startSnow(canvas, { count = 70 } = {}) {
  if (!canvas || reduced()) return;
  const ctx = canvas.getContext('2d');
  let w = 0; let h = 0;
  const flakes = [];
  const resize = () => { w = canvas.width = innerWidth; h = canvas.height = innerHeight; };
  resize();
  addEventListener('resize', resize);
  for (let i = 0; i < count; i++) {
    flakes.push({ x: Math.random() * w, y: Math.random() * h, r: 0.6 + Math.random() * 2.2, s: 0.2 + Math.random() * 0.7, d: Math.random() * Math.PI * 2 });
  }
  let last = performance.now();
  const step = (now) => {
    const dt = Math.min(50, now - last) / 16.7;
    last = now;
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = 'rgba(255,255,255,0.55)';
    for (const f of flakes) {
      f.y += f.s * dt;
      f.d += 0.01 * dt;
      f.x += Math.sin(f.d) * 0.3 * dt;
      if (f.y > h + 5) { f.y = -5; f.x = Math.random() * w; }
      ctx.beginPath();
      ctx.arc(f.x, f.y, f.r, 0, Math.PI * 2);
      ctx.fill();
    }
    requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

export function confetti(canvas, { duration = 4500 } = {}) {
  if (!canvas || reduced()) return;
  const ctx = canvas.getContext('2d');
  const rect = canvas.getBoundingClientRect();
  canvas.width = rect.width; canvas.height = rect.height;
  const colors = ['#ffd86b', '#f2c14e', '#ffffff', '#e5484d', '#3ccf91', '#5aa9ff'];
  const parts = Array.from({ length: 180 }, () => ({
    x: canvas.width / 2 + (Math.random() - 0.5) * canvas.width * 0.3,
    y: canvas.height * 0.35,
    vx: (Math.random() - 0.5) * 14,
    vy: -6 - Math.random() * 12,
    r: 4 + Math.random() * 6,
    a: Math.random() * Math.PI,
    va: (Math.random() - 0.5) * 0.3,
    c: colors[(Math.random() * colors.length) | 0],
  }));
  const t0 = performance.now();
  const step = (now) => {
    const t = now - t0;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    for (const p of parts) {
      p.vy += 0.28; p.vx *= 0.99; p.x += p.vx; p.y += p.vy; p.a += p.va;
      ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(p.a);
      ctx.globalAlpha = Math.max(0, 1 - t / duration);
      ctx.fillStyle = p.c; ctx.fillRect(-p.r / 2, -p.r / 4, p.r, p.r / 2);
      ctx.restore();
    }
    if (t < duration) requestAnimationFrame(step);
    else ctx.clearRect(0, 0, canvas.width, canvas.height);
  };
  requestAnimationFrame(step);
}

/** Fajerwerki na planszy końcowej. Lekko: mało cząstek, a na słabym TV (body.lite) tylko kilka wybuchów. */
export function fireworks(canvas, { duration = 9000 } = {}) {
  if (!canvas || reduced()) return () => {};
  const ctx = canvas.getContext('2d');
  const rect = canvas.getBoundingClientRect();
  const k = Math.min(1, 1280 / Math.max(1, rect.width));
  canvas.width = Math.round(rect.width * k); canvas.height = Math.round(rect.height * k);
  const lite = document.body.classList.contains('lite');
  const colors = ['#ffd86b', '#ffffff', '#e5484d', '#3ccf91', '#5aa9ff', '#ff9ad5'];
  const parts = [];
  let stop = false, next = 0;
  const burst = () => {
    const x = canvas.width * (0.15 + Math.random() * 0.7), y = canvas.height * (0.12 + Math.random() * 0.35);
    const c = colors[(Math.random() * colors.length) | 0];
    const n = lite ? 28 : 60;
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2, v = 2 + Math.random() * 3.5;
      parts.push({ x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, life: 1, c });
    }
  };
  const t0 = performance.now();
  const step = (now) => {
    if (stop) { ctx.clearRect(0, 0, canvas.width, canvas.height); return; }
    const t = now - t0;
    if (t < duration && now >= next) { burst(); next = now + (lite ? 1400 : 650) + Math.random() * 400; }
    ctx.globalCompositeOperation = 'destination-out';
    ctx.fillStyle = 'rgba(0,0,0,.28)'; ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.globalCompositeOperation = 'lighter';
    for (let i = parts.length - 1; i >= 0; i--) {
      const p = parts[i];
      p.vy += 0.045; p.vx *= 0.985; p.vy *= 0.985; p.x += p.vx; p.y += p.vy; p.life -= 0.012;
      if (p.life <= 0) { parts.splice(i, 1); continue; }
      ctx.globalAlpha = p.life; ctx.fillStyle = p.c;
      ctx.fillRect(p.x - 1.5, p.y - 1.5, 3, 3);
    }
    ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over';
    if (t < duration + 2500 || parts.length) requestAnimationFrame(step); else ctx.clearRect(0, 0, canvas.width, canvas.height);
  };
  requestAnimationFrame(step);
  return () => { stop = true; };
}
