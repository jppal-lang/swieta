// Nagrywa stałe kwestie Karola (bez zmiennych typu {name}) głosem lektora przez pośrednika
// i zapisuje je jako pliki w assets/audio/karol/. Nagrywa tylko kwestie, których jeszcze nie ma,
// więc kredyty lektora idą wyłącznie na nowe teksty. Uruchamia to akcja GitHub „Nagraj kwestie Karola”.
//
// Pytania z bazy nagrywamy osobno przez ElevenLabs MCP (taniej), ten skrypt tylko je zachowuje w spisie:
//   node scripts/record-karol.mjs --pytania            wypisuje pytania bez nagrania
//   node scripts/record-karol.mjs --pytania PLIK.json  pobiera gotowe [{ "text": …, "url": … }]
//
// Zmienne: AI_URL (adres pośrednika),
// ORIGIN (adres strony dopuszczony w pośredniku), QUALITY (best|flash), DRY=1 (tylko policz znaki).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { stockLines, questionLines, audioKey } from '../assets/js/core/stock.js';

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
const questions = questionLines(JSON.parse(fs.readFileSync(path.join(ROOT, 'data/questions.json'), 'utf8')));
const file = (key) => path.join(DIR, key + '.mp3');

/** Spis zawiera tylko pliki, które istnieją i odpowiadają aktualnym kwestiom i pytaniom. */
async function saveIndex() {
  const current = await Promise.all([...lines, ...questions].map(audioKey));
  index.files = [...new Set(current)].filter((k) => fs.existsSync(file(k))).sort();
  index.voice = 'Milan (ElevenLabs)';
  fs.writeFileSync(indexPath, JSON.stringify(index, null, 1) + '\n');
}

if (process.argv[2] === '--pytania') {
  if (process.argv[3]) {
    for (const { text, url: from } of JSON.parse(fs.readFileSync(process.argv[3], 'utf8'))) {
      if (!questions.includes(text)) throw new Error('Nie ma takiego pytania w bazie: ' + text);
      const res = await fetch(from);
      if (!res.ok) throw new Error(`HTTP ${res.status}: ${text}`);
      fs.writeFileSync(file(await audioKey(text)), Buffer.from(await res.arrayBuffer()));
    }
    await saveIndex();
  }
  const missing = [];
  for (const text of questions) if (!fs.existsSync(file(await audioKey(text)))) missing.push(text);
  console.log(JSON.stringify(missing, null, 1));
  console.error(`Pytań: ${questions.length}, bez nagrania: ${missing.length} (${missing.reduce((n, t) => n + t.length, 0)} znaków).`);
  process.exit(0);
}

const todo = [];
for (const text of lines) {
  const key = await audioKey(text);
  if (!have.has(key) || !fs.existsSync(file(key))) todo.push({ text, key });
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
      fs.writeFileSync(file(key), Buffer.from(await res.arrayBuffer()));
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
index.quality = quality;
await saveIndex();
console.log(`Nagrano ${ok} z ${todo.length}. W indeksie: ${index.files.length}.`);
if (ok < todo.length) process.exitCode = 1;
