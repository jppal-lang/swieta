// Nagrywa stałe kwestie Karola (bez zmiennych typu {name}) głosem lektora przez pośrednika
// i zapisuje je jako pliki w assets/audio/karol/. Nagrywa tylko kwestie, których jeszcze nie ma,
// więc kredyty lektora idą wyłącznie na nowe teksty. Uruchamia to akcja GitHub „Nagraj kwestie Karola”.
//
// Zmienne: AI_URL (adres pośrednika),
// ORIGIN (adres strony dopuszczony w pośredniku), QUALITY (best|flash), DRY=1 (tylko policz znaki).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { stockLines, audioKey } from '../assets/js/core/stock.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIR = path.join(ROOT, 'assets/audio/karol');
const lib = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/host-lines.json'), 'utf8'));
const url = (process.env.AI_URL || 'https://familiada-ai.jp-palczewski.workers.dev').replace(/\/+$/, '');
const origin = process.env.ORIGIN || 'https://prografit.pl';
const quality = process.env.QUALITY || 'best';

// Pośrednik przyjmuje skrót kodu dostępu – ten sam, który strona ma w assets/js/ui/gate.js.
const PIN_HASH = /PIN_HASH\s*=\s*'([0-9a-f]{64})'/.exec(fs.readFileSync(path.join(ROOT, 'assets/js/ui/gate.js'), 'utf8'))?.[1];

fs.mkdirSync(DIR, { recursive: true });
const indexPath = path.join(DIR, 'index.json');
const index = fs.existsSync(indexPath) ? JSON.parse(fs.readFileSync(indexPath, 'utf8')) : { voice: '', quality, files: [] };
const have = new Set(index.files);
const lines = stockLines(lib);
const todo = [];
for (const text of lines) {
  const key = await audioKey(text);
  if (!have.has(key) || !fs.existsSync(path.join(DIR, key + '.mp3'))) todo.push({ text, key });
}
const chars = todo.reduce((n, t) => n + t.text.length, 0);
console.log(`Stałych kwestii: ${lines.length}, do nagrania: ${todo.length} (${chars} znaków).`);
if (process.env.DRY === '1' || !todo.length) process.exit(0);
if (!PIN_HASH) { console.error('Nie znaleziono skrótu kodu w gate.js.'); process.exit(1); }
const code = PIN_HASH;

let ok = 0;
for (const { text, key } of todo) {
  let done = false;
  for (let attempt = 1; attempt <= 3 && !done; attempt++) {
    const res = await fetch(url + '/tts', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin, 'x-familiada-code': code },
      body: JSON.stringify({ text, quality }),
    });
    const prov = res.headers.get('x-tts-provider') || '';
    if (res.ok && prov.startsWith('elevenlabs')) {
      fs.writeFileSync(path.join(DIR, key + '.mp3'), Buffer.from(await res.arrayBuffer()));
      have.add(key);
      ok++;
      done = true;
    } else {
      const why = res.ok ? `dostawca ${prov} (nagrywamy tylko głosem ElevenLabs)` : `HTTP ${res.status} ${(await res.text()).slice(0, 200)}`;
      console.warn(`Próba ${attempt}: „${text.slice(0, 40)}…” – ${why}`);
      await new Promise((r) => setTimeout(r, 1500 * attempt));
    }
  }
}
// Indeks zawiera tylko pliki, które istnieją i odpowiadają aktualnym kwestiom.
const current = new Set(await Promise.all(lines.map(audioKey)));
index.files = [...have].filter((k) => current.has(k) && fs.existsSync(path.join(DIR, k + '.mp3'))).sort();
index.quality = quality;
index.voice = 'Milan (ElevenLabs)';
fs.writeFileSync(indexPath, JSON.stringify(index, null, 1) + '\n');
console.log(`Nagrano ${ok} z ${todo.length}. W indeksie: ${index.files.length}.`);
if (ok < todo.length) process.exitCode = 1;
