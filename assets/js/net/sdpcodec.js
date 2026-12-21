// Kompaktowe kodowanie opisu sesji WebRTC (SDP) dla kanału danych.
// Pełne SDP ma ~600 znaków; tu zostawiamy tylko pola, których nie da się
// odtworzyć z szablonu: ICE ufrag/pwd, odcisk certyfikatu DTLS, rolę DTLS
// i kandydatów UDP. Wynik: ~90–140 bajtów -> ~120–190 znaków base64url.

const FORMAT_VERSION = 1;
const HASHES = ['sha-256', 'sha-384', 'sha-512', 'sha-1'];
const SETUPS = ['actpass', 'active', 'passive'];
const TYPES = ['host', 'srflx', 'prflx', 'relay'];
const PRIORITY = { host: 2122260223, srflx: 1686052607, prflx: 1845501695, relay: 41885439 };

const MDNS_RE = /^([0-9a-f]{8})-([0-9a-f]{4})-([0-9a-f]{4})-([0-9a-f]{4})-([0-9a-f]{12})\.local$/i;

export function parseSdp(sdp) {
  const lines = sdp.split(/\r?\n/);
  const out = { candidates: [] };
  for (const l of lines) {
    if (l.startsWith('a=ice-ufrag:')) out.ufrag = l.slice(12).trim();
    else if (l.startsWith('a=ice-pwd:')) out.pwd = l.slice(10).trim();
    else if (l.startsWith('a=fingerprint:')) {
      const [alg, fp] = l.slice(14).trim().split(' ');
      out.hash = alg.toLowerCase();
      out.fingerprint = fp;
    } else if (l.startsWith('a=setup:')) out.setup = l.slice(8).trim();
    else if (l.startsWith('a=candidate:')) {
      const p = l.slice(12).split(' ');
      // foundation component proto priority addr port typ type ...
      if (p[1] !== '1' || p[2].toLowerCase() !== 'udp') continue;
      const type = p[7];
      if (!TYPES.includes(type)) continue;
      out.candidates.push({ addr: p[4], port: Number(p[5]), type });
    }
  }
  if (!out.ufrag || !out.pwd || !out.fingerprint || !out.setup) {
    throw new Error('Niekompletne SDP (brak ICE lub odcisku DTLS).');
  }
  return out;
}

function hexToBytes(hex) {
  return hex.split(':').map((h) => parseInt(h, 16));
}
function bytesToHex(bytes) {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0').toUpperCase()).join(':');
}

function encodeAddr(addr) {
  const m = MDNS_RE.exec(addr);
  if (m) return { kind: 2, bytes: hexToBytes(m.slice(1).join('').match(/../g).join(':')) };
  if (/^\d+\.\d+\.\d+\.\d+$/.test(addr)) return { kind: 0, bytes: addr.split('.').map(Number) };
  if (addr.includes(':')) {
    // IPv6 -> 16 bajtów
    let [head, tail] = addr.split('::');
    const h = head ? head.split(':') : [];
    const t = tail !== undefined ? (tail ? tail.split(':') : []) : null;
    let groups = t === null ? h : [...h, ...Array(8 - h.length - t.length).fill('0'), ...t];
    if (groups.length === 8) {
      const bytes = [];
      for (const g of groups) { const v = parseInt(g || '0', 16); bytes.push(v >> 8, v & 255); }
      return { kind: 1, bytes };
    }
  }
  const enc = new TextEncoder().encode(addr);
  return { kind: 3, bytes: [enc.length, ...enc] };
}

function decodeAddr(kind, r) {
  if (kind === 0) return r.bytes(4).join('.');
  if (kind === 1) {
    const b = r.bytes(16); const g = [];
    for (let i = 0; i < 16; i += 2) g.push(((b[i] << 8) | b[i + 1]).toString(16));
    return g.join(':');
  }
  if (kind === 2) {
    const h = Array.from(r.bytes(16), (x) => x.toString(16).padStart(2, '0')).join('');
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}.local`;
  }
  const len = r.u8();
  return new TextDecoder().decode(r.bytes(len));
}

class Reader {
  constructor(bytes) { this.b = bytes; this.i = 0; }
  u8() { if (this.i >= this.b.length) throw new Error('Kod jest ucięty.'); return this.b[this.i++]; }
  bytes(n) { if (this.i + n > this.b.length) throw new Error('Kod jest ucięty.'); const s = this.b.slice(this.i, this.i + n); this.i += n; return s; }
  str() { return new TextDecoder().decode(this.bytes(this.u8())); }
}

export function toBase64Url(bytes) {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
export function fromBase64Url(str) {
  const clean = str.trim().replace(/\s+/g, '').replace(/-/g, '+').replace(/_/g, '/');
  const pad = clean.length % 4 ? '='.repeat(4 - (clean.length % 4)) : '';
  const bin = atob(clean + pad);
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

/**
 * @param {string} sdp
 * @param {{kind:'offer'|'answer', pairId:number}} meta pairId: 32-bit identyfikator parowania
 */
export function encodeSdp(sdp, { kind, pairId }) {
  const p = parseSdp(sdp);
  const out = [];
  const pushStr = (s) => { const e = new TextEncoder().encode(s); out.push(e.length, ...e); };
  out.push(FORMAT_VERSION, kind === 'offer' ? 0 : 1);
  out.push((pairId >>> 24) & 255, (pairId >>> 16) & 255, (pairId >>> 8) & 255, pairId & 255);
  out.push(Math.max(0, SETUPS.indexOf(p.setup)));
  pushStr(p.ufrag);
  pushStr(p.pwd);
  const hi = HASHES.indexOf(p.hash);
  if (hi < 0) throw new Error('Nieznany algorytm odcisku: ' + p.hash);
  const fp = hexToBytes(p.fingerprint);
  out.push(hi, fp.length, ...fp);
  const cands = p.candidates.slice(0, 8);
  out.push(cands.length);
  for (const c of cands) {
    const a = encodeAddr(c.addr);
    out.push((TYPES.indexOf(c.type) << 4) | a.kind, ...a.bytes, (c.port >> 8) & 255, c.port & 255);
  }
  return toBase64Url(Uint8Array.from(out));
}

export function decodeCode(code) {
  let bytes;
  try { bytes = fromBase64Url(code); } catch { throw new Error('To nie jest poprawny kod połączenia.'); }
  const r = new Reader(bytes);
  const ver = r.u8();
  if (ver !== FORMAT_VERSION) throw new Error('Kod pochodzi z innej wersji aplikacji.');
  const kind = r.u8() === 0 ? 'offer' : 'answer';
  const pairId = ((r.u8() << 24) | (r.u8() << 16) | (r.u8() << 8) | r.u8()) >>> 0;
  const setup = SETUPS[r.u8()] || 'actpass';
  const ufrag = r.str();
  const pwd = r.str();
  const hash = HASHES[r.u8()];
  const fingerprint = bytesToHex(r.bytes(r.u8()));
  const n = r.u8();
  const candidates = [];
  for (let i = 0; i < n; i++) {
    const tb = r.u8();
    const type = TYPES[tb >> 4] || 'host';
    const addr = decodeAddr(tb & 15, r);
    const port = (r.u8() << 8) | r.u8();
    candidates.push({ type, addr, port });
  }
  return { kind, pairId, setup, ufrag, pwd, hash, fingerprint, candidates };
}

export function buildSdp(d) {
  const lines = [
    'v=0',
    `o=- ${Date.now()}${Math.floor(Math.random() * 1000)} 2 IN IP4 127.0.0.1`,
    's=-',
    't=0 0',
    'a=group:BUNDLE 0',
    'a=msid-semantic: WMS',
    'm=application 9 UDP/DTLS/SCTP webrtc-datachannel',
    'c=IN IP4 0.0.0.0',
  ];
  d.candidates.forEach((c, i) => {
    let l = `a=candidate:${i + 1} 1 udp ${PRIORITY[c.type] - i} ${c.addr} ${c.port} typ ${c.type}`;
    if (c.type !== 'host') l += ' raddr 0.0.0.0 rport 0';
    lines.push(l);
  });
  if (d.candidates.length) lines.push('a=end-of-candidates');
  lines.push(
    `a=ice-ufrag:${d.ufrag}`,
    `a=ice-pwd:${d.pwd}`,
    `a=fingerprint:${d.hash} ${d.fingerprint}`,
    `a=setup:${d.setup}`,
    'a=mid:0',
    'a=sctp-port:5000',
    'a=max-message-size:262144',
  );
  return lines.join('\r\n') + '\r\n';
}

export function decodeToDescription(code) {
  const d = decodeCode(code);
  return { meta: d, description: { type: d.kind, sdp: buildSdp(d) } };
}
