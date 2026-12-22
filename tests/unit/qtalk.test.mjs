import test from 'node:test';
import assert from 'node:assert/strict';
import { dramaQuestion, moreQuestion } from '../../assets/js/core/qtalk.js';

test('pytanie z zawieszeniem głosu i dopytanie drużyny', () => {
  assert.equal(dramaQuestion('Co robimy w szkole?'), 'Co robimy… [short pause] w szkole!');
  assert.equal(dramaQuestion('Co zabieramy na narty?'), 'Co zabieramy… [short pause] na narty!');
  assert.equal(dramaQuestion('Wymień coś czerwonego.'), null);
  assert.equal(dramaQuestion('Więcej niż jedno zwierzę to…'), null);
  assert.equal(moreQuestion('Co robimy w szkole?'), 'Co jeszcze robimy w szkole?');
  assert.equal(moreQuestion('Gdzie chowamy prezenty?'), 'Gdzie jeszcze chowamy prezenty?');
  assert.equal(moreQuestion('Wymień coś czerwonego.'), null);
});

test('na pytaniach z bazy nie psuje sensu', async () => {
  const fs = await import('node:fs');
  const bank = JSON.parse(fs.readFileSync(new URL('../../data/questions.json', import.meta.url)));
  const list = Array.isArray(bank) ? bank : bank.questions;
  let drama = 0;
  for (const { question } of list) {
    const d = dramaQuestion(question);
    if (d) { drama++; assert.equal(d.replace('… [short pause] ', ' ').replace(/!$/, '?'), question); }
    const m = moreQuestion(question);
    if (m) assert.equal(m.replace(' jeszcze', ''), question);
  }
  assert.ok(drama > 10, 'część pytań brzmi dramatycznie: ' + drama);
});
