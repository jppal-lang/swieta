// Połączenie TV <-> telefon przez publiczny broker MQTT (WebSocket), szyfrowane end-to-end.
// TV losuje pokój (16 B) i klucz AES-GCM (16 B) i pokazuje je w QR. Broker widzi tylko szyfrogram
// i losową nazwę tematu; klucz nigdy nie opuszcza urządzeń (jest w części # adresu, której przeglądarka nie wysyła).
import { MqttClient } from './mqtt.js';

export const BROKERS = [
  'wss://broker.hivemq.com:8884/mqtt',
  'wss://broker.emqx.io:8084/mqtt',
  'wss://test.mosquitto.org:8081/mqtt',
];
const TOPIC_PREFIX = 'familiada-swieta/v1/';
const RETRY_MS = [1000, 2000, 4000, 8000, 15000];

const isLocalHost = () => typeof location !== 'undefined' && /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname);

/** Lista brokerów; na localhost testy mogą ją podmienić (localStorage 'familiada.test.brokers'). */
export function brokers() {
  if (isLocalHost()) {
    try {
      const t = JSON.parse(localStorage.getItem('familiada.test.brokers') || 'null');
      if (Array.isArray(t) && t.length) return t;
    } catch { /* */ }
  }
  return BROKERS;
}

export const relaySupported = () => typeof WebSocket !== 'undefined' && !!globalThis.crypto?.subtle;

// ——— kodowanie ———
export function b64u(bytes) {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
export function unb64u(str) {
  const s = atob(str.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((str.length + 3) % 4));
  return Uint8Array.from(s, (c) => c.charCodeAt(0));
}

/** Kod pokoju: <indeks brokera>.<pokój 22 zn.>.<klucz 22 zn.> */
export function makeRoomCode(brokerIndex = 0) {
  const r = crypto.getRandomValues(new Uint8Array(16));
  const k = crypto.getRandomValues(new Uint8Array(16));
  return `${brokerIndex}.${b64u(r)}.${b64u(k)}`;
}

export function parseRoomCode(code) {
  const m = /^(\d)\.([A-Za-z0-9_-]{22})\.([A-Za-z0-9_-]{22})$/.exec(String(code || '').trim());
  if (!m) return null;
  const broker = Number(m[1]);
  return { broker, room: m[2], key: unb64u(m[3]), code: m[0] };
}

/** Wyciąga kod pokoju z linku (…#r=KOD) albo z samego kodu. */
export function extractRoomCode(text) {
  const t = String(text || '').trim();
  const m = /[#&?]r=([0-9][A-Za-z0-9_.-]+)/.exec(t);
  const c = m ? m[1] : t;
  return parseRoomCode(c) ? c : null;
}

async function importKey(raw) {
  return crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
}

export async function seal(key, obj) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(JSON.stringify(obj))));
  const out = new Uint8Array(12 + ct.length);
  out.set(iv, 0);
  out.set(ct, 12);
  return out;
}

export async function open(key, bytes) {
  const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes.slice(0, 12) }, key, bytes.slice(12));
  return JSON.parse(new TextDecoder().decode(pt));
}

class Emitter {
  constructor() { this.h = {}; }
  on(ev, fn) { (this.h[ev] ||= []).push(fn); return () => this.off(ev, fn); }
  off(ev, fn) { this.h[ev] = (this.h[ev] || []).filter((f) => f !== fn); }
  emit(ev, ...a) { (this.h[ev] || []).forEach((f) => { try { f(...a); } catch (e) { console.error(e); } }); }
}

/**
 * Łącze przez przekaźnik. role: 'tv' | 'admin'. Zdarzenia: 'open', 'message', 'close', 'broker' (stan brokera).
 * 'open' = druga strona odezwała się; 'close' = przestała (Hub wykrywa ciszę). Łącze samo wznawia połączenie.
 */
export class RelayLink extends Emitter {
  constructor(role, code, topics = null) {
    super();
    const p = parseRoomCode(code);
    if (!p) throw new Error('Nieprawidłowy kod połączenia.');
    this.kind = 'relay';
    this.persistent = true;
    this.role = role;
    this.code = p.code;
    this.url = brokers()[p.broker] || brokers()[0];
    // topics: własne kanały (np. telefony graczy: '/p' gracze→panel, '/b' panel→gracze)
    this.inTopic = TOPIC_PREFIX + p.room + (topics?.in || (role === 'tv' ? '/a' : '/t'));
    this.outTopic = TOPIC_PREFIX + p.room + (topics?.out || (role === 'tv' ? '/t' : '/a'));
    this.broker = p.broker;
    this.keyRaw = p.key;
    this.open = false;
    this.brokerUp = false;
    this.attempt = 0;
    this.closed = false;
  }

  async start() {
    this.key = await importKey(this.keyRaw);
    return this._connect();
  }

  async _connect() {
    if (this.closed) return false;
    const c = new MqttClient(this.url);
    this.client = c;
    c.subscribe(this.inTopic);
    c.onMessage = (topic, bytes) => this._incoming(bytes);
    c.onClose = () => {
      if (this.client !== c) return;
      this.brokerUp = false;
      this.emit('broker', false);
      this._retry();
    };
    try {
      await c.connect();
    } catch {
      if (this.client === c) { this.brokerUp = false; this.emit('broker', false); this._retry(); }
      return false;
    }
    this.attempt = 0;
    this.brokerUp = true;
    this.emit('broker', true);
    this._raw({ t: '_hi', role: this.role });
    return true;
  }

  _retry() {
    if (this.closed || this._retryTimer) return;
    const d = RETRY_MS[Math.min(this.attempt++, RETRY_MS.length - 1)];
    this._retryTimer = setTimeout(() => { this._retryTimer = null; this._connect(); }, d);
  }

  async _incoming(bytes) {
    let msg;
    try { msg = await open(this.key, bytes); } catch { return; } // obce lub uszkodzone – ignorujemy
    if (!this.open) {
      this.open = true;
      this.emit('open');
      if (msg.t === '_hi') this._raw({ t: '_hi', role: this.role });
    }
    if (msg.t === '_hi') return;
    this.emit('message', msg);
  }

  async _raw(msg) {
    if (!this.brokerUp || !this.key) return false;
    try { return this.client.publish(this.outTopic, await seal(this.key, msg)); } catch { return false; }
  }

  send(msg) {
    if (!this.open || !this.brokerUp) return false;
    this._raw(msg);
    return true;
  }

  /** Hub: druga strona milczy – łącze zostaje, czekamy, aż wróci. */
  markClosed(reason = 'timeout') {
    if (!this.open) return;
    this.open = false;
    this.emit('close', reason);
    this._raw({ t: '_hi', role: this.role });
  }
  _closed(reason) { this.markClosed(reason); }

  close() {
    this.closed = true;
    clearTimeout(this._retryTimer);
    this.open = false;
    this.client?.close();
  }
}
