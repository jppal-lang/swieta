// Stałe kwestie Karola: teksty bez zmiennych ({name}, {team}…), które można nagrać raz
// i odtwarzać z pliku, bez AI i bez kosztów. Wspólne dla strony i skryptu nagrywającego.

/** Ujednolicony tekst – ten sam klucz dla tej samej kwestii niezależnie od spacji. */
export const normalizeLine = (t) => String(t || '').replace(/\s+/g, ' ').trim();

function flat(v) {
  if (typeof v === 'string') return [v];
  if (Array.isArray(v)) return v.flatMap(flat);
  if (v && typeof v === 'object') return 't' in v ? flat(v.t) : Object.values(v).flatMap(flat);
  return [];
}

/** Wszystkie stałe kwestie z biblioteki (bez powtórzeń). */
export function stockLines(lib) {
  const out = new Set();
  for (const t of flat(lib.lines || {})) if (!t.includes('{')) out.add(normalizeLine(t));
  return [...out];
}

/** Pytania z bazy tak, jak czyta je lektor (osobne nagranie, wspólne dla każdej kwestii z pytaniem). */
export const questionLines = (bank) => [...new Set((bank.questions || []).map((q) => normalizeLine('Pytanie: ' + q.question)))];

/** Nazwa pliku nagrania: 16 znaków skrótu SHA-256 z tekstu. */
export async function audioKey(text) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(normalizeLine(text)));
  return Array.from(new Uint8Array(d).slice(0, 8), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** Znaczniki emocji dla lektora ElevenLabs, np. [excited], [laughs] – czytane tylko przez lektora AI. */
export const TAG_RE = /\[[a-z][a-z '-]{1,30}\]/gi;
/** Tekst bez znaczników: do wyświetlania i dla głosu urządzenia. */
export const stripTags = (t) => String(t || '').replace(TAG_RE, '').replace(/\s+([,.!?…])/g, '$1').replace(/\s{2,}/g, ' ').trim();
