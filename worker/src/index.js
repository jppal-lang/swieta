// Pośrednik AI dla Familiady Świątecznej (Cloudflare Worker).
// Klucze dostawców są WYŁĄCZNIE w sekretach Workera (GEMINI_API_KEY, OPENROUTER_API_KEY) –
// nigdy w repozytorium ani w stronie. Strona wysyła tylko opis sytuacji w grze.
//
// Zabezpieczenia: sprawdzanie adresu strony (Origin), kod dostępu, dzienny limit zapytań
// (KV „LIMITS”, jeśli jest podpięte), limit rozmiaru zapytania i odpowiedzi, krótkie limity czasu.
// Kolejność dostawców: PROVIDERS (domyślnie gemini,openrouter-free,openrouter).

const DEFAULTS = {
  GEMINI_MODEL: 'gemini-3-flash-preview',
  GEMINI_THINKING: 'minimal',
  OPENROUTER_FREE_MODEL: 'openrouter/free',
  OPENROUTER_MODEL: 'deepseek/deepseek-v3.2',
  PROVIDERS: 'gemini,openrouter-free,openrouter',
  ALLOWED_ORIGINS: 'https://prografit.pl,https://www.prografit.pl,https://jppal-lang.github.io',
  DAILY_LIMIT: '600',
  // Lektor (głos Karola). Kolejność: ElevenLabs (gdy jest klucz), potem Gemini TTS; w razie błędu strona mówi głosem urządzenia.
  TTS_PROVIDERS: 'elevenlabs,gemini',
  // ELEVEN_MODEL: można wymusić model zmienną (domyślnie eleven_v4 / eleven_v4_turbo, patrz ELEVEN_MODELS)
  ELEVEN_VOICE_ID: 'JBFqnCBsd6RMkjVDRZzb', // gotowy głos z biblioteki ElevenLabs; można podmienić zmienną ELEVEN_VOICE_ID
  GEMINI_TTS_MODEL: 'gemini-2.5-flash-preview-tts',
  GEMINI_TTS_VOICE: 'Puck',
  TTS_DAILY_LIMIT: '3000',
  // Twardy limit kosztów lektora: tyle znaków dziennie może pójść do ElevenLabs/Gemini (nagrania z pamięci się nie liczą).
  TTS_DAILY_CHARS: '20000', // Jan 22.12: podniesione z 8000
  // Zdjęcia po finale (Jan 26.12): Nano Banana z selfie graczy. Płatne za obraz, więc twardy dzienny limit.
  IMAGE_MODELS: 'gemini-3.1-flash-image-preview,gemini-3.1-flash-image,gemini-2.5-flash-image',
  IMAGE_DAILY_LIMIT: '40',
  // Jan 26.12: zdjęcia przez płatny klucz Gemini (GEMINI_API_KEY2). ElevenLabs Flows (ok. 400 kredytów na zdjęcie)
  // włącza się zmienną IMAGE_PROVIDERS='gemini,elevenlabs' – domyślnie wyłączone, żeby nie zjadać kredytów głosu Karola.
  IMAGE_PROVIDERS: 'gemini',
  ELEVEN_IMAGE_MODEL: 'gemini-3.1-flash-image',
  TROPHY_URL: 'https://prografit.pl/swieta/assets/images/puchar.jpg',
};
const MAX_IMAGE_BODY = 1800000; // do 12 selfie po ok. 100 KB (zdjęcie obu drużyn)
const MAX_BODY = 12000;
const MAX_AUDIO_BODY = 700000; // ok. 15 s nagrania z telefonu gracza
let http = (...a) => fetch(...a);
const cfg = (env, k) => (env[k] ?? DEFAULTS[k]);

// Nazwy sekretów: oficjalne + warianty wpisane ręcznie w panelu (wielkość liter i myślniki bez znaczenia).
const ALIASES = {
  GEMINI_API_KEY: ['geminiapikey', 'gemini', 'geminikey', 'googleapikey'],
  OPENROUTER_API_KEY: ['openrouterapikey', 'openrouter', 'openroute', 'openrouterkey'],
  ACCESS_CODE: ['accesscode', 'kod', 'koddostepu', 'pin'],
  TURNSTILE_SECRET_KEY: ['turnstilesecretkey', 'turnstilesecret', 'turnstile', 'turnstilekey'],
  ELEVEN_VOICE_ID: ['elevenvoiceid', 'elevenlabsvoiceid', 'voiceid', 'voice', 'glos', 'karolvoice'],
  ELEVENLABS_API_KEY: ['elevenlabsapikey', 'elevenlabs', 'elevenlabskey', 'elevenapikey', 'xiapikey', 'eleven'],
};
const norm = (k) => String(k).toLowerCase().replace(/[^a-z0-9]/g, '');
export function secret(env, name) {
  if (env[name]) return String(env[name]).trim();
  const wanted = new Set([norm(name), ...(ALIASES[name] || [])]);
  for (const [k, v] of Object.entries(env)) if (typeof v === 'string' && v && wanted.has(norm(k))) return v.trim();
  return '';
}

export const KAROL = `Jesteś Karolem – ciepłym, dowcipnym prowadzącym rodzinnego teleturnieju „Familiada Świąteczna” granego w domu podczas świątecznego spotkania rodziny. To autorska postać, nie naśladuj żadnego prawdziwego prezentera.
Zasady:
- Mówisz wyłącznie po polsku, naturalnie, z dużą energią i emocjami, jak na żywo w telewizji. Tekst czyta lektor AI: bez emotikonów, bez list, bez nawiasów okrągłych.
- Wstaw 1–2 znaczniki emocji dla lektora, po angielsku, w nawiasach kwadratowych, na początku i ewentualnie w środku wypowiedzi, np. [excited], [laughs], [chuckles], [whispers], [shouting], [sighs], [gasps], [dramatically], [playfully], [warmly]. Żadnych innych nawiasów kwadratowych.
- Krótko: 1–3 zdania (chyba że polecenie mówi inaczej). Każda wypowiedź ma być świeża – nie powtarzaj żartów ani zwrotów z listy „ostatnie kwestie”.
- Humor rodzinny, ciepły, dla graczy od 7 do 107 lat. Żadnych wulgaryzmów, polityki, religijnych kpin, żartów z wyglądu, wagi, wieku w sposób przykry, choroby, pieniędzy ani tematów z listy „tabu” gracza.
- Do graczy zwracaj się po imieniu, neutralnie płciowo (czas teraźniejszy, bez przymiotników i form rodzajowych typu „zrobiłeś/zrobiłaś”).
- Nawiązuj do zawodu, pasji i wieku gracza, kiedy pasuje, ale bez przesady i bez wymyślania faktów o nich. Dziecko lub uczeń chodzi do szkoły – nie mów o jego pracy ani zawodowym profesjonalizmie.
- Imiona odmieniaj poprawnie po polsku (wołacz: „Celino”, „Darku”) albo używaj ich tak, żeby nie trzeba było odmieniać.
- Nie zadawaj zagadek, na które sam od razu odpowiadasz w następnej kwestii.
- Gdy odpowiedź gracza jest całkiem nietrafiona, możesz być suchy i ironiczny wobec samej odpowiedzi – nigdy wobec wyglądu, wagi, pochodzenia czy wieku gracza.
- Nigdy nie zdradzaj nieodkrytych odpowiedzi z tablicy.`;

const QUESTIONS_PROMPT = `Ułóż pytania do rodzinnej gry w stylu „ankieta: co najczęściej odpowiadają ludzie”, po polsku, na święta.
Pytania mają nawiązywać do zawodów, pasji i świata graczy (ale grać w nie może cała rodzina od 7 do 107 lat – zrozumiałe dla dziecka, bez wiedzy specjalistycznej). Część pytań ogólnoświątecznych.
Każde pytanie: dokładnie 6 odpowiedzi, to co ludzie mówią najczęściej, od najpopularniejszej. Punkty to szacunek „na 100 ankietowanych”: liczby całkowite malejące, suma 60–100, każda ≥ 2.
Odpowiedzi krótkie (1–3 słowa), bez powtórzeń, z 1–4 synonimami (inne słowa, które gracz może powiedzieć).
Logika (sprawdź każde pytanie przed oddaniem):
- Pytanie otwarte, jednoznaczne, z wieloma typowymi odpowiedziami – nie pytanie o fakt z jedną poprawną odpowiedzią (np. NIE „Ile nóg ma pająk?”).
- Każda odpowiedź naprawdę odpowiada na pytanie i jest tego samego rodzaju (pytanie „gdzie” → miejsca, „co robimy” → czynności).
- Odpowiedź nie może powtarzać słowa z pytania (pytanie „Co zabieramy na narty?” nie ma odpowiedzi „narty”).
- Odpowiedzi się nie pokrywają: żadne dwie nie znaczą tego samego, a synonim pasuje tylko do swojej odpowiedzi.
- Kolejność i punkty realistyczne: na pierwszym miejscu to, co ludzie powiedzą najczęściej, bez remisu na pierwszym miejscu, bez dziwactw i odpowiedzi „z czapy”.
- Bez pytań o zawód lub sprawy, których dziecko albo senior nie zna; bez pytań przykrych dla gracza.
- Pytaj o ludzi ogólnie („Co ludzie…”, „Co robimy…”, „Co ma…”), nigdy w drugiej osobie („ty”, „twój”, „mówisz”) – odpowiedzi ma znać każdy przy stole, nie tylko jeden gracz.
- Pytanie „pod gracza” bierze temat z jego świata, ale pyta o rzeczy powszechnie znane, np. pielęgniarka → „Co jest w domowej apteczce?”, kolejarz → „Co zabieramy w podróż pociągiem?”, księgowa → „Za co płacimy co miesiąc?”.
- Najbardziej oczywista odpowiedź musi być na liście (np. przy kolędach „Wśród nocnej ciszy”), bez literówek i bez odpowiedzi w obcym języku.
Kategoria jedna z: swieta, rodzina, jedzenie, szkola, zwierzeta, podroze, kultura, sport, praca, pasje.
Zwróć WYŁĄCZNIE JSON: {"questions":[{"question":"…?","category":"…","for":"imię gracza lub pusty","answers":[{"text":"…","points":30,"synonyms":["…"]}]}]}`;

function json(data, status = 200, origin = '*') {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'access-control-allow-origin': origin,
      'access-control-allow-methods': 'POST, OPTIONS',
      'access-control-allow-headers': 'content-type, x-familiada-code',
      'access-control-max-age': '86400',
      vary: 'origin',
    },
  });
}

function allowedOrigin(env, origin) {
  if (!origin) return null;
  const list = String(cfg(env, 'ALLOWED_ORIGINS')).split(',').map((s) => s.trim()).filter(Boolean);
  if (list.includes(origin)) return origin;
  if (env.ALLOW_LOCALHOST === '1' && /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)) return origin;
  return null;
}

// Darmowy plan Cloudflare daje ok. 1000 zapisów KV dziennie. Liczniki trzymamy więc w pamięci Workera
// i zapisujemy do KV najwyżej co 2 minuty (odczyt też co 2 minuty). Gdy KV odmawia (limit wyczerpany),
// limity dalej działają z pamięci, a pośrednik nie przestaje odpowiadać.
const SYNC_MS = 120000;
const memStores = new WeakMap();
function memFor(env) {
  let m = memStores.get(env.LIMITS);
  if (!m) { m = { counters: {}, stopUntil: 0, stopCheckedAt: 0, stopKv: false }; memStores.set(env.LIMITS, m); }
  return m;
}

/** Dodaje inc do dziennego licznika; zwraca true, gdy przekroczyłoby to limit (wtedy nic nie dolicza). */
async function bump(env, prefix, inc, limit) {
  if (!env.LIMITS) return false;
  const key = prefix + ':' + new Date().toISOString().slice(0, 10);
  const mem = memFor(env);
  const now = Date.now();
  let c = mem.counters[key];
  if (!c) { c = mem.counters[key] = { n: 0, dirty: 0, readAt: 0, flushAt: 0 }; for (const k of Object.keys(mem.counters)) if (k !== key && k.startsWith(prefix + ':')) delete mem.counters[k]; }
  if (now - c.readAt > SYNC_MS) {
    c.readAt = now;
    try { const v = Number(await env.LIMITS.get(key)) || 0; c.n = Math.max(c.n, v + c.dirty); } catch { /* KV niedostępne – liczymy w pamięci */ }
  }
  if (c.n + inc > limit) return true;
  c.n += inc;
  c.dirty += inc;
  if (now - c.flushAt > SYNC_MS) {
    c.flushAt = now;
    try { await env.LIMITS.put(key, String(c.n), { expirationTtl: 60 * 60 * 48 }); c.dirty = 0; } catch { /* KV niedostępne */ }
  }
  return false;
}

async function overLimit(env, kind = 'd') {
  const limit = Number(cfg(env, kind === 't' ? 'TTS_DAILY_LIMIT' : 'DAILY_LIMIT')) || 600;
  return bump(env, kind, 1, limit);
}

/** Dzienny budżet znaków lektora: sprawdzany przed każdym płatnym nagraniem. */
async function overCharBudget(env, chars) {
  return bump(env, 'c', chars, Number(cfg(env, 'TTS_DAILY_CHARS')) || 20000);
}

/** Wyłącznik awaryjny: po STOP pośrednik nie wysyła nic do płatnych usług przez 6 godzin albo do wznowienia. */
const STOP_KEY = 'stop';
async function stopped(env) {
  if (!env.LIMITS) return false;
  const mem = memFor(env);
  const now = Date.now();
  if (mem.stopUntil > now) return true;
  if (now - mem.stopCheckedAt > 15000) {
    mem.stopCheckedAt = now;
    try { mem.stopKv = !!(await env.LIMITS.get(STOP_KEY)); } catch { /* KV niedostępne – zostaje ostatni stan */ }
  }
  return mem.stopKv;
}
async function setStopped(env, on) {
  if (!env.LIMITS) return;
  const mem = memFor(env);
  mem.stopUntil = on ? Date.now() + 6 * 3600e3 : 0;
  mem.stopKv = on;
  mem.stopCheckedAt = Date.now();
  try { if (on) await env.LIMITS.put(STOP_KEY, String(Date.now()), { expirationTtl: 6 * 3600 }); else await env.LIMITS.delete(STOP_KEY); } catch { /* KV niedostępne – działa w pamięci */ }
}

/** Strona wysyła skrót kodu dostępu (ten sam, którym odblokowuje ekrany), a nie sam kod. */
export async function codeHash(code) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('familiada-swieta:' + String(code).trim()));
  return Array.from(new Uint8Array(d), (b) => b.toString(16).padStart(2, '0')).join('');
}

const clip = (s, n) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);

/** Buduje polecenie dla modelu z opisu sytuacji przysłanego przez stronę. */
export function buildPrompt(task, data) {
  if (task === 'transcribe') {
    const mime = /^audio\/[a-z0-9.+-]+(;.*)?$/i.test(data.mime || '') ? String(data.mime).split(';')[0] : 'audio/webm';
    const audio = String(data.audio || '').replace(/[^A-Za-z0-9+/=]/g, '');
    return {
      system: 'Jesteś narzędziem do transkrypcji. Przepisujesz krótką odpowiedź gracza w teleturnieju, mówioną po polsku.',
      user: `Przepisz dokładnie, co powiedziała osoba w nagraniu${data.hint ? ` (kontekst: pytanie „${clip(data.hint, 160)}”)` : ''}. Zwróć wyłącznie przepisany tekst, bez komentarzy i bez cudzysłowów. Jeśli nic nie słychać, zwróć pusty tekst.`,
      audio: { mime, data: audio },
      maxTokens: 120,
    };
  }
  if (task === 'questions') {
    const players = (data.players || []).slice(0, 16).map((p) => `- ${clip(p.name, 30)}${p.age ? `, ${Number(p.age)} lat` : ''}${p.job ? `, zajęcie: ${clip(p.job, 60)}` : ''}${p.hobbies ? `, pasje: ${clip(p.hobbies, 80)}` : ''}${p.taboo ? ` (tabu: ${clip(p.taboo, 60)})` : ''}`).join('\n');
    const n = Math.max(3, Math.min(12, Number(data.count) || 8));
    const avoid = (data.avoid || []).slice(0, 40).map((q) => clip(q, 90)).join(' | ');
    return { system: QUESTIONS_PROMPT, user: `Gracze:\n${players || '- (brak danych)'}\n\nUłóż ${n} pytań: po jednym nawiązującym do każdego gracza (do zawodu albo pasji), resztę ogólnoświątecznych.${avoid ? `\nNie powtarzaj tych pytań: ${avoid}` : ''}`, json: true, maxTokens: 3500 };
  }
  // task === 'line'
  const lines = [];
  lines.push(`Sytuacja: ${clip(data.situation, 600)}`);
  if (data.player) {
    const p = data.player;
    lines.push(`Gracz: ${clip(p.name, 30)}${p.age ? `, ${Number(p.age)} lat` : ''}${p.job ? `, zajęcie: ${clip(p.job, 60)}` : ''}${p.city ? `, pochodzi z: ${clip(p.city, 60)}` : ''}${p.hobbies ? `, pasje: ${clip(p.hobbies, 80)}` : ''}${p.team ? `, drużyna: ${clip(p.team, 30)}` : ''}${p.taboo ? `. Tabu: ${clip(p.taboo, 60)}` : ''}`);
  }
  if (data.answer) lines.push(`Gracz właśnie powiedział: „${clip(data.answer, 200)}”`);
  if (data.teams) lines.push(`Drużyny i wynik: ${clip(data.teams, 300)}`);
  if (data.players) lines.push(`Wszyscy gracze: ${clip(data.players, 500)}`);
  if (data.recent?.length) lines.push(`Ostatnie kwestie (nie powtarzaj): ${data.recent.slice(-6).map((r) => clip(r, 160)).join(' | ')}`);
  if (data.player?.tone) lines.push(`Ton: ${clip(data.player.tone, 200)}`);
  lines.push(`Zadanie: ${clip(data.instruction || 'Powiedz jedną krótką, zabawną kwestię prowadzącego pasującą do sytuacji.', 480)}`);
  const long = data.length === 'long';
  return { system: KAROL, user: lines.join('\n'), json: false, maxTokens: long ? 400 : 220 };
}

async function withTimeout(promise, ms) {
  let t;
  return Promise.race([promise, new Promise((_, rej) => { t = setTimeout(() => rej(new Error('timeout')), ms); })]).finally(() => clearTimeout(t));
}

async function callGemini(env, p, ms) {
  if (!secret(env, 'GEMINI_API_KEY')) throw new Error('brak klucza Gemini');
  const body = {
    systemInstruction: { parts: [{ text: p.system }] },
    contents: [{ role: 'user', parts: [...(p.audio ? [{ inlineData: { mimeType: p.audio.mime, data: p.audio.data } }] : []), { text: p.user }] }],
    generationConfig: { maxOutputTokens: p.maxTokens, ...(p.json ? { responseMimeType: 'application/json' } : {}) },
  };
  const level = cfg(env, 'GEMINI_THINKING');
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${cfg(env, 'GEMINI_MODEL')}:generateContent`;
  const send = (b) => withTimeout(http(url, { method: 'POST', headers: { 'content-type': 'application/json', 'x-goog-api-key': secret(env, 'GEMINI_API_KEY') }, body: JSON.stringify(b) }), ms);
  let res = await send(level ? { ...body, generationConfig: { ...body.generationConfig, thinkingConfig: { thinkingLevel: level } } } : body);
  if (res.status === 400 && level) res = await send(body); // model bez obsługi poziomu myślenia
  if (!res.ok) throw new Error('Gemini HTTP ' + res.status);
  const d = await res.json();
  const text = (d.candidates?.[0]?.content?.parts || []).filter((x) => !x.thought).map((x) => x.text || '').join('');
  if (!text.trim()) throw new Error('Gemini: pusta odpowiedź');
  return { text, model: cfg(env, 'GEMINI_MODEL') };
}

async function callOpenRouter(env, p, ms, model) {
  if (!secret(env, 'OPENROUTER_API_KEY')) throw new Error('brak klucza OpenRouter');
  const res = await withTimeout(http('https://openrouter.ai/api/v1/chat/completions', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer ' + secret(env, 'OPENROUTER_API_KEY'), 'x-title': 'Familiada Swiateczna' },
    body: JSON.stringify({
      model,
      max_tokens: p.maxTokens,
      messages: [{ role: 'system', content: p.system }, { role: 'user', content: p.user }],
      ...(p.json ? { response_format: { type: 'json_object' } } : {}),
    }),
  }), ms);
  if (!res.ok) throw new Error('OpenRouter HTTP ' + res.status);
  const d = await res.json();
  const text = d.choices?.[0]?.message?.content || '';
  if (!text.trim()) throw new Error('OpenRouter: pusta odpowiedź');
  return { text, model: d.model || model };
}

/** Czyści kwestię do mowy: bez cudzysłowów wokół, bez znaczników, bez emotikonów. */
const TAG_OK = /^\[[a-z][a-z '-]{1,30}\]$/i;
/** Zostawia tylko znaczniki emocji w stylu [excited]; inne nawiasy kwadratowe usuwa razem z treścią. */
const keepTags = (t) => t.replace(/\[[^\]]{0,40}\]/g, (m) => (TAG_OK.test(m) ? m.toLowerCase() : ''));
export const stripTags = (t) => String(t || '').replace(/\[[a-z][a-z '-]{1,30}\]/gi, '').replace(/\s+([,.!?…])/g, '$1').replace(/\s{2,}/g, ' ').trim();

export function cleanLine(text) {
  let t = keepTags(String(text || '').replace(/```[\s\S]*?```/g, '').replace(/[*_#>`]/g, '').replace(/\p{Extended_Pictographic}/gu, ''));
  t = t.replace(/^\s*(Karol\s*:)\s*/i, '').replace(/\s+/g, ' ').trim();
  t = t.replace(/^["„“”']+|["„“”']+$/g, '').trim();
  return t.slice(0, 700);
}

export function parseQuestions(text) {
  const m = /\{[\s\S]*\}/.exec(String(text || ''));
  if (!m) throw new Error('brak JSON');
  const d = JSON.parse(m[0]);
  const qs = Array.isArray(d) ? d : d.questions;
  if (!Array.isArray(qs)) throw new Error('brak listy pytań');
  return qs;
}


// ——— Lektor ———
const MAX_TTS_TEXT = 600;

// Głosy innych gier niż Familiada: gra podaje nazwę w polu „voice”. Bez niej (albo z nieznaną nazwą) mówi głos Karola.
const VOICES = {
  guslarz: { // narrator „Mojej wioski”, ten sam głos co w zwiastunie: Arkadius - Old Storyteller
    eleven: 'O4uxPTtvgxrA0QCLHI1J', gemini: 'Algenib',
    style: 'Przeczytaj po polsku, niskim, chrapliwym głosem starego gawędziarza przy ognisku',
  },
};
function voiceFor(env, name) {
  if (Object.hasOwn(VOICES, String(name))) return VOICES[name];
  return {
    eleven: secret(env, 'ELEVEN_VOICE_ID') || DEFAULTS.ELEVEN_VOICE_ID, gemini: cfg(env, 'GEMINI_TTS_VOICE'),
    style: 'Przeczytaj po polsku, ciepło i z energią, jak prowadzący rodzinnego teleturnieju',
  };
}

/** Tekst do czytania: bez znaczników i emotikonów, przycięty. */
export function ttsText(t) {
  return String(t || '').replace(/[*_#>`]/g, '').replace(/\p{Extended_Pictographic}/gu, '').replace(/\s+/g, ' ').trim().slice(0, MAX_TTS_TEXT);
}

// Jakość wybierana w Ustawieniach gry: „best” albo „flash” (tańszy, szybszy).
// Eleven v4 rozumie znaczniki emocji ([excited], [laughs]…); gdy model odmówi, starszy model czyta tekst bez znaczników.
const ELEVEN_MODELS = { best: 'eleven_v4', flash: 'eleven_v4_turbo' };
const ELEVEN_FALLBACK = { best: 'eleven_multilingual_v2', flash: 'eleven_flash_v2_5' };
const elevenModel = (env, q) => env.ELEVEN_MODEL || ELEVEN_MODELS[q] || ELEVEN_MODELS.best;

async function ttsEleven(env, text, ms, quality, who) {
  const key = secret(env, 'ELEVENLABS_API_KEY');
  if (!key) throw new Error('brak klucza ElevenLabs');
  const voice = String(who.eleven).replace(/[^A-Za-z0-9]/g, '');
  const started = Date.now();
  const send = (model, t) => {
    const expressive = /v3|v4/.test(model);
    const body = {
      text: t,
      model_id: model,
      // Niższa stabilność = żywsza, bardziej emocjonalna interpretacja (v4 nie ma suwaka stylu).
      voice_settings: expressive ? { stability: 0.3, similarity_boost: 0.8, use_speaker_boost: true } : { stability: 0.4, similarity_boost: 0.8, style: 0.45, use_speaker_boost: true },
      // Kod języka przyjmują nowsze modele (v2.5, v3, v4); multilingual_v2 rozpoznaje polski sam.
      ...(/v2_5|v3|v4/.test(model) ? { language_code: 'pl' } : {}),
    };
    return withTimeout(http(`https://api.elevenlabs.io/v1/text-to-speech/${voice}?output_format=mp3_44100_128`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'audio/mpeg', 'xi-api-key': key },
      body: JSON.stringify(body),
    }), Math.max(1500, ms - (Date.now() - started)));
  };
  const model = elevenModel(env, quality);
  let res = await send(model, text);
  let used = model;
  if (!res.ok && res.status >= 400 && res.status < 500 && res.status !== 401 && res.status !== 429) {
    used = ELEVEN_FALLBACK[quality] || ELEVEN_FALLBACK.best;
    res = await send(used, stripTags(text));
  }
  if (!res.ok) throw new Error('ElevenLabs HTTP ' + res.status);
  const buf = await res.arrayBuffer();
  if (buf.byteLength < 200) throw new Error('ElevenLabs: pusty dźwięk');
  return { audio: buf, type: 'audio/mpeg', provider: /v4|v3/.test(used) ? 'elevenlabs-v4' : 'elevenlabs' };
}

/** PCM 16-bit mono → WAV (Gemini zwraca surowe próbki 24 kHz). */
export function pcmToWav(pcm, rate = 24000) {
  const out = new Uint8Array(44 + pcm.length);
  const v = new DataView(out.buffer);
  const str = (o, s) => { for (let i = 0; i < s.length; i++) out[o + i] = s.charCodeAt(i); };
  str(0, 'RIFF'); v.setUint32(4, 36 + pcm.length, true); str(8, 'WAVE'); str(12, 'fmt ');
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, rate, true);
  v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); str(36, 'data'); v.setUint32(40, pcm.length, true);
  out.set(pcm, 44);
  return out.buffer;
}

async function ttsGemini(env, text, ms, who) {
  const key = secret(env, 'GEMINI_API_KEY');
  if (!key) throw new Error('brak klucza Gemini');
  const res = await withTimeout(http(`https://generativelanguage.googleapis.com/v1beta/models/${cfg(env, 'GEMINI_TTS_MODEL')}:generateContent`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-goog-api-key': key },
    body: JSON.stringify({
      contents: [{ parts: [{ text: `${who.style}: ${text}` }] }],
      generationConfig: { responseModalities: ['AUDIO'], speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: who.gemini } } } },
    }),
  }), ms);
  if (!res.ok) throw new Error('Gemini TTS HTTP ' + res.status);
  const d = await res.json();
  const part = (d.candidates?.[0]?.content?.parts || []).find((x) => x.inlineData?.data);
  if (!part) throw new Error('Gemini TTS: brak dźwięku');
  const rate = Number(/rate=(\d+)/.exec(part.inlineData.mimeType || '')?.[1]) || 24000;
  const pcm = Uint8Array.from(atob(part.inlineData.data), (c) => c.charCodeAt(0));
  return { audio: pcmToWav(pcm, rate), type: 'audio/wav', provider: 'gemini' };
}

async function cacheKey(env, text, quality, who) {
  const id = [cfg(env, 'TTS_PROVIDERS'), elevenModel(env, quality), who.eleven, who.gemini, text].join('|');
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(id));
  return 'https://tts.cache/' + Array.from(new Uint8Array(d), (b) => b.toString(16).padStart(2, '0')).join('');
}

async function handleTts(request, env, ok) {
  const raw = await request.text();
  if (raw.length > 4000) return json({ error: 'Za duże zapytanie.' }, 413, ok);
  let body;
  try { body = JSON.parse(raw); } catch { return json({ error: 'Zły JSON.' }, 400, ok); }
  const text = ttsText(body.text);
  if (!text) return json({ error: 'Pusty tekst.' }, 400, ok);
  const headers = (type, provider) => ({ 'content-type': type, 'access-control-allow-origin': ok, 'access-control-expose-headers': 'x-tts-provider', 'x-tts-provider': provider, 'cache-control': 'public, max-age=2592000', vary: 'origin' });
  // Ten sam tekst (np. pytanie, powtarzająca się kwestia) nie kosztuje drugi raz: nagranie trafia do KV
  // (na workers.dev pamięć podręczna Cloudflare nie działa), przechowywane 30 dni.
  const quality = ELEVEN_MODELS[body.quality] ? body.quality : '';
  const who = voiceFor(env, body.voice);
  const ck = 'a:' + (await cacheKey(env, text, quality, who)).split('/').pop();
  if (env.LIMITS) {
    const hit = await env.LIMITS.getWithMetadata(ck, 'arrayBuffer').catch(() => null);
    if (hit?.value) return new Response(hit.value, { headers: headers(hit.metadata?.type || 'audio/mpeg', (hit.metadata?.provider || '') + '-cache') });
  }
  if (await overCharBudget(env, text.length) || await overLimit(env, 't')) return json({ error: 'Dzienny limit lektora wyczerpany.' }, 429, ok);
  const errors = [];
  for (const prov of String(cfg(env, 'TTS_PROVIDERS')).split(',').map((x) => x.trim())) {
    try {
      let r;
      if (prov === 'elevenlabs') { if (!secret(env, 'ELEVENLABS_API_KEY')) continue; r = await ttsEleven(env, text, 10000, quality, who); }
      else if (prov === 'gemini') r = await ttsGemini(env, stripTags(text), 15000, who);
      else continue;
      if (env.LIMITS) await env.LIMITS.put(ck, r.audio, { expirationTtl: 60 * 60 * 24 * 30, metadata: { type: r.type, provider: r.provider } }).catch(() => {});
      return new Response(r.audio, { headers: headers(r.type, r.provider) });
    } catch (e) {
      errors.push(`${prov}: ${e.message}`);
    }
  }
  return json({ error: 'Lektor niedostępny.', details: errors }, 502, ok);
}

/** Whisper (Cloudflare Workers AI): ok. 10 tys. darmowych „neuronów” dziennie ≈ 200 minut nagrań. */
export async function transcribeWhisper(env, data) {
  const audio = String(data.audio || '').replace(/[^A-Za-z0-9+/=]/g, '');
  if (!audio) return '';
  const r = await withTimeout(env.AI.run('@cf/openai/whisper-large-v3-turbo', {
    audio,
    language: 'pl',
    task: 'transcribe',
    vad_filter: true,
    ...(data.hint ? { initial_prompt: `Odpowiedź w teleturnieju na pytanie: ${clip(data.hint, 160)}` } : {}),
  }), 12000);
  return cleanLine(r?.text || '').slice(0, 200);
}

// Test „czy to człowiek” (Cloudflare Turnstile) ze strony wyboru gier. Nie zależy od STOP ani limitów AI.
async function handleHuman(request, env, ok) {
  const key = secret(env, 'TURNSTILE_SECRET_KEY');
  if (!key) return json({ error: 'Brak klucza Turnstile.' }, 503, ok);
  const raw = await request.text();
  let token = '';
  try { token = raw.length < 4000 ? JSON.parse(raw).token : ''; } catch { /* zły JSON */ }
  if (typeof token !== 'string' || !token || token.length > 2048) return json({ error: 'Brak potwierdzenia.' }, 400, ok);
  try {
    const r = await withTimeout(http('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ secret: key, response: token }),
    }), 8000);
    const d = await r.json();
    if ((d['error-codes'] || []).some((c) => /secret|internal/.test(c))) return json({ error: 'Turnstile: ' + d['error-codes'].join(', ') }, 502, ok);
    return json({ human: d.success === true }, 200, ok);
  } catch { return json({ error: 'Turnstile nie odpowiada.' }, 502, ok); }
}

// ——— Zdjęcia po finale: Grand Prix, MVP i 3 zdjęcia zwycięskiej drużyny (Jan 26.12) ———
// Strona wysyła tylko rodzaj zdjęcia, drużyny i selfie; opis (prompt) składa Worker, więc nie da się
// zlecić tu dowolnego obrazka. Gotowe zdjęcie trafia do KV na 7 dni pod losowym id (bez imion).
const SWEATER = { A: 'green', B: 'red' };
const SCENES = {
  gp: 'a single person proudly holding the trophy with both hands, smiling at the camera, on a glittering TV game show stage with golden lights, light confetti in the air. Waist-up portrait.',
  mvp: 'a single person raising the trophy above their head in triumph, laughing, on a glittering TV game show stage with golden lights and sparkles. Waist-up portrait.',
  team0: 'the whole group standing side by side on a TV game show stage at the end of the show, all waving to the camera and smiling, the trophy on a pedestal in front of them, golden lights and confetti.',
  team1: 'the whole group cheering and jumping with joy, one of them lifting the trophy, everyone celebrating together on a TV game show stage with golden confetti falling.',
  team2: 'the whole group posing close together for a happy souvenir photo, arms around each other, the trophy held in the middle, warm Christmas lights and a decorated Christmas tree behind them.',
  final: 'the final moment of the show with BOTH teams together on a glittering TV game show stage, golden lights, confetti, a decorated Christmas tree.',
};
// Jan 26.12 22:40: jedno zdjęcie obu drużyn – wygrani trzymają puchar, przegrani klaszczą;
// przegrani 2. raz z rzędu (rewanż) mają skwaszone miny, za 3. razem płaczą (komicznie).
const LOSER_MOOD = [
  'The losing team stands next to them and applauds the winners, smiling like good sports.',
  'The losing team stands next to them and applauds half-heartedly: they lost for the second time in a row, so they look sad and sulky, with sour, crooked faces and pouting lips (funny, not dramatic).',
  'The losing team stands next to them still clapping, but they lost for the third time in a row, so they are comically crying, with big tears, trembling lips and one wiping eyes with a sweater sleeve (light-hearted and funny, not tragic).',
];
function finalPrompt(people, win, streak) {
  const lose = win === 'A' ? 'B' : 'A';
  const who = people.map((p, i) => `Person ${i + 1} (reference photo ${i + 1}) is on the ${p.team === win ? 'WINNING' : 'LOSING'} team and wears a knitted Christmas sweater in ${SWEATER[p.team]} with a white Christmas pattern.`).join(' ');
  const nw = people.filter((p) => p.team === win).length;
  return [
    'Photorealistic photograph, like a real press photo from a Polish Christmas family TV quiz show. Natural skin, real fabric, real lighting, no illustration, no cartoon, no 3D render look. Wide landscape shot, everyone fully visible from the waist up, faces clearly visible.',
    `Scene: ${SCENES.final}`,
    `There are exactly ${people.length} people in the photo: ${nw} on the winning team in ${SWEATER[win]} sweaters and ${people.length - nw} on the losing team in ${SWEATER[lose]} sweaters. Keep each person's face, age, hair and identity exactly as in their reference photo. If a reference photo shows accessories (hat, glasses, headband, tiara, antlers, scarf, beard, ears, bow tie or other decorations), the same person wears exactly those accessories. If a reference photo shows an animal, it appears as that real animal with the same accessories.`,
    `The winning team stands in the centre, cheering with joy and holding the trophy together. ${LOSER_MOOD[Math.min(2, Math.max(0, streak - 1))]}`,
    who,
    'The trophy must look exactly like the trophy in the last reference image: gold cup with two handles, gold star on top, red ribbon with the word FAMILIADA, snowflake, green marble base with a gold plaque FAMILIADA ŚWIĄTECZNA. Only the winning team holds it.',
    'No other text, no logos, no watermarks.',
  ].join('\n');
}
function imagePrompt(kind, people) {
  const who = people.map((p, i) => `Person ${i + 1} (reference photo ${i + 1}) wears a knitted Christmas sweater in ${SWEATER[p.team] || 'red'} with a white Christmas pattern.`).join(' ');
  return [
    'Photorealistic photograph, like a real press photo from a Polish Christmas family TV quiz show. Natural skin, real fabric, real lighting, no illustration, no cartoon, no 3D render look.',
    `Scene: ${SCENES[kind]}`,
    `There are exactly ${people.length} ${people.length === 1 ? 'person' : 'people'} in the photo. Keep each person's face, age, hair and identity exactly as in their reference photo. If a reference photo shows accessories (hat, glasses, headband, antlers, scarf, beard, ears or other decorations), the same person wears exactly those accessories in the photo.`,
    who,
    'The trophy must look exactly like the trophy in the last reference image: gold cup with two handles, gold star on top, red ribbon with the word FAMILIADA, snowflake, green marble base with a gold plaque FAMILIADA ŚWIĄTECZNA.',
    'No other text, no logos, no watermarks. Everyone looks happy and natural.',
  ].join('\n');
}
let trophyCache = null;
async function trophy(env) {
  if (trophyCache) return trophyCache;
  const res = await withTimeout(http(cfg(env, 'TROPHY_URL')), 8000);
  if (!res.ok) throw new Error('brak zdjęcia pucharu');
  const buf = new Uint8Array(await res.arrayBuffer());
  let bin = '';
  for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
  trophyCache = { mime: 'image/jpeg', data: btoa(bin) };
  return trophyCache;
}
function inlinePhoto(dataUrl) {
  const m = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/.exec(String(dataUrl || ''));
  return m && m[2].length < 400000 ? { mime_type: m[1], data: m[2] } : null;
}
async function handleImage(request, env, ok) {
  const raw = await request.text();
  if (raw.length > MAX_IMAGE_BODY) return json({ error: 'Za duże zapytanie.' }, 413, ok);
  let body;
  try { body = JSON.parse(raw); } catch { return json({ error: 'Zły JSON.' }, 400, ok); }
  const kind = String(body.kind || '');
  if (!SCENES[kind]) return json({ error: 'Nieznany rodzaj zdjęcia.' }, 400, ok);
  const people = (Array.isArray(body.people) ? body.people : []).slice(0, kind === 'final' ? 12 : kind.startsWith('team') ? 8 : 1)
    .map((p) => ({ team: p?.team === 'B' ? 'B' : 'A', photo: inlinePhoto(p?.photo) })).filter((p) => p.photo);
  if (!people.length) return json({ error: 'Brak selfie.' }, 400, ok);
  const win = body.win === 'B' ? 'B' : 'A';
  const streak = Math.min(3, Math.max(1, Math.floor(Number(body.streak)) || 1));
  if (await bump(env, 'i', 1, Number(cfg(env, 'IMAGE_DAILY_LIMIT')) || 40)) return json({ error: 'Dzienny limit zdjęć wyczerpany.' }, 429, ok);
  let cup;
  try { cup = await trophy(env); } catch { cup = null; }
  const prompt = kind === 'final' ? finalPrompt(people, win, streak) : imagePrompt(kind, people);
  const ratio = kind === 'final' ? '16:9' : kind.startsWith('team') ? '3:2' : '4:5';
  const errs = [];
  for (const prov of String(cfg(env, 'IMAGE_PROVIDERS')).split(',').map((x) => x.trim())) {
    try {
      const img = prov === 'elevenlabs' ? await imageEleven(env, prompt, people, cup, ratio) : prov === 'gemini' ? await imageGemini(env, prompt, people, cup, ratio) : null;
      if (!img) continue;
      const id = [...crypto.getRandomValues(new Uint8Array(12))].map((b) => b.toString(16).padStart(2, '0')).join('');
      if (img.bytes) { // ElevenLabs: gotowy plik – w KV jako bajty, strona pobiera go przez /img
        if (env.LIMITS) await env.LIMITS.put('img:' + id, img.bytes, { expirationTtl: 7 * 86400, metadata: { mime: img.mime, raw: 1 } });
        return json({ ok: true, id, mime: img.mime, provider: prov }, 200, ok);
      }
      if (env.LIMITS) { try { await env.LIMITS.put('img:' + id, JSON.stringify({ mime: img.mime, data: img.data }), { expirationTtl: 7 * 86400 }); } catch { /* KV pełne – zdjęcie tylko na TV */ } }
      return json({ ok: true, id, mime: img.mime, data: img.data, provider: prov }, 200, ok);
    } catch (e) { errs.push(`${prov}: ${e.message || e}`); }
  }
  return json({ error: errs.join(' | ') || 'brak dostawcy zdjęć' }, 502, ok);
}
async function imageGemini(env, prompt, people, cup, ratio) {
  const key = secret(env, 'GEMINI_API_KEY2') || secret(env, 'GEMINI_API_KEY'); // Jan 26.12: płatny klucz do zdjęć jako GEMINI_API_KEY2
  if (!key) return null;
  const parts = [{ text: prompt }, ...people.map((p) => ({ inline_data: p.photo }))];
  if (cup) parts.push({ inline_data: { mime_type: cup.mime, data: cup.data } });
  const payload = { contents: [{ role: 'user', parts }], generationConfig: { responseModalities: ['IMAGE'], imageConfig: { aspectRatio: ratio } } };
  let lastErr = 'brak odpowiedzi';
  for (const model of String(cfg(env, 'IMAGE_MODELS')).split(',').map((x) => x.trim()).filter(Boolean)) {
    const res = await withTimeout(http(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-goog-api-key': key }, body: JSON.stringify(payload) }), 90000);
    const d = await res.json().catch(() => ({}));
    if (!res.ok) { lastErr = d.error?.message || 'HTTP ' + res.status; if (res.status === 404 || res.status === 400) continue; break; }
    const img = (d.candidates?.[0]?.content?.parts || []).map((x) => x.inlineData || x.inline_data).find((x) => x?.data);
    if (img) return { mime: img.mimeType || img.mime_type || 'image/png', data: img.data };
    lastErr = 'model nie oddał obrazu';
  }
  throw new Error(lastErr.slice(0, 200));
}
async function imageEleven(env, prompt, people, cup, ratio) {
  const key = secret(env, 'ELEVENLABS_API_KEY');
  if (!key) return null;
  const images = people.map((p) => ({ type: 'inline_base64', content_base64: p.photo.data, mime_type: p.photo.mime_type }));
  if (cup) images.push({ type: 'inline_base64', content_base64: cup.data, mime_type: cup.mime });
  const h = { 'content-type': 'application/json', 'xi-api-key': key };
  const res = await withTimeout(http('https://api.elevenlabs.io/v1/flows/image', { method: 'POST', headers: h, body: JSON.stringify({ model_id: cfg(env, 'ELEVEN_IMAGE_MODEL'), prompt, aspect_ratio: ratio === '4:5' ? '3:4' : ratio === '16:9' ? '16:9' : '4:3', images }) }), 20000);
  const d = await res.json().catch(() => ({}));
  if (!res.ok || !d.id) throw new Error((d.detail?.message || d.detail || d.error || 'HTTP ' + res.status).toString().slice(0, 200));
  const until = Date.now() + 100000;
  while (Date.now() < until) {
    await new Promise((r) => setTimeout(r, 3000));
    const g = await (await withTimeout(http('https://api.elevenlabs.io/v1/flows/image/' + d.id, { headers: { 'xi-api-key': key } }), 10000)).json().catch(() => ({}));
    if (g.status === 'failed') throw new Error(g.error_message || g.failure_reason || 'nie udało się');
    if (g.status === 'completed' && g.content_url) {
      const f = await withTimeout(http(g.content_url), 20000);
      if (!f.ok) throw new Error('pobranie zdjęcia: HTTP ' + f.status);
      return { mime: g.content_mime_type || f.headers.get('content-type') || 'image/png', bytes: await f.arrayBuffer() };
    }
  }
  throw new Error('za długo');
}
// Jan 26.12: TV wysyła selfie graczy z ostatniej gry, żeby Claude zrobił z nich zdjęcia w przeglądarce.
// Paczka leży 24 h pod losowym 6-znakowym kodem, który widać tylko na TV.
async function handleSelfies(request, env, ok, put) {
  if (!env.LIMITS) return json({ error: 'Brak KV.' }, 503, ok);
  const raw = await request.text();
  if (raw.length > MAX_IMAGE_BODY * 2) return json({ error: 'Za duże zapytanie.' }, 413, ok);
  let body;
  try { body = JSON.parse(raw); } catch { return json({ error: 'Zły JSON.' }, 400, ok); }
  if (!put) {
    const code = String(body.code || '').toLowerCase();
    if (!/^[a-z0-9]{6}$/.test(code)) return json({ error: 'not found' }, 404, ok);
    const v = await env.LIMITS.get('sel:' + code);
    return v ? new Response(v, { headers: { 'content-type': 'application/json', 'access-control-allow-origin': ok, vary: 'origin' } }) : json({ error: 'Paczka wygasła.' }, 404, ok);
  }
  const people = (Array.isArray(body.people) ? body.people : []).slice(0, 16)
    .map((p) => ({ name: String(p?.name || '').slice(0, 40), team: p?.team === 'B' ? 'B' : p?.team === 'A' ? 'A' : '', photo: inlinePhoto(p?.photo) ? String(p.photo) : null }))
    .filter((p) => p.photo);
  if (!people.length) return json({ error: 'Brak selfie.' }, 400, ok);
  const abc = 'abcdefghjkmnpqrstuvwxyz23456789';
  const code = [...crypto.getRandomValues(new Uint8Array(6))].map((b) => abc[b % abc.length]).join('');
  const m = body.meta && typeof body.meta === 'object' ? body.meta : {};
  const meta = Object.fromEntries(['winner', 'gp', 'mvp', 'teamA', 'teamB', 'score'].map((k) => [k, String(m[k] ?? '').slice(0, 80)]));
  await env.LIMITS.put('sel:' + code, JSON.stringify({ at: Date.now(), meta, people }), { expirationTtl: 86400 });
  return json({ ok: true, code, count: people.length }, 200, ok);
}
async function handleImg(request, env, ok) {
  let body;
  try { body = JSON.parse(await request.text()); } catch { return json({ error: 'Zły JSON.' }, 400, ok); }
  const id = String(body.id || '');
  if (!/^[0-9a-f]{24}$/.test(id) || !env.LIMITS) return json({ error: 'not found' }, 404, ok);
  const hit = await env.LIMITS.getWithMetadata('img:' + id, 'arrayBuffer').catch(() => null);
  if (!hit?.value) return json({ error: 'Zdjęcie wygasło.' }, 404, ok);
  if (hit.metadata?.raw) return new Response(hit.value, { headers: { 'content-type': hit.metadata.mime || 'image/png', 'access-control-allow-origin': ok, vary: 'origin', 'cache-control': 'private, max-age=604800' } });
  return json({ ok: true, ...JSON.parse(new TextDecoder().decode(hit.value)) }, 200, ok);
}

export async function handle(request, env, fetchImpl) {
  if (fetchImpl) http = fetchImpl;
  const origin = request.headers.get('origin');
  const ok = allowedOrigin(env, origin);
  if (request.method === 'OPTIONS') return ok ? json({}, 200, ok) : json({ error: 'origin' }, 403);
  if (!ok) return json({ error: 'Niedozwolony adres strony.' }, 403);
  const url = new URL(request.url);
  if (request.method === 'GET' && url.pathname === '/health') {
    return json({ ok: true, providers: String(cfg(env, 'PROVIDERS')).split(','), gemini: !!secret(env, 'GEMINI_API_KEY'), elevenlabs: !!secret(env, 'ELEVENLABS_API_KEY'), whisper: !!env.AI, voice: secret(env, 'ELEVEN_VOICE_ID') ? 'własny' : 'domyślny', openrouter: !!secret(env, 'OPENROUTER_API_KEY'), code: !!secret(env, 'ACCESS_CODE'), turnstile: !!secret(env, 'TURNSTILE_SECRET_KEY') }, 200, ok);
  }
  if (request.method !== 'POST' || !['/ai', '/tts', '/stop', '/resume', '/human', '/image', '/img', '/selfies', '/selfies-get'].includes(url.pathname)) return json({ error: 'not found' }, 404, ok);
  const code = secret(env, 'ACCESS_CODE');
  if (code && request.headers.get('x-familiada-code') !== await codeHash(code)) return json({ error: 'Zły kod dostępu.' }, 401, ok);
  if (url.pathname === '/human') return handleHuman(request, env, ok);
  if (url.pathname === '/stop') { await setStopped(env, true); return json({ ok: true, stopped: true }, 200, ok); }
  if (url.pathname === '/resume') { await setStopped(env, false); return json({ ok: true, stopped: false }, 200, ok); }
  if (await stopped(env)) return json({ error: 'Zatrzymano przyciskiem STOP.' }, 423, ok);
  if (url.pathname === '/tts') return handleTts(request, env, ok);
  if (url.pathname === '/image') return handleImage(request, env, ok);
  if (url.pathname === '/img') return handleImg(request, env, ok);
  if (url.pathname === '/selfies' || url.pathname === '/selfies-get') return handleSelfies(request, env, ok, url.pathname === '/selfies');
  const raw = await request.text();
  if (raw.length > MAX_AUDIO_BODY || (raw.length > MAX_BODY && !raw.includes('"task":"transcribe"'))) return json({ error: 'Za duże zapytanie.' }, 413, ok);
  let body;
  try { body = JSON.parse(raw); } catch { return json({ error: 'Zły JSON.' }, 400, ok); }
  const task = ['questions', 'transcribe'].includes(body.task) ? body.task : 'line';
  if (await overLimit(env)) return json({ error: 'Dzienny limit AI wyczerpany – Karol mówi z szablonów.' }, 429, ok);

  // Mowa na tekst: najpierw darmowy Whisper z Cloudflare Workers AI (wiązanie „AI”), potem Gemini.
  if (task === 'transcribe' && env.AI) {
    try {
      const text = await transcribeWhisper(env, body.data || {});
      if (text) return json({ text, provider: 'whisper', model: 'whisper-large-v3-turbo' }, 200, ok);
    } catch { /* zapas: Gemini poniżej */ }
  }
  const p = buildPrompt(task, body.data || {});
  const ms = task === 'questions' ? 45000 : task === 'transcribe' ? 12000 : 8000;
  const errors = [];
  // Na żywo (kwestie) pomijamy darmowy router – bywa wolny; przy pytaniach czas nie jest krytyczny.
  const chain = String(cfg(env, 'PROVIDERS')).split(',').map((s) => s.trim())
    .filter((x) => task === 'questions' || x !== 'openrouter-free')
    .filter((x) => task !== 'transcribe' || x === 'gemini'); // nagrania obsługuje tylko Gemini
  for (const prov of chain) {
    try {
      let r;
      if (prov === 'gemini') r = await callGemini(env, p, ms);
      else if (prov === 'openrouter-free') r = await callOpenRouter(env, p, ms, cfg(env, 'OPENROUTER_FREE_MODEL'));
      else if (prov === 'openrouter') r = await callOpenRouter(env, p, ms, cfg(env, 'OPENROUTER_MODEL'));
      else continue;
      if (task === 'questions') return json({ questions: parseQuestions(r.text), provider: prov, model: r.model }, 200, ok);
      if (task === 'transcribe') return json({ text: cleanLine(r.text).slice(0, 200), provider: prov, model: r.model }, 200, ok);
      const text = cleanLine(r.text);
      if (!text) throw new Error('pusta kwestia');
      return json({ text, provider: prov, model: r.model }, 200, ok);
    } catch (e) {
      errors.push(`${prov}: ${e.message}`);
    }
  }
  return json({ error: 'Żaden dostawca AI nie odpowiedział.', details: errors }, 502, ok);
}

export default { fetch: (request, env) => handle(request, env) };
