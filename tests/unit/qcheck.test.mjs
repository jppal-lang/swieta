import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { auditQuestion, repairQuestion, answerInQuestion } from '../../assets/js/core/qcheck.js';

test('odpowiedź zawarta w pytaniu', () => {
  assert.equal(answerInQuestion('Co zabieramy na narty?', 'narty'), true);
  assert.equal(answerInQuestion('Jaka słodycz jest najpopularniejsza?', 'lody'), false);
});

test('cała baza przechodzi audyt', () => {
  const { questions } = JSON.parse(fs.readFileSync(new URL('../../data/questions.json', import.meta.url)));
  const bad = questions.map((q) => [q.id, auditQuestion(q).errors]).filter(([, e]) => e.length);
  assert.deepEqual(bad, []);
});

test('naprawa pytania z AI: powtórki, odpowiedź w pytaniu, mylący synonim, punkty', () => {
  const r = repairQuestion({
    question: 'Co zabieramy na narty',
    answers: [
      { text: 'narty', points: 40, synonyms: [] },
      { text: 'kask', points: 30, synonyms: ['gogle'] },
      { text: 'gogle', points: 30, synonyms: [] },
      { text: 'Kask', points: 20, synonyms: [] },
      { text: 'rękawice', points: 15, synonyms: ['rękawiczki'] },
      { text: 'kurtka', points: 12, synonyms: [] },
      { text: 'karnet', points: 8, synonyms: ['skipass'] },
      { text: 'termos', points: 5, synonyms: [] },
    ],
  });
  assert.ok(r.question, r.reason);
  const q = r.question;
  assert.equal(q.question, 'Co zabieramy na narty?');
  assert.ok(!q.answers.some((a) => a.text === 'narty'));
  assert.equal(q.answers.filter((a) => a.text.toLowerCase() === 'kask').length, 1);
  assert.ok(!q.answers.find((a) => a.text === 'kask').synonyms.includes('gogle'));
  assert.ok(q.answers[0].points > q.answers[1].points, 'bez remisu na górze');
  assert.ok(q.answers.reduce((s, a) => s + a.points, 0) <= 100);
  assert.deepEqual(auditQuestion(q).errors, []);
});

test('za mało sensownych odpowiedzi = odrzucone', () => {
  const r = repairQuestion({ question: 'Ile nóg ma pająk?', answers: [{ text: 'osiem', points: 90 }, { text: '8', points: 5 }] });
  assert.equal(r.question, null);
});

test('próbka z AI (21.12): odrzuca pytania do jednej osoby i podwójne', () => {
  const ans = (xs) => xs.map(([text, points, synonyms = []]) => ({ text, points, synonyms }));
  const halina = repairQuestion({ question: 'Co najczęściej słyszysz od pacjentów przed świętami?', answers: ans([['Wypiszę się', 28], ['Czy będzie opłatek?', 22], ['Boli mnie', 16], ['Kiedy wizyta?', 12], ['Dziękuję', 8], ['Co podają?', 6]]) });
  assert.equal(halina.question, null);
  const dwa = repairQuestion({ question: 'Jakie święta bez przysmaku? Co jesz najchętniej?', answers: ans([['Pierogi', 25], ['Barszcz', 20], ['Ryba', 15], ['Ciasto', 12], ['Sałatka', 8]]) });
  assert.equal(dwa.question, null);
  const ok = repairQuestion({ question: 'Czego życzymy bliskim na święta?', answers: ans([['Zdrowia', 35, ['dobrego zdrowia']], ['Szczęścia', 20, ['pomyślności']], ['Spokoju', 15, ['odpoczynku']], ['Pieniędzy', 10, ['gotówki']], ['Miłości', 7], ['Cierpliwości', 5]]) });
  assert.ok(ok.question, ok.reason);
});
