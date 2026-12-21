// Opisy sytuacji dla Karola z AI. Czysta logika: z wydarzeń gry i profili buduje krótki opis,
// który pośrednik zamienia w polecenie dla modelu. Nieodkryte odpowiedzi nigdy tu nie trafiają.

const FIELD = { age: 'wiek', job: 'czym się zajmuje na co dzień', hobbies: 'pasje i zainteresowania', name: 'imię' };

export function profileOf(p, state) {
  if (!p) return null;
  const team = p.team ? state.teams.find((t) => t.id === p.team)?.name : '';
  return { name: p.anon ? '' : p.name, age: p.age ?? null, job: p.job || '', hobbies: p.hobbies || '', taboo: p.taboo || '', team: team || '' };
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
      return { situation: 'Początek programu, rodzina siedzi przy świątecznym stole przed telewizorem.', instruction: 'Przywitaj wszystkich jako Karol i rozgrzej atmosferę jednym świeżym, świątecznym żartem. 2–4 zdania.', players: playersSummary(state), length: 'long' };
    case 'greet':
      if (p?.anon) return { situation: 'Do rozmowy podchodzi kolejna osoba, której imienia jeszcze nie znasz.', instruction: 'Przywitaj tę osobę i zapytaj, jak ma na imię – może podać prawdziwe albo wymyślone imię, ksywkę, cokolwiek. Jedno pytanie na końcu.', player };
      return { situation: 'Rozmowa z graczem przed grą.', instruction: 'Przywitaj tego gracza po imieniu, krótko i ciepło.', player };
    case 'ask':
      if (step.field === 'followup') return { situation: 'Rozmowa z graczem przed grą. Znasz już jego profil.', instruction: 'Zadaj jedno zaskakujące, zabawne pytanie dodatkowe nawiązujące do zawodu lub pasji. Tylko pytanie.', player };
      return { situation: 'Rozmowa z graczem przed grą.', instruction: `Zapytaj gracza w zabawny sposób o: ${FIELD[step.field] || step.field}. Jedno pytanie.`, player };
    case 'present':
      return { situation: 'Przedstawiasz gracza całej rodzinie, zanim zacznie się gra.', instruction: state.settings?.teamsAfterTalk === false ? 'Przedstaw gracza w 2–3 zdaniach na podstawie profilu i wspomnij jego drużynę. Bez wymyślania faktów.' : 'Przedstaw gracza w 2–3 zdaniach na podstawie profilu. Drużyny będą losowane dopiero po rozmowach, więc nie wspominaj drużyny. Bez wymyślania faktów.', player: state.settings?.teamsAfterTalk === false ? player : { ...player, team: '' }, length: 'long' };
    case 'teams':
      return { situation: 'Rozmowy skończone, ogłaszasz składy.', instruction: 'Przedstaw obie drużyny i ich składy z imienia, z humorem. 2–4 zdania.', teams: teamsSummary(state), length: 'long' };
    case 'start':
      return { situation: 'Za chwilę pierwsze pytanie.', instruction: 'Zapowiedz start gry jednym energicznym zdaniem.', teams: teamsSummary(state) };
    default:
      return null; // 'rules' – zasady muszą być dokładne, więc mówi je szablon
  }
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
      case 'hit':
        if (ev.phase === 'steal') return { ...base, situation: `${q} Drużyna ${tn(ev.team)} przejęła punkty odpowiedzią „${ans}”.`, instruction: 'Pogratuluj udanego przejęcia jednym zdaniem.' };
        return { ...base, situation: `${q} Trafiona odpowiedź „${ans}” za ${ev.points} pkt${ev.top ? ' – to najpopularniejsza odpowiedź!' : ''}.`, instruction: 'Skomentuj trafienie jednym krótkim zdaniem, możesz nawiązać do gracza.' };
      case 'strike':
        if (ev.strikes >= 3) return null;
        return { ...base, situation: `${q} Błąd numer ${ev.strikes} drużyny ${tn(ev.team)} – tej odpowiedzi nie ma na tablicy.`, instruction: 'Skomentuj pudło jednym krótkim, życzliwym zdaniem, bez zdradzania odpowiedzi.' };
      case 'faceoffMiss':
        return { ...base, situation: `${q} W pojedynku padła odpowiedź spoza tablicy.`, instruction: 'Jedno krótkie zdanie, oddaj szansę rywalom.' };
      case 'stealChance':
        return { ...base, situation: `${q} Trzy błędy! Drużyna ${tn(ev.team)} może przejąć ${ev.bank} pkt jedną odpowiedzią.`, instruction: 'Zbuduj napięcie i poproś drużynę o naradę. 1–2 zdania.' };
      case 'stealFail':
        return { ...base, situation: `${q} Przejęcie nieudane, punkty zostają u rywali.`, instruction: 'Jedno zdanie komentarza.' };
      case 'roundEnd':
        if (ev.reason === 'steal' || ev.reason === 'stealFailed') return null;
        if (!ev.points || !ev.team) return { ...base, situation: 'Runda bez punktów.', instruction: 'Jedno zdanie.' };
        return { ...base, situation: `Koniec rundy: ${tn(ev.team)} zdobywa ${ev.points} pkt${ev.reason === 'cleared' ? ', odkryli całą tablicę' : ''}.`, instruction: 'Podsumuj rundę jednym lub dwoma zdaniami, wspomnij wynik.' };
      case 'gameEnd':
        return { ...base, situation: ev.winner ? `Koniec gry. Wygrywa drużyna ${tn(ev.winner)}.` : 'Koniec gry, remis.', instruction: 'Ogłoś wynik, pogratuluj zwycięzcom i pociesz przegranych. 2–3 zdania.', length: 'long' };
      case 'finaleEnd':
        return { ...base, situation: `Koniec finału: ${tn(ev.team)} zdobywa ${ev.total} pkt${ev.won ? ' i wygrywa finał!' : ', nie udało się osiągnąć celu.'}`, instruction: 'Ogłoś wynik finału z emocjami. 2–3 zdania.', length: 'long' };
      case 'teamsDraw':
        return { ...base, situation: 'Właśnie wylosowano drużyny.', instruction: 'Ogłoś wylosowane składy obu drużyn z imienia, z humorem. 2–3 zdania.', length: 'long' };
      default: break;
    }
  }
  return null;
}
