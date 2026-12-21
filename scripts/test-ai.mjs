// Lokalny pośrednik AI do testów: prawdziwy kod Workera, ale dostawca AI jest atrapą (bez sieci i kluczy).
import http from 'node:http';
import { handle } from '../worker/src/index.js';

function fakeProvider(log) {
  return async (url, init) => {
    const body = JSON.parse(init.body);
    const user = body.contents?.[0]?.parts?.[0]?.text || '';
    log.push(user);
    if (body.generationConfig?.responseMimeType === 'application/json') {
      const names = [...user.matchAll(/^- ([^,\n]+)/gm)].map((m) => m[1]);
      const questions = names.map((n, i) => ({
        question: `Co najczęściej słyszy ${n} w pracy? (${i + 1})`,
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
  const env = { GEMINI_API_KEY: 'test', ACCESS_CODE: '7309', ALLOW_LOCALHOST: '1', PROVIDERS: 'gemini' };
  const fake = fakeProvider(log);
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
  return { url: `http://localhost:${port}`, log, close: () => new Promise((ok) => server.close(ok)) };
}
