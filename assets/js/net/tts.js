// Lektor AI: głos Karola z pośrednika (/tts → ElevenLabs, zapasowo Gemini TTS).
// Na stronie nie ma kluczy – tylko adres pośrednika i skrót kodu dostępu.
// Gdy lektor nie odpowie na czas, mówi syntezator urządzenia (fallback podaje wywołujący).
import { PIN_HASH } from '../ui/gate.js';
import { DEFAULT_AI_URL } from './ai.js';

const MAX_CACHE = 80;

/** Dzieli kwestię na kawałki: pytanie zawsze osobno, reszta po zdaniach (min. ok. 60 znaków). */
export function ttsChunks(text) {
  const t = String(text || '').replace(/\s+/g, ' ').trim();
  if (!t) return [];
  const qi = t.indexOf('Pytanie: ');
  const head = qi > 0 ? t.slice(0, qi).trim() : (qi === 0 ? '' : t);
  const tail = qi >= 0 ? t.slice(qi).trim() : '';
  const out = [];
  let cur = '';
  for (const s of head.match(/[^.!?…]+[.!?…]+["”»]?|[^.!?…]+$/g) || []) {
    cur = cur ? cur + ' ' + s.trim() : s.trim();
    if (cur.length >= 60) { out.push(cur); cur = ''; }
  }
  if (cur) {
    if (out.length && cur.length < 25) out[out.length - 1] += ' ' + cur;
    else out.push(cur);
  }
  if (tail) out.push(tail);
  return out;
}

export class AiVoice {
  /** @param {() => {on?: boolean, url?: string}} getConf */
  constructor(getConf) {
    this.getConf = getConf;
    this.cache = new Map(); // tekst → Promise<objectURL>
    this.failures = 0;
    this.pausedUntil = 0;
    this.token = 0;
    this.audio = null;
    this.last = null; // { ok, provider, error }
  }

  get url() {
    const c = this.getConf() || {};
    let def = DEFAULT_AI_URL;
    try { if (/^(localhost|127\.0\.0\.1)$/.test(location.hostname) && localStorage.getItem('familiada.test.ai') === 'off') def = ''; } catch { /* brak */ }
    return String(c.url || def || '').replace(/\/+$/, '');
  }

  get available() {
    const c = this.getConf() || {};
    return c.on !== false && !!this.url && typeof fetch === 'function' && typeof Audio === 'function' && Date.now() >= this.pausedUntil;
  }

  fetchAudio(text) {
    const q = (this.getConf() || {}).quality || 'best';
    const key = q + '|' + text;
    if (this.cache.has(key)) return this.cache.get(key);
    const p = (async () => {
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), 12000);
      try {
        const res = await fetch(this.url + '/tts', {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-familiada-code': PIN_HASH },
          body: JSON.stringify({ text, quality: (this.getConf() || {}).quality || 'best' }),
          signal: ctl.signal,
        });
        if (!res.ok) {
          const d = await res.json().catch(() => ({}));
          throw new Error(d.error || 'HTTP ' + res.status);
        }
        const blob = await res.blob();
        if (!blob.size) throw new Error('pusty dźwięk');
        this.failures = 0;
        this.last = { ok: true, provider: res.headers.get('x-tts-provider') || '', at: Date.now() };
        return URL.createObjectURL(blob);
      } catch (e) {
        this.cache.delete(key);
        this.failures += 1;
        if (this.failures >= 3) { this.pausedUntil = Date.now() + 60000; this.failures = 0; }
        this.last = { ok: false, error: e.name === 'AbortError' ? 'brak odpowiedzi na czas' : e.message, at: Date.now() };
        throw e;
      } finally {
        clearTimeout(timer);
      }
    })();
    this.cache.set(key, p);
    if (this.cache.size > MAX_CACHE) {
      const [k, old] = this.cache.entries().next().value;
      this.cache.delete(k);
      old.then((u) => URL.revokeObjectURL(u)).catch(() => {});
    }
    return p;
  }

  prefetch(text) { if (this.available) ttsChunks(text).forEach((c) => this.fetchAudio(c).catch(() => {})); }

  stop() {
    this.token++;
    if (this.audio) { try { this.audio.pause(); } catch { /* */ } this.audio = null; }
    this._done?.();
  }

  /**
   * Czyta kwestię głosem AI. Zwraca false, gdy pierwszy kawałek nie przyszedł na czas –
   * wtedy wywołujący mówi głosem urządzenia. Kawałek, który zawiedzie później, czyta `fallback`.
   */
  async speak(text, { rate = 1, volume = 1, firstTimeout = 5000, onStart, onEnd, fallback } = {}) {
    if (!this.available) return false;
    const chunks = ttsChunks(text);
    if (!chunks.length) return false;
    this.stop();
    const token = this.token;
    const jobs = chunks.map((c) => this.fetchAudio(c));
    jobs.forEach((j) => j.catch(() => {}));
    let first;
    try {
      first = await Promise.race([jobs[0], new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), firstTimeout))]);
    } catch {
      return false;
    }
    if (token !== this.token) return true;
    let started = false;
    for (let i = 0; i < chunks.length; i++) {
      if (token !== this.token) return true;
      let src = i === 0 ? first : null;
      if (!src) { try { src = await jobs[i]; } catch { src = null; } }
      if (token !== this.token) return true;
      if (!started) { started = true; onStart?.(); }
      if (!src) { if (fallback) await fallback(chunks[i]); continue; }
      await this.play(src, rate, volume, token);
    }
    if (token === this.token) onEnd?.();
    return true;
  }

  play(src, rate, volume, token) {
    return new Promise((resolve) => {
      const a = new Audio(src);
      this.audio = a;
      a.volume = Math.max(0, Math.min(1, volume));
      a.playbackRate = Math.max(0.7, Math.min(1.4, rate));
      let guard = null;
      const done = () => { clearTimeout(guard); a.onended = a.onerror = null; this._done = null; resolve(); };
      this._done = done;
      a.onended = a.onerror = done;
      a.onloadedmetadata = () => { if (isFinite(a.duration)) guard = setTimeout(done, (a.duration / a.playbackRate) * 1000 + 3000); };
      a.play().catch(done);
      if (token !== this.token) done();
    });
  }
}
