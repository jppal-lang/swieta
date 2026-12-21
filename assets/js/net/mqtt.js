// Minimalny klient MQTT 3.1.1 przez WebSocket (tylko QoS 0): CONNECT, SUBSCRIBE, PUBLISH, PINGREQ.
// Wystarcza do przekazywania zaszyfrowanych wiadomości między telefonem a TV przez publiczny broker.

const te = new TextEncoder();
const td = new TextDecoder();

function encLen(n) {
  const out = [];
  do {
    let b = n % 128;
    n = Math.floor(n / 128);
    if (n > 0) b |= 0x80;
    out.push(b);
  } while (n > 0);
  return out;
}

function str(s) {
  const b = te.encode(s);
  return [b.length >> 8, b.length & 0xff, ...b];
}

function packet(type, body) {
  const out = new Uint8Array(1 + encLen(body.length).length + body.length);
  const len = encLen(body.length);
  out[0] = type;
  out.set(len, 1);
  out.set(body, 1 + len.length);
  return out;
}

export function connectPacket(clientId, keepAlive = 30) {
  const body = [...str('MQTT'), 4, 0x02, keepAlive >> 8, keepAlive & 0xff, ...str(clientId)];
  return packet(0x10, Uint8Array.from(body));
}

export function subscribePacket(id, topic) {
  return packet(0x82, Uint8Array.from([id >> 8, id & 0xff, ...str(topic), 0]));
}

export function publishPacket(topic, payload) {
  const t = str(topic);
  const body = new Uint8Array(t.length + payload.length);
  body.set(t, 0);
  body.set(payload, t.length);
  return packet(0x30, body);
}

/** Dzieli strumień bajtów na pakiety. Zwraca [pakiety, reszta]. */
export function splitPackets(buf) {
  const out = [];
  let i = 0;
  while (i < buf.length) {
    let mul = 1, len = 0, j = i + 1, b;
    do {
      if (j >= buf.length) return [out, buf.slice(i)];
      b = buf[j++];
      len += (b & 0x7f) * mul;
      mul *= 128;
    } while (b & 0x80);
    if (j + len > buf.length) return [out, buf.slice(i)];
    out.push({ type: buf[i] >> 4, flags: buf[i] & 0x0f, body: buf.slice(j, j + len) });
    i = j + len;
  }
  return [out, new Uint8Array(0)];
}

export function parsePublish(p) {
  const tl = (p.body[0] << 8) | p.body[1];
  const topic = td.decode(p.body.slice(2, 2 + tl));
  const qos = (p.flags >> 1) & 3;
  const start = 2 + tl + (qos > 0 ? 2 : 0);
  return { topic, payload: p.body.slice(start) };
}

/**
 * Połączenie z brokerem. Zdarzenia przez callbacki: onConnect, onMessage(topic, bytes), onClose(reason).
 */
export class MqttClient {
  constructor(url, { clientId, keepAlive = 30, timeoutMs = 8000 } = {}) {
    this.url = url;
    this.clientId = clientId || 'fs' + Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => b.toString(16).padStart(2, '0')).join('');
    this.keepAlive = keepAlive;
    this.timeoutMs = timeoutMs;
    this.connected = false;
    this.subs = [];
    this.pid = 1;
    this.rest = new Uint8Array(0);
    this.onConnect = () => {};
    this.onMessage = () => {};
    this.onClose = () => {};
  }

  connect() {
    return new Promise((resolve, reject) => {
      let settled = false;
      const fail = (reason) => {
        if (!settled) { settled = true; reject(new Error(reason)); }
        this._end(reason);
      };
      let ws;
      try { ws = new WebSocket(this.url, ['mqtt']); } catch (e) { fail(e.message); return; }
      this.ws = ws;
      ws.binaryType = 'arraybuffer';
      const timer = setTimeout(() => fail('timeout'), this.timeoutMs);
      ws.onopen = () => ws.send(connectPacket(this.clientId, this.keepAlive));
      ws.onerror = () => {};
      ws.onclose = () => { clearTimeout(timer); fail('closed'); };
      ws.onmessage = (e) => {
        const data = new Uint8Array(e.data);
        const merged = new Uint8Array(this.rest.length + data.length);
        merged.set(this.rest, 0);
        merged.set(data, this.rest.length);
        const [pkts, rest] = splitPackets(merged);
        this.rest = rest;
        for (const p of pkts) {
          if (p.type === 2) { // CONNACK
            clearTimeout(timer);
            if (p.body[1] !== 0) { fail('connack-' + p.body[1]); return; }
            this.connected = true;
            this.ping = setInterval(() => this._send(Uint8Array.from([0xc0, 0])), (this.keepAlive * 1000) * 0.8);
            for (const t of this.subs) this._send(subscribePacket(this.pid++, t));
            settled = true;
            resolve();
            this.onConnect();
          } else if (p.type === 3) {
            const { topic, payload } = parsePublish(p);
            this.onMessage(topic, payload);
          }
        }
      };
    });
  }

  _send(bytes) {
    if (this.ws?.readyState !== 1) return false;
    try { this.ws.send(bytes); return true; } catch { return false; }
  }

  subscribe(topic) {
    if (!this.subs.includes(topic)) this.subs.push(topic);
    if (this.connected) this._send(subscribePacket(this.pid++, topic));
  }

  publish(topic, payload) {
    return this.connected && this._send(publishPacket(topic, payload));
  }

  _end(reason) {
    const was = this.connected || this.ws;
    this.connected = false;
    clearInterval(this.ping);
    if (this.ws) {
      this.ws.onclose = null; this.ws.onmessage = null;
      try { this.ws.close(); } catch { /* */ }
      this.ws = null;
    }
    if (was && !this._closing) this.onClose(reason);
  }

  close() { this._closing = true; this._end('manual'); }
}
