import test from 'node:test';
import assert from 'node:assert/strict';
import { handle, cleanLine, buildPrompt } from '../../worker/src/index.js';

const env = { GEMINI_API_KEY: 'g', OPENROUTER_API_KEY: 'o', ACCESS_CODE: '7309' };
const HASH = 'fe54ce07a18b1cf710c8ac822c198a337d890039cca73e9252b427e189b77738';
const req = (body, { origin = 'https://prografit.pl', code = HASH, path = '/ai' } = {}) => new Request('https://w.example' + path, {
  method: 'POST', headers: { origin, 'x-familiada-code': code, 'content-type': 'application/json' }, body: JSON.stringify(body),
});
const reply = (status, data) => async () => new Response(JSON.stringify(data), { status });

test('worker: obca strona i zły kod są odrzucane', async () => {
  assert.equal((await handle(req({ task: 'line' }, { origin: 'https://evil.example' }), env, reply(200, {}))).status, 403);
  assert.equal((await handle(req({ task: 'line' }, { code: '0000' }), env, reply(200, {}))).status, 401);
});

test('worker: Gemini odpowiada, kwestia oczyszczona; klucz nie trafia do odpowiedzi', async () => {
  let seen;
  const f = async (url, init) => { seen = { url, init }; return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: 'Karol: „Brawo, Halina! 🎉 **Strzał** w dziesiątkę.”' }] } }] })); };
  const r = await handle(req({ task: 'line', data: { situation: 'trafienie', player: { name: 'Halina', job: 'pielęgniarka' } } }), env, f);
  const d = await r.json();
  assert.equal(r.status, 200);
  assert.equal(d.text, 'Brawo, Halina! Strzał w dziesiątkę.');
  assert.equal(d.provider, 'gemini');
  assert.match(seen.url, /gemini-3-flash-preview:generateContent$/);
  assert.equal(seen.init.headers['x-goog-api-key'], 'g');
  assert.ok(!JSON.stringify(d).includes('"g"'));
});

test('worker: gdy Gemini zawiedzie, kwestię daje płatny OpenRouter (darmowy pomijany na żywo)', async () => {
  const calls = [];
  const f = async (url, init) => {
    calls.push(url.includes('openrouter') ? JSON.parse(init.body).model : 'gemini');
    if (!url.includes('openrouter')) return new Response('{}', { status: 503 });
    return new Response(JSON.stringify({ choices: [{ message: { content: 'Uwaga, przejęcie!' } }], model: 'deepseek/deepseek-v3.2' }));
  };
  const d = await (await handle(req({ task: 'line', data: { situation: 'x' } }), env, f)).json();
  assert.equal(d.text, 'Uwaga, przejęcie!');
  assert.deepEqual(calls, ['gemini', 'deepseek/deepseek-v3.2']);
});

test('worker: pytania – darmowy OpenRouter jako drugi, wynik to lista pytań', async () => {
  const q = { questions: [{ question: 'Co pielęgniarka mówi najczęściej?', category: 'praca', answers: [{ text: 'proszę oddychać', points: 30 }] }] };
  const f = async (url, init) => (url.includes('openrouter') && JSON.parse(init.body).model === 'openrouter/free'
    ? new Response(JSON.stringify({ choices: [{ message: { content: '```json\n' + JSON.stringify(q) + '\n```' } }] }))
    : new Response('{}', { status: 500 }));
  const d = await (await handle(req({ task: 'questions', data: { players: [{ name: 'Halina', job: 'pielęgniarka' }], count: 5 } }), env, f)).json();
  assert.equal(d.provider, 'openrouter-free');
  assert.equal(d.questions[0].question, 'Co pielęgniarka mówi najczęściej?');
});

test('worker: polecenia zawierają profil i zakaz powtórek', () => {
  const p = buildPrompt('line', { situation: 's', player: { name: 'Ola', hobbies: 'konie', taboo: 'waga' }, recent: ['stary żart'] });
  assert.match(p.user, /Ola/); assert.match(p.user, /konie/); assert.match(p.user, /Tabu: waga/); assert.match(p.user, /stary żart/);
  assert.equal(cleanLine('„Cześć!” 😀'), 'Cześć!');
});

test('worker: przyjmuje sekrety wpisane pod innymi nazwami (access_code, Gemini-API-Key, open_route)', async () => {
  const env2 = { access_code: '7309', 'Gemini-API-Key': 'g2', open_route: 'o2' };
  let key;
  const f = async (url, init) => { key = init.headers['x-goog-api-key']; return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: 'Hej!' }] } }] })); };
  const ok = await handle(req({ task: 'line', data: { situation: 's' } }), env2, f);
  assert.equal(ok.status, 200);
  assert.equal(key, 'g2');
  assert.equal((await handle(req({ task: 'line' }, { code: 'zly' }), env2, f)).status, 401);
});

test('worker: transkrypcja nagrania – tylko Gemini, nagranie jako inlineData', async () => {
  let body;
  const f = async (url, init) => { body = JSON.parse(init.body); return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: '„Karp.”' }] } }] })); };
  const r = await handle(req({ task: 'transcribe', data: { mime: 'audio/mp4', audio: 'AAAA'.repeat(5000), hint: 'Co jemy w Wigilię?' } }), env, f);
  const d = await r.json();
  assert.equal(d.text, 'Karp.');
  assert.equal(body.contents[0].parts[0].inlineData.mimeType, 'audio/mp4');
});

test('lektor: ElevenLabs zwraca mp3, klucz tylko w nagłówku do ElevenLabs', async () => {
  let seen;
  const f = async (url, init) => { seen = { url, init }; return new Response(new Uint8Array(1000), { headers: { 'content-type': 'audio/mpeg' } }); };
  const r = await handle(req({ text: 'Witam państwa! 🎄 Pytanie: co jemy w Wigilię?' }, { path: '/tts' }), { ...env, ELEVENLABS_API_KEY: 'e' }, f);
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('content-type'), 'audio/mpeg');
  assert.equal(r.headers.get('x-tts-provider'), 'elevenlabs-v4');
  assert.match(seen.url, /api\.elevenlabs\.io\/v1\/text-to-speech\/[A-Za-z0-9]+\?output_format=mp3/);
  assert.equal(seen.init.headers['xi-api-key'], 'e');
  const b = JSON.parse(seen.init.body);
  assert.equal(b.text, 'Witam państwa! Pytanie: co jemy w Wigilię?');
  assert.equal(b.model_id, 'eleven_v4');
  assert.equal(b.language_code, 'pl');
  assert.ok(b.voice_settings.stability <= 0.35, 'ekspresyjne ustawienia głosu');
});

test('lektor: znaczniki emocji idą do v4; gdy v4 odmówi, starszy model czyta tekst bez znaczników', async () => {
  const bodies = [];
  const f = async (url, init) => { const b = JSON.parse(init.body); bodies.push(b); return b.model_id === 'eleven_v4' ? new Response('{}', { status: 400 }) : new Response(new Uint8Array(1000)); };
  const r = await handle(req({ text: '[excited] Jest! [laughs] Brawo!' }, { path: '/tts' }), { ...env, ELEVENLABS_API_KEY: 'e' }, f);
  assert.equal(r.status, 200);
  assert.equal(bodies[0].text, '[excited] Jest! [laughs] Brawo!');
  assert.equal(bodies[1].model_id, 'eleven_multilingual_v2');
  assert.equal(bodies[1].text, 'Jest! Brawo!');
  assert.equal(r.headers.get('x-tts-provider'), 'elevenlabs');
});

test('cleanLine zostawia znaczniki emocji, usuwa inne nawiasy kwadratowe', () => {
  assert.equal(cleanLine('[Excited] Brawo! [tu imię] Jest!'), '[excited] Brawo! Jest!');
});

test('lektor: bez klucza ElevenLabs (albo po błędzie) mówi Gemini TTS jako WAV', async () => {
  const pcm = btoa(String.fromCharCode(...new Uint8Array(480)));
  const urls = [];
  const f = async (url) => {
    urls.push(url);
    if (url.includes('elevenlabs')) return new Response('{}', { status: 401 });
    return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ inlineData: { mimeType: 'audio/L16;codec=pcm;rate=24000', data: pcm } }] } }] }));
  };
  const r = await handle(req({ text: 'Brawo!' }, { path: '/tts' }), { ...env, ELEVENLABS_API_KEY: 'e' }, f);
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('content-type'), 'audio/wav');
  const buf = new Uint8Array(await r.arrayBuffer());
  assert.equal(String.fromCharCode(...buf.slice(0, 4)), 'RIFF');
  assert.equal(buf.length, 44 + 480);
  assert.ok(urls[1].includes('gemini-2.5-flash-preview-tts'));
  const r2 = await handle(req({ text: 'Brawo!' }, { path: '/tts', code: '0000' }), env, f);
  assert.equal(r2.status, 401);
});

test('lektor: tryb oszczędny wybiera model Flash z kodem języka', async () => {
  let b;
  const f = async (url, init) => { b = JSON.parse(init.body); return new Response(new Uint8Array(1000)); };
  await handle(req({ text: 'Brawo!', quality: 'flash' }, { path: '/tts' }), { ...env, ELEVENLABS_API_KEY: 'e' }, f);
  assert.equal(b.model_id, 'eleven_v4_turbo');
  assert.equal(b.language_code, 'pl');
  await handle(req({ text: 'Brawo!', quality: 'cokolwiek' }, { path: '/tts' }), { ...env, ELEVENLABS_API_KEY: 'e' }, f);
  assert.equal(b.model_id, 'eleven_v4');
});

test('lektor: drugi raz ten sam tekst z pamięci (KV), bez płacenia dostawcy', async () => {
  const store = new Map();
  const LIMITS = {
    get: async (k) => store.get(k)?.v ?? null,
    put: async (k, v, o = {}) => { store.set(k, { v, m: o.metadata }); },
    getWithMetadata: async (k) => (store.has(k) ? { value: store.get(k).v, metadata: store.get(k).m } : { value: null, metadata: null }),
  };
  let calls = 0;
  const f = async () => { calls++; return new Response(new Uint8Array(1000)); };
  const e2 = { ...env, ELEVENLABS_API_KEY: 'e', LIMITS };
  const r1 = await handle(req({ text: 'Pytanie: co jemy w Wigilię?' }, { path: '/tts' }), e2, f);
  const r2 = await handle(req({ text: 'Pytanie: co jemy w Wigilię?' }, { path: '/tts' }), e2, f);
  assert.equal(calls, 1);
  assert.equal(r1.headers.get('x-tts-provider'), 'elevenlabs-v4');
  assert.equal(r2.headers.get('x-tts-provider'), 'elevenlabs-v4-cache');
  assert.equal((await r2.arrayBuffer()).byteLength, 1000);
  await handle(req({ text: 'Pytanie: co jemy w Wigilię?', quality: 'flash' }, { path: '/tts' }), e2, f);
  assert.equal(calls, 2, 'inna jakość = osobne nagranie');
});

test('lektor: identyfikator głosu z ręcznie nazwanej zmiennej (np. „voice id”)', async () => {
  let url;
  const f = async (u) => { url = u; return new Response(new Uint8Array(1000)); };
  await handle(req({ text: 'Dzień dobry!' }, { path: '/tts' }), { ...env, ELEVENLABS_API_KEY: 'e', 'voice id': ' AbC123xyz ' }, f);
  assert.match(url, /text-to-speech\/AbC123xyz\?/);
});

test('lektor: Moja wioska ma własny głos, a Karol i jego nagrania zostają bez zmian', async () => {
  const store = new Map();
  const LIMITS = {
    get: async (k) => store.get(k)?.v ?? null,
    put: async (k, v, o = {}) => { store.set(k, { v, m: o.metadata }); },
    getWithMetadata: async (k) => (store.has(k) ? { value: store.get(k).v, metadata: store.get(k).m } : { value: null, metadata: null }),
  };
  const urls = [];
  const f = async (u) => { urls.push(u); return new Response(new Uint8Array(1000)); };
  const e2 = { ...env, ELEVENLABS_API_KEY: 'e', ELEVEN_VOICE_ID: 'KarolGlos', LIMITS };
  const say = (body) => handle(req({ text: 'Zapada noc.', ...body }, { path: '/tts' }), e2, f);
  await say({});
  await say({ voice: 'guslarz' });
  await say({ voice: 'constructor' }); // nieznana nazwa = Karol, z pamięci
  await say({ voice: 'guslarz' });
  assert.equal(urls.length, 2, 'każdy głos ma osobne nagranie, powtórki z pamięci');
  assert.match(urls[0], /text-to-speech\/KarolGlos\?/);
  assert.match(urls[1], /text-to-speech\/O4uxPTtvgxrA0QCLHI1J\?/);
});

test('mowa na tekst: najpierw darmowy Whisper (po polsku, z pytaniem jako podpowiedzią), Gemini tylko w zapasie', async () => {
  let seen;
  const AI = { run: async (model, input) => { seen = { model, input }; return { text: ' Choinka. ' }; } };
  let geminiCalls = 0;
  const f = async () => { geminiCalls++; return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: 'x' }] } }] })); };
  const d = await (await handle(req({ task: 'transcribe', data: { audio: 'AAAA', mime: 'audio/webm', hint: 'Co stoi w salonie?' } }), { ...env, AI }, f)).json();
  assert.equal(d.text, 'Choinka.');
  assert.equal(d.provider, 'whisper');
  assert.equal(seen.model, '@cf/openai/whisper-large-v3-turbo');
  assert.equal(seen.input.language, 'pl');
  assert.match(seen.input.initial_prompt, /Co stoi w salonie/);
  assert.equal(geminiCalls, 0);
  const AI2 = { run: async () => { throw new Error('limit'); } };
  const d2 = await (await handle(req({ task: 'transcribe', data: { audio: 'AAAA' } }), { ...env, AI: AI2 }, f)).json();
  assert.equal(d2.provider, 'gemini');
});

test('stałe kwestie: tylko teksty bez zmiennych, klucz nagrania niezależny od spacji', async () => {
  const { stockLines, audioKey } = await import('../../assets/js/core/stock.js');
  const lines = stockLines({ lines: { a: ['Nie ma takiej odpowiedzi!', 'Brawo, {name}!'], b: { 1: ['Jest!', { t: 'Hej!', kid: true }] } } });
  assert.deepEqual(lines.sort(), ['Hej!', 'Jest!', 'Nie ma takiej odpowiedzi!']);
  assert.equal(await audioKey('Nie ma  takiej\nodpowiedzi! '), await audioKey('Nie ma takiej odpowiedzi!'));
  assert.match(await audioKey('Jest!'), /^[0-9a-f]{16}$/);
  const { splitQuestion, ttsChunks } = await import('../../assets/js/net/tts.js');
  assert.deepEqual(splitQuestion('Runda druga! Pytanie: Co jemy w Wigilię?'), ['Runda druga!', 'Pytanie: Co jemy w Wigilię?']);
  assert.equal(ttsChunks('Pytanie: Co jemy?').length, 1);
});

test('wyłącznik awaryjny: po /stop pośrednik nic nie wysyła do płatnych usług; /resume wznawia', async () => {
  const store = new Map();
  const LIMITS = {
    get: async (k) => store.get(k)?.v ?? null,
    put: async (k, v, o = {}) => { store.set(k, { v, m: o.metadata }); },
    delete: async (k) => { store.delete(k); },
    getWithMetadata: async (k) => (store.has(k) ? { value: store.get(k).v, metadata: store.get(k).m } : { value: null, metadata: null }),
  };
  let calls = 0;
  const f = async () => { calls++; return new Response(new Uint8Array(1000)); };
  const e2 = { ...env, ELEVENLABS_API_KEY: 'e', LIMITS };
  assert.equal((await handle(req({}, { path: '/stop' }), e2, f)).status, 200);
  assert.equal((await handle(req({ text: 'Halo?' }, { path: '/tts' }), e2, f)).status, 423);
  assert.equal((await handle(req({ task: 'line', data: { situation: 'x' } }), e2, f)).status, 423);
  assert.equal(calls, 0);
  assert.equal((await handle(req({}, { path: '/stop' }, ), { ...e2, ACCESS_CODE: '7309' }, f)).status, 200);
  assert.equal((await handle(req({}, { path: '/resume', code: '0000' }), e2, f)).status, 401, 'wznowienie tylko z kodem');
  await handle(req({}, { path: '/resume' }), e2, f);
  assert.equal((await handle(req({ text: 'Halo?' }, { path: '/tts' }), e2, f)).status, 200);
});

test('lektor: dzienny budżet znaków – po przekroczeniu nic nie idzie do ElevenLabs', async () => {
  const store = new Map();
  const LIMITS = {
    get: async (k) => store.get(k)?.v ?? null,
    put: async (k, v, o = {}) => { store.set(k, { v, m: o.metadata }); },
    getWithMetadata: async (k) => (store.has(k) ? { value: store.get(k).v, metadata: store.get(k).m } : { value: null, metadata: null }),
  };
  let calls = 0;
  const f = async () => { calls++; return new Response(new Uint8Array(1000)); };
  const e2 = { ...env, ELEVENLABS_API_KEY: 'e', LIMITS, TTS_DAILY_CHARS: '25' };
  assert.equal((await handle(req({ text: 'Pierwsze zdanie.' }, { path: '/tts' }), e2, f)).status, 200);
  assert.equal((await handle(req({ text: 'Drugie, dłuższe zdanie.' }, { path: '/tts' }), e2, f)).status, 429);
  assert.equal(calls, 1);
});

test('KV odmawia (dzienny limit Cloudflare): lektor dalej działa, budżet i STOP pilnowane w pamięci', async () => {
  const fail = async () => { throw new Error('KV put() limit exceeded for the day.'); };
  const LIMITS = { get: fail, put: fail, delete: fail, getWithMetadata: fail };
  let calls = 0;
  const f = async () => { calls++; return new Response(new Uint8Array(1000)); };
  const e2 = { ...env, ELEVENLABS_API_KEY: 'e', LIMITS, TTS_DAILY_CHARS: '25' };
  assert.equal((await handle(req({ text: 'Pierwsze zdanie.' }, { path: '/tts' }), e2, f)).status, 200);
  assert.equal((await handle(req({ text: 'Drugie, dłuższe zdanie.' }, { path: '/tts' }), e2, f)).status, 429);
  assert.equal(calls, 1);
  assert.equal((await handle(req({}, { path: '/stop' }), e2, f)).status, 200);
  assert.equal((await handle(req({ text: 'Halo?' }, { path: '/tts' }), e2, f)).status, 423);
});

test('liczniki: mniej zapisów KV (najwyżej jeden zapis licznika na 2 minuty)', async () => {
  const store = new Map();
  let puts = 0;
  const LIMITS = {
    get: async (k) => store.get(k)?.v ?? null,
    put: async (k, v, o = {}) => { puts++; store.set(k, { v, m: o.metadata }); },
    getWithMetadata: async () => ({ value: null, metadata: null }),
  };
  const f = async () => new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: 'Witam!' }] } }] }));
  const e2 = { ...env, GEMINI_API_KEY: 'g', LIMITS };
  for (let i = 0; i < 10; i++) await handle(req({ task: 'line', data: { situation: 'x' } }), e2, f);
  assert.ok(puts <= 1, `zapisów: ${puts}`);
});

test('worker: test człowieka sprawdza potwierdzenie w Turnstile i nie zdradza klucza', async () => {
  const e = { ...env, TURNSTILE_SECRET_KEY: 'tajny' };
  const post = (body, en, f) => handle(req(body, { path: '/human' }), en, f);
  let seen;
  const good = await post({ token: 't' }, e, async (url, init) => { seen = { url, body: JSON.parse(init.body) }; return new Response('{"success":true}'); });
  assert.deepEqual(await good.json(), { human: true });
  assert.equal(seen.url, 'https://challenges.cloudflare.com/turnstile/v0/siteverify');
  assert.deepEqual(seen.body, { secret: 'tajny', response: 't' });
  assert.deepEqual(await (await post({ token: 't' }, e, reply(200, { success: false, 'error-codes': ['invalid-input-response'] }))).json(), { human: false });
  assert.equal((await post({ token: 't' }, e, reply(200, { success: false, 'error-codes': ['invalid-input-secret'] }))).status, 502);
  assert.equal((await post({}, e, reply(200, {}))).status, 400);
  assert.equal((await post({ token: 't' }, env, reply(200, { success: true }))).status, 503);
});

test('worker: zdjęcie nagrody – prompt składa Worker, sweterek w kolorze drużyny, zapis w KV pod losowym id', async () => {
  const kv = new Map();
  const LIMITS = { get: async (k) => kv.get(k)?.v ?? null, getWithMetadata: async (k) => { const e = kv.get(k); return { value: e ? (typeof e.v === 'string' ? new TextEncoder().encode(e.v).buffer : e.v) : null, metadata: e?.m || null }; }, put: async (k, v, o = {}) => { kv.set(k, { v, m: o.metadata }); }, delete: async (k) => kv.delete(k) };
  const e2 = { ...env, LIMITS };
  const sent = [];
  const f = async (url, init) => {
    if (url.includes('puchar.jpg')) return new Response(new Uint8Array([255, 216, 255]));
    sent.push({ url, body: JSON.parse(init.body) });
    if (url.includes('gemini-3.1-flash-image-preview')) return new Response('{"error":{"message":"not found"}}', { status: 404 });
    return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ inlineData: { mimeType: 'image/png', data: 'QUJD' } }] } }] }));
  };
  const photo = 'data:image/jpeg;base64,/9j/AAAA';
  const r = await handle(req({ kind: 'gp', people: [{ team: 'B', photo }], prompt: 'cokolwiek innego' }, { path: '/image' }), e2, f);
  const d = await r.json();
  assert.equal(r.status, 200);
  assert.match(d.id, /^[0-9a-f]{24}$/);
  assert.equal(d.data, 'QUJD');
  assert.equal(sent.length, 2); // pierwszy model 404 → następny
  const parts = sent[1].body.contents[0].parts;
  assert.match(parts[0].text, /sweater in red/);
  assert.ok(!parts[0].text.includes('cokolwiek'));
  assert.equal(parts.length, 3); // prompt, selfie, puchar
  const g = await (await handle(req({ id: d.id }, { path: '/img' }), e2, f)).json();
  assert.equal(g.data, 'QUJD');
  assert.equal((await handle(req({ kind: 'zly', people: [{ photo }] }, { path: '/image' }), e2, f)).status, 400);
  assert.equal((await handle(req({ kind: 'gp', people: [{ photo: 'http://x' }] }, { path: '/image' }), e2, f)).status, 400);
});

test('worker: zdjęcie przez ElevenLabs Flows (najpierw), plik w KV, /img oddaje bajty', async () => {
  const kv = new Map();
  const LIMITS = { get: async (k) => kv.get(k)?.v ?? null, getWithMetadata: async (k) => { const e = kv.get(k); return { value: e?.v ?? null, metadata: e?.m || null }; }, put: async (k, v, o = {}) => { kv.set(k, { v, m: o.metadata }); }, delete: async (k) => kv.delete(k) };
  const e3 = { ...env, ELEVENLABS_API_KEY: 'x', IMAGE_PROVIDERS: 'elevenlabs,gemini', LIMITS };
  const calls = [];
  const f = async (url, init = {}) => {
    calls.push(url);
    if (url.includes('puchar.jpg')) return new Response(new Uint8Array([255, 216, 255]));
    if (url.endsWith('/v1/flows/image')) { const b = JSON.parse(init.body); assert.equal(b.model_id, 'gemini-3.1-flash-image'); assert.equal(b.images[0].type, 'inline_base64'); assert.equal(init.headers['xi-api-key'], 'x'); return new Response(JSON.stringify({ id: 'g1', status: 'pending' })); }
    if (url.endsWith('/v1/flows/image/g1')) return new Response(JSON.stringify({ id: 'g1', status: 'completed', content_url: 'https://cdn.example/a.png', content_mime_type: 'image/png' }));
    if (url === 'https://cdn.example/a.png') return new Response(new Uint8Array([137, 80, 78, 71]));
    throw new Error('nieoczekiwane ' + url);
  };
  const r = await handle(req({ kind: 'team1', people: [{ team: 'A', photo: 'data:image/jpeg;base64,/9j/AAAA' }] }, { path: '/image' }), e3, f);
  const d = await r.json();
  assert.equal(r.status, 200);
  assert.equal(d.provider, 'elevenlabs');
  assert.ok(!d.data);
  assert.ok(!calls.some((u) => u.includes('googleapis')));
  const g = await handle(req({ id: d.id }, { path: '/img' }), e3, f);
  assert.equal(g.headers.get('content-type'), 'image/png');
  assert.deepEqual([...new Uint8Array(await g.arrayBuffer())], [137, 80, 78, 71]);
});

test('worker: zdjęcia biorą klucz GEMINI_API_KEY2, gdy jest', async () => {
  let used = '';
  const f = async (url, init = {}) => {
    if (url.includes('puchar.jpg')) return new Response(new Uint8Array([255, 216, 255]));
    used = init.headers?.['x-goog-api-key'];
    return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ inlineData: { mimeType: 'image/png', data: 'iVBO' } }] } }] }));
  };
  const r = await handle(req({ kind: 'gp', people: [{ photo: 'data:image/jpeg;base64,/9j/AAAA' }] }, { path: '/image' }), { ...env, GEMINI_API_KEY: 'stary', GEMINI_API_KEY2: 'nowy' }, f);
  assert.equal(r.status, 200);
  assert.equal(used, 'nowy');
});

test('worker: paczka selfie dla Claude’a – zapis pod kodem i odczyt tylko z kodem', async () => {
  const kv = new Map();
  const LIMITS = { get: async (k) => kv.get(k) ?? null, put: async (k, v) => { kv.set(k, v); }, delete: async (k) => kv.delete(k) };
  const e = { ...env, LIMITS };
  const r = await handle(req({ people: [{ name: 'Ala', team: 'A', photo: 'data:image/jpeg;base64,/9j/AAAA' }, { name: 'X', photo: 'zle' }], meta: { winner: 'Ogon Mela' } }, { path: '/selfies' }), e, async () => { throw new Error('bez sieci'); });
  const d = await r.json();
  assert.equal(r.status, 200);
  assert.match(d.code, /^[a-z0-9]{6}$/);
  assert.equal(d.count, 1);
  const g = await handle(req({ code: d.code.toUpperCase() }, { path: '/selfies-get' }), e);
  const p = await g.json();
  assert.equal(p.people[0].name, 'Ala');
  assert.equal(p.meta.winner, 'Ogon Mela');
  assert.equal((await handle(req({ code: 'zzzzzz' }, { path: '/selfies-get' }), e)).status, 404);
});
