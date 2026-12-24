import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { FACES, READY, faceFor, available } from '../../assets/js/core/karolface.js';
import { compileLibrary } from '../../assets/js/core/host.js';

const lib = compileLibrary(JSON.parse(fs.readFileSync(new URL('../../data/host-lines.json', import.meta.url), 'utf8')));

test('każda stała kwestia Karola ma minę z zestawu', () => {
  for (const l of [...Object.values(lib.lines).flat(), ...lib.jobs.flatMap((g) => g.lines), ...lib.hobbies.flatMap((g) => g.lines)]) {
    const f = faceFor(l);
    assert.ok(FACES.includes(f), `${l.id}: ${f}`);
    assert.ok(/\[[a-z]/.test(l.text) === false || f !== 'neutralna' || /\[calmly\]/.test(l.text), `${l.id}: znacznik bez miny: ${l.text}`);
  }
});

test('miny w kluczowych momentach', () => {
  assert.equal(faceFor({ id: 'opening.0.1', text: '[excited] Dobry wieczór!' }), 'powitanie');
  assert.equal(faceFor({ id: 'check-1', text: 'Sprawdźmy! Karp?' }), 'ciekawosc');
  assert.equal(faceFor({ id: 'pts-1', text: 'Jest karp! Brawo!' }), 'radosc');
  assert.equal(faceFor({ id: 'miss.1.0', text: '[disappointed] Nie ma.' }), 'smutek');
  assert.equal(faceFor({ id: 'f2dup-1', text: '[shouting] Było!' }), 'stop');
  assert.equal(faceFor({ id: 'finale_win.0.0', text: '[excited] DWIEŚCIE!' }), 'triumf');
});

test('brakująca mina zastępowana najbliższą', () => {
  assert.equal(available('triumf', ['neutralna', 'radosc']), 'radosc');
  assert.equal(available('stop', ['neutralna']), 'neutralna');
});

test('zdjęcia gotowych min są w repozytorium', () => {
  for (const f of READY) assert.ok(fs.existsSync(new URL(`../../assets/images/karol/${f}.webp`, import.meta.url)), f);
});
