// Lokalny pośrednik AI do testów: prawdziwy kod Workera, ale dostawca AI jest atrapą (bez sieci i kluczy).
import http from 'node:http';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
const CUP = fs.readFileSync(fileURLToPath(new URL('../assets/images/puchar.jpg', import.meta.url)));
import { handle } from '../worker/src/index.js';

/** Krótki WAV z ciszą (0,3 s) – atrapa nagrania lektora. */
function silentWav(ms = 300) {
  const n = Math.floor(24000 * ms / 1000) * 2;
  const b = Buffer.alloc(44 + n);
  b.write('RIFF', 0); b.writeUInt32LE(36 + n, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(24000, 24); b.writeUInt32LE(48000, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n, 40);
  return b;
}

function fakeProvider(log, ttsLog, imageLog) {
  return async (url, init) => {
    if (String(url).includes('puchar.jpg')) return new Response(CUP, { headers: { 'content-type': 'image/jpeg' } });
    const body = JSON.parse(init.body);
    if (body.generationConfig?.responseModalities?.includes('IMAGE')) { // atrapa Nano Banana: oddaje zdjęcie pucharu
      imageLog.push({ prompt: body.contents[0].parts[0].text, photos: body.contents[0].parts.length - 2 });
      return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ inlineData: { mimeType: 'image/jpeg', data: CUP.toString('base64') } }] } }] }));
    }
    if (url.includes('elevenlabs')) {
      ttsLog.push(body.text);
      return new Response(silentWav(), { headers: { 'content-type': 'audio/mpeg' } });
    }
    const user = body.contents?.[0]?.parts?.[0]?.text || '';
    log.push(user);
    if (body.generationConfig?.responseMimeType === 'application/json') {
      const names = [...user.matchAll(/^- ([^,\n]+)/gm)].map((m) => m[1]);
      const questions = names.map((n, i) => ({
        question: `Co najczęściej słyszy ${n} w pracy, wersja ${i + 1}?`,
        category: 'rodzina', for: n,
        answers: ['dzień dobry', 'dziękuję', 'proszę', 'ile to kosztuje', 'do widzenia', 'na kiedy'].map((t, k) => ({ text: t, points: [30, 20, 15, 10, 8, 5][k], synonyms: [] })),
      }));
      return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify({ questions }) }] } }] }));
    }
    const who = /Gracz: ([^,\n]*)/.exec(user)?.[1]?.trim();
    const said = /powiedział: „([^”]*)”/.exec(user)?.[1];
    const text = `Kwestia od AI${who ? ' dla ' + who : ''}${said ? ' po odpowiedzi ' + said : ''}.`;
    return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text }] } }] }));
  };
}

export async function startAiProxy(port = 18885) {
  const log = [];
  const ttsLog = [];
  const imageLog = [];
  const kv = new Map();
  const LIMITS = {
    get: async (k) => kv.get(k)?.v ?? null,
    getWithMetadata: async (k) => { // bez pamięci nagrań (a:): testy liczą każde nagranie lektora; zdjęcia (img:) jak w KV
      const e = k.startsWith('img:') ? kv.get(k) : null;
      if (!e) return { value: null, metadata: null };
      return { value: typeof e.v === 'string' ? new TextEncoder().encode(e.v).buffer : e.v, metadata: e.m };
    },
    put: async (k, v, o = {}) => { if (!k.startsWith('a:')) kv.set(k, { v, m: o.metadata || null }); },
    delete: async (k) => { kv.delete(k); },
  };
  const env = { GEMINI_API_KEY: 'test', ELEVENLABS_API_KEY: 'test', ACCESS_CODE: '7309', ALLOW_LOCALHOST: '1', PROVIDERS: 'gemini', IMAGE_PROVIDERS: 'gemini', LIMITS, TROPHY_URL: 'http://local/puchar.jpg' };
  const fake = fakeProvider(log, ttsLog, imageLog);
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const request = new Request('http://localhost:' + port + req.url, {
      method: req.method, headers: req.headers, body: ['GET', 'HEAD', 'OPTIONS'].includes(req.method) ? undefined : Buffer.concat(chunks),
    });
    const r = await handle(request, env, fake);
    res.writeHead(r.status, Object.fromEntries(r.headers));
    res.end(Buffer.from(await r.arrayBuffer()));
  });
  await new Promise((ok) => server.listen(port, ok));
  return { url: `http://localhost:${port}`, log, ttsLog, imageLog, close: () => new Promise((ok) => server.close(ok)) };
}
