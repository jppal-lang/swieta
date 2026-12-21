// Próbki głosu Karola do odsłuchu (gałąź probki-glosu).
import fs from 'node:fs';
const PIN_HASH = /PIN_HASH\s*=\s*'([0-9a-f]{64})'/.exec(fs.readFileSync('assets/js/ui/gate.js', 'utf8'))[1];
for (const t of JSON.parse(fs.readFileSync('probki/teksty.json', 'utf8'))) {
  const res = await fetch('https://familiada-ai.jp-palczewski.workers.dev/tts', {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: 'https://prografit.pl', 'x-familiada-code': PIN_HASH },
    body: JSON.stringify({ text: t.text, quality: t.jakosc }),
  });
  console.log(t.plik, res.status, res.headers.get('x-tts-provider'));
  if (res.ok) fs.writeFileSync(`probki/${t.plik}.mp3`, Buffer.from(await res.arrayBuffer()));
}
