// Losowanie drużyn. Czysta logika (bez DOM), żeby dało się ją testować.
//
// Tryby:
//  - 'random'   – zwykłe losowanie, drużyny różnią się liczebnością najwyżej o 1;
//  - 'balanced' – losowanie z wyrównaniem wieku: dzieci, nastolatki, dorośli i seniorzy
//                 rozkładają się po równo między drużyny (gra jest dla osób od 7 do 107 lat).
// Osoby „przypięte” zostają w swojej obecnej drużynie, reszta dopasowuje się do nich.
// Kolejność wyniku to kolejność odsłaniania na TV i zarazem kolejność gry w drużynie.

export const AGE_GROUPS = [
  { id: 'kid', label: 'dzieci (do 12 lat)', test: (a) => a < 13 },
  { id: 'teen', label: 'nastolatki (13–19)', test: (a) => a < 20 },
  { id: 'adult', label: 'dorośli (20–59)', test: (a) => a < 60 },
  { id: 'senior', label: 'seniorzy (60+)', test: () => true },
];

export function ageGroupOf(age) {
  if (age == null || !Number.isFinite(Number(age))) return 'unknown';
  return AGE_GROUPS.find((g) => g.test(Number(age))).id;
}

function shuffle(arr, rng) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/**
 * @param {Array<{id:string, team?:'A'|'B'|null, age?:number|null}>} players
 * @param {{mode?:'random'|'balanced', pinned?:Iterable<string>}} opts
 * @param {() => number} rng
 * @returns {{order: Array<{id:string, team:'A'|'B'}>, groups: Record<string,{A:number,B:number}>}}
 */
export function drawTeams(players, { mode = 'balanced', pinned = [] } = {}, rng = Math.random) {
  const pin = new Set(pinned);
  const fixed = players.filter((p) => pin.has(p.id) && (p.team === 'A' || p.team === 'B'));
  const free = shuffle(players.filter((p) => !fixed.includes(p)), rng);
  const team = new Map(fixed.map((p) => [p.id, p.team]));
  const size = { A: 0, B: 0 };
  const groups = {};
  const grp = (p) => (mode === 'balanced' ? ageGroupOf(p.age) : 'all');
  const bump = (p, t) => {
    size[t] += 1;
    const g = (groups[grp(p)] ||= { A: 0, B: 0 });
    g[t] += 1;
  };
  fixed.forEach((p) => bump(p, p.team));

  // Kolejno grupami wiekowymi (najmniej liczne najpierw – trudniej je wyrównać), w grupie losowo.
  const byGroup = new Map();
  free.forEach((p) => { const g = grp(p); if (!byGroup.has(g)) byGroup.set(g, []); byGroup.get(g).push(p); });
  const queue = [...byGroup.values()].sort((a, b) => a.length - b.length).flat();
  for (const p of queue) {
    const g = groups[grp(p)] || { A: 0, B: 0 };
    let t;
    if (g.A !== g.B) t = g.A < g.B ? 'A' : 'B';
    else if (size.A !== size.B) t = size.A < size.B ? 'A' : 'B';
    else t = rng() < 0.5 ? 'A' : 'B';
    team.set(p.id, t);
    bump(p, t);
  }

  // Liczebność drużyn ma się różnić najwyżej o 1 – w razie potrzeby przenosimy osobę nieprzypiętą.
  while (Math.abs(size.A - size.B) > 1) {
    const from = size.A > size.B ? 'A' : 'B';
    const to = from === 'A' ? 'B' : 'A';
    const movable = queue.filter((p) => team.get(p.id) === from);
    if (!movable.length) break; // wszyscy przypięci – zostawiamy wybór prowadzącemu
    // najlepiej z grupy, w której drużyna „from” ma nadwyżkę
    movable.sort((a, b) => {
      const ga = groups[grp(a)], gb = groups[grp(b)];
      return (gb[from] - gb[to]) - (ga[from] - ga[to]);
    });
    const p = movable[0];
    team.set(p.id, to);
    groups[grp(p)][from] -= 1; groups[grp(p)][to] += 1;
    size[from] -= 1; size[to] += 1;
  }

  // Kolejność: naprzemiennie A, B, A, B… (tak też odsłania TV i tak grają w drużynie).
  const lists = { A: [], B: [] };
  [...fixed, ...queue].forEach((p) => lists[team.get(p.id)].push(p.id));
  lists.A = shuffle(lists.A, rng);
  lists.B = shuffle(lists.B, rng);
  const first = rng() < 0.5 ? 'A' : 'B';
  const second = first === 'A' ? 'B' : 'A';
  const order = [];
  for (let i = 0; i < Math.max(lists.A.length, lists.B.length); i++) {
    if (lists[first][i]) order.push({ id: lists[first][i], team: first });
    if (lists[second][i]) order.push({ id: lists[second][i], team: second });
  }
  return { order, groups };
}
