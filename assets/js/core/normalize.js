// Normalizacja i dopasowanie odpowiedzi.
// To proste porównywanie tekstu (bez AI): normalizacja, usuwanie typowych
// końcówek fleksyjnych, synonimy i tolerancja literówek. Wynik to tylko
// SUGESTIA dla prowadzącego, który zawsze zatwierdza odpowiedź sam.

const PL_MAP = { ł: 'l', Ł: 'l' };

const STOPWORDS = new Set([
  'i', 'w', 'we', 'na', 'z', 'ze', 'do', 'sie', 'o', 'a', 'ze', 'to', 'ten', 'ta', 'te', 'tego',
  'jest', 'sa', 'od', 'po', 'przy', 'dla', 'oraz', 'lub', 'albo', 'czy', 'jak', 'co', 'mi', 'mnie',
  'moj', 'moja', 'moje', 'nasz', 'nasza', 'nasze', 'jakis', 'jakas', 'jakies', 'no', 'yyy', 'eee',
  'hmm', 'moze', 'chyba', 'raczej', 'pewnie', 'bardzo', 'sobie', 'jego', 'jej', 'ich', 'u', 'za',
  'bo', 'ze', 'tak', 'nie', 'by', 'byc', 'mam', 'ma', 'mamy', 'robi', 'robic', 'robimy', 'tam', 'tu',
  'oczywiscie', 'wiadomo', 'kazdy', 'kazda', 'cos', 'ktos', 'pan', 'pani', 'prosze', 'odpowiedz',
]);

// Końcówki od najdłuższych. Usuwamy jedną, jeśli zostaje >= 3 znaki tematu.
const SUFFIXES = [
  'owania', 'owanie', 'owaniu', 'iami', 'ami', 'ach', 'ego', 'emu', 'owie', 'ych', 'ymi', 'imi',
  'iem', 'iej', 'owi', 'ow', 'om', 'em', 'ej', 'ia', 'ie', 'iu', 'ii', 'a', 'e', 'i', 'y', 'u', 'o',
];

// Rozpoznawanie mowy zamienia wypowiedziane nazwy znaków na same znaki („kropka” → „.”).
// Znak stojący osobno (albo cała odpowiedź z samych znaków) wraca do słowa; „Pizza.” zostaje pizzą.
const PUNCT_WORDS = { '.': 'kropka', ',': 'przecinek', '?': 'pytajnik', '!': 'wykrzyknik', ':': 'dwukropek', ';': 'średnik', '-': 'myślnik', '–': 'myślnik', '—': 'myślnik', '"': 'cudzysłów', '„': 'cudzysłów', '”': 'cudzysłów', '(': 'nawias', ')': 'nawias', '…': 'wielokropek', '...': 'wielokropek', '/': 'ukośnik', '@': 'małpa', '#': 'hasztag', '&': 'ampersand', '*': 'gwiazdka', '%': 'procent' };
export function spokenPunctuation(input) {
  const t = String(input ?? '').trim();
  if (!t) return t;
  return t.split(/\s+/).map((w) => PUNCT_WORDS[w] || (/^[^\p{L}\p{N}]+$/u.test(w) && PUNCT_WORDS[w[0]]) || w).join(' ');
}

export function normalizeText(input) {
  return spokenPunctuation(input)
    .replace(/[łŁ]/g, (c) => PL_MAP[c])
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function stem(word) {
  const w = normalizeText(word);
  if (w.length <= 3 || /^\d+$/.test(w)) return w;
  for (const s of SUFFIXES) {
    if (w.endsWith(s) && w.length - s.length >= 3) return w.slice(0, -s.length);
  }
  return w;
}

export function contentStems(text) {
  return normalizeText(text)
    .split(' ')
    .filter((t) => t && !STOPWORDS.has(t))
    .map(stem);
}

export function levenshtein(a, b) {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[b.length];
}

/** Odległość z przestawieniem sąsiednich liter (Damerau, wersja OSA). */
export function typoDistance(a, b) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 0; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const c = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + c);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
    }
  }
  return d[a.length][b.length];
}
/** Literówka w całym haśle: 0 = nie, 0.8 = tak. Krótkie (4–5 liter): tylko brak/nadmiar/przestawienie litery, nie zamiana (kawa ≠ kara). */
export function typoMatch(a, b) {
  const min = Math.min(a.length, b.length);
  if (min < 4 || a === b) return 0;
  const dist = typoDistance(a, b);
  if (min >= 9) return dist <= 2 ? 0.8 : 0;
  if (dist !== 1) return 0;
  if (min >= 6) return 0.8;
  const sameLen = a.length === b.length;
  if (!sameLen) return 0.8; // brak lub nadmiar litery
  const diff = [...a].map((c, i) => (c !== b[i] ? i : -1)).filter((i) => i >= 0);
  return diff.length === 2 && diff[1] === diff[0] + 1 ? 0.8 : 0; // przestawienie sąsiednich
}

/** Czy dwa tematy słów są „tym samym” słowem (z tolerancją literówki)? 0 = nie, 1 = dokładnie, 0.8 = literówka */
export function tokenSimilarity(a, b) {
  if (a === b) return 1;
  const min = Math.min(a.length, b.length);
  if (min >= 5 && (a.startsWith(b) || b.startsWith(a)) && Math.abs(a.length - b.length) <= 2) return 0.9;
  if (min < 4) return 0;
  const tol = min >= 8 ? 2 : 1;
  return levenshtein(a, b) <= tol ? 0.8 : 0;
}

/** Ocena dopasowania wypowiedzi do jednej frazy (odpowiedź lub synonim). 0..1 */
export function phraseScore(input, phrase) {
  const ni = normalizeText(input);
  const np = normalizeText(phrase);
  if (!ni || !np) return 0;
  if (ni === np) return 1;
  const it = contentStems(input);
  const pt = contentStems(phrase);
  if (!it.length || !pt.length) return 0;
  if (it.join(' ') === pt.join(' ')) return 0.97;
  // Jan 26.12: literówki („iglo” = „igloo”, „krap” = „karp”): całe hasło bez spacji z tolerancją.
  const typo = typoMatch(ni.replace(/ /g, ''), np.replace(/ /g, ''));
  if (typo) return typo;

  let sum = 0;
  let matched = 0;
  const usedInput = new Set();
  for (const p of pt) {
    let best = 0;
    let bestIdx = -1;
    it.forEach((t, idx) => {
      if (usedInput.has(idx)) return;
      const s = tokenSimilarity(t, p);
      if (s > best) { best = s; bestIdx = idx; }
    });
    if (best > 0) { matched++; sum += best; usedInput.add(bestIdx); }
  }
  if (matched === pt.length) {
    // Wszystkie słowa frazy są w wypowiedzi. Jeśli wypowiedź jest dużo dłuższa,
    // wspólne słowo może być przypadkowe -> obniżamy pewność.
    const quality = sum / pt.length; // 0.8..1
    const coverage = pt.length / it.length;
    if (coverage >= 0.5) return 0.9 * quality;
    if (coverage >= 0.34) return 0.6 * quality;
    return 0; // jedno wspólne słowo w długiej wypowiedzi -> nie zaliczamy
  }
  // Częściowe dopasowanie długiej frazy (min. 3 słowa, 2/3 trafione)
  if (pt.length >= 3 && matched / pt.length >= 0.67 && matched / it.length >= 0.5) return 0.5;
  return 0;
}

export function confidenceLabel(score) {
  if (score >= 0.85) return 'pewne';
  if (score >= 0.65) return 'prawdopodobne';
  return 'możliwe';
}

/**
 * @param {string} input wypowiedź uczestnika
 * @param {{text:string, synonyms?:string[]}[]} answers
 * @returns {{index:number, score:number, label:string, via:string}[]} posortowane malejąco, tylko score >= 0.5
 */
export function matchAnswer(input, answers) {
  const res = [];
  answers.forEach((a, index) => {
    let best = 0;
    let via = a.text;
    for (const phrase of [a.text, ...(a.synonyms || [])]) {
      const s = phraseScore(input, phrase);
      if (s > best) { best = s; via = phrase; }
    }
    if (best >= 0.5) res.push({ index, score: Math.round(best * 100) / 100, label: confidenceLabel(best), via });
  });
  return res.sort((x, y) => y.score - x.score);
}
