// Kompiluje data/source/questions.txt -> data/questions.json i sprawdza poprawność bazy.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { auditQuestion } from '../assets/js/core/qcheck.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const PREFIX = { swieta: 'sw', rodzina: 'ro', jedzenie: 'je', szkola: 'sz', zwierzeta: 'zw', podroze: 'po', kultura: 'ku', sport: 'sp' };

export function parseQuestions(text) {
  const out = [];
  const errors = [];
  let cat = null;
  const counters = {};
  text.split('\n').forEach((raw, i) => {
    const line = raw.trim();
    if (!line) return;
    if (line.startsWith('# ')) {
      const c = line.slice(2).trim();
      if (PREFIX[c]) { cat = c; counters[c] = 0; }
      return;
    }
    if (line.startsWith('#x ')) { if (cat) counters[cat] += 1; return; } // wycofane pytanie: numer zostaje zajęty, id pozostałych się nie zmieniają
    if (line.startsWith('#')) return;
    if (!cat) { errors.push(`linia ${i + 1}: brak kategorii`); return; }
    const [q, rest] = line.split('|').map((s) => s?.trim());
    if (!q || !rest) { errors.push(`linia ${i + 1}: zły format`); return; }
    const answers = rest.split(';').map((part) => {
      const m = /^(.+?)=(\d+)\s*(?:\((.*)\))?$/.exec(part.trim());
      if (!m) { errors.push(`linia ${i + 1}: zła odpowiedź „${part.trim()}”`); return null; }
      return { text: m[1].trim(), points: Number(m[2]), synonyms: m[3] ? m[3].split(',').map((s) => s.trim()).filter(Boolean) : [] };
    }).filter(Boolean);
    counters[cat] += 1;
    const id = `${PREFIX[cat]}-${String(counters[cat]).padStart(3, '0')}`;
    if (answers.length !== 6) errors.push(`${id}: ma ${answers.length} odpowiedzi zamiast 6`);
    const sum = answers.reduce((s, a) => s + a.points, 0);
    if (sum > 100) errors.push(`${id}: suma punktów ${sum} > 100`);
    answers.forEach((a, k) => { if (k && a.points > answers[k - 1].points) errors.push(`${id}: punkty nie są malejące`); });
    const audit = auditQuestion({ question: q, answers });
    audit.errors.forEach((e) => errors.push(`${id}: ${e}`));
    out.push({ id, category: cat, question: q, answers });
  });
  return { questions: out, errors };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const src = fs.readFileSync(path.join(root, 'data/source/questions.txt'), 'utf8');
  const { questions, errors } = parseQuestions(src);
  const ids = new Set(questions.map((q) => q.id));
  if (ids.size !== questions.length) errors.push('powtórzone ID');
  const texts = new Set();
  questions.forEach((q) => { if (texts.has(q.question)) errors.push('powtórzone pytanie: ' + q.question); texts.add(q.question); });
  if (questions.length < 200) errors.push(`za mało pytań: ${questions.length}`);
  if (errors.length) { console.error(errors.join('\n')); process.exit(1); }
  const data = { version: 1, note: 'Punkty są redakcyjną symulacją ankiety, nie wynikiem prawdziwego sondażu.', questions };
  fs.writeFileSync(path.join(root, 'data/questions.json'), JSON.stringify(data, null, 1) + '\n');
  const per = questions.reduce((m, q) => ({ ...m, [q.category]: (m[q.category] || 0) + 1 }), {});
  console.log(`questions.json: ${questions.length} pytań, ${questions.length * 5} odpowiedzi`, per);
}
