// Nazwy drużyn wybrane przez Jana. Przy nich Karol i ekrany mówią „ekipa” zamiast „drużyna”
// („w ekipie Nos Pluta”); nazwy wpisane ręcznie zostają przy „drużynie”.
export const TEAM_NAMES = ['Ogon Mela', 'Nos Pluta'];
const OLD_NAMES = ['Bombki', 'Pierniki'];
const BEFORE_NAME = new RegExp(`(d|D)rużyn(a|y|ie|ę|ą|o) (?=${TEAM_NAMES.join('|')})`, 'g');

/** „w drużynie Nos Pluta” → „w ekipie Nos Pluta” (odmiana i wielka litera zostają). */
export function fixTeamPhrase(text) {
  return String(text ?? '').replace(BEFORE_NAME, (_, d, end) => `${d === 'D' ? 'E' : 'e'}kip${end} `);
}

/** Zapisana gra ze starymi nazwami domyślnymi dostaje nowe; nazwy wpisane ręcznie zostają. */
export function renameOldDefaults(teams) {
  if (teams?.length === 2 && OLD_NAMES.every((n, i) => teams[i].name === n)) TEAM_NAMES.forEach((n, i) => { teams[i].name = n; });
  return teams;
}
