// Telefony graczy: osobny, szyfrowany kanał przez ten sam przekaźnik co TV.
// Gracze dostają WŁASNY kod (inny klucz niż TV), więc nie mogą udawać panelu ani telewizora.
// gracz → panel: '/p'   panel → gracze: '/b'
import { RelayLink, makeRoomCode, parseRoomCode, relaySupported } from './relay.js';

export const PLAYER_TOPICS = { in: '/p', out: '/b' };
export const PANEL_TOPICS = { in: '/b', out: '/p' };

export const joinUrl = (code, base = location.href) => new URL(`../join/#j=${code}`, base).href;

export function extractJoinCode(text) {
  const t = String(text || '').trim();
  const m = /[#&?]j=([0-9][A-Za-z0-9_.-]+)/.exec(t);
  const c = m ? m[1] : t;
  return parseRoomCode(c) ? c : null;
}

/** Strona panelu: nasłuchuje telefonów graczy. Zdarzenia: 'message' (msg). */
export class PlayersChannel {
  constructor(code) {
    this.code = code;
    this.handlers = [];
    this.link = new RelayLink('admin', code, PLAYER_TOPICS);
    this.link.on('message', (msg) => this.handlers.forEach((h) => h(msg)));
    // gracze odzywają się w różnym czasie – kanał traktujemy jako zawsze otwarty
    this.link.on('broker', (up) => { if (up) this.link.open = true; });
  }
  static create(brokerIndex = 0) { return makeRoomCode(brokerIndex); }
  static supported() { return relaySupported(); }
  start() { return this.link.start(); }
  onMessage(h) { this.handlers.push(h); }
  send(msg) { this.link.open = true; return this.link.send(msg); }
  close() { this.link.close(); }
}

/** Telefon gracza. */
export class PlayerLink {
  constructor(code) {
    this.handlers = [];
    this.link = new RelayLink('player', code, PANEL_TOPICS);
    this.link.on('message', (msg) => this.handlers.forEach((h) => h(msg)));
    this.link.on('broker', (up) => { if (up) this.link.open = true; this.onBroker?.(up); });
  }
  start() { return this.link.start(); }
  onMessage(h) { this.handlers.push(h); }
  send(msg) { this.link.open = true; return this.link.send(msg); }
  get up() { return this.link.brokerUp; }
}

/** Zmniejsza zdjęcie do kwadratu 240 px (JPEG ok. 10–20 KB). */
export async function shrinkPhoto(file, size = 240) {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((ok, err) => { const i = new Image(); i.onload = () => ok(i); i.onerror = err; i.src = url; });
    const s = Math.min(img.naturalWidth, img.naturalHeight);
    const c = document.createElement('canvas');
    c.width = size; c.height = size;
    c.getContext('2d').drawImage(img, (img.naturalWidth - s) / 2, (img.naturalHeight - s) / 2, s, s, 0, 0, size, size);
    let q = 0.75;
    let data = c.toDataURL('image/jpeg', q);
    while (data.length > 40000 && q > 0.3) { q -= 0.15; data = c.toDataURL('image/jpeg', q); }
    return data;
  } finally {
    URL.revokeObjectURL(url);
  }
}

export const validPhoto = (d) => typeof d === 'string' && /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(d) && d.length < 60000;
