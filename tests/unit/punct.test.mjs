import test from 'node:test';
import assert from 'node:assert/strict';
import { spokenPunctuation, normalizeText } from '../../assets/js/core/normalize.js';

test('wypowiedziany znak wraca do słowa', () => {
  assert.equal(spokenPunctuation('.'), 'kropka');
  assert.equal(spokenPunctuation(' ? '), 'pytajnik');
  assert.equal(spokenPunctuation(','), 'przecinek');
  assert.equal(normalizeText('!'), 'wykrzyknik');
});
test('kropka na końcu zwykłej odpowiedzi zostaje znakiem', () => {
  assert.equal(normalizeText('Pizza.'), 'pizza');
  assert.equal(normalizeText('ser, szynka'), 'ser szynka');
});
