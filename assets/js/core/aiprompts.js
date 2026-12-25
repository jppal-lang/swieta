// Opisy sytuacji dla Karola z AI. Czysta logika: z wydarzeń gry i profili buduje krótki opis,
// który pośrednik zamienia w polecenie dla modelu. Nieodkryte odpowiedzi nigdy tu nie trafiają.

import { fixTeamPhrase } from './teamnames.js';

const FIELD = { age: 'wiek', job: 'czym się zajmuje na co dzień', hobbies: 'pasje i zainteresowania', name: 'imię' };

export function profileOf(p, state) {
  if (!p) return null;
  const team = p.team ? state.teams.find((t) => t.id === p.team)?.name : '';
  return { name: p.anon ? '' : p.name, age: p.age ?? null, job: p.job || '', hobbies: p.hobbies || '', taboo: p.taboo || '', city: p.city || '', team: team || '', tone: p.anon ? '' : toneFor(p.name) };
}

// Ton Karola wobec gracza (życzenie Jana): wybrani panowie (także zdrobnienia) – nieco bardziej złośliwie,
// panie – lekki, taktowny komplement. Reszta – zwykły, ciepły Karol.
const fold = (s) => String(s || '').trim().split(/\s+/)[0].toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/ł/g, 'l');
const CHEEKY = /^(michal|michalek|michas|misiek|misio|michu|sebastian|sebastianek|seba|sebek|sebus|rafal|rafalek|rafcio|rafi|rafik|jas|jasiu|jasio|jasiek|janek|janeczek|jan)$/;
const MALE_A = /^(kuba|kubus|barnaba|kosma|bonawentura|zawisza|jarema)$/;
export function toneFor(name) {
  const n = fold(name);
  if (!n) return '';
  if (CHEEKY.test(n)) return 'Wobec tego gracza możesz być wyraźnie bardziej złośliwy i zaczepny – z przymrużeniem oka, bez przykrości.';
  if (/a$/.test(n) && !MALE_A.test(n) && n.length > 2) return 'To kobieta: wpleć lekki, taktowny komplement (bez komentarzy o wyglądzie ciała).';
  return '';
}

export function teamsSummary(state) {
  return state.teams.map((t) => {
    const names = state.players.filter((p) => p.team === t.id).map((p) => p.name).join(', ');
    return `${t.name}${names ? ` (${names})` : ''}: ${t.score} pkt`;
  }).join('; ');
}

const playersSummary = (state) => state.players.map((p) => [p.name, p.age ? `${p.age} l.` : '', p.job, p.hobbies].filter(Boolean).join(', ')).join(' | ');

/** Kroki rozmowy wstępnej. Zwraca null dla kroków, które lepiej zostawić szablonom (zasady gry). */
export function stepSituation(step, state) {
  const p = step.pid ? state.players.find((x) => x.id === step.pid) : null;
  const player = profileOf(p, state);
  switch (step.kind) {
    case 'opening':
      return null; // Jan 24.12: na powitanie stały, sprawdzony suchar z puli, nie wymyślany przez AI
      // eslint-disable-next-line no-unreachable
      return { situation: 'Początek programu, rodzina siedzi przy świątecznym stole przed telewizorem.', instruction: 'Przywitaj wszystkich jako Karol i rozgrzej atmosferę jednym świeżym, świątecznym żartem. Krótko: 1–2 zdania.', players: playersSummary(state) };
    case 'greet':
      if (p?.anon) return { situation: 'Do rozmowy podchodzi kolejna osoba, której imienia jeszcze nie znasz.', instruction: 'Przywitaj tę osobę i zapytaj, jak ma na imię – może podać prawdziwe albo wymyślone imię, ksywkę, cokolwiek. Jedno pytanie na końcu.', player };
      return { situation: 'Rozmowa z graczem przed grą.', instruction: 'Przywitaj tego gracza po imieniu, krótko i ciepło.', player };
    case 'ask':
      if (step.field === 'followup') return { situation: 'Rozmowa z graczem przed grą. Znasz już jego profil.', instruction: 'Zadaj jedno zaskakujące, zabawne pytanie dodatkowe nawiązujące do zawodu lub pasji. Tylko pytanie.', player };
      return { situation: 'Rozmowa z graczem przed grą.', instruction: `Zapytaj gracza w zabawny sposób o: ${FIELD[step.field] || step.field}. Jedno pytanie.`, player };
    case 'present':
      return { situation: 'Przedstawiasz gracza całej rodzinie, zanim zacznie się gra.', instruction: state.settings?.teamsAfterTalk === false ? 'Przedstaw gracza w 2–3 zdaniach na podstawie profilu i wspomnij jego drużynę. Bez wymyślania faktów.' : 'Przedstaw gracza w 2–3 zdaniach na podstawie profilu. Drużyny będą losowane dopiero po rozmowach, więc nie wspominaj drużyny. Bez wymyślania faktów.', player: state.settings?.teamsAfterTalk === false ? player : { ...player, team: '' }, length: 'long' };
    case 'teams':
      return { situation: 'Rozmowy skończone, ogłaszasz składy.', instruction: 'Ogłoś krótko obie drużyny i ich składy z imienia. Maksymalnie 2 zdania.', teams: teamsSummary(state) };
    case 'start':
      return { situation: 'Za chwilę pierwsze pytanie.', instruction: 'Zapowiedz start gry jednym energicznym zdaniem.', teams: teamsSummary(state) };
    default:
      return null; // 'rules' – zasady muszą być dokładne, więc mówi je szablon
  }
}

/** Krótka rozmowa z graczem w rundzie, tuż przed jego odpowiedzią. */
export function chatSituation(p, state, { theme = null, memory = null } = {}) {
  const player = profileOf(p, state);
  let about = 'nawiązujące do jego zawodu, szkoły lub pasji';
  if (theme) about = `o jego mieście (${theme}); możesz połączyć to z zawodem albo pasją`;
  let extra = '';
  if (memory) extra = ` W poprzedniej grze na pytanie „${String(memory.q).slice(0, 90)}” odpowiedział: „${String(memory.a).slice(0, 90)}”. Jeśli to było ciekawe, możesz krótko do tego wrócić, ale nie na siłę – albo zapytaj o pasję.`;
  const q = state.round?.question ? ` Pytanie z tablicy w tej rundzie: „${state.round.question}” – nie zadawaj go, Karol przeczyta je sam.` : '';
  const situation = `Trwa runda. Za chwilę ten gracz odpowiada na pytanie z tablicy, ale najpierw krótka, osobista rozmowa.${q}${player?.city ? ` Gracz pochodzi z: ${player.city}.` : ''}${extra}`;
  return { situation, instruction: `Zwróć się do gracza po imieniu i zadaj jedno krótkie, zabawne pytanie ${about}. Najwyżej 14 słów, samo pytanie bez wstępu. Pytanie ma być wyraźnie osobiste (o życie gracza), nie może brzmieć jak pytanie z ankiety ani dotyczyć innego pytania z teleturnieju. Nie zdradzaj odpowiedzi z tablicy.`, player };
}

/** Riposta na odpowiedź w rozmowie w rundzie i powrót do pytania z tablicy. */
export function chatReactSituation(answer, p, state) {
  return { situation: 'Trwa runda. Gracz odpowiedział na Twoje osobiste pytanie; teraz ma odpowiedzieć na pytanie z tablicy.', instruction: 'Zareaguj jednym krótkim, życzliwym zdaniem, najwyżej 12 słów. Gdy odpowiedź jest bez sensu albo kompletnie z czapy, zażartuj ciepło w stylu „Widzę, że nastąpiło wietrzenie strychu!” (własnymi słowami, bez obrażania). Nie zadawaj żadnego pytania i nie wymyślaj pytań z ankiety – pytanie z tablicy Karol powtórzy sam zaraz po Twoim zdaniu.', player: profileOf(p, state), answer };
}

/** Riposta na odpowiedź gracza w rozmowie. */
export function answerSituation(field, answer, p, state) {
  const player = profileOf(p, state);
  if (field === 'name') return { situation: 'Gracz właśnie się przedstawił.', instruction: 'Zareaguj krótko i zabawnie na to imię (bez kpin), powtórz je, żeby wszyscy zapamiętali.', player, answer };
  return { situation: `Gracz odpowiedział na pytanie o: ${FIELD[field] || 'pytanie dodatkowe'}.`, instruction: 'Zareaguj jedną krótką, dowcipną i życzliwą ripostą na tę odpowiedź.', player, answer };
}

/** Wydarzenia w grze, które Karol komentuje z AI. Inne zostają przy szablonach (szybko i pewnie). */
export function eventSituation(events, state) {
  const r = state.round;
  const tn = (id) => state.teams.find((t) => t.id === id)?.name || id;
  const byId = (id) => state.players.find((p) => p.id === id);
  const q = r?.question ? `Pytanie: „${r.question}”.` : '';
  for (const ev of events) {
    const player = profileOf(byId(ev.playerId), state);
    const ans = ev.index != null && r ? r.answers[ev.index]?.text : '';
    const base = { teams: teamsSummary(state), player };
    switch (ev.type) {
      // Krótkie, powtarzalne reakcje (trafienie, pudło, przejęcie) Karol mówi stałymi tekstami
      // nagranymi wcześniej (assets/audio/karol) – bez AI i bez kosztów. AI zostaje do rozmów i podsumowań.
      case 'hit':
        if (ev.phase === 'steal') return { ...base, situation: fixTeamPhrase(`${q} Drużyna ${tn(ev.team)} przejęła punkty odpowiedzią „${ans}”.`), instruction: 'Pogratuluj udanego przejęcia jednym zdaniem.' };
        return null;
      case 'strike': case 'faceoffMiss': case 'stealChance': case 'stealFail':
        return null;
      case 'roundEnd':
        if (ev.reason === 'steal' || ev.reason === 'stealFailed') return null;
        if (!ev.points || !ev.team) return { ...base, situation: 'Runda bez punktów.', instruction: 'Jedno zdanie.' };
        return { ...base, situation: `Koniec rundy: ${tn(ev.team)} zdobywa ${ev.points} pkt${ev.reason === 'cleared' ? ', odkryli całą tablicę' : ''}.`, instruction: 'Podsumuj rundę jednym lub dwoma zdaniami, wspomnij wynik.' };
      case 'gameEnd':
        return { ...base, situation: ev.winner ? fixTeamPhrase(`Koniec gry. Wygrywa drużyna ${tn(ev.winner)}.`) : 'Koniec gry, remis.', instruction: 'Ogłoś wynik, pogratuluj zwycięzcom i pociesz przegranych. 2–3 zdania.', length: 'long' };
      case 'finaleEnd':
        return { ...base, situation: `Koniec finału: ${tn(ev.team)} zdobywa ${ev.total} pkt${ev.won ? ' i wygrywa finał!' : ', nie udało się osiągnąć celu.'}`, instruction: 'Ogłoś wynik finału z emocjami. 2–3 zdania. Nie wymieniaj żadnych odpowiedzi i nie zgaduj, jakie były dobre.', length: 'long' };
      case 'teamsDraw':
        return { ...base, situation: 'Właśnie wylosowano drużyny.', instruction: 'Ogłoś wylosowane składy obu drużyn z imienia, z humorem. 2–3 zdania.', length: 'long' };
      default: break;
    }
  }
  return null;
}

/**
 * Twardy limit długości kwestii z AI (Jan: small talk krótki – jedno pytanie, jedna krótka reakcja).
 * Zostawia pełne zdania mieszczące się w limicie; question: wynik musi kończyć się pytajnikiem. null = użyj zapasowej.
 */
export function capWords(text, max, { question = false } = {}) {
  const t = String(text || '').replace(/\s+/g, ' ').trim();
  if (!t) return null;
  const words = (x) => x.replace(/\[[^\]]*\]/g, '').split(/\s+/).filter(Boolean).length;
  const parts = t.match(/[^.!?…]+[.!?…]+|[^.!?…]+$/g) || [t];
  let out = '';
  for (const s of parts) {
    const next = (out + ' ' + s).trim();
    if (words(next) > max) break;
    out = next;
    if (question && /\?$/.test(out)) break; // jedno pytanie i koniec
  }
  if (!out) return null;
  if (question && !/\?$/.test(out)) return null;
  return out;
}
