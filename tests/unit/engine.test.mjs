import { test } from 'node:test';
import assert from 'node:assert/strict';
import { reduce, createInitialState, tvView, humorLevel, sanitizePlayer, newId } from '../../assets/js/core/engine.js';

const Q = { id: 'q1', category: 'swieta', question: 'Co wieszamy na choince?', answers: [
  { text: 'bombki', points: 36 }, { text: 'lampki', points: 24 }, { text: 'łańcuch', points: 16 }, { text: 'gwiazda', points: 14 }, { text: 'pierniczki', points: 10 }, // razem 100 (ankieta 100 osób)
] };

function run(state, ...actions) {
  let s = state;
  const all = [];
  for (const a of actions) { const r = reduce(s, a); s = r.state; all.push(...r.events); }
  return { s, events: all };
}

function fresh(settings = {}) {
  let s = createInitialState();
  s = reduce(s, { type: 'SET_SETTINGS', patch: settings }).state;
  return s;
}

test('trafienie odsłania pole i dodaje punkty do puli, wygrana trafia do drużyny', () => {
  const { s } = run(fresh({ faceoff: false }), { type: 'START_ROUND', question: Q, team: 'A' }, { type: 'REVEAL', index: 0 }, { type: 'REVEAL', index: 2 });
  assert.equal(s.round.bank, 52);
  assert.equal(s.round.answers[0].revealed, true);
  assert.equal(s.round.answers[0].by, 'A');
  assert.equal(s.teams[0].score, 0, 'punkty dopisywane po zakończeniu rundy');
  const end = run(s, { type: 'AWARD', team: 'A' }).s;
  assert.equal(end.teams[0].score, 52);
  assert.equal(end.round.phase, 'done');
});

test('odsłonięcie całej tablicy kończy rundę automatycznie', () => {
  const { s, events } = run(fresh({ faceoff: false }), { type: 'START_ROUND', question: Q, team: 'B' }, ...[0, 1, 2, 3, 4].map((i) => ({ type: 'REVEAL', index: i })));
  assert.equal(s.teams[1].score, 100);
  assert.equal(s.round.phase, 'done');
  assert.ok(events.some((e) => e.type === 'roundEnd' && e.reason === 'cleared'));
});

test('trzy błędy -> przejęcie; udane przejęcie zabiera pulę', () => {
  const { s, events } = run(fresh({ faceoff: false }), { type: 'START_ROUND', question: Q, team: 'A' },
    { type: 'REVEAL', index: 1 }, { type: 'STRIKE' }, { type: 'STRIKE' }, { type: 'STRIKE' });
  assert.equal(s.round.phase, 'steal');
  assert.ok(events.some((e) => e.type === 'stealChance' && e.team === 'B'));
  const after = run(s, { type: 'REVEAL', index: 0 }).s;
  assert.equal(after.teams[1].score, 24 + 36);
  assert.equal(after.teams[0].score, 0);
  assert.equal(after.round.answers[0].by, 'B');
});

test('nieudane przejęcie oddaje pulę drużynie grającej', () => {
  const { s } = run(fresh({ faceoff: false }), { type: 'START_ROUND', question: Q, team: 'A' },
    { type: 'REVEAL', index: 1 }, { type: 'STRIKE' }, { type: 'STRIKE' }, { type: 'STRIKE' }, { type: 'STRIKE' });
  assert.equal(s.teams[0].score, 24);
  assert.equal(s.teams[1].score, 0);
  assert.equal(s.round.phase, 'done');
});

test('błąd po zakończeniu rundy jest ignorowany', () => {
  const { s } = run(fresh({ faceoff: false }), { type: 'START_ROUND', question: Q, team: 'A' }, { type: 'AWARD', team: 'A' });
  const r = reduce(s, { type: 'STRIKE' });
  assert.equal(r.ignored, 'noop');
  assert.equal(r.state, s);
});

test('ochrona przed podwójnym kliknięciem: to samo id akcji i ponowne odsłonięcie', () => {
  const s0 = run(fresh({ faceoff: false }), { type: 'START_ROUND', question: Q, team: 'A' }).s;
  const r1 = reduce(s0, { type: 'REVEAL', index: 0, id: 'tap-1' });
  const r2 = reduce(r1.state, { type: 'REVEAL', index: 0, id: 'tap-1' });
  assert.equal(r2.ignored, 'duplicate');
  const r3 = reduce(r1.state, { type: 'REVEAL', index: 0, id: 'tap-2' });
  assert.equal(r3.ignored, 'noop');
  assert.equal(r1.state.round.bank, 36);
  const s1 = reduce(r1.state, { type: 'STRIKE', id: 'x1' }).state;
  const s2 = reduce(s1, { type: 'STRIKE', id: 'x1' });
  assert.equal(s2.ignored, 'duplicate');
  assert.equal(s1.round.strikes, 1);
});

test('mnożniki rund i finał', () => {
  let s = fresh({ faceoff: false, rounds: 3, multipliers: [1, 2, 3] });
  s = run(s, { type: 'START_ROUND', question: Q, team: 'A' }, { type: 'REVEAL', index: 0 }, { type: 'AWARD', team: 'A' }).s;
  assert.equal(s.teams[0].score, 36);
  s = run(s, { type: 'START_ROUND', question: { ...Q, id: 'q2' }, team: 'B' }, { type: 'REVEAL', index: 0 }, { type: 'AWARD', team: 'B' }).s;
  assert.equal(s.teams[1].score, 72);
  assert.equal(humorLevel(s), 2);
  const { s: s3, events } = run(s, { type: 'START_ROUND', question: { ...Q, id: 'q3' }, team: 'A' });
  assert.ok(events.find((e) => e.type === 'roundStart').final);
  assert.equal(s3.round.multiplier, 3);
  assert.equal(humorLevel(s3), 4);
  const fin = run(s3, { type: 'REVEAL', index: 4 }, { type: 'END_GAME' }).s;
  assert.equal(fin.teams[0].score, 36 + 30);
  assert.equal(fin.game.status, 'finished');
  assert.equal(fin.game.winner, 'B');
});

test('pojedynek: punkty do puli, potem wybór drużyny; błędy w pojedynku nie liczą się jako X', () => {
  const { s } = run(fresh({ faceoff: true }), { type: 'START_ROUND', question: Q },
    { type: 'STRIKE' }, { type: 'REVEAL', index: 1 }, { type: 'SET_CONTROL', team: 'B' });
  assert.equal(s.round.phase, 'play');
  assert.equal(s.round.controlling, 'B');
  assert.equal(s.round.strikes, 0);
  assert.equal(s.round.bank, 24);
});

test('ręczna korekta wyniku i zmiana drużyny', () => {
  let s = run(fresh({ faceoff: false }), { type: 'START_ROUND', question: Q, team: 'A' }, { type: 'SWITCH_TEAM' }).s;
  assert.equal(s.round.controlling, 'B');
  s = run(s, { type: 'ADJUST_SCORE', team: 'A', delta: 15 }, { type: 'ADJUST_SCORE', team: 'A', delta: -20 }).s;
  assert.equal(s.teams[0].score, 0, 'wynik nie spada poniżej zera');
});

test('pauza i wznowienie', () => {
  const s = run(fresh(), { type: 'PAUSE' }).s;
  assert.equal(s.game.paused, true);
  assert.equal(run(s, { type: 'RESUME' }).s.game.paused, false);
});

test('statystyki graczy i rotacja odpowiadających', () => {
  let s = fresh({ faceoff: false });
  s = run(s, { type: 'UPSERT_PLAYER', player: { id: 'a1', name: 'Ania', team: 'A' } }, { type: 'UPSERT_PLAYER', player: { id: 'a2', name: 'Olek', team: 'A' } }).s;
  s = run(s, { type: 'START_ROUND', question: Q, team: 'A' }, { type: 'REVEAL', index: 0 }, { type: 'STRIKE' }).s;
  assert.equal(s.stats.a1.hits, 1);
  assert.equal(s.stats.a2.misses, 1);
});

test('zmiana pytania tylko przed pierwszą odpowiedzią', () => {
  let s = run(fresh({ faceoff: false }), { type: 'START_ROUND', question: Q, team: 'A' }).s;
  s = reduce(s, { type: 'REPLACE_QUESTION', question: { ...Q, id: 'q9', question: 'Inne?' } }).state;
  assert.equal(s.round.qid, 'q9');
  s = reduce(s, { type: 'REVEAL', index: 0 }).state;
  assert.equal(reduce(s, { type: 'REPLACE_QUESTION', question: { ...Q, id: 'q10' } }).ignored, 'noop');
});

test('widok TV nie zawiera treści zakrytych odpowiedzi ani danych z profili', () => {
  let s = fresh({ faceoff: false });
  s = reduce(s, { type: 'UPSERT_PLAYER', player: { id: 'p', name: 'Ania', job: 'tajny agent', taboo: 'wzrost', team: 'A' } }).state;
  s = run(s, { type: 'START_ROUND', question: Q, team: 'A' }, { type: 'REVEAL', index: 1 }).s;
  const v = tvView(s);
  const json = JSON.stringify(v);
  assert.ok(!json.includes('bombki'));
  assert.ok(json.includes('lampki'));
  assert.ok(!json.includes('tajny agent'));
  assert.ok(!json.includes('wzrost'));
  assert.equal(v.round.answers[0].revealed, false);
});

test('walidacja profilu', () => {
  assert.throws(() => reduce(createInitialState(), { type: 'UPSERT_PLAYER', player: { name: '  ' } }));
  const p = sanitizePlayer({ name: ' Zosia ', age: 'abc', team: 'C' });
  assert.equal(p.name, 'Zosia');
  assert.equal(p.age, null);
  assert.equal(p.team, null);
});

test('rev rośnie przy każdej zmianie, a nie przy akcji bez skutku', () => {
  const s0 = fresh({ faceoff: false });
  const s1 = reduce(s0, { type: 'START_ROUND', question: Q, team: 'A' }).state;
  assert.equal(s1.rev, s0.rev + 1);
  assert.equal(reduce(s1, { type: 'REVEAL', index: 99 }).state.rev, s1.rev);
});

test('ten sam gracz może wyjść drugi raz (po powrocie do gry)', () => {
  let s = createInitialState();
  const add = () => { s = reduce(s, { id: newId('a'), type: 'UPSERT_PLAYER', player: sanitizePlayer({ id: 'pabcdef1', name: 'Halina' }) }).state; };
  const rm = () => reduce(s, { id: newId('a'), type: 'REMOVE_PLAYER', pid: 'pabcdef1' });
  add();
  s = rm().state;
  assert.equal(s.players.length, 0);
  add();
  const r = rm();
  assert.ok(!r.ignored, 'drugie wyjście nie jest duplikatem');
  assert.equal(r.state.players.length, 0);
});

test('pojedynki w parach: kapitan z kapitanem, nr 2 z nr 2…, mniejsza drużyna zaczyna od nowa (Jan 26.12)', async () => {
  const { currentPlayer } = await import('../../assets/js/core/engine.js');
  let s = fresh({ faceoff: true });
  for (const [id, team] of [['a1', 'A'], ['b1', 'B'], ['a2', 'A'], ['b2', 'B'], ['a3', 'A'], ['b3', 'B'], ['a4', 'A']]) s = reduce(s, { type: 'UPSERT_PLAYER', player: { id, name: id, team } }).state;
  const pairs = [];
  for (let r = 0; r < 5; r++) {
    s = reduce(s, { type: 'START_ROUND', question: { ...Q, id: 'q' + r } }).state;
    pairs.push(currentPlayer(s, 'A').id + '-' + currentPlayer(s, 'B').id);
    // w trakcie rundy kolejka drużyny idzie dalej – nie może to rozjechać par w kolejnych rundach
    s = reduce(s, { type: 'NEXT_PLAYER', team: 'A' }).state;
    s = reduce(s, { type: 'NEXT_PLAYER', team: 'A' }).state;
  }
  assert.deepEqual(pairs, ['a1-b1', 'a2-b2', 'a3-b3', 'a4-b1', 'a1-b2']);
});
