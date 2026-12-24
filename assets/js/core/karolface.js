// Miny fotorealistycznego Karola: która mina pasuje do której kwestii. Czysta logika (bez DOM).

/** Wszystkie miny zestawu; plik: assets/images/karol/<mina>.webp */
export const FACES = ['neutralna', 'powitanie', 'radosc', 'triumf', 'smiech', 'napiecie', 'ciekawosc', 'szept', 'zart', 'smutek', 'zaskoczenie', 'stop', 'cieplo', 'mrugniecie'];

/** Miny, których zdjęcia są już w repozytorium. Dopóki nie ma „neutralna”, na scenie stoi Karol 3D. */
export const READY = [];

/** Gdy zdjęcia danej miny brakuje, używamy najbliższej. */
const NEAR = { triumf: 'radosc', smiech: 'radosc', radosc: 'cieplo', powitanie: 'cieplo', szept: 'ciekawosc', zart: 'smiech', zaskoczenie: 'napiecie', stop: 'zaskoczenie', napiecie: 'ciekawosc' };

/** Znacznik emocji lektora → mina (działa też dla kwestii wymyślonych przez AI). */
const BY_TAG = {
  excited: 'radosc', delighted: 'radosc', happily: 'radosc', cheerfully: 'radosc', impressed: 'radosc',
  shouting: 'triumf', laughs: 'smiech', chuckles: 'smiech', amused: 'smiech',
  dramatically: 'napiecie', curious: 'ciekawosc', whispers: 'szept',
  playfully: 'zart', mischievously: 'zart', sarcastically: 'zart', dryly: 'zart', deadpan: 'zart',
  sighs: 'smutek', disappointed: 'smutek', gasps: 'zaskoczenie', surprised: 'zaskoczenie',
  warmly: 'cieplo', calmly: 'neutralna',
};

/** Kwestie, przy których mina wynika z sytuacji, a nie ze znacznika. Pierwsze trafienie wygrywa. */
const BY_ID = [
  [/^opening\./, 'powitanie'],
  [/^(f2dup-|finale_duplicate\.|stop-)/, 'stop'],
  [/^(steal_success|board_cleared|winner|finale_win)\./, 'triumf'],
  [/^(check-|f2rev-|finlate-|reveal_rest\.)/, 'ciekawosc'],
  [/^(q-|fq-|late-)/, 'napiecie'],
  [/^miss_absurd\./, 'smiech'],
];

export function faceFor(line) {
  if (!line?.text) return 'neutralna';
  for (const [re, face] of BY_ID) if (re.test(line.id || '')) return face;
  for (const m of line.text.matchAll(/\[([a-z][a-z '-]{1,30})\]/gi)) {
    const f = BY_TAG[m[1].toLowerCase()];
    if (f) return f;
  }
  if (/^(Było|Stop)!/.test(line.text)) return 'stop';
  if (/^(Sprawdźmy|Zobaczmy|Ciekawe|Patrzymy)/.test(line.text)) return 'ciekawosc';
  if (/^Jest\b/.test(line.text)) return 'radosc';
  return 'neutralna';
}

/** Najbliższa mina, której zdjęcie istnieje. */
export function available(face, ready = READY) {
  const seen = new Set();
  let f = face;
  while (f && !ready.includes(f) && !seen.has(f)) { seen.add(f); f = NEAR[f]; }
  return ready.includes(f) ? f : 'neutralna';
}
