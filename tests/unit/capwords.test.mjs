import test from 'node:test';
import assert from 'node:assert/strict';
import { capWords } from '../../assets/js/core/aiprompts.js';

test('capWords: jedno pytanie, bez nadmiaru', () => {
  assert.equal(capWords('[happily] Grażyno, co pani piecze na Wigilię? A może sernik? I jeszcze coś…', 18, { question: true }), '[happily] Grażyno, co pani piecze na Wigilię?');
});
test('capWords: za długie pytanie -> null (zapasowa kwestia)', () => {
  assert.equal(capWords('Zenonie, ' + 'bardzo '.repeat(20) + 'długo?', 18, { question: true }), null);
});
test('capWords: reakcja przycięta do pełnych zdań', () => {
  assert.equal(capWords('Pięknie! To brzmi jak plan na całe święta i jeszcze dłużej, naprawdę wspaniale się słucha.', 6), 'Pięknie!');
});
