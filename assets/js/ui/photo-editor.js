// Dwie osobne podstrony: „Zdjęcie” (tryb photo: selfie) i „Dodatki” (tryb acc: wybór, przesuwanie, rozmiar).
// Pracuje na szkicu: nic się nie zmienia, dopóki gracz nie naciśnie „Gotowe”.
import { icon, setLabel } from './icons.js';
import { ACCESSORIES, accessoryById, accessoryUrl, loadImage, detectFace, guessFace, placeAccessory, composePhoto } from './accessories.js';

const RAW = 480; // bok kwadratu, na którym dopasowujemy dodatek
const FACE_MS = 8000; // dłużej na wykrycie twarzy nie czekamy
const MIN = 0.4;
const MAX = 2.5;
const $ = (id) => document.getElementById(id);
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

function readImage(src) { // bez pamięci podręcznej: zdjęć może być wiele
  return new Promise((ok, err) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => err(new Error('obraz')); i.src = src; });
}
async function squareJpeg(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = await readImage(url);
    const s = Math.min(img.naturalWidth, img.naturalHeight);
    const c = document.createElement('canvas');
    c.width = c.height = RAW;
    c.getContext('2d').drawImage(img, (img.naturalWidth - s) / 2, (img.naturalHeight - s) / 2, s, s, 0, 0, RAW, RAW);
    return c.toDataURL('image/jpeg', 0.85);
  } finally { URL.revokeObjectURL(url); }
}

const MAX_ITEMS = 2; // Jan: najwyżej dwa dodatki naraz

export class PhotoEditor {
  /** onOpen(): pokaż ekran; onClose(wynik|null, next): wynik = { photo, raw, acc }, null po anulowaniu; next: teraz pora na „Dodatki”. */
  constructor({ onOpen, onClose }) {
    this.onOpen = onOpen; this.onClose = onClose; this.isOpen = false; this.token = 0;
    this.mode = 'photo'; this.first = false; this.next = false;
    this.raw = null; this.base = null; this.items = []; this.sel = -1; this.faceP = null; // do 2 dodatków naraz
    this.canvas = $('p-canvas');
    this.list = $('p-list');
    this.list.innerHTML = `<button type="button" class="p-item" data-id="">${icon('x')}<small>Bez</small></button>`
      + ACCESSORIES.map((a) => `<button type="button" class="p-item" data-id="${a.id}" aria-label="${a.name}"><img src="${accessoryUrl(a.id)}" alt=""></button>`).join('');
    this.list.addEventListener('click', (e) => { const b = e.target.closest('.p-item'); if (b) this.choose(b.dataset.id); });
    for (const id of ['j-photo', 'j-photo-lib']) {
      $(id).addEventListener('change', (e) => {
        const file = e.target.files?.[0];
        e.target.value = ''; // to samo zdjęcie wybrane drugi raz też ma zadziałać
        if (file) this.load(file);
      });
    }
    $('p-size').addEventListener('input', () => this.scaleTo(Number($('p-size').value) / 100));
    $('p-minus').addEventListener('click', () => this.scaleTo(this.scale() - 0.1));
    $('p-plus').addEventListener('click', () => this.scaleTo(this.scale() + 0.1));
    $('p-ok').addEventListener('click', () => this.commit());
    $('p-cancel').addEventListener('click', () => this.close(null));
    // Aparat włącza się tylko po naciśnięciu przycisku na podstronie „Zdjęcie”.
    $('p-shoot').addEventListener('click', () => $('j-photo').click());
    $('p-lib').addEventListener('click', () => $('j-photo-lib').click());
    $('p-empty').addEventListener('click', () => {
      if (this.mode === 'photo') { $('j-photo').click(); return; }
      this.mode = 'photo'; this.next = true; // dodatek bez zdjęcia: najpierw zdjęcie, potem powrót do dodatków
      this.sync();
    });
    this.gestures();
  }

  /** Otwiera jedną podstronę z obecnym zdjęciem. first: pierwsze dołączenie, krok można pominąć. */
  async open(mode, { photo, raw, acc }, first = false) {
    const my = ++this.token;
    this.mode = mode; this.first = first; this.next = first && mode === 'photo';
    this.show();
    this.message('');
    this.raw = raw || photo || null; // starszy profil: samo gotowe zdjęcie, bez oryginału
    const saved = raw && acc ? (Array.isArray(acc) ? acc : [acc]).filter((a) => a?.id).slice(0, MAX_ITEMS) : [];
    this.items = []; this.sel = -1;
    this.base = null; this.faceP = null;
    this.sync();
    if (!this.raw) return;
    try {
      const base = await readImage(this.raw);
      const imgs = await Promise.all(saved.map((a) => loadImage(accessoryUrl(a.id))));
      if (my !== this.token) return;
      this.base = base;
      this.items = saved.map((a, i) => ({ acc: { ...a, w0: a.w0 || a.w }, img: imgs[i] }));
      this.sel = this.items.length - 1;
      if (this.mode === 'acc' || this.next) this.findFace(); // zawczasu, żeby dodatek pojawił się od razu
    } catch { if (my === this.token) this.message('Nie udało się wczytać zdjęcia. Zrób nowe.'); }
    this.sync();
  }

  async load(file) {
    const my = ++this.token;
    this.show();
    this.busy('Wczytuję zdjęcie…');
    try {
      const raw = await squareJpeg(file);
      const base = await readImage(raw);
      if (my !== this.token) return;
      this.raw = raw; this.base = base; this.faceP = null;
      this.message('');
      if (this.mode === 'acc' || this.next) this.findFace(); // zawczasu, żeby dodatek pojawił się od razu
      const keep = this.items.map((x) => x.acc.id); // te same dodatki, dopasowane do nowego zdjęcia
      this.items = []; this.sel = -1;
      this.busy('');
      this.sync();
      for (const id of keep) await this.choose(id);
    } catch {
      if (my !== this.token) return;
      this.busy('');
      this.message('Nie udało się wczytać tego zdjęcia. Spróbuj jeszcze raz.');
      this.sync();
    }
  }

  findFace() {
    if (!this.faceP) {
      const late = new Promise((ok) => setTimeout(() => ok(null), FACE_MS));
      this.faceP = Promise.race([detectFace(this.base, RAW), late]).then((f) => f || guessFace(RAW));
    }
    return this.faceP;
  }

  async choose(id) {
    if (!this.base) return;
    const my = ++this.token;
    const a = accessoryById(id);
    this.busy('');
    if (!a) { this.items = []; this.sel = -1; this.sync(); return; } // „Bez”: zdejmij wszystkie
    // Ten sam dodatek drugi raz: zdejmij go. Nowy: dołóż (najwyżej 2), a przy dwóch zamień zaznaczony.
    const worn = this.items.findIndex((x) => x.acc.id === id);
    if (worn >= 0) { this.items.splice(worn, 1); this.sel = this.items.length - 1; this.sync(); return; }
    this.busy('Dopasowuję…');
    try {
      const [img, face] = await Promise.all([loadImage(accessoryUrl(a.id)), this.findFace()]);
      if (my !== this.token) return;
      const pos = placeAccessory(a, img, face);
      const item = { acc: { id: a.id, ...pos, w0: pos.w }, img };
      if (this.items.length < MAX_ITEMS) { this.items.push(item); this.sel = this.items.length - 1; }
      else { const i = this.sel >= 0 ? this.sel : MAX_ITEMS - 1; this.items[i] = item; this.sel = i; }
      this.message('');
    } catch {
      if (my !== this.token) return;
      this.message('Ten dodatek się nie wczytał. Sprawdź internet i spróbuj jeszcze raz.');
    }
    this.busy('');
    this.sync();
  }

  get acc() { return this.items[this.sel]?.acc || null; }
  get accImg() { return this.items[this.sel]?.img || null; }
  /** Który dodatek jest pod palcem (ten na wierzchu); -1, gdy żaden. */
  hit(x, y) {
    for (let i = this.items.length - 1; i >= 0; i--) {
      const { acc: a, img } = this.items[i];
      const h = a.w * (img.naturalHeight / img.naturalWidth);
      if (x >= a.x && x <= a.x + a.w && y >= a.y && y <= a.y + h) return i;
    }
    return -1;
  }
  scale() { return this.acc ? this.acc.w / this.acc.w0 : 1; }
  /** Rozmiar zmienia się od środka dodatku, bez obracania. */
  scaleTo(k) {
    if (!this.acc || !this.accImg) return;
    const w = this.acc.w0 * clamp(k, MIN, MAX);
    const ratio = this.accImg.naturalHeight / this.accImg.naturalWidth;
    this.acc.x += (this.acc.w - w) / 2;
    this.acc.y += ((this.acc.w - w) * ratio) / 2;
    this.acc.w = w;
    this.keepInside();
    $('p-size').value = Math.round(this.scale() * 100);
    this.draw();
  }
  /** Środek dodatku zostaje na zdjęciu, żeby nie dało się go zgubić za krawędzią. */
  keepInside() {
    const h = this.acc.w * (this.accImg.naturalHeight / this.accImg.naturalWidth);
    this.acc.x = clamp(this.acc.x, -this.acc.w / 2, RAW - this.acc.w / 2);
    this.acc.y = clamp(this.acc.y, -h / 2, RAW - h / 2);
  }

  /** Jeden palec przesuwa, dwa palce zmieniają rozmiar. */
  gestures() {
    const c = this.canvas;
    const pts = new Map();
    let pinch = null;
    const dist = () => { const [a, b] = [...pts.values()]; return Math.hypot(a.x - b.x, a.y - b.y) || 1; };
    c.addEventListener('pointerdown', (e) => {
      if (this.mode !== 'acc' || !this.items.length || pts.size > 1) return;
      e.preventDefault();
      if (!pts.size) {
        // Dotknięcie wybiera dodatek, który chcemy przesuwać lub skalować.
        const r = c.getBoundingClientRect(); const k = RAW / r.width;
        const i = this.hit((e.clientX - r.left) * k, (e.clientY - r.top) * k);
        if (i >= 0 && i !== this.sel) { this.sel = i; this.sync(); }
      }
      try { c.setPointerCapture(e.pointerId); } catch { /* wskaźnik już puszczony */ }
      pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pts.size === 2) pinch = { d: dist(), k: this.scale() };
    });
    c.addEventListener('pointermove', (e) => {
      const p = pts.get(e.pointerId);
      if (!p || !this.acc || !this.accImg) return;
      const dx = e.clientX - p.x; const dy = e.clientY - p.y;
      p.x = e.clientX; p.y = e.clientY;
      if (pts.size === 2 && pinch) { this.scaleTo((pinch.k * dist()) / pinch.d); return; }
      const k = RAW / c.getBoundingClientRect().width;
      this.acc.x += dx * k; this.acc.y += dy * k;
      this.keepInside();
      this.draw();
    });
    const end = (e) => { pts.delete(e.pointerId); pinch = null; };
    c.addEventListener('pointerup', end);
    c.addEventListener('pointercancel', end);
  }

  draw() {
    const g = this.canvas.getContext('2d');
    g.clearRect(0, 0, RAW, RAW);
    if (this.base) g.drawImage(this.base, 0, 0, RAW, RAW);
    for (const { acc: a, img } of this.items) g.drawImage(img, a.x, a.y, a.w, a.w * (img.naturalHeight / img.naturalWidth));
    // Zaznaczony dodatek (gdy są dwa): delikatna ramka, żeby było wiadomo, który się przesuwa. Nie trafia do zdjęcia.
    if (this.items.length > 1 && this.acc && this.mode === 'acc') {
      const h = this.acc.w * (this.accImg.naturalHeight / this.accImg.naturalWidth);
      g.save(); g.setLineDash([10, 8]); g.lineWidth = 3; g.strokeStyle = 'rgba(255,255,255,.85)';
      g.strokeRect(this.acc.x, this.acc.y, this.acc.w, h); g.restore();
    }
  }
  mark() { const ids = this.items.map((x) => x.acc.id); for (const b of this.list.children) b.setAttribute('aria-pressed', String(b.dataset.id ? ids.includes(b.dataset.id) : !ids.length)); }
  sync() {
    const has = !!this.base;
    const photo = this.mode === 'photo';
    $('j-photo-ed').classList.toggle('acc', !photo);
    $('p-title').textContent = photo ? 'Zdjęcie' : 'Dodatki';
    $('p-empty').hidden = has;
    $('p-empty-label').textContent = photo ? 'Zrób selfie' : 'Najpierw zrób zdjęcie';
    $('p-src').hidden = !photo;
    $('p-tools').hidden = photo || !has;
    $('p-shoot-label').textContent = has ? 'Nowe zdjęcie' : 'Zrób zdjęcie';
    setLabel($('p-ok'), this.next ? 'Dalej' : 'Gotowe');
    setLabel($('p-cancel'), this.first ? 'Pomiń' : 'Anuluj');
    $('p-ok').disabled = !has;
    $('p-size-row').classList.toggle('off', !this.acc);
    for (const id of ['p-size', 'p-minus', 'p-plus']) $(id).disabled = !this.acc;
    $('p-size').value = Math.round(this.scale() * 100);
    $('p-hint').textContent = this.items.length > 1 ? 'Dotknij dodatku, który chcesz przesunąć. Dwoma palcami zmienisz rozmiar.'
      : this.acc ? 'Przesuń dodatek palcem. Możesz dołożyć drugi (najwyżej 2).' : 'Wybierz do dwóch dodatków do swojego zdjęcia.';
    this.mark();
    this.draw();
  }
  busy(text) { $('p-busy').hidden = !text; $('p-busy').textContent = text; $('p-ok').disabled = !!text || !this.base; }
  message(text) { $('p-err').hidden = !text; $('p-err').textContent = text; }

  show() { if (!this.isOpen) { this.isOpen = true; this.onOpen(); } }
  commit() {
    if (!this.base) { this.close(null); return; }
    this.close({ photo: composePhoto(this.base, this.items.map((x) => x.img), this.items.map((x) => x.acc), RAW), raw: this.raw, acc: this.items.length ? this.items.map((x) => ({ ...x.acc })) : null });
  }
  close(result) {
    this.token++;
    this.busy('');
    this.isOpen = false;
    this.onClose(result, !!result && this.next);
  }
}
