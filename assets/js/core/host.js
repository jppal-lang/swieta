// Prowadzący: wybór kwestii z biblioteki, personalizacja na podstawie profili,
// rosnący poziom humoru i unikanie powtórzeń. Czysta logika (bez DOM).
import { normalizeText, contentStems } from './normalize.js';
import { humorLevel, currentPlayer, other } from './engine.js';
import { fixTeamPhrase } from './teamnames.js';

export const HOST_NAME = 'Karol';

/** Spłaszcza bibliotekę do postaci { kategoria: [{id, text, lvl, kid, adult}] } */
export function compileLibrary(lib) {
  const out = {};
  const add = (cat, entry, lvl, i) => {
    const e = typeof entry === 'string' ? { t: entry } : entry;
    (out[cat] ||= []).push({ id: `${cat}.${lvl}.${i}`, text: e.t, lvl, kid: !!e.kid, adult: !!e.adult });
  };
  for (const [cat, val] of Object.entries(lib.lines || {})) {
    if (Array.isArray(val)) val.forEach((e, i) => add(cat, e, 0, i));
    else for (const [lvl, arr] of Object.entries(val)) arr.forEach((e, i) => add(cat, e, Number(lvl), i));
  }
  const groups = (list, kind) => (list || []).map((g, gi) => ({
    keys: g.k.map(normalizeText),
    label: g.label || null,
    lines: g.l.map((t, i) => ({ id: `${kind}.${gi}.${i}`, text: t, lvl: 0 })),
  }));
  return { lines: out, jobs: groups(lib.jobs, 'job'), hobbies: groups(lib.hobbies, 'hobby') };
}

export function tabooStems(player) {
  if (!player?.taboo) return [];
  return contentStems(player.taboo.replace(/[,;]/g, ' ')).filter((s) => s.length >= 3);
}

function hitsTaboo(text, taboo) {
  if (!taboo.length || !text) return false;
  const stems = contentStems(text);
  return stems.some((s) => taboo.some((t) => s.startsWith(t) || t.startsWith(s) && s.length >= 4));
}

export function ageGroup(age) {
  if (age == null) return null;
  if (age < 13) return 'kid';
  if (age < 20) return 'teen';
  return 'adult';
}

function firstItem(list) {
  return String(list || '').split(/[,;]| i | oraz /)[0].trim();
}

/** Zmienne szablonu dla gracza (z poszanowaniem tematów tabu). */
export function playerVars(player) {
  if (!player) return {};
  const taboo = tabooStems(player);
  const safe = (v) => (v && !hitsTaboo(v, taboo) ? v : '');
  return {
    name: player.name,
    player: player.name,
    job: safe(player.job),
    hobby: safe(firstItem(player.hobbies)),
    hobbies: safe(player.hobbies),
    trivia: safe(player.trivia),
    age: player.age ?? '',
  };
}

/** „1 punkt”, „2 punkty”, „5 punktów”, „22 punkty”. */
export function pointsPl(n) {
  const v = Math.abs(Number(n));
  if (!Number.isFinite(v)) return '';
  const w = v === 1 ? 'punkt' : (v % 10 >= 2 && v % 10 <= 4 && (v % 100 < 12 || v % 100 > 14)) ? 'punkty' : 'punktów';
  return `${n} ${w}`;
}

function fill(template, vars) {
  let missing = false;
  const text = template.replace(/\{(\w+)\}/g, (_, k) => {
    const v = k === 'pts' ? (vars.points === '' || vars.points == null ? '' : pointsPl(vars.points)) : vars[k];
    if (v === undefined || v === null || v === '') { missing = true; return ''; }
    return String(v);
  });
  return missing ? null : fixTeamPhrase(text.replace(/\s+([,.!?])/g, '$1').replace(/\s{2,}/g, ' ').trim());
}

export class Host {
  constructor(lib, rng = Math.random) {
    this.lib = lib.lines ? (lib.jobs && lib.jobs[0]?.keys ? lib : compileLibrary(lib)) : compileLibrary(lib);
    this.rng = rng;
  }

  /** Wybiera kwestię z kategorii. ctx: {vars, players(tabu), level, kid} */
  pick(cat, state, ctx = {}) {
    const pool = this.lib.lines[cat];
    if (!pool?.length) return null;
    return this.pickFrom(pool, state, ctx);
  }

  pickFrom(pool, state, { vars = {}, players = [], level = humorLevel(state), kid = false } = {}) {
    const used = new Set(state.host?.used || []);
    const taboo = players.flatMap(tabooStems);
    const leveled = pool.some((e) => e.lvl > 0);
    let cands = pool.filter((e) => !(kid && e.adult) && !(!kid && e.kid));
    if (leveled) {
      // rosnący humor: bieżący poziom, a gdy go zabraknie — niższe poziomy
      const exact = cands.filter((e) => e.lvl === level);
      cands = exact.length ? exact : cands.filter((e) => e.lvl <= level);
      if (!cands.length) cands = pool;
    }
    const rendered = [];
    for (const e of cands) {
      const text = fill(e.text, vars);
      if (!text || hitsTaboo(text, taboo)) continue;
      rendered.push({ id: e.id, text });
    }
    if (!rendered.length) return null;
    const fresh = rendered.filter((e) => !used.has(e.id));
    let choice;
    if (fresh.length) choice = fresh[Math.floor(this.rng() * fresh.length)];
    else {
      // wszystko już było: bierzemy kwestię użytą najdawniej
      const order = state.host?.used || [];
      choice = rendered.slice().sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id))[0];
    }
    return { id: choice.id, text: choice.text, at: Date.now() };
  }

  /** Kwestia dopasowana do słów kluczowych w zawodzie / pasjach. */
  keywordLine(kind, value, player, state) {
    const groups = kind === 'job' ? this.lib.jobs : this.lib.hobbies;
    const nv = normalizeText(value);
    if (!nv) return null;
    const taboo = tabooStems(player);
    if (hitsTaboo(value, taboo)) return null;
    const words = nv.split(' ');
    const group = groups.find((g) => g.keys.some((k) => (k.includes(' ') ? nv.includes(k) : words.some((w) => w.startsWith(k)))));
    if (!group) return null;
    return this.pickFrom(group.lines, state, { vars: playerVars(player), players: [player], level: 0, kid: ageGroup(player.age) === 'kid' });
  }

  // ——— Rozmowa wstępna ———

  /** Lista kroków rozmowy wynikająca z profili. Pyta tylko o brakujące dane. */
  interviewSteps(state, { short = false } = {}) {
    // Krótko (Karol prowadzi sam): powitanie i składy. Z graczami Karol rozmawia potem w rundach, tuż przed ich odpowiedzią.
    if (short) return [{ kind: 'opening' }, { kind: 'teams' }, { kind: 'start' }];
    const steps = [{ kind: 'opening' }, { kind: 'rules' }];
    const ordered = [...state.players].sort((a, b) => (a.team || 'Z').localeCompare(b.team || 'Z'));
    for (const p of ordered) {
      steps.push({ kind: 'greet', pid: p.id });
      const missing = [];
      if (p.anon) missing.push('name');
      if (p.age == null) missing.push('age');
      if (!p.job) missing.push('job');
      if (!p.hobbies) missing.push('hobbies');
      missing.forEach((f) => steps.push({ kind: 'ask', pid: p.id, field: f }));
      if (!missing.length) steps.push({ kind: 'ask', pid: p.id, field: 'followup', optional: true });
      steps.push({ kind: 'present', pid: p.id });
    }
    steps.push({ kind: 'teams' }, { kind: 'start' });
    return steps;
  }

  lineForStep(step, state) {
    const p = step.pid ? state.players.find((x) => x.id === step.pid) : null;
    const vars = { ...playerVars(p), ...this.teamVars(state), host: HOST_NAME };
    const kid = ageGroup(p?.age) === 'kid';
    const opt = { vars, players: p ? [p] : state.players, level: 0, kid };
    switch (step.kind) {
      case 'opening': return this.pick('opening', state, opt);
      case 'rules': return this.pick('rules', state, opt);
      case 'greet': return this.pick(p?.anon ? 'greet_anon' : 'greet', state, opt);
      case 'ask': return this.pick(`ask_${step.field}`, state, opt);
      case 'present': return this.presentLine(p, state);
      case 'teams': return this.teamsLine(state);
      case 'start': return this.pick('game_start', state, opt);
      default: return null;
    }
  }

  /** Riposta po odpowiedzi uczestnika na pytanie prowadzącego. */
  reactToAnswer(field, value, player, state) {
    const vars = { ...playerVars(player), answer: value };
    const kid = ageGroup(player.age) === 'kid';
    const opt = { vars, players: [player], level: 0, kid };
    if (field === 'age') {
      const g = ageGroup(player.age);
      return this.pick(`react_age_${g || 'adult'}`, state, opt);
    }
    if (field === 'name') return this.pick('react_name', state, opt);
    if (field === 'job' || field === 'hobbies') {
      const kind = field === 'job' ? 'job' : 'hobby';
      const kw = this.keywordLine(kind, value, player, state);
      if (kw && this.rng() < 0.85) return kw;
      return this.pick(`react_${kind}`, state, opt);
    }
    return this.pick('react_followup', state, opt);
  }

  presentLine(p, state) {
    if (!p) return null;
    const vars = { ...playerVars(p), ...this.teamVars(state) };
    const opt = { vars, players: [p], level: 0, kid: ageGroup(p.age) === 'kid' };
    const parts = [];
    const open = this.pick('present_open', state, opt);
    if (open) parts.push(open);
    if (vars.job) { const l = this.pick('present_job', state, opt); if (l) parts.push(l); }
    if (vars.hobbies) { const l = this.pick('present_hobby', state, opt); if (l) parts.push(l); }
    if (vars.trivia) { const l = this.pick('present_trivia', state, opt); if (l) parts.push(l); }
    if (p.team && state.settings?.teamsAfterTalk === false) {
      const l = this.pick('present_close', state, { ...opt, vars: { ...vars, team: this.teamName(state, p.team) } });
      if (l) parts.push(l);
    }
    if (!parts.length) return null;
    return { id: parts.map((x) => x.id).join('+'), parts: parts.map((x) => x.id), text: parts.map((x) => x.text).join(' '), at: Date.now() };
  }

  teamName(state, id) { return state.teams.find((t) => t.id === id)?.name || id; }

  teamVars(state) {
    const names = (id) => state.players.filter((p) => p.team === id).map((p) => p.name);
    const list = (arr) => (arr.length <= 1 ? arr.join('') : arr.slice(0, -1).join(', ') + ' i ' + arr[arr.length - 1]);
    return {
      teamA: state.teams[0].name, teamB: state.teams[1].name,
      membersA: list(names('A')), membersB: list(names('B')),
    };
  }

  teamsLine(state) {
    const vars = this.teamVars(state);
    if (!vars.membersA || !vars.membersB) return this.pick('teams_intro_short', state, { vars, players: state.players, level: 0 });
    return this.pick('teams_intro', state, { vars, players: state.players, level: 0 });
  }

  // ——— Reakcje w trakcie gry ———

  lineForEvent(ev, state) {
    const level = humorLevel(state);
    const r = state.round;
    const teamOf = (id) => this.teamName(state, id);
    const player = ev.playerId ? state.players.find((p) => p.id === ev.playerId) : null;
    const pv = playerVars(player);
    const ans = ev.index != null && r ? r.answers[ev.index]?.text : '';
    const base = {
      ...this.teamVars(state),
      team: ev.team ? teamOf(ev.team) : '',
      other: ev.team ? teamOf(other(ev.team)) : '',
      points: ev.points ?? '',
      bank: r?.bank ?? '',
      round: (state.game.roundIndex ?? 0) + 1,
      answer: ans,
      ...pv,
    };
    const opt = { vars: base, players: player ? [player] : state.players, level, kid: ageGroup(player?.age) === 'kid' };
    const tryPersonal = (cat) => {
      if (!player || this.rng() > 0.35) return null;
      if (pv.hobby && this.rng() < 0.5) {
        const l = this.pick(`${cat}_hobby`, state, opt);
        if (l) return l;
      }
      if (pv.job) return this.pick(`${cat}_job`, state, opt);
      return null;
    };
    switch (ev.type) {
      case 'intro': return null;
      case 'roundStart':
        if (ev.tiebreak) return this.pick('tiebreak_announce', state, { ...opt, level: 4, vars: { ...base, target: state.settings.target || 300 } });
        return ev.final ? this.pick('final_announce', state, { ...opt, level: 4 }) : this.pick('round_start', state, opt);
      case 'control': return this.pick(ev.switched ? 'switch_team' : 'control', state, opt);
      case 'hit':
        if (ev.phase === 'steal') return this.pick('steal_success', state, opt);
        if (ev.phase === 'faceoff') return this.pick('faceoff_hit', state, opt);
        return tryPersonal('hit') || this.pick(ev.top ? 'hit_top' : 'hit', state, opt);
      case 'faceoffMiss': return this.pick('faceoff_miss', state, opt);
      case 'strike':
        if (ev.strikes >= 3) return null; // stealChance mówi za siebie
        return tryPersonal('miss') || this.pick(ev.strikes === 2 ? 'miss2' : 'miss', state, opt);
      case 'stealChance': return this.pick('steal_chance', state, { ...opt, vars: { ...base, team: teamOf(ev.team), other: teamOf(other(ev.team)) } });
      case 'stealFail': return this.pick('steal_fail', state, opt);
      case 'roundEnd':
        if (ev.reason === 'steal' || ev.reason === 'stealFailed') return null; // już skomentowane
        if (ev.reason === 'cleared') return this.pick('board_cleared', state, opt);
        if (!ev.points || !ev.team) return this.pick('round_end_zero', state, opt);
        return this.pick('round_end', state, opt);
      case 'revealRest': return this.pick('reveal_rest', state, opt);
      case 'scoreAdjust': return this.pick('score_adjust', state, opt);
      case 'pause': return this.pick('pause', state, opt);
      case 'resume': return this.pick('resume', state, opt);
      case 'gameEnd': {
        if (!ev.winner) return this.pick('draw', state, { ...opt, level: 4 });
        const v = { ...base, team: teamOf(ev.winner), other: teamOf(other(ev.winner)) };
        const a = this.pick('winner', state, { ...opt, vars: v, level: 4 });
        const b = this.pick('consolation', state, { ...opt, vars: v, level: 4 });
        if (!a || !b) return a || b;
        return { id: `${a.id}+${b.id}`, parts: [a.id, b.id], text: `${a.text} ${b.text}`, at: Date.now() };
      }
      case 'teamsDraw': {
        const vars = this.teamVars(state);
        return this.pick(vars.membersA && vars.membersB ? 'teams_draw' : 'teams_intro_short', state, { vars, players: state.players, level: 0 });
      }
      // ——— finał ———
      case 'finaleStart': return this.pick('finale_start', state, { ...opt, level: 4 });
      case 'finaleTimer': return this.pick('finale_timer', state, { ...opt, level: 4 });
      case 'finaleSecond': return this.pick('finale_second', state, { ...opt, level: 4, vars: { ...base, need: ev.need } });
      case 'finaleDuplicate': return this.pick('finale_duplicate', state, { ...opt, level: 4 });
      case 'finaleReveal': {
        const e = state.finale?.entries?.[ev.player]?.[ev.q];
        const v = { ...base, answer: e?.text || '', points: ev.points };
        const none = !e?.text || e.text === '—';
        const line = this.pick(ev.points ? 'finale_hit' : none ? 'finale_none' : 'finale_zero', state, { ...opt, level: 4, vars: v });
        // Jan: przy sprawdzaniu finału Karol mówi też, jaka była najwyżej punktowana odpowiedź (gdy to nie ta)
        const top = state.finale?.questions?.[ev.q]?.answers?.[0];
        if (!line || !top || e?.ai === 0 || ev.player === 1) return line; // u drugiej osoby już to padło (albo pierwsza trafiła)
        const tops = [`Najwyżej punktowana była odpowiedź: ${top.text}.`, `A najwięcej ankietowanych powiedziało: ${top.text}.`, `Najczęściej padało: ${top.text}.`];
        return { ...line, text: `${line.text} ${tops[Math.floor(Math.random() * tops.length)]}` };
      }
      case 'finaleEnd': {
        const v = { ...base, team: teamOf(ev.team), total: ev.total };
        return this.pick(ev.won ? 'finale_win' : 'finale_lose', state, { ...opt, level: 4, vars: v });
      }
      default: return null;
    }
  }
}

/** Identyfikatory użytych kwestii (złożone kwestie zapisują wszystkie części). */
export function lineIds(line) {
  if (!line) return [];
  return line.parts || [line.id];
}
