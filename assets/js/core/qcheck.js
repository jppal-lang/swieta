// Sprawdzanie sensowności pytań: wspólne dla bazy (scripts/build-questions.mjs)
// i pytań układanych przez AI (panel prowadzącego). Bez AI, czysty kod.
import { pointsTo100 } from './engine.js';
import { normalizeText, contentStems, tokenSimilarity, matchAnswer, phraseScore } from './normalize.js';

const covers = (bigStems, smallStems) => smallStems.length > 0
  && smallStems.every((s) => bigStems.some((b) => tokenSimilarity(b, s) >= 0.9));

// „ty”, „twój”, „cię”, „swojej”, „mówisz”… – druga osoba albo coś, co wie tylko jeden gracz.
const PERSONAL = /\b(ty|tobie|cie|ciebie|twoj\w*|swoj\w*|wasz\w*)\b|\b\w{3,}(esz|isz|ysz|asz)\b/;

/** Czy odpowiedź (albo jej sens) jest już w treści pytania – np. „Co zabieramy na narty?” → „narty”. */
export function answerInQuestion(question, text) {
  return covers(contentStems(question), contentStems(text));
}

/**
 * Lista problemów z pytaniem. errors = pytanie jest zepsute, warnings = do przemyślenia.
 * @param {{question:string, answers:{text:string, points:number, synonyms?:string[]}[]}} q
 */
export function auditQuestion(q) {
  const errors = [];
  const warnings = [];
  const question = String(q.question || '').trim();
  const answers = q.answers || [];
  if (question.length < 8) errors.push('pytanie za krótkie');
  if (!/[?…]$/.test(question) && !/^Wymień .+\.$/.test(question)) errors.push('pytanie bez znaku zapytania'); // „…” dla pytań-dokończeń („Więcej niż jedno zwierzę to…”)
  if (/\?.*\?/.test(question)) errors.push('dwa pytania w jednym');
  const sum = answers.reduce((s, a) => s + (Number(a.points) || 0), 0);
  if (sum > 100) errors.push(`suma punktów ${sum} > 100`);
  if (sum < 60) warnings.push(`suma punktów tylko ${sum}`);
  answers.forEach((a, k) => {
    if (!(a.points >= 1)) errors.push(`„${a.text}”: punkty < 1`);
    if (k && a.points > answers[k - 1].points) errors.push(`„${a.text}”: punkty nie są malejące`);
    if (answerInQuestion(question, a.text)) errors.push(`„${a.text}” jest w treści pytania`);
  });
  if (answers[0] && answers[1] && answers[0].points < answers[1].points) errors.push('najwyżej punktowana odpowiedź nie jest pierwsza');
  // Każda odpowiedź i każdy synonim muszą trafiać we własną odpowiedź, nie w cudzą.
  answers.forEach((a, k) => {
    for (const phrase of [a.text, ...(a.synonyms || [])]) {
      const hits = matchAnswer(phrase, answers);
      const best = hits[0];
      if (!best) { errors.push(`„${phrase}” nie trafia w żadną odpowiedź`); continue; }
      const other = hits.find((h) => h.index !== k && h.score >= best.score && h.score >= 0.85);
      if (best.index !== k || other) errors.push(`„${phrase}” myli „${a.text}” z „${answers[other ? other.index : best.index].text}”`);
    }
  });
  const seen = new Set();
  answers.forEach((a) => { const n = normalizeText(a.text); if (seen.has(n)) errors.push(`powtórzona odpowiedź „${a.text}”`); seen.add(n); });
  return { errors, warnings };
}

/**
 * Naprawia pytanie z AI albo je odrzuca. Usuwa powtórzenia, odpowiedzi zawarte w pytaniu,
 * synonimy mylące odpowiedzi, porządkuje punkty (malejąco, suma dokładnie 100).
 * @returns {{question:object|null, fixes:string[], reason?:string}}
 */
export function repairQuestion(raw, { minAnswers = 5 } = {}) {
  const fixes = [];
  let question = String(raw?.question || '').replace(/\s+/g, ' ').trim().slice(0, 160);
  if (question && !question.endsWith('?')) { question = question.replace(/[.!…]+$/, '') + '?'; fixes.push('dodany znak zapytania'); }
  if (question.length < 8 || /\?.*\?/.test(question)) return { question: null, fixes, reason: 'niejasne pytanie' };
  // W ankiecie pytamy, co mówią ludzie – nie o prywatne sprawy jednej osoby, które zna tylko ona.
  if (PERSONAL.test(normalizeText(question))) return { question: null, fixes, reason: 'pytanie do jednej osoby, nie ankieta' };

  let answers = [];
  for (const a of Array.isArray(raw.answers) ? raw.answers : []) {
    const text = String(a?.text || '').replace(/\s+/g, ' ').trim().slice(0, 40);
    if (!text) continue;
    if (/[?!]/.test(text)) { fixes.push(`usunięta „${text}” (to pytanie, nie odpowiedź)`); continue; }
    if (answerInQuestion(question, text)) { fixes.push(`usunięta „${text}” (jest w pytaniu)`); continue; }
    if (answers.some((b) => phraseScore(text, b.text) >= 0.85 && phraseScore(b.text, text) >= 0.85)) { fixes.push(`usunięta powtórzona „${text}”`); continue; }
    const points = Math.max(1, Math.round(Number(a.points) || 1));
    const synonyms = (Array.isArray(a.synonyms) ? a.synonyms : [])
      .map((s) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, 40)).filter(Boolean).slice(0, 6);
    answers.push({ text, points, synonyms });
  }
  // Synonim, który bardziej pasuje do innej odpowiedzi (albo powtarza inną), wylatuje.
  answers.forEach((a, k) => {
    a.synonyms = [...new Set(a.synonyms)].filter((s) => {
      const hits = matchAnswer(s, answers);
      const ok = hits[0] && hits[0].index === k && !hits.some((h) => h.index !== k && h.score >= hits[0].score);
      if (!ok) fixes.push(`usunięty synonim „${s}” przy „${a.text}”`);
      return ok;
    });
  });
  answers.sort((a, b) => b.points - a.points);
  answers = answers.slice(0, 6);
  if (answers.length < minAnswers) return { question: null, fixes, reason: `tylko ${answers.length} sensownych odpowiedzi` };
  const sum = answers.reduce((s, a) => s + a.points, 0);
  if (sum !== 100) { // ankieta 100 osób: punkty razem dają dokładnie 100
    const pts = pointsTo100(answers.map((a) => a.points));
    answers.forEach((a, i) => { a.points = pts[i]; });
    fixes.push(`punkty przeliczone z ${sum} na 100`);
  }
  // Remis na górze: zwycięzca pojedynku musi być jednoznaczny.
  if (answers[1] && answers[0].points === answers[1].points) {
    answers[1].points = Math.max(1, answers[1].points - 1);
    for (let i = 2; i < answers.length; i++) answers[i].points = Math.min(answers[i].points, answers[i - 1].points);
    fixes.push('rozstrzygnięty remis na pierwszym miejscu');
  }
  const out = { ...raw, question, answers };
  const { errors } = auditQuestion(out);
  if (errors.length) return { question: null, fixes, reason: errors[0] };
  return { question: out, fixes };
}
