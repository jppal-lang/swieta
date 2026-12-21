import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeText, stem, matchAnswer, phraseScore } from '../../assets/js/core/normalize.js';

const answers = [
  { text: 'bombki', synonyms: ['bombka', 'bańki'] },
  { text: 'lampki', synonyms: ['światełka', 'lampki choinkowe'] },
  { text: 'łańcuch', synonyms: ['łańcuchy'] },
  { text: 'gwiazda', synonyms: ['gwiazdę', 'gwiazdka', 'czubek'] },
  { text: 'pierniczki', synonyms: ['cukierki'] },
];

test('normalizacja: wielkość liter, polskie znaki, interpunkcja, spacje', () => {
  assert.equal(normalizeText('  ŁAŃCUCH!!  '), 'lancuch');
  assert.equal(normalizeText('Żółć,   gęślą  jaźń.'), 'zolc gesla jazn');
  assert.equal(normalizeText('Wśród nocnej ciszy'), 'wsrod nocnej ciszy');
});

test('stemming: typowe odmiany sprowadzane do wspólnego tematu', () => {
  assert.equal(stem('choinkę'), stem('choinka'));
  assert.equal(stem('prezentów'), stem('prezenty'));
  assert.equal(stem('kotem'), stem('kot'));
});

test('dokładne trafienie i synonim', () => {
  assert.equal(matchAnswer('Bombki', answers)[0].index, 0);
  assert.equal(matchAnswer('światełka', answers)[0].index, 1);
  assert.equal(matchAnswer('gwiazdę', answers)[0].index, 3);
  assert.equal(matchAnswer('swiatelka', answers)[0].index, 1, 'bez polskich znaków');
});

test('odmiana i literówka', () => {
  assert.equal(matchAnswer('łańcuchem', answers)[0]?.index, 2);
  assert.equal(matchAnswer('piernicki', answers)[0]?.index, 4);
  assert.equal(matchAnswer('bombkami', answers)[0]?.index, 0);
});

test('odpowiedź z wypełniaczami', () => {
  const m = matchAnswer('no chyba bombki', answers);
  assert.equal(m[0].index, 0);
  assert.ok(m[0].score >= 0.85);
});

test('nie zalicza na podstawie jednego przypadkowego wspólnego słowa', () => {
  const ans = [{ text: 'dzielimy się opłatkiem', synonyms: [] }, { text: 'kot', synonyms: [] }];
  assert.equal(matchAnswer('mój sąsiad ma kota który lubi spać na kanapie wieczorem', ans).length, 0);
  assert.equal(phraseScore('dzień dobry wszystkim zebranym przy stole', 'dzień'), 0);
});

test('wielowyrazowa odpowiedź wymaga wszystkich słów', () => {
  const ans = [{ text: 'kapusta z grochem', synonyms: [] }, { text: 'barszcz z uszkami', synonyms: [] }];
  assert.equal(matchAnswer('kapusta', ans).length, 0);
  assert.equal(matchAnswer('kapustę z grochem', ans)[0].index, 0);
  assert.equal(matchAnswer('uszka', ans).length, 0);
});

test('brak dopasowania dla innej odpowiedzi', () => {
  assert.deepEqual(matchAnswer('samochód', answers), []);
  assert.deepEqual(matchAnswer('', answers), []);
});

test('etykieta pewności', () => {
  assert.equal(matchAnswer('bombki', answers)[0].label, 'pewne');
});
