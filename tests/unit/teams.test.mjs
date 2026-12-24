import test from 'node:test';
import assert from 'node:assert/strict';
import { drawTeams, ageGroupOf } from '../../assets/js/core/teams.js';
import { reduce, createInitialState, sanitizePlayer } from '../../assets/js/core/engine.js';
import { Host } from '../../assets/js/core/host.js';
import fs from 'node:fs';

function rngFrom(seed) {
  let x = seed >>> 0 || 1;
  return () => { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; return x / 2 ** 32; };
}
const fam = [
  { id: 'a', age: 7 }, { id: 'b', age: 9 }, { id: 'c', age: 15 }, { id: 'd', age: 38 },
  { id: 'e', age: 41 }, { id: 'f', age: 66 }, { id: 'g', age: 72 }, { id: 'h', age: null }, { id: 'i', age: 107 },
];
const count = (order, t) => order.filter((o) => o.team === t).length;

test('grupy wieku obejmują 7–107 lat', () => {
  assert.equal(ageGroupOf(7), 'kid');
  assert.equal(ageGroupOf(15), 'teen');
  assert.equal(ageGroupOf(40), 'adult');
  assert.equal(ageGroupOf(107), 'senior');
  assert.equal(ageGroupOf(null), 'unknown');
});

test('losowanie: wszyscy przydzieleni, drużyny różnią się najwyżej o 1', () => {
  for (let s = 1; s < 200; s++) {
    for (const mode of ['random', 'balanced']) {
      const { order } = drawTeams(fam, { mode }, rngFrom(s));
      assert.equal(order.length, fam.length);
      assert.equal(new Set(order.map((o) => o.id)).size, fam.length);
      assert.ok(Math.abs(count(order, 'A') - count(order, 'B')) <= 1);
    }
  }
});

test('tryb wyrównany: w każdej grupie wieku różnica najwyżej 1', () => {
  for (let s = 1; s < 200; s++) {
    const { order } = drawTeams(fam, { mode: 'balanced' }, rngFrom(s));
    const team = new Map(order.map((o) => [o.id, o.team]));
    for (const g of ['kid', 'teen', 'adult', 'senior', 'unknown']) {
      const ids = fam.filter((p) => ageGroupOf(p.age) === g).map((p) => p.id);
      const a = ids.filter((id) => team.get(id) === 'A').length;
      assert.ok(Math.abs(a - (ids.length - a)) <= 1, `grupa ${g}, ziarno ${s}`);
    }
  }
});

test('przypięte osoby zostają w swojej drużynie; wynik jest naprawdę losowy', () => {
  const ps = fam.map((p, i) => ({ ...p, team: i % 2 ? 'B' : 'A' }));
  const seen = new Set();
  for (let s = 1; s < 100; s++) {
    const { order } = drawTeams(ps, { mode: 'balanced', pinned: ['d', 'e'] }, rngFrom(s));
    const team = new Map(order.map((o) => [o.id, o.team]));
    assert.equal(team.get('d'), 'B');
    assert.equal(team.get('e'), 'A');
    seen.add(order.map((o) => o.team + o.id).join(''));
  }
  assert.ok(seen.size > 20);
});

test('DRAW_TEAMS: ustawia drużyny i kolejność, Karol ogłasza wynik; tylko przed grą', () => {
  let s = createInitialState();
  for (const [n, age] of [['Ania', 8], ['Tomek', 41], ['Babcia Zosia', 80], ['Kuba', 15]]) {
    s = reduce(s, { type: 'UPSERT_PLAYER', player: sanitizePlayer({ name: n, age }) }).state;
  }
  const { order } = drawTeams(s.players, { mode: 'balanced' }, rngFrom(3));
  const res = reduce(s, { type: 'DRAW_TEAMS', order });
  assert.deepEqual(res.state.players.map((p) => p.id), order.map((o) => o.id));
  assert.ok(res.state.players.every((p) => p.team));
  const ev = res.events.find((e) => e.type === 'teamsDraw');
  assert.ok(ev && ev.order.length === 4);
  const host = new Host(JSON.parse(fs.readFileSync(new URL('../../data/host-lines.json', import.meta.url))));
  const line = host.lineForEvent(ev, res.state);
  assert.ok(line && res.state.players.every((p) => line.text.includes(p.name)), line?.text);
  assert.ok(!/\{/.test(line.text));
  const playing = { ...res.state, game: { ...res.state.game, status: 'playing' } };
  assert.throws(() => reduce(playing, { type: 'DRAW_TEAMS', order }));
});

test('wirtualni goście grają razem w drużynie przeciwnej, kapitanem drużyny z ludźmi jest człowiek (Jan 24.12)', () => {
  for (const [humans, bots] of [[2, 4], [3, 3], [1, 5], [4, 2], [5, 1], [2, 9], [16, 0], [4, 12]]) {
    const ps = [
      ...Array.from({ length: humans }, (_, i) => ({ id: 'h' + i, age: 20 + i * 3 })),
      ...Array.from({ length: bots }, (_, i) => ({ id: 'b' + i, age: 10 + i * 6, bot: true })),
    ];
    for (let s = 1; s < 150; s++) {
      const { order } = drawTeams(ps, { mode: 'balanced' }, rngFrom(s));
      assert.equal(order.length, ps.length);
      assert.ok(Math.abs(count(order, 'A') - count(order, 'B')) <= 1);
      const botTeams = new Set(order.filter((o) => o.id.startsWith('b')).map((o) => o.team));
      if (bots && humans) {
        const half = Math.ceil(ps.length / 2);
        if (bots <= half) assert.equal(botTeams.size, 1, `goście razem ${humans}/${bots} s${s}`);
        const botTeam = [...botTeams][0];
        const humanTeam = botTeam === 'A' ? 'B' : 'A';
        if (bots <= half) assert.ok(order.filter((o) => o.team === humanTeam).every((o) => o.id.startsWith('h')), `ludzie razem ${humans}/${bots}`);
      }
      const cap = (t) => order.find((o) => o.team === t).id;
      if (humans) assert.ok(cap('A').startsWith('h') || cap('B').startsWith('h'));
    }
  }
});

test('pełny skład z dwojgiem dzieci: dzieci w różnych drużynach i są kapitanami (Jan 24.12)', () => {
  const ps = [
    { id: 'k1', age: 9 }, { id: 'k2', age: 11 },
    ...Array.from({ length: 8 }, (_, i) => ({ id: 'a' + i, age: 25 + i * 6 })),
  ];
  for (let s = 1; s < 150; s++) {
    const { order } = drawTeams(ps, { mode: 'balanced' }, rngFrom(s));
    const cap = (t) => order.find((o) => o.team === t).id;
    assert.ok(cap('A').startsWith('k') && cap('B').startsWith('k'), `s${s}: ${cap('A')} ${cap('B')}`);
  }
});
