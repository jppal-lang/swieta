// Zagadnięcia Karola o miasto, z którego pochodzi gracz. Większość graczy jest z Krakowa, więc dla Krakowa
// jest duża pula wątków; w jednej grze żaden wątek się nie powtarza (gołębie też tylko raz).
const fold = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/ł/g, 'l').trim();

export const KRAKOW = [
  'gołębie na Rynku – zapytaj, czy często walczy z nimi na balkonie',
  'Wawel i smok wawelski – czy smok dalej zieje, gdy ktoś nie płaci za parking',
  'hejnał mariacki urwany w pół nuty',
  'obwarzanki z budki na rogu',
  'tłumy turystów na Floriańskiej',
  'korki na Alejach i wieczne remonty torowisk',
  'smog i zima w Krakowie',
  'Kazimierz i zapiekanki z Placu Nowego',
  'Nowa Huta i jej szerokie aleje',
  'Kopiec Kościuszki i widok na miasto',
  'Lajkonik i jego harce',
  'krakowska oszczędność (z przymrużeniem oka, ciepło)',
  'Wisła, bulwary i spacery nad rzeką',
  'derby Cracovia – Wisła: po której stronie stoi gracz',
  'Sukiennice i Rynek przed świętami, jarmark bożonarodzeniowy',
  'szopki krakowskie',
  'Planty i ławki pełne ludzi',
  'Barbakan i Brama Floriańska',
  'krakowskie mgły i pogoda',
  'Krakusy i Warszawiacy – odwieczna rywalizacja (lekko)',
];

export const isKrakow = (city) => /^(krakow|krk|krakowa|z krakowa|krakowie)$/.test(fold(city)) || /krakow/.test(fold(city));

/** Wybiera nieużyty w tej grze wątek o mieście gracza. used: Set z wcześniej użytymi wątkami. */
export function cityTheme(city, used, rng = Math.random) {
  if (!String(city || '').trim()) return null;
  if (!isKrakow(city)) return `miasto lub okolica, skąd pochodzi: ${String(city).trim().slice(0, 60)}`;
  const free = KRAKOW.filter((t) => !used.has(t));
  if (!free.length) return null;
  const t = free[Math.floor(rng() * free.length)];
  used.add(t);
  return t;
}
