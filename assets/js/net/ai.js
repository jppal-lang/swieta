// Klient pośrednika AI (Cloudflare Worker). Na stronie nie ma żadnych kluczy – tylko adres pośrednika.
// Wysyłamy skrót kodu dostępu (ten sam, który odblokowuje ekrany). Gdy AI nie odpowie na czas,
// Karol mówi kwestią z szablonów.
import { PIN_HASH } from '../ui/gate.js';

const JOKE_PAUSE = 'Tylko gdy kwestia jest żartem albo zagadką z puentą, tuż przed puentą wstaw krótką pauzę: znacznik [short pause] (np. „…a wiecie dlaczego? [short pause] Puenta!”). W zwykłych zdaniach nie wstawiaj pauz ani wielokropków.';

// Adres pośrednika po wdrożeniu Workera (publiczny, to nie jest sekret).
export const DEFAULT_AI_URL = 'https://familiada-ai.jp-palczewski.workers.dev';

export class AiClient {
  constructor(getSettings) {
    this.getSettings = getSettings;
    this.recent = [];
    this.failures = 0;
    this.pausedUntil = 0;
    this.last = null; // { ok, provider, error, at }
  }

  get url() {
    const s = this.getSettings()?.ai || {};
    let def = DEFAULT_AI_URL;
    // Testy na localhost mogą wyłączyć domyślny pośrednik (tak jak brokery MQTT).
    try { if (/^(localhost|127\.0\.0\.1)$/.test(location.hostname) && localStorage.getItem('familiada.test.ai') === 'off') def = ''; } catch { /* brak dostępu */ }
    return String(s.url || def || '').replace(/\/+$/, '');
  }

  get enabled() {
    const s = this.getSettings()?.ai || {};
    return s.enabled !== false && !!this.url && typeof fetch === 'function';
  }

  /** Po kilku błędach z rzędu robimy przerwę, żeby gra nie czekała na niedziałające AI. */
  get available() { return this.enabled && Date.now() >= this.pausedUntil; }

  remember(text) {
    this.recent.push(text);
    if (this.recent.length > 8) this.recent.shift();
  }

  async call(task, data, timeout) {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), timeout);
    try {
      const res = await fetch(this.url + '/ai', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-familiada-code': PIN_HASH },
        body: JSON.stringify({ task, data }),
        signal: ctl.signal,
      });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(d.error || 'HTTP ' + res.status);
      this.failures = 0;
      this.last = { ok: true, provider: d.provider, model: d.model, at: Date.now() };
      return d;
    } catch (e) {
      this.failures += 1;
      if (this.failures >= 3) { this.pausedUntil = Date.now() + 60000; this.failures = 0; }
      this.last = { ok: false, error: e.name === 'AbortError' ? 'brak odpowiedzi na czas' : e.message, at: Date.now() };
      throw e;
    } finally {
      clearTimeout(t);
    }
  }

  /** Zdjęcie po finale (Gemini w Workerze): kind = gp | mvp | team0..2 | final, people = [{ team, photo }], extra = { win, streak } dla final. Zwraca { id, src } albo null. */
  async image(kind, people, timeout = 100000, extra = {}) {
    if (!this.enabled) return null;
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), timeout);
    try {
      const res = await fetch(this.url + '/image', { method: 'POST', headers: { 'content-type': 'application/json', 'x-familiada-code': PIN_HASH }, body: JSON.stringify({ kind, people, ...extra }), signal: ctl.signal });
      const d = await res.json().catch(() => ({}));
      if (!res.ok || (!d.data && !d.id)) throw new Error(d.error || 'HTTP ' + res.status);
      if (d.data) return { id: d.id, src: `data:${d.mime || 'image/png'};base64,${d.data}` };
      const src = await this.storedImage(d.id); // ElevenLabs: plik leży w Workerze, pobieramy go osobno
      return src ? { id: d.id, src } : null;
    } catch (e) {
      this.last = { ok: false, error: 'zdjęcie: ' + (e.name === 'AbortError' ? 'brak odpowiedzi na czas' : e.message), at: Date.now() };
      return null;
    } finally { clearTimeout(t); }
  }

  /** Zapisane zdjęcie po id (telefon zdobywcy pobiera swoje zdjęcie). */
  async storedImage(id) {
    if (!this.enabled || !/^[0-9a-f]{24}$/.test(String(id))) return null;
    try {
      const res = await fetch(this.url + '/img', { method: 'POST', headers: { 'content-type': 'application/json', 'x-familiada-code': PIN_HASH }, body: JSON.stringify({ id }) });
      if (!res.ok) return null;
      if (!/json/.test(res.headers.get('content-type') || '')) return URL.createObjectURL(await res.blob());
      const d = await res.json().catch(() => ({}));
      return d.data ? `data:${d.mime || 'image/png'};base64,${d.data}` : null;
    } catch { return null; }
  }

  /** Kwestia Karola albo null (wtedy szablon). */
  async line(data, timeout = 6000) {
    if (!this.available) return null;
    try {
      const tone = data.player?.tone;
      // Zasada Jana dla każdego żartu Karola: krótka pauza tuż przed puentą (lektor ją wtedy wytrzymuje).
      const instruction = [data.instruction || '', tone || '', JOKE_PAUSE].filter(Boolean).join(' ');
      const d = await this.call('line', { ...data, instruction, recent: this.recent.slice(-6) }, timeout);
      const text = String(d.text || '').trim();
      if (!text) return null;
      this.remember(text);
      return { id: 'ai-' + Date.now().toString(36), text, ai: true, at: Date.now() };
    } catch {
      return null;
    }
  }

  async questions(data) {
    if (!this.enabled) throw new Error('Tryb AI jest wyłączony albo brak adresu pośrednika.');
    const d = await this.call('questions', data, 60000);
    return d.questions || [];
  }

  /** Zamienia nagranie (Blob) na tekst przez Gemini. */
  async transcribe(blob, hint = '') {
    if (!this.url) throw new Error('Brak pośrednika AI.');
    const buf = new Uint8Array(await blob.arrayBuffer());
    let bin = '';
    for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000));
    const d = await this.call('transcribe', { mime: blob.type || 'audio/webm', audio: btoa(bin), hint }, 20000);
    return String(d.text || '').trim();
  }

  async health() {
    const res = await fetch(this.url + '/health', { headers: { 'x-familiada-code': PIN_HASH } });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    return res.json();
  }
}
