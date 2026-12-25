// Lektor AI: głos Karola z pośrednika (/tts → ElevenLabs, zapasowo Gemini TTS).
// Na stronie nie ma kluczy – tylko adres pośrednika i skrót kodu dostępu.
// Gdy lektor nie odpowie na czas, mówi syntezator urządzenia (fallback podaje wywołujący).
import { PIN_HASH } from '../ui/gate.js';
import { DEFAULT_AI_URL } from './ai.js';
import { audioKey, normalizeLine } from '../core/stock.js';

// Nagrania stałych kwestii (bez AI, bez kosztów): assets/audio/karol/<klucz>.mp3 + index.json.
const STOCK_BASE = new URL('../../audio/karol/', import.meta.url).href;

const MAX_CACHE = 80;

/** Pytanie zawsze osobno (osobne nagranie, wspólne dla każdej kwestii, która je czyta). */
export function splitQuestion(text) {
  const t = normalizeLine(text);
  if (!t) return [];
  const qi = t.indexOf('Pytanie: ');
  if (qi < 0) return [t];
  return [t.slice(0, qi).trim(), t.slice(qi).trim()].filter(Boolean);
}

/** Dzieli tekst na zdania sklejone do min. ok. 60 znaków (szybszy start mowy). */
export function sentenceChunks(text) {
  const out = [];
  let cur = '';
  for (const s of normalizeLine(text).match(/[^.!?…]+[.!?…]+["”»]?|[^.!?…]+$/g) || []) {
    cur = cur ? cur + ' ' + s.trim() : s.trim();
    if (cur.length >= 60) { out.push(cur); cur = ''; }
  }
  if (cur) {
    if (out.length && cur.length < 25) out[out.length - 1] += ' ' + cur;
    else out.push(cur);
  }
  return out;
}

/** Kawałki do odczytania (bez nagrań): część przed pytaniem po zdaniach, pytanie w całości. */
export function ttsChunks(text) {
  return splitQuestion(text).flatMap((p) => (p.startsWith('Pytanie: ') ? [p] : sentenceChunks(p)));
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
    const q = (this.getConf() || {}).quality || 'flash';
    const key = q + '|' + text;
    if (this.cache.has(key)) return this.cache.get(key);
    const p = (async () => {
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), 12000);
      try {
        const res = await fetch(this.url + '/tts', {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-familiada-code': PIN_HASH },
          body: JSON.stringify({ text, quality: (this.getConf() || {}).quality || 'flash' }),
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
        if (this.failures >= 3) { this.pausedUntil = Date.now() + 5 * 60000; this.failures = 0; } // np. skończone kredyty ElevenLabs: 5 min głosem urządzenia, potem próba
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

  /** Zbiór kluczy nagranych kwestii (wczytywany raz). */
  stock() {
    if (!this._stock) {
      this._stock = (typeof fetch === 'function' ? fetch(STOCK_BASE + 'index.json').then((r) => (r.ok ? r.json() : { files: [] })) : Promise.resolve({ files: [] }))
        .then((d) => new Set(d.files || []))
        .catch(() => new Set());
    }
    return this._stock;
  }

  /** Plan odczytu: nagrane kwestie z pliku, reszta z lektora AI (gdy dostępny). */
  async plan(text) {
    const stock = await this.stock();
    const out = [];
    for (const part of splitQuestion(text)) {
      const key = stock.size ? await audioKey(part) : '';
      if (key && stock.has(key)) { out.push({ text: part, job: Promise.resolve(STOCK_BASE + key + '.mp3'), stock: true }); continue; }
      const pieces = part.startsWith('Pytanie: ') ? [part] : sentenceChunks(part);
      for (const c of pieces) out.push({ text: c, job: this.available ? this.fetchAudio(c) : Promise.reject(new Error('lektor AI niedostępny')) });
    }
    out.forEach((c) => c.job.catch(() => {}));
    return out;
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
    const conf = this.getConf() || {};
    if (conf.on === false || typeof Audio !== 'function') return false;
    this.stop();
    const token = this.token;
    const chunks = await this.plan(text);
    if (token !== this.token) return true;
    // Bez nagrań i bez lektora AI mówi w całości głos urządzenia.
    if (!chunks.length || (!this.available && !chunks.some((c) => c.stock))) return false;
    let first;
    try {
      first = await Promise.race([chunks[0].job, new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), firstTimeout))]);
      if (!chunks[0].stock) this.slow = 0;
    } catch {
      // Lektor za wolny (np. Jan 25.12: skończyły się kredyty ElevenLabs i odpowiada wolny zapas):
      // po dwóch takich kwestiach z rzędu na 10 min mówi od razu głos urządzenia, bez ciszy. Nagrane kwestie grają dalej.
      if (!chunks[0].stock) { this.slow = (this.slow || 0) + 1; if (this.slow >= 2) { this.slow = 0; this.pausedUntil = Date.now() + 10 * 60000; } }
      if (!chunks[0].stock && !chunks.some((c) => c.stock)) return false;
      first = null;
    }
    if (token !== this.token) return true;
    onStart?.();
    for (let i = 0; i < chunks.length; i++) {
      if (token !== this.token) return true;
      let src = i === 0 ? first : null;
      if (!src) { try { src = await chunks[i].job; } catch { src = null; } }
      if (token !== this.token) return true;
      if (!src) { if (fallback) await fallback(chunks[i].text); continue; }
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
      // Tempo ustawiamy też jako domyślne i jeszcze raz przy starcie: część przeglądarek (np. Safari, telewizory)
      // przy wczytywaniu nagrania wraca do tempa domyślnego i szybsze czytanie w finale ginęło.
      const pr = Math.max(0.7, Math.min(1.6, rate));
      a.preservesPitch = true;
      a.defaultPlaybackRate = pr;
      a.playbackRate = pr;
      a.addEventListener('loadedmetadata', () => { a.playbackRate = pr; }, { once: true });
      a.addEventListener('playing', () => { if (a.playbackRate !== pr) a.playbackRate = pr; }, { once: true });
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
