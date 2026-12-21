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
  const f = async (url, init) => { seen = { url, init }; return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: 'Karol: „Brawo, Dorota! 🎉 **Strzał** w dziesiątkę.”' }] } }] })); };
  const r = await handle(req({ task: 'line', data: { situation: 'trafienie', player: { name: 'Dorota', job: 'lekarka' } } }), env, f);
  const d = await r.json();
  assert.equal(r.status, 200);
  assert.equal(d.text, 'Brawo, Dorota! Strzał w dziesiątkę.');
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
  const q = { questions: [{ question: 'Co lekarz mówi najczęściej?', category: 'praca', answers: [{ text: 'proszę oddychać', points: 30 }] }] };
  const f = async (url, init) => (url.includes('openrouter') && JSON.parse(init.body).model === 'openrouter/free'
    ? new Response(JSON.stringify({ choices: [{ message: { content: '```json\n' + JSON.stringify(q) + '\n```' } }] }))
    : new Response('{}', { status: 500 }));
  const d = await (await handle(req({ task: 'questions', data: { players: [{ name: 'Dorota', job: 'lekarka' }], count: 5 } }), env, f)).json();
  assert.equal(d.provider, 'openrouter-free');
  assert.equal(d.questions[0].question, 'Co lekarz mówi najczęściej?');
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
