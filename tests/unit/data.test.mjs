import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { QuestionBank, emptyOverrides, validateQuestion, cleanQuestion, CATEGORIES } from '../../assets/js/core/questions.js';
import { parseImport, buildExport, migrateState } from '../../assets/js/core/storage.js';
import { createInitialState } from '../../assets/js/core/engine.js';
import { matchAnswer } from '../../assets/js/core/normalize.js';

const data = JSON.parse(fs.readFileSync(new URL('../../data/questions.json', import.meta.url), 'utf8'));

test('baza pytań: min. 200 pytań, po 5 odpowiedzi, stabilne ID, wszystkie kategorie', () => {
  assert.ok(data.questions.length >= 200);
  const ids = new Set();
  for (const q of data.questions) {
    assert.ok(!ids.has(q.id)); ids.add(q.id);
    assert.ok(CATEGORIES[q.category], q.id);
    assert.equal(q.answers.length, 5, q.id);
    assert.deepEqual(validateQuestion(q), [], q.id);
  }
  for (const c of Object.keys(CATEGORIES)) assert.ok(data.questions.some((q) => q.category === c), c);
  assert.ok(data.questions.reduce((n, q) => n + q.answers.length, 0) >= 1000);
});

test('każda odpowiedź i każdy synonim dopasowuje się do własnej odpowiedzi', () => {
  const bad = [];
  for (const q of data.questions) {
    q.answers.forEach((a, i) => {
      for (const phrase of [a.text, ...a.synonyms]) {
        const m = matchAnswer(phrase, q.answers);
        if (!m.length || m[0].index !== i) bad.push(`${q.id}: „${phrase}” -> ${m[0] ? q.answers[m[0].index].text : 'brak'}`);
      }
    });
  }
  assert.deepEqual(bad, []);
});

test('bank pytań: edycja, własne pytania, ukrywanie, zestawy, losowanie bez powtórzeń', () => {
  const bank = new QuestionBank(data, emptyOverrides());
  const q = bank.get('sw-001');
  bank.upsert({ ...q, question: 'Zmienione pytanie?' });
  assert.equal(bank.get('sw-001').question, 'Zmienione pytanie?');
  bank.restore('sw-001');
  assert.equal(bank.get('sw-001').question, q.question);
  const c = bank.upsert({ category: 'rodzina', question: 'Nasze pytanie?', answers: [{ text: 'a', points: 5 }, { text: 'b', points: 30 }, { text: 'c', points: 2 }] });
  assert.ok(c.custom && c.id);
  assert.equal(c.answers[0].text, 'b', 'odpowiedzi posortowane wg punktów');
  const set = bank.saveSet('Test', [c.id, 'sw-002']);
  const first = bank.pickNext({ questionSource: 'set:' + set.id }, []);
  assert.equal(first.id, c.id);
  assert.equal(bank.pickNext({ questionSource: 'set:' + set.id }, [c.id]).id, 'sw-002');
  bank.hide('sw-003');
  assert.equal(bank.get('sw-003'), null);
  const used = [];
  for (let i = 0; i < 30; i++) { const n = bank.pickNext({ categories: ['swieta'] }, used); assert.ok(!used.includes(n.id) || used.length >= 25); used.push(n.id); }
  assert.throws(() => bank.upsert({ category: 'xx', question: 'a', answers: [] }));
});

test('eksport/import konfiguracji JSON z wersją formatu', () => {
  const s = createInitialState();
  s.players.push({ id: 'p', name: 'Ania', age: 10, job: '', hobbies: '', trivia: '', taboo: '', team: 'A' });
  const json = JSON.stringify(buildExport(s, emptyOverrides()));
  const back = parseImport(json);
  assert.equal(back.players[0].name, 'Ania');
  assert.throws(() => parseImport('{"format":"inny"}'));
  assert.throws(() => parseImport('nie json'));
  assert.throws(() => parseImport(JSON.stringify({ format: 'familiada-swieta-config', version: 99, players: [] })));
});

test('migracja stanu: nieznana wersja nie psuje gry', () => {
  assert.equal(migrateState({ v: 999 }), null);
  const s = createInitialState();
  assert.equal(migrateState(JSON.parse(JSON.stringify(s))).v, s.v);
});

test('cleanQuestion przycina i porządkuje dane', () => {
  const q = cleanQuestion({ category: 'sport', question: '  Pytanie?  ', answers: [{ text: ' x ', points: '3', synonyms: 'a, b,,' }] });
  assert.equal(q.question, 'Pytanie?');
  assert.deepEqual(q.answers[0].synonyms, ['a', 'b']);
});
