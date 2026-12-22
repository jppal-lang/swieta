import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { TEAM_NAMES, fixTeamPhrase, teamSign, renameOldDefaults } from '../../assets/js/core/teamnames.js';
import { createInitialState } from '../../assets/js/core/engine.js';
import { migrateState } from '../../assets/js/core/storage.js';

const [M, P] = TEAM_NAMES;

test('nazwy od Jana są domyślne; stare domyślne się zmieniają, własne zostają', () => {
  assert.deepEqual(createInitialState().teams.map((t) => t.name), ['Ogon Mela', 'Nos Pluta']);
  const old = createInitialState();
  old.teams[0].name = 'Bombki'; old.teams[1].name = 'Pierniki'; old.teams[0].score = 40;
  const s = migrateState(JSON.parse(JSON.stringify(old)));
  assert.deepEqual(s.teams.map((t) => t.name), TEAM_NAMES);
  assert.equal(s.teams[0].score, 40);
  assert.deepEqual(renameOldDefaults([{ name: 'Bombki' }, { name: 'Renifery' }]).map((t) => t.name), ['Bombki', 'Renifery']);
});

test('przed nazwami od Jana „drużyna” zamienia się na odmienioną „ekipę”', () => {
  assert.equal(fixTeamPhrase(`Gra w drużynie ${P}. Brawa!`), 'Gra w ekipie Nos Pluta. Brawa!');
  assert.equal(fixTeamPhrase(`Drużyna ${M} gra!`), 'Ekipa Ogon Mela gra!');
  assert.equal(fixTeamPhrase(`Punkty wędrują do drużyny ${M}!`), 'Punkty wędrują do ekipy Ogon Mela!');
  assert.equal(fixTeamPhrase(`Drużyny ${P} i ${M} są gotowe.`), 'Ekipy Nos Pluta i Ogon Mela są gotowe.');
  assert.equal(fixTeamPhrase('Drużyna Renifery gra!'), 'Drużyna Renifery gra!');
});

test('każda domyślna drużyna ma swój znak, a własna nazwa nie', () => {
  for (const [n, f] of [[M, 'melo'], [P, 'pluto']]) {
    assert.ok(teamSign(n).includes(`images/druzyny/${f}.webp`));
    assert.ok(fs.existsSync(new URL(`../../assets/images/druzyny/${f}.webp`, import.meta.url)));
  }
  assert.equal(teamSign('Renifery'), ''); assert.equal(teamSign('constructor'), '');
});
