// Komunikacja TV <-> telefon bez backendu.
//  * PeerLink — WebRTC DataChannel; wymiana SDP przez QR / kopiuj-wklej (sdpcodec.js).
//  * LocalLink — BroadcastChannel: dwa okna tej samej przeglądarki (tryb jednego urządzenia).
// Hub łączy oba kanały i pilnuje "pulsu" (ping/pong), żeby wykryć zerwanie połączenia.
import { encodeSdp, decodeToDescription } from './sdpcodec.js';
import { load, save, KEYS } from '../core/storage.js';

const BC_NAME = 'familiada-swieta-v1';
const PING_MS = 2000;
const DEAD_MS = 7000;
const GATHER_MS = 2500;

export function deviceSettings() {
  return { stun: true, ...(load(KEYS.device) || {}) };
}
export function saveDeviceSettings(patch) {
  save(KEYS.device, { ...deviceSettings(), ...patch });
}

function iceConfig() {
  return deviceSettings().stun ? { iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] } : { iceServers: [] };
}

function waitForGathering(pc) {
  return new Promise((resolve) => {
    if (pc.iceGatheringState === 'complete') return resolve();
    const done = () => { if (pc.iceGatheringState === 'complete') { clearTimeout(t); resolve(); } };
    const t = setTimeout(resolve, GATHER_MS);
    pc.addEventListener('icegatheringstatechange', done);
  });
}

class Emitter {
  constructor() { this.h = {}; }
  on(ev, fn) { (this.h[ev] ||= []).push(fn); return () => this.off(ev, fn); }
  off(ev, fn) { this.h[ev] = (this.h[ev] || []).filter((f) => f !== fn); }
  emit(ev, ...a) { (this.h[ev] || []).forEach((f) => { try { f(...a); } catch (e) { console.error(e); } }); }
}

export const webrtcSupported = () => typeof RTCPeerConnection !== 'undefined';

/** Jedno połączenie WebRTC. */
export class PeerLink extends Emitter {
  constructor() {
    super();
    this.kind = 'webrtc';
    this.pc = null;
    this.ch = null;
    this.pairId = 0;
    this.open = false;
  }

  _setupPc() {
    this.pc = new RTCPeerConnection(iceConfig());
    this.pc.addEventListener('connectionstatechange', () => {
      const s = this.pc?.connectionState;
      this.emit('state', s);
      if (s === 'failed' || s === 'closed') this._closed('connection-' + s);
    });
  }

  _bindChannel(ch) {
    this.ch = ch;
    ch.onopen = () => { this.open = true; this.emit('open'); };
    ch.onclose = () => this._closed('channel-closed');
    ch.onerror = () => {};
    ch.onmessage = (e) => {
      let msg;
      try { msg = JSON.parse(e.data); } catch { return; }
      this.emit('message', msg);
    };
  }

  _closed(reason) {
    if (this._dead) return;
    this._dead = true;
    this.open = false;
    this.emit('close', reason);
    this.close();
  }

  /** TV: tworzy ofertę. Zwraca kod (base64url). */
  async createOffer() {
    this._setupPc();
    this.pairId = (crypto.getRandomValues(new Uint32Array(1))[0]) >>> 0;
    this._bindChannel(this.pc.createDataChannel('familiada', { ordered: true }));
    await this.pc.setLocalDescription(await this.pc.createOffer());
    await waitForGathering(this.pc);
    return encodeSdp(this.pc.localDescription.sdp, { kind: 'offer', pairId: this.pairId });
  }

  /** TV: przyjmuje kod odpowiedzi z telefonu. */
  async acceptAnswer(code) {
    const { meta, description } = decodeToDescription(code);
    if (meta.kind !== 'answer') throw new Error('To jest kod z ekranu TV, a potrzebny jest kod z telefonu.');
    if (meta.pairId !== this.pairId) throw new Error('Ten kod pasuje do starszego QR. Zeskanuj telefonem aktualny kod z TV.');
    await this.pc.setRemoteDescription(description);
  }

  /** Telefon: przyjmuje ofertę TV, zwraca kod odpowiedzi. */
  async acceptOffer(code) {
    const { meta, description } = decodeToDescription(code);
    if (meta.kind !== 'offer') throw new Error('To jest kod z telefonu. Zeskanuj kod pokazany na ekranie TV.');
    this.pairId = meta.pairId;
    this._setupPc();
    this.pc.addEventListener('datachannel', (e) => this._bindChannel(e.channel));
    await this.pc.setRemoteDescription(description);
    await this.pc.setLocalDescription(await this.pc.createAnswer());
    await waitForGathering(this.pc);
    return encodeSdp(this.pc.localDescription.sdp, { kind: 'answer', pairId: this.pairId });
  }

  send(msg) {
    if (!this.open || this.ch?.readyState !== 'open') return false;
    try { this.ch.send(JSON.stringify(msg)); return true; } catch { return false; }
  }

  close() {
    try { this.ch?.close(); } catch { /* */ }
    try { this.pc?.close(); } catch { /* */ }
    this.open = false;
  }
}

/** Kanał lokalny między kartami/oknami tej samej przeglądarki. */
export class LocalLink extends Emitter {
  constructor(role) {
    super();
    this.kind = 'local';
    this.role = role;
    this.id = Math.random().toString(36).slice(2);
    this.open = false;
    if (typeof BroadcastChannel === 'undefined') return;
    this.bc = new BroadcastChannel(BC_NAME);
    this.bc.onmessage = (e) => {
      const d = e.data;
      if (!d || d.role === this.role || (d.to && d.to !== this.id)) return;
      if (!this.open) { this.open = true; this.emit('open'); }
      this.emit('message', d.msg);
    };
  }
  send(msg) {
    if (!this.bc) return false;
    this.bc.postMessage({ role: this.role, from: this.id, msg });
    return true;
  }
  markClosed() { if (this.open) { this.open = false; this.emit('close', 'local-timeout'); } }
  close() { this.bc?.close(); }
}

/**
 * Zarządza wszystkimi kanałami strony. Emituje:
 *  'message' (msg, link), 'connected' (link), 'disconnected' (link, reason), 'status' ({webrtc, local})
 */
export class Hub extends Emitter {
  constructor(role) {
    super();
    this.role = role;
    this.peers = new Set();
    this.lastSeen = new Map();
    this.local = new LocalLink(role);
    this._wire(this.local);
    this.timer = setInterval(() => this._tick(), PING_MS);
    // Ogłaszamy się kartom w tej samej przeglądarce
    this.local.send({ t: 'hello', role });
  }

  _wire(link) {
    link.on('open', () => {
      this.lastSeen.set(link, Date.now());
      this.emit('connected', link);
      this._status();
    });
    link.on('message', (msg) => {
      const wasOpen = this.lastSeen.has(link);
      this.lastSeen.set(link, Date.now());
      if (!wasOpen && link.kind === 'local') { /* ponowne pojawienie się */ }
      if (msg.t === 'ping') { link.send({ t: 'pong', ts: msg.ts }); return; }
      if (msg.t === 'pong') { link.rtt = Date.now() - msg.ts; return; }
      this.emit('message', msg, link);
    });
    link.on('close', (reason) => {
      this.lastSeen.delete(link);
      if (link.kind === 'webrtc') this.peers.delete(link);
      this.emit('disconnected', link, reason);
      this._status();
    });
  }

  addPeer(peer) {
    this.peers.add(peer);
    this._wire(peer);
    return peer;
  }

  removePeer(peer) {
    if (!this.peers.has(peer)) return;
    this.peers.delete(peer);
    this.lastSeen.delete(peer);
    peer.close();
    this._status();
  }

  _tick() {
    const now = Date.now();
    const links = [this.local, ...this.peers];
    for (const l of links) {
      if (l.kind === 'local') l.send({ t: 'ping', ts: now });
      else if (l.open) l.send({ t: 'ping', ts: now });
      const seen = this.lastSeen.get(l);
      if (seen && now - seen > DEAD_MS) {
        if (l.kind === 'local' || l.persistent) { this.lastSeen.delete(l); l.markClosed('timeout'); }
        else l._closed('timeout');
      }
    }
  }

  status() {
    const open = [...this.peers].filter((p) => p.open);
    return {
      webrtc: open.length, // wszystkie zdalne łącza (WebRTC + przekaźnik)
      relay: open.filter((p) => p.kind === 'relay').length,
      local: this.local.open ? 1 : 0,
    };
  }
  _status() { this.emit('status', this.status()); }
  isConnected() { const s = this.status(); return s.webrtc + s.local > 0; }

  send(msg) {
    let n = 0;
    if (this.local.open && this.local.send(msg)) n++;
    for (const p of this.peers) if (p.send(msg)) n++;
    return n;
  }
}
