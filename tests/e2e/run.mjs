// Testy end-to-end w prawdziwej przeglądarce (Chrome/Chromium przez playwright-core).
// Uruchom: npm run build && npm run serve (w drugim terminalu) && npm run e2e
// Zmienne: BASE_URL (domyślnie http://localhost:8080/swieta/), CHROME_PATH.
import { chromium } from 'playwright-core';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startBroker } from '../../scripts/test-broker.mjs';
import { startAiProxy } from '../../scripts/test-ai.mjs';

const BASE = process.env.BASE_URL || 'http://localhost:8080/swieta/';
const OUT = path.join(path.dirname(fileURLToPath(import.meta.url)), 'out');
fs.mkdirSync(OUT, { recursive: true });
const CHROME = process.env.CHROME_PATH || ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'].find((p) => fs.existsSync(p));

const results = [];
let current = '';
function ok(cond, msg) {
  if (!cond) throw new Error(msg);
}
async function step(name, fn) {
  // ONLY / SKIP: fragmenty nazw rozdzielone „|” (można dzielić testy na równoległe części)
  const has = (list) => list.split('|').some((x) => name.includes(x));
  if (process.env.ONLY && !has(process.env.ONLY)) return;
  if (process.env.SKIP && has(process.env.SKIP)) return;
  current = name;
  const t = Date.now();
  try {
    await fn();
    results.push({ name, pass: true, ms: Date.now() - t });
    console.log(`✔ ${name} (${Date.now() - t} ms)`);
  } catch (e) {
    results.push({ name, pass: false, error: e.message });
    console.log(`✘ ${name}\n   ${e.message}`);
  }
}

// Lokalny broker MQTT zamiast publicznego przekaźnika (strona honoruje to tylko na localhost)
const broker = await startBroker(Number(process.env.BROKER_PORT) || 18884);
const aiProxy = await startAiProxy(Number(process.env.AI_PORT) || 18885);
const brokerPayloads = [];
broker.aedes.on('publish', (packet) => { if (packet.topic.startsWith('familiada-swieta/')) brokerPayloads.push(Buffer.from(packet.payload)); });
const PIN_HASH = 'fe54ce07a18b1cf710c8ac822c198a337d890039cca73e9252b427e189b77738';
async function prepCtx(ctx, { unlock = true } = {}) {
  await ctx.addInitScript(([url, hash, unlock]) => {
    if (location.protocol === 'about:') return;
    localStorage.setItem('familiada.test.brokers', JSON.stringify([url]));
    localStorage.setItem('familiada.test.ai', 'off');
    if (unlock && !localStorage.getItem('familiada.swieta.unlocked.v1')) localStorage.setItem('familiada.swieta.unlocked.v1', JSON.stringify(hash));
  }, [broker.url, PIN_HASH, unlock]);
  return ctx;
}

const browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required'] });
const consoleErrors = [];
function watch(page, label) {
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    if (/^INFO: Created TensorFlow Lite/.test(m.text())) return; // zwykła informacja MediaPipe, wypisywana jako błąd
    // Podgląd surowego JSON-a w karcie przeglądarki prosi o /favicon.ico w katalogu głównym domeny (poza aplikacją).
    if (label === 'paths' && /Failed to load resource/.test(m.text()) && /favicon/.test(m.location()?.url || 'favicon')) return;
    consoleErrors.push(`[${label}] ${m.text()} ${m.location()?.url || ''}`);
  });
  page.on('pageerror', (e) => consoleErrors.push(`[${label}] pageerror: ${e.message}`));
  page.on('requestfailed', (r) => {
    // Muzyka przerwana przy zmianie utworu (np. koniec poczekalni) to nie błąd – przeglądarka porzuca pobieranie.
    if (r.url().includes('/audio/muzyka/') && /ABORTED/i.test(r.failure()?.errorText || '')) return;
    if (!r.url().includes('stun') && !(/\.(mp4|webm)(\?|$)/.test(r.url()) && /ABORTED/.test(r.failure()?.errorText || ''))) consoleErrors.push(`[${label}] request failed: ${r.url()} ${r.failure()?.errorText || ''}`);
  });
  page.on('response', (r) => { if (r.status() >= 400) consoleErrors.push(`[${label}] HTTP ${r.status()}: ${r.url()}`); });
  page.on('dialog', (d) => d.accept(d.type() === 'prompt' ? (page._promptAnswer || '') : undefined));
}

async function newPage(ctx, label, viewport) {
  const p = await ctx.newPage();
  if (viewport) await p.setViewportSize(viewport);
  watch(p, label);
  return p;
}

const PHONE = { width: 390, height: 844 };
const TV = { width: 1920, height: 1080 };

// ———————————————————————————————————————————
await step('Ścieżki pod /swieta/ zwracają 200', async () => {
  const ctx = await browser.newContext();
  const p = await newPage(ctx, 'paths');
  for (const u of ['', 'tv/', 'admin/', 'data/questions.json', 'data/host-lines.json', 'assets/vendor/jsQR.js', 'assets/images/host.svg']) {
    const r = await p.goto(BASE + u);
    ok(r.status() === 200, `${u}: HTTP ${r.status()}`);
  }
  const r = await p.goto(BASE.replace(/swieta\/$/, 'swieta'));
  ok(r.url().endsWith('/swieta/'), 'przekierowanie /swieta -> /swieta/');
  await ctx.close();
});

const adminCtx = await prepCtx(await browser.newContext({ viewport: PHONE, hasTouch: true, isMobile: true, permissions: [] }), { unlock: false });
const tvCtx = await prepCtx(await browser.newContext({ viewport: TV }));
// Te scenariusze sprawdzają ręczne prowadzenie z telefonu (tryb awaryjny, gdy Karol „śpi”).
await tvCtx.addInitScript(() => { if (location.protocol !== 'about:') localStorage.setItem('familiada.swieta.karol.sleeps.v1', 'true'); });
async function openHostPairing(page) {
  await page.click('#btn-pair');
  await page.click('#set-host');
}
const admin = await newPage(adminCtx, 'admin', PHONE);
const tv = await newPage(tvCtx, 'tv', TV);

await step('Strona startowa: nawigacja i zasady', async () => {
  const p = await newPage(adminCtx, 'home', PHONE);
  await p.goto(BASE);
  await p.waitForSelector('#lock', { state: 'visible' });
  ok(!(await p.isVisible('.play')), 'przed kodem strona główna jest ukryta');
  await p.fill('#lock-pin', '1234');
  await p.press('#lock-pin', 'Enter');
  await p.waitForFunction(() => /Nieprawidłowy/.test(document.getElementById('lock-err').textContent));
  ok(await p.isVisible('#lock'), 'zły kod nie wpuszcza');
  await p.fill('#lock-pin', '7309');
  await p.press('#lock-pin', 'Enter');
  await p.waitForSelector('#lock', { state: 'hidden' });
  ok(await p.isVisible('text=od 7 do 107 lat'), 'stopka: gra dla graczy od 7 do 107 lat');
  ok(await p.evaluate(() => document.activeElement?.classList.contains('play')), 'po kodzie fokus na „Graj” (pilot)');
  ok(await p.locator('.hero a').count() === 1 && await p.getAttribute('.play', 'href') === 'tv/', 'na starcie jest tylko „Graj”');
  ok(await p.isVisible('a[href="admin/#demo"]'), 'link do demo');
  ok(await p.isVisible('#jak >> text=Dołącz do gry'), 'niżej jest instrukcja ze skanowaniem kodu');
  ok(await p.isVisible('#zasady >> text=Po trzech błędach') && await p.isVisible('#zasady >> text=do 300 punktów'), 'zasady w skrócie, z aktualnym formatem');
  await p.screenshot({ path: path.join(OUT, 'home-phone.png'), fullPage: true });
  await p.close();
});

await step('Kod dostępu: wspólny dla panelu i TV, pamiętany po odświeżeniu', async () => {
  await admin.goto(BASE + 'admin/');
  await admin.waitForSelector('#loading', { state: 'hidden' });
  await admin.waitForTimeout(200);
  ok(!(await admin.isVisible('#lock')), 'panel nie pyta drugi raz na tym samym telefonie');
  await admin.reload();
  await admin.waitForSelector('#loading', { state: 'hidden' });
  await admin.waitForTimeout(200);
  ok(!(await admin.isVisible('#lock')), 'po odświeżeniu nie pyta drugi raz');
  const ctx = await prepCtx(await browser.newContext({ viewport: TV }), { unlock: false });
  const t = await ctx.newPage();
  await t.goto(BASE + 'tv/');
  await t.waitForSelector('#lock', { state: 'visible' });
  ok(!(await t.isVisible('#btn-start')), 'TV przed kodem nic nie pokazuje');
  await t.keyboard.press('p');
  ok(!(await t.isVisible('#relay-qr')), 'skrót P nie otwiera parowania przed kodem');
  await t.fill('#lock-pin', '7309');
  await t.press('#lock-pin', 'Enter');
  await t.waitForSelector('#lock', { state: 'hidden' });
  await t.waitForTimeout(100);
  ok(await t.evaluate(() => document.activeElement?.id === 'btn-start'), 'po kodzie fokus na „Uruchom” (pilot)');
  await ctx.close();
});

await step('Profile: dodawanie, szybkie dodawanie, edycja, usuwanie, drużyny', async () => {
  await admin.goto(BASE + 'admin/');
  await admin.waitForSelector('#loading', { state: 'hidden' });
  await admin.click('[data-go="people"]');
  await admin.fill('#team-a', 'Bombki');
  await admin.fill('#team-b', 'Renifery');
  await admin.press('#team-b', 'Tab');
  await admin.click('#btn-add-player');
  await admin.fill('#player-form [name=name]', 'Ania');
  await admin.click('#player-form button[value=save]');
  await admin.click('#btn-quick-add');
  await admin.fill('#quick-text', 'Tomek; 41; kierowca; wędkarstwo\nZosia; 9\nKuba; 15; uczeń; gry komputerowe\nUsunięty');
  await admin.click('#dlg-quick button[value=ok]');
  await admin.waitForTimeout(200);
  let names = await admin.$$eval('.person .nm', (els) => els.map((e) => e.textContent));
  ok(names.length === 5, 'liczba osób: ' + names.length);
  // usuń
  const delId = await admin.$eval('.person:has-text("Usunięty") [data-del]', (b) => b.dataset.del);
  await admin.click(`[data-del="${delId}"]`);
  names = await admin.$$eval('.person .nm', (els) => els.map((e) => e.textContent));
  ok(!names.includes('Usunięty'), 'usunięcie profilu');
  // edycja: dopisz tabu Kubie
  const kubaId = await admin.$eval('.person:has-text("Kuba") [data-edit]', (b) => b.dataset.edit);
  await admin.click(`[data-edit="${kubaId}"]`);
  await admin.fill('#player-form [name=taboo]', 'szkoła');
  await admin.click('#player-form button[value=save]');
  ok(await admin.isVisible('.person:has-text("Kuba") >> text=🚫 szkoła'), 'edycja: tabu zapisane');
  const st = await admin.evaluate(() => JSON.parse(localStorage.getItem('familiada.swieta.game.v1')));
  ok(st.players.every((p) => p.team === 'A' || p.team === 'B'), 'wszyscy przypisani do drużyn');
  ok(st.teams[0].name === 'Bombki' && st.teams[1].name === 'Renifery', 'nazwy drużyn');
  await admin.screenshot({ path: path.join(OUT, 'admin-people.png'), fullPage: true });
});

let offerUrl;
await step('Parowanie TV–telefon przez kody WebRTC (QR + kod odpowiedzi)', async () => {
  await tv.goto(BASE + 'tv/');
  await tv.click('#btn-start');
  await openHostPairing(tv);
  await tv.click('#direct-pair > summary');
  await tv.waitForSelector('#offer-qr svg', { timeout: 10000 });
  offerUrl = await tv.textContent('#offer-code');
  ok(offerUrl.startsWith(BASE + 'admin/#p='), 'link w QR wskazuje panel pod /swieta/: ' + offerUrl);
  // QR rzeczywiście zawiera ten link (dekodowanie jsQR z wyrenderowanego SVG)
  const decoded = await tv.evaluate(async () => {
    const svg = document.querySelector('#offer-qr svg');
    const img = new Image();
    img.src = 'data:image/svg+xml;base64,' + btoa(new XMLSerializer().serializeToString(svg));
    await img.decode();
    const c = document.createElement('canvas'); c.width = c.height = 600;
    const g = c.getContext('2d'); g.imageSmoothingEnabled = false; g.drawImage(img, 0, 0, 600, 600);
    await new Promise((r) => { const s = document.createElement('script'); s.src = '../assets/vendor/jsQR.js'; s.onload = r; document.head.appendChild(s); });
    const d = g.getImageData(0, 0, 600, 600);
    return { text: window.jsQR(d.data, 600, 600)?.data, version: svg.dataset.version };
  });
  ok(decoded.text === offerUrl, 'QR odczytany przez jsQR = link');
  console.log(`   długość linku w QR: ${offerUrl.length} znaków, wersja QR: ${decoded.version}`);
  await tv.screenshot({ path: path.join(OUT, 'tv-pairing.png') });

  await admin.goto(offerUrl);
  await admin.waitForSelector('#answer-qr svg', { timeout: 10000 });
  ok(!admin.url().includes('#p='), 'kod usunięty z paska adresu po odczycie');
  const answer = await admin.textContent('#answer-code');
  console.log(`   długość kodu odpowiedzi: ${answer.length} znaków`);
  await admin.screenshot({ path: path.join(OUT, 'admin-answer-qr.png') });
  await tv.fill('#answer-input', answer);
  await tv.click('#btn-answer');
  await tv.waitForSelector('#pair-overlay', { state: 'hidden', timeout: 30000 });
  await admin.waitForSelector('text=TV połączony', { timeout: 10000 });
  ok(await tv.textContent('#conn-text') === 'Prowadzi telefon', 'TV pokazuje połączenie');
});

await step('Losowanie drużyn: podgląd, przypięcie, animacja na TV, Karol ogłasza', async () => {
  await admin.click('[data-go="people"]');
  await admin.click('#btn-shuffle');
  await admin.waitForSelector('#dlg-draw[open]');
  await admin.waitForSelector('#draw-result:not([hidden])');
  const n = await admin.evaluate(() => JSON.parse(localStorage.getItem('familiada.swieta.game.v1') || 'null')?.players?.length ?? document.querySelectorAll('#draw-pins input').length);
  const shown = await admin.evaluate(() => document.querySelectorAll('#draw-a li, #draw-b li').length);
  ok(shown === n && n >= 2, `podgląd obejmuje wszystkich (${shown}/${n})`);
  const a = await admin.evaluate(() => document.querySelectorAll('#draw-a li').length);
  ok(Math.abs(a - (shown - a)) <= 1, `drużyny po równo (${a}:${shown - a})`);
  // przypinamy pierwszą osobę z drużyną i losujemy ponownie
  const pin = await admin.$('#draw-pins input:not([disabled])');
  const pinInfo = await pin.evaluate((i) => ({ id: i.value, team: i.closest('label').querySelector('.tm')?.textContent }));
  await pin.check();
  await admin.click('#btn-draw-roll');
  await admin.click('#btn-draw-ok');
  await admin.waitForSelector('#dlg-draw', { state: 'hidden' });
  await tv.waitForFunction(() => document.getElementById('splash-teams').classList.contains('drawing'), null, { timeout: 5000 });
  ok(true, 'TV pokazuje animację losowania');
  await tv.waitForFunction(() => !document.getElementById('splash-teams').classList.contains('drawing'), null, { timeout: 20000 });
  const tvNames = await tv.evaluate(() => document.querySelectorAll('#splash-teams .st div').length);
  ok(tvNames >= n, 'po animacji TV pokazuje pełne składy');
  const line = await tv.textContent('#host-bubble').catch(() => '');
  ok(/drużyn|Drużyna|Los/i.test(line || ''), 'Karol ogłasza wynik: ' + (line || '').slice(0, 80));
  const team = await admin.evaluate((id) => document.querySelector(`[data-assign].on[data-id="${id}"]`)?.title, pinInfo.id);
  ok(team === pinInfo.team, 'przypięta osoba została w swojej drużynie');
});

await step('Rozmowa prowadzącego: powitanie, pytania o brakujące dane, przedstawienie, drużyny', async () => {
  await admin.click('[data-go="talk"]');
  await admin.click('#btn-talk-start');
  const opening = await admin.textContent('#talk-line');
  ok(opening.length > 40, 'powitanie');
  await tv.waitForFunction((t) => document.getElementById('host-text').textContent === t, opening, { timeout: 5000 });
  const seen = [];
  for (let i = 0; i < 40; i++) {
    const who = await admin.textContent('#talk-who');
    seen.push(who);
    if (who.startsWith('Pytanie · Ania · zajęcie')) {
      await admin.fill('#talk-input', 'nauczycielka');
      await admin.click('#btn-talk-save');
      const line = await admin.textContent('#talk-line');
      ok(line.length > 20 && !/[{}]/.test(line), 'riposta do zawodu: ' + line);
      console.log('   riposta: ' + line);
    } else if (who.startsWith('Pytanie · Ania · wiek')) {
      await admin.fill('#talk-input', 'mam 34 lata');
      await admin.click('#btn-talk-save');
    } else if (who.startsWith('Pytanie · Zosia · zajęcie')) {
      await admin.fill('#talk-input', 'chodzę do szkoły');
      await admin.click('#btn-talk-save');
    }
    if (who.startsWith('Start gry')) break;
    await admin.click('#btn-talk-next');
    await admin.waitForTimeout(560);
  }
  ok(!seen.some((w) => w.includes('Tomek · wiek') || w.includes('Tomek · zajęcie')), 'nie pyta o dane, które są w profilu');
  ok(seen.some((w) => w.includes('Tomek · pytanie dodatkowe')), 'pełny profil -> jedno pytanie dodatkowe');
  ok(seen.some((w) => w.startsWith('Drużyny')), 'przedstawienie drużyn');
  const st = await admin.evaluate(() => JSON.parse(localStorage.getItem('familiada.swieta.game.v1')));
  const ania = st.players.find((p) => p.name === 'Ania');
  ok(ania.job === 'nauczycielka' && ania.age === 34, 'odpowiedzi zapisane w profilu');
  const teams = seen.find((w) => w.startsWith('Drużyny'));
  ok(teams, 'krok drużyn');
  await tv.screenshot({ path: path.join(OUT, 'tv-intro.png') });
  await admin.click('#btn-talk-next'); // Zaczynamy grę
  await admin.waitForSelector('#game-live', { state: 'visible' });
});

let firstQuestion;
await step('Runda: pojedynek, trafienia, błędy, przejęcie, synchronizacja z TV', async () => {
  firstQuestion = await admin.textContent('#q-text');
  await tv.waitForFunction((q) => document.getElementById('question-text').textContent === q, firstQuestion);
  // TV nie zna treści zakrytych odpowiedzi
  const hidden = await admin.$$eval('.ans .t', (els) => els.map((e) => e.childNodes[0].textContent.trim()));
  const tvHtml = await tv.content();
  ok(hidden.every((h) => !tvHtml.includes(`>${h}<`)), 'zakryte odpowiedzi nie trafiają na TV');

  // podpowiedź dopasowania z pola tekstowego
  await admin.fill('#answer-input', hidden[0].toUpperCase() + '!!');
  await admin.waitForSelector('#suggest .chip.ok');
  await admin.click('#suggest .chip.ok');
  await tv.waitForFunction(() => document.querySelectorAll('.slot.revealed').length === 1);
  await admin.click('#faceoff [data-control="A"]');
  // podwójne kliknięcie w tę samą odpowiedź nie dubluje punktów
  await admin.dblclick('.ans[data-i="1"]');
  await admin.waitForTimeout(200);
  let st = await admin.evaluate(() => JSON.parse(localStorage.getItem('familiada.swieta.game.v1')));
  const pts = st.round.answers;
  ok(st.round.bank === (pts[0].points + pts[1].points) * st.round.multiplier, 'pula bez podwójnego naliczenia: ' + st.round.bank);
  // trzy błędy
  for (let i = 0; i < 3; i++) { await admin.click('#btn-strike'); await admin.waitForTimeout(950); }
  st = await admin.evaluate(() => JSON.parse(localStorage.getItem('familiada.swieta.game.v1')));
  ok(st.round.phase === 'steal' && st.round.strikes === 3, 'faza przejęcia po 3 błędach');
  await tv.waitForFunction(() => document.querySelectorAll('#teamA-strikes i.on').length === 3);
  ok(await tv.isVisible('.team[data-team="B"].stealing'), 'TV pokazuje przejęcie');
  await tv.screenshot({ path: path.join(OUT, 'tv-steal.png') });
  // przejęcie udane
  await admin.click('.ans[data-i="2"]');
  await admin.waitForTimeout(300);
  st = await admin.evaluate(() => JSON.parse(localStorage.getItem('familiada.swieta.game.v1')));
  ok(st.round.phase === 'done' && st.round.awardedTo === 'B', 'pula przejęta przez B');
  const scoreB = st.teams[1].score;
  ok(scoreB === st.round.bank, 'wynik B = pula');
  await tv.waitForFunction((s) => document.getElementById('teamB-score').textContent === String(s), scoreB);
  await admin.screenshot({ path: path.join(OUT, 'admin-game.png'), fullPage: true });
  await tv.screenshot({ path: path.join(OUT, 'tv-board.png') });
});

await step('Cofnięcie ostatniej operacji (spójne na TV)', async () => {
  const before = await admin.evaluate(() => JSON.parse(localStorage.getItem('familiada.swieta.game.v1')));
  await admin.click('#btn-undo');
  await admin.waitForTimeout(300);
  const after = await admin.evaluate(() => JSON.parse(localStorage.getItem('familiada.swieta.game.v1')));
  ok(after.round.phase === 'steal' && after.teams[1].score === 0, 'cofnięto przejęcie');
  ok(after.rev > before.rev, 'rewizja rośnie po cofnięciu');
  await tv.waitForFunction(() => document.getElementById('teamB-score').textContent === '0');
  ok(await tv.$$eval('.slot.revealed', (e) => e.length) === 2, 'TV cofnął odsłonięcie');
  // nieudane przejęcie
  await admin.click('#btn-strike');
  await admin.waitForTimeout(300);
  const st = await admin.evaluate(() => JSON.parse(localStorage.getItem('familiada.swieta.game.v1')));
  ok(st.round.awardedTo === 'A' && st.teams[0].score === st.round.bank, 'nieudane przejęcie: pula dla A');
});

await step('Odświeżenie telefonu i TV odtwarza stan', async () => {
  const st = await admin.evaluate(() => JSON.parse(localStorage.getItem('familiada.swieta.game.v1')));
  await admin.reload();
  await admin.waitForSelector('#loading', { state: 'hidden' });
  ok(await admin.textContent('#a-score') === String(st.teams[0].score), 'telefon: wynik po odświeżeniu');
  ok(await admin.textContent('#q-text') === firstQuestion, 'telefon: pytanie po odświeżeniu');
  await tv.reload();
  ok(await tv.textContent('#teamA-score') === String(st.teams[0].score), 'TV: wynik z lokalnej kopii po odświeżeniu');
  ok(await tv.isVisible('#start-overlay'), 'TV prosi o kliknięcie (dźwięk)');
});

await step('Utrata połączenia i ponowne parowanie (nowy kod)', async () => {
  // po odświeżeniu obu stron połączenie WebRTC zostało zerwane
  await tv.click('#btn-start');
  await openHostPairing(tv);
  await tv.click('#direct-pair > summary');
  await tv.waitForFunction((prev) => { const t = document.getElementById('offer-code').textContent; return t.includes('#p=') && t !== prev; }, offerUrl, { timeout: 30000 });
  const url2 = await tv.textContent('#offer-code');
  ok(url2 !== offerUrl, 'nowy kod parowania');
  await admin.waitForSelector('text=TV niepołączony', { timeout: 12000 });
  // stary kod odpowiedzi nie zadziała: najpierw sprawdzamy komunikat o nieaktualnym kodzie
  await admin.goto(offerUrl);
  await admin.waitForSelector('#answer-code:not(:empty)', { state: 'attached', timeout: 10000 });
  const stale = await admin.textContent('#answer-code');
  await tv.fill('#answer-input', stale);
  await tv.click('#btn-answer');
  await tv.waitForSelector('#pair-status.err');
  ok(/starszego QR/.test(await tv.textContent('#pair-status')), 'odrzucony kod do starego QR');
  await admin.goto(url2);
  // zmienia się tylko #kod, więc strona się nie przeładowuje: czekamy na nową odpowiedź, a nie na poprzednią
  await admin.waitForFunction((prev) => { const t = document.getElementById('answer-code').textContent; return t && t !== prev; }, stale, { timeout: 10000 });
  await tv.fill('#answer-input', await admin.textContent('#answer-code'));
  await tv.click('#btn-answer');
  await tv.waitForSelector('#pair-overlay', { state: 'hidden', timeout: 30000 });
  const st = await admin.evaluate(() => JSON.parse(localStorage.getItem('familiada.swieta.game.v1')));
  await tv.waitForFunction((s) => document.getElementById('teamA-score').textContent === String(s), st.teams[0].score);
  // zerwanie: zamknięcie panelu
  await admin.goto('about:blank');
  await tv.waitForFunction(() => /Karol śpi|Czekam na telefon/.test(document.getElementById('conn-text').textContent), null, { timeout: 30000 });
  ok(true, 'TV wykrył zerwanie');
  await openHostPairing(tv);
  if (!(await tv.evaluate(() => document.getElementById('direct-pair').open))) await tv.click('#direct-pair > summary');
  await admin.goto(BASE + 'admin/');
  await admin.waitForSelector('#loading', { state: 'hidden' });
  await tv.waitForFunction((prev) => { const t = document.getElementById('offer-code').textContent; return t.includes('#p=') && t !== prev; }, url2, { timeout: 30000 });
  const url3 = await tv.textContent('#offer-code');
  await admin.goto(url3);
  await admin.waitForSelector('#answer-code:not(:empty)', { state: 'attached', timeout: 10000 });
  await tv.fill('#answer-input', await admin.textContent('#answer-code'));
  await tv.click('#btn-answer');
  await tv.waitForSelector('#pair-overlay', { state: 'hidden', timeout: 30000 });
});

await step('Format klasyczny: 6/6/6/5/3 odpowiedzi, ×1 ×1 ×1 ×2 ×3, dogrywka do 300', async () => {
  await admin.click('#btn-dlg-close', { timeout: 300 }).catch(() => {});
  await admin.evaluate(() => document.getElementById('dlg-pair').close());
  const readSt = () => admin.evaluate(() => JSON.parse(localStorage.getItem('familiada.swieta.game.v1')));
  let st = await readSt();
  ok(st.round.answers.length === 6, 'pierwsze pytanie: 6 odpowiedzi, jest ' + st.round.answers.length);
  ok(await tv.evaluate(() => document.querySelectorAll('#board .slot').length) === 6, 'TV: 6 pól');
  const rounds = st.settings.rounds;
  const usedQ = new Set([st.round.qid]);
  for (let r = st.game.roundIndex + 1; r < rounds; r++) {
    await admin.click('#btn-next');
    await admin.waitForTimeout(900);
    st = await readSt();
    ok(st.game.roundIndex === r, 'pytanie ' + (r + 1));
    ok(!usedQ.has(st.round.qid), 'pytanie się nie powtarza');
    usedQ.add(st.round.qid);
    ok(st.round.multiplier === [1, 1, 1, 2, 3][r], `mnożnik pytania ${r + 1}: ${st.round.multiplier}`);
    ok(st.round.answers.length === [6, 6, 6, 5, 3][r], `odpowiedzi w pytaniu ${r + 1}: ${st.round.answers.length}`);
    await tv.waitForFunction((n) => document.querySelectorAll('#board .slot').length === n, [6, 6, 6, 5, 3][r], { timeout: 5000 });
    const pts = st.round.answers.map((x) => x.points);
    ok(pts.every((x, i) => !i || x <= pts[i - 1]), 'najwyżej punktowane odpowiedzi, malejąco');
    await admin.click('#faceoff [data-control="B"]');
    await admin.click('.ans[data-i="0"]');
    await admin.waitForTimeout(1050);
    await admin.click('#btn-next'); // koniec rundy (confirm -> accept)
    await admin.waitForTimeout(900);
  }
  const setTarget = async (v) => {
    await admin.click('[data-go="settings"]');
    await admin.fill('#s-target', String(v));
    await admin.press('#s-target', 'Tab');
    await admin.click('[data-go="game"]');
  };
  // wymuszamy dogrywkę wysokim progiem (prawdziwy próg to 300)
  await setTarget(5000);
  ok(/Dogrywka/.test(await admin.textContent('#btn-next')), 'przycisk: dogrywka');
  await admin.click('#btn-next');
  await admin.waitForTimeout(900);
  st = await readSt();
  ok(st.round.multiplier === 3 && st.round.answers.length === 3, 'dogrywka: ×3 i 3 odpowiedzi');
  await tv.waitForFunction(() => /Dogrywka/.test(document.getElementById('round-label').textContent), null, { timeout: 5000 });
  await admin.click('#faceoff [data-control="A"]');
  await admin.click('.ans[data-i="0"]');
  await admin.waitForTimeout(1050);
  await setTarget(1);
  await admin.click('#btn-next'); // koniec rundy
  await admin.waitForTimeout(900);
  st = await readSt();
  ok(st.teams[0].score !== st.teams[1].score, 'jest lider');
  ok(/Finał/.test(await admin.textContent('#btn-next')), 'przycisk: finał');
});

await step('Finał: dwie osoby, zegar, powtórzona odpowiedź, zasłanianie, wynik', async () => {
  const readSt = () => admin.evaluate(() => JSON.parse(localStorage.getItem('familiada.swieta.game.v1')));
  // Ten scenariusz sprawdza finał dwóch osób (przełącznik „Rodzaj finału”); domyślny jest drużynowy
  await admin.evaluate(() => { const el = document.getElementById('s-finmode'); el.value = 'duo'; el.dispatchEvent(new Event('change', { bubbles: true })); });
  await admin.waitForTimeout(200);
  await admin.click('#btn-next');
  await admin.waitForSelector('#finale-live', { state: 'visible' });
  await tv.waitForSelector('#finale:visible', { timeout: 5000 });
  let st = await readSt();
  ok(st.game.status === 'finale' && st.finale.team === (st.teams[0].score > st.teams[1].score ? 'A' : 'B'), 'finał gra prowadząca drużyna');
  ok(st.finale.questions.length === 5, '5 pytań finału');
  ok(!st.finale.questions.some((q) => st.game.history.some((h) => h.qid === q.id)), 'pytania finału nie powtarzają się z gry');
  ok(await tv.evaluate(() => document.querySelectorAll('#fin-board li').length) === 5, 'TV: 5 wierszy');
  // zegar 15 s
  await admin.click('#fin-timer');
  await tv.waitForFunction(() => Number(document.getElementById('fin-clock').textContent) >= 13, null, { timeout: 3000 });
  await admin.click('#fin-timer'); // stop
  // pierwsza osoba: najlepsza odpowiedź w każdym pytaniu
  for (let q = 0; q < 5; q++) {
    const top = st.finale.questions[q].answers[0].text;
    await admin.fill('#fin-input', top);
    await admin.waitForSelector('#fin-suggest [data-fin-ai="0"]');
    await admin.click('#fin-suggest [data-fin-ai="0"]');
    await admin.waitForTimeout(330);
  }
  st = await readSt();
  ok(st.finale.entries[0].every((e) => e && e.ai === 0), 'pięć odpowiedzi pierwszej osoby');
  ok(await tv.evaluate(() => document.querySelectorAll('#fin-board .ft.a.hidden').length) === 5, 'TV: odpowiedzi zakryte do odsłonięcia');
  await admin.click('#fin-reveal-all');
  await tv.waitForFunction(() => document.querySelectorAll('#fin-board .ft.a.hidden').length === 0, null, { timeout: 5000 });
  const p1 = st.finale.entries[0].reduce((a, e) => a + e.points, 0);
  await tv.waitForFunction((x) => document.getElementById('fin-sum').textContent === String(x), p1, { timeout: 5000 });
  await admin.click('#btn-next'); // druga osoba
  await tv.waitForFunction(() => document.querySelectorAll('#fin-board .ft.a.hidden').length === 5, null, { timeout: 5000 });
  // powtórzona odpowiedź -> sygnał, bez zapisu
  await admin.fill('#fin-input', st.finale.questions[0].answers[0].text);
  await admin.waitForSelector('#fin-suggest .chip.warn');
  await admin.click('#fin-suggest .chip.warn');
  st = await readSt();
  ok(st.finale.entries[1][0] === null, 'powtórka nie została zapisana');
  ok(/Było/.test(st.host.line?.text || ''), 'Karol reaguje na powtórkę: ' + st.host.line?.text);
  for (let q = 0; q < 5; q++) {
    await admin.fill('#fin-input', st.finale.questions[q].answers[1].text);
    await admin.waitForSelector('#fin-suggest [data-fin-ai="1"]');
    await admin.click('#fin-suggest [data-fin-ai="1"]');
    await admin.waitForTimeout(330);
  }
  await admin.click('#btn-next'); // wynik
  await admin.waitForTimeout(500);
  st = await readSt();
  const total = st.finale.entries.flat().reduce((a, e) => a + e.points, 0);
  ok(st.game.status === 'finished' && st.finale.total === total, 'suma finału: ' + total);
  ok(st.finale.won === (total >= 200), 'wynik zgodny z progiem 200');
  await tv.waitForFunction(() => document.getElementById('fin-result').textContent.length > 3, null, { timeout: 5000 });
  ok(await tv.evaluate(() => document.querySelectorAll('#fin-board .hidden').length) === 0, 'TV: wszystko odsłonięte');
  await tv.waitForTimeout(800);
  await tv.screenshot({ path: path.join(OUT, 'tv-finale.png') });
  await admin.screenshot({ path: path.join(OUT, 'admin-finale.png'), fullPage: true });
  const host = await tv.textContent('#host-text');
  ok(host.length > 20, 'kwestia Karola na końcu: ' + host);
  console.log(`   finał: ${total} pkt, ${st.finale.won ? 'wygrana' : 'bez wygranej'}`);
});

await step('Tryb jednego urządzenia: panel i TV w jednej przeglądarce (bez WebRTC)', async () => {
  const ctx = await prepCtx(await browser.newContext());
  const a = await newPage(ctx, 'local-admin', PHONE);
  const t = await newPage(ctx, 'local-tv', { width: 1280, height: 720 });
  await t.addInitScript(() => { delete window.RTCPeerConnection; localStorage.setItem('familiada.swieta.karol.sleeps.v1', 'true'); });
  await a.goto(BASE + 'admin/');
  await a.waitForSelector('#loading', { state: 'hidden' });
  await t.goto(BASE + 'tv/');
  await t.click('#btn-start');
  await a.waitForSelector('text=TV w tym urządzeniu', { timeout: 8000 });
  await t.waitForFunction(() => /tym urządzeniu/.test(document.getElementById('conn-text').textContent), null, { timeout: 8000 });
  await a.click('#btn-go-round');
  const q = await a.textContent('#q-text');
  await t.waitForFunction((x) => document.getElementById('question-text').textContent === x, q, { timeout: 5000 });
  await ctx.close();
});

await step('Bez mikrofonu i bez syntezy mowy gra działa (pole ręczne, tekst prowadzącego)', async () => {
  const ctx = await prepCtx(await browser.newContext());
  await ctx.addInitScript(() => {
    delete window.SpeechRecognition; delete window.webkitSpeechRecognition;
    Object.defineProperty(window, 'speechSynthesis', { value: undefined });
  });
  const a = await newPage(ctx, 'nomic-admin', PHONE);
  const t = await newPage(ctx, 'nomic-tv', { width: 1280, height: 720 });
  await a.goto(BASE + 'admin/');
  await a.waitForSelector('#loading', { state: 'hidden' });
  ok(await a.isHidden('#btn-mic'), 'przycisk mikrofonu ukryty');
  ok(/wpisz/i.test(await a.textContent('#mic-info')), 'informacja o ręcznym wpisywaniu');
  await t.addInitScript(() => localStorage.setItem('familiada.swieta.karol.sleeps.v1', 'true')); // ręczny panel w tej samej przeglądarce
  await t.goto(BASE + 'tv/');
  ok(/napisy/i.test(await t.textContent('#tts-info')), 'TV: informacja, że kwestie będą napisami');
  await t.click('#btn-start');
  await a.waitForSelector('text=TV w tym urządzeniu', { timeout: 8000 });
  await a.click('#btn-go-round');
  await t.waitForFunction(() => document.getElementById('host-text').textContent.length > 10);
  await a.click('#faceoff [data-control="A"]');
  await a.click('.ans[data-i="0"]');
  await t.waitForFunction(() => document.querySelectorAll('.slot.revealed').length === 1);
  await ctx.close();
});

await step('Sam telewizor: QR z TV, kod dostępu, szyfrowany przekaźnik, wznowienie po odświeżeniu', async () => {
  const tctx = await prepCtx(await browser.newContext({ viewport: { width: 1280, height: 720 } }));
  await tctx.addInitScript(() => { delete window.RTCPeerConnection; }); // telewizor bez WebRTC i bez kamery
  const pctx = await prepCtx(await browser.newContext({ viewport: PHONE, hasTouch: true, isMobile: true }), { unlock: false });
  const t = await newPage(tctx, 'relay-tv', { width: 1280, height: 720 });
  const ph = await newPage(pctx, 'relay-phone', PHONE);
  await t.goto(BASE + 'tv/');
  ok(await t.evaluate(() => document.activeElement?.id) === 'btn-start', 'przycisk startu ma fokus (pilot)');
  await t.keyboard.press('Enter');
  await t.waitForSelector('#join-box', { state: 'visible', timeout: 15000 });
  ok(await t.isHidden('#pair-overlay'), 'bez kodu prowadzącego na starcie – prowadzi Karol');
  await openHostPairing(t);
  await t.waitForSelector('#relay-qr svg', { timeout: 15000 });
  await t.waitForFunction(() => /zeskanuj/i.test(document.getElementById('relay-status').textContent), null, { timeout: 15000 });
  const url = await t.evaluate(async () => {
    const svg = document.querySelector('#relay-qr svg');
    const img = new Image();
    img.src = 'data:image/svg+xml;base64,' + btoa(new XMLSerializer().serializeToString(svg));
    await img.decode();
    const c = document.createElement('canvas'); c.width = c.height = 600;
    const g = c.getContext('2d'); g.imageSmoothingEnabled = false; g.drawImage(img, 0, 0, 600, 600);
    await new Promise((r) => { const s = document.createElement('script'); s.src = '../assets/vendor/jsQR.js'; s.onload = r; document.head.appendChild(s); });
    return window.jsQR(g.getImageData(0, 0, 600, 600).data, 600, 600)?.data;
  });
  ok(url && url.startsWith(BASE + 'admin/#r='), 'QR prowadzi do panelu z kodem pokoju: ' + url);
  console.log(`   długość linku w QR: ${url.length} znaków`);
  await t.screenshot({ path: path.join(OUT, 'tv-relay-pairing.png') });
  await ph.goto(url);
  await ph.waitForSelector('#lock', { state: 'visible' });
  ok(!ph.url().includes('#r='), 'kod usunięty z paska adresu');
  await ph.fill('#lock-pin', '7309');
  await ph.press('#lock-pin', 'Enter');
  await t.waitForSelector('#pair-overlay', { state: 'hidden', timeout: 15000 });
  await ph.waitForSelector('text=TV połączony', { timeout: 10000 });
  await t.waitForFunction(() => document.getElementById('conn-text').textContent === 'Prowadzi telefon', null, { timeout: 10000 });
  await ph.click('[data-go="people"]');
  await ph.click('#btn-quick-add');
  await ph.fill('#quick-text', 'Bożenka Testowa; 70\nZbyszek; 12');
  await ph.click('#dlg-quick button[value=ok]');
  await ph.click('[data-go="game"]');
  await ph.click('#btn-go-round');
  const q = await ph.textContent('#q-text');
  await t.waitForFunction((x) => document.getElementById('question-text').textContent === x, q, { timeout: 8000 });
  // Broker widzi tylko szyfrogram
  const all = Buffer.concat(brokerPayloads);
  ok(brokerPayloads.length > 3, 'wiadomości szły przez broker: ' + brokerPayloads.length);
  ok(!all.includes(Buffer.from('Bożenka')) && !all.includes(Buffer.from('Zbyszek')) && !all.includes(Buffer.from('"update"')) && !all.includes(Buffer.from(q.slice(0, 12))), 'broker nie widzi treści (imion, pytania, typów wiadomości)');
  // Odświeżenie TV: łączy się z tym samym pokojem bez ponownego skanowania
  await t.reload();
  await t.click('#btn-start');
  await t.waitForFunction(() => document.getElementById('conn-text').textContent === 'Prowadzi telefon', null, { timeout: 20000 });
  await t.waitForFunction((x) => document.getElementById('question-text').textContent === x, q, { timeout: 8000 });
  // Odświeżenie telefonu: też wraca sam
  await ph.reload();
  await ph.waitForSelector('text=TV połączony', { timeout: 20000 });
  await ph.click('#faceoff [data-control="A"]');
  await ph.click('.ans[data-i="0"]');
  await t.waitForFunction(() => document.querySelectorAll('.slot.revealed').length === 1, null, { timeout: 8000 });
  await t.screenshot({ path: path.join(OUT, 'tv-relay-game.png') });
  await tctx.close(); await pctx.close();
});

await step('Panel w układzie telefonu: brak poziomego przewijania, duże przyciski', async () => {
  const p = await newPage(adminCtx, 'layout', PHONE);
  await p.goto(BASE + 'admin/');
  await p.waitForSelector('#loading', { state: 'hidden' });
  const m = await p.evaluate(() => ({ sw: document.documentElement.scrollWidth, w: innerWidth, btn: Math.min(...[...document.querySelectorAll('.actionbar .btn')].map((b) => b.getBoundingClientRect().height)) }));
  ok(m.sw <= m.w, `poziome przewijanie: ${m.sw} > ${m.w}`);
  ok(m.btn >= 56, 'wysokość przycisków akcji: ' + m.btn);
  await p.click('[data-go="questions"]');
  ok((await p.$$('#q-list li')).length >= 200, 'lista pytań');
  await p.click('[data-go="settings"]');
  await p.screenshot({ path: path.join(OUT, 'admin-settings.png'), fullPage: true });
  await p.close();
});

await step('Ekran TV w proporcji 16:9 i w innym oknie (1366×768)', async () => {
  const ratio = await tv.evaluate(() => { const r = document.getElementById('stage').getBoundingClientRect(); return r.width / r.height; });
  ok(Math.abs(ratio - 16 / 9) < 0.01, 'proporcja ' + ratio);
  await tv.setViewportSize({ width: 1366, height: 768 });
  // Ozdoby (tło, snopy światła, Karol) celowo wychodzą poza kadr; treść nie może.
  const fits = await tv.evaluate(() => [...document.querySelectorAll('.stage *')].filter((el) => !el.closest('[aria-hidden="true"]')).every((el) => { const r = el.getBoundingClientRect(); return r.right <= innerWidth + 1 && r.bottom <= innerHeight + 1; }));
  ok(fits, 'elementy mieszczą się w oknie');
});

await step('Karol z AI: gracze przedstawiają się sami, kwestie na żywo, pytania pod graczy', async () => {
  const ctx = await prepCtx(await browser.newContext({ viewport: PHONE, hasTouch: true, isMobile: true }));
  const ph = await newPage(ctx, 'ai', PHONE);
  await ph.goto(BASE + 'admin/');
  await ph.waitForSelector('#loading', { state: 'hidden' });
  await ph.click('[data-go="settings"]');
  ok(/nie jest jeszcze skonfigurowany/.test(await ph.textContent('#ai-status')), 'bez adresu pośrednika Karol mówi z szablonów');
  await ph.click('details:has(#s-ai-url) > summary');
  await ph.fill('#s-ai-url', aiProxy.url);
  await ph.press('#s-ai-url', 'Tab');
  await ph.click('[data-go="people"]');
  ph._promptAnswer = '2';
  await ph.click('#btn-anon-add');
  await ph.waitForFunction(() => document.querySelectorAll('#people-list .person').length === 2);
  await ph.click('[data-go="game"]');
  await ph.click('#btn-go-interview');
  // Jan 24.12: powitanie to stały, sprawdzony suchar z puli – nie z AI
  await ph.waitForFunction(() => /\?/.test(document.getElementById('talk-line').textContent) && !/Kwestia od AI/.test(document.getElementById('talk-line').textContent), null, { timeout: 8000 });
  ok(true, 'powitanie z puli sucharów, bez AI');
  // zasady (szablon), powitanie gracza bez imienia, pytanie o imię
  for (let i = 0; i < 12; i++) {
    if (await ph.isVisible('#talk-answer') && /imię/.test(await ph.textContent('#talk-who'))) break;
    await ph.click('#btn-talk-next');
    await ph.waitForTimeout(400);
  }
  ok(/imię/.test(await ph.textContent('#talk-who')), 'Karol pyta o imię: ' + await ph.textContent('#talk-who'));
  await ph.fill('#talk-input', 'Mam na imię Halina');
  await ph.click('#btn-talk-save');
  await ph.waitForFunction(() => /po odpowiedzi Mam na imię Halina/.test(document.getElementById('talk-line').textContent), null, { timeout: 8000 });
  const names = await ph.evaluate(() => JSON.parse(localStorage.getItem('familiada.swieta.game.v1')).players.map((p) => [p.name, !!p.anon]));
  ok(names[0][0] === 'Halina' && !names[0][1], 'gracz ma imię podane w rozmowie: ' + JSON.stringify(names));
  // zawód, potem pytania pod graczy (panel celowo pomija dotknięcia „Dalej” częstsze niż co 0,5 s, więc klikamy do skutku)
  for (let i = 0; i < 12 && !/zajęcie/.test(await ph.textContent('#talk-who')); i++) { await ph.click('#btn-talk-next'); await ph.waitForTimeout(300); }
  await ph.fill('#talk-input', 'pielęgniarka');
  await ph.click('#btn-talk-save');
  await ph.waitForFunction(() => /po odpowiedzi pielęgniarka/.test(document.getElementById('talk-line').textContent), null, { timeout: 8000 });
  ok(aiProxy.log.some((u) => /pielęgniarka/.test(u)), 'pośrednik dostał zawód gracza');
  await ph.click('[data-go="settings"]');
  await ph.click('#btn-ai-questions');
  await ph.waitForFunction(() => /pytań pod graczy/.test(document.getElementById('toasts').textContent), null, { timeout: 15000 });
  const src = await ph.evaluate(() => JSON.parse(localStorage.getItem('familiada.swieta.game.v1')).settings.questionSource);
  ok(src.startsWith('set:'), 'gra przełączona na zestaw pytań pod graczy');
  ok(/✅ AI działa/.test(await ph.textContent('#ai-status')), 'status: ' + await ph.textContent('#ai-status'));
  await ph.click('[data-go="talk"]');
  await ph.click('#btn-talk-skip');
  if (await ph.isVisible('#btn-go-round')) await ph.click('#btn-go-round');
  await ph.waitForFunction(() => /Halina/.test(document.getElementById('q-text')?.textContent || ''), null, { timeout: 8000 });
  ok(true, 'pierwsze pytanie jest pod gracza: ' + await ph.textContent('#q-text'));
  await ctx.close();
});

await step('Dwa mikrofony: wskaźniki L/P rozpoznają rozdzielone kanały (atrapa stereo)', async () => {
  // plik WAV: 1 s tonu tylko w lewym kanale, 1 s tylko w prawym
  const rate = 48000, n = rate * 2;
  const buf = Buffer.alloc(44 + n * 4);
  buf.write('RIFF', 0); buf.writeUInt32LE(36 + n * 4, 4); buf.write('WAVE', 8); buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(2, 22); buf.writeUInt32LE(rate, 24);
  buf.writeUInt32LE(rate * 4, 28); buf.writeUInt16LE(4, 32); buf.writeUInt16LE(16, 34); buf.write('data', 36); buf.writeUInt32LE(n * 4, 40);
  for (let i = 0; i < n; i++) {
    const v = Math.round(Math.sin(2 * Math.PI * 440 * i / rate) * 12000);
    buf.writeInt16LE(i < rate ? v : 0, 44 + i * 4);
    buf.writeInt16LE(i < rate ? 0 : v, 46 + i * 4);
  }
  const wav = path.join(OUT, 'stereo-test.wav');
  fs.writeFileSync(wav, buf);
  const b2 = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${wav}`, '--autoplay-policy=no-user-gesture-required'] });
  const ctx = await prepCtx(await b2.newContext({ viewport: PHONE, permissions: ['microphone'] }));
  const ph = await ctx.newPage();
  await ph.goto(BASE + 'admin/');
  await ph.waitForSelector('#loading', { state: 'hidden' });
  await ph.click('[data-go="settings"]');
  await ph.click('#btn-stereo');
  await ph.waitForFunction(() => /rozdzielone/.test(document.getElementById('st-verdict').textContent), null, { timeout: 8000 });
  ok(true, await ph.textContent('#st-verdict'));
  await ph.click('#btn-stereo');
  await b2.close();
});

await step('Tryb demo: przykładowa rodzina i od razu pierwsze pytanie', async () => {
  const ctx = await prepCtx(await browser.newContext({ viewport: PHONE, hasTouch: true, isMobile: true }));
  const ph = await newPage(ctx, 'demo', PHONE);
  await ph.goto(BASE + 'admin/#demo');
  await ph.waitForFunction(() => (document.getElementById('q-text')?.textContent || '').length > 5, null, { timeout: 8000 });
  const st = await ph.evaluate(() => JSON.parse(localStorage.getItem('familiada.swieta.game.v1')));
  ok(st.players.length === 6 && st.players.every((p) => p.team), 'sześć osób w dwóch drużynach');
  ok(st.teams.map((t) => t.name).join('/') === 'Renifery/Bałwanki', 'nazwy drużyn demo');
  ok(st.game.status === 'playing', 'gra trwa: ' + await ph.textContent('#q-text'));
  ok(!(await ph.evaluate(() => location.hash)), 'adres bez #demo (odświeżenie nie resetuje gry)');
  await ctx.close();
});

function silentWav(ms = 300) {
  const n = Math.floor(24000 * ms / 1000) * 2;
  const b = Buffer.alloc(44 + n);
  b.write('RIFF', 0); b.writeUInt32LE(36 + n, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(24000, 24); b.writeUInt32LE(48000, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n, 40);
  return b;
}

await step('Lektor AI i ustawienia dźwięku: głos z pośrednika, pytanie osobnym nagraniem, przełączniki', async () => {
  const ctx = await prepCtx(await browser.newContext());
  const a = await newPage(ctx, 'tts-admin', PHONE);
  const t = await newPage(ctx, 'tts-tv', { width: 1280, height: 720 });
  await t.addInitScript(() => { delete window.RTCPeerConnection; });
  await a.goto(BASE + 'admin/');
  await a.waitForSelector('#loading', { state: 'hidden' });
  await a.click('[data-go="settings"]');
  ok(await a.isChecked('#s-voice-ai') && await a.isChecked('#s-sfx') && await a.isChecked('#s-music') && await a.isChecked('#s-voice-on'), 'domyślnie lektor, efekty i muzyka włączone');
  await a.click('label.switch:has(#s-music)');
  ok(await a.evaluate(() => JSON.parse(localStorage.getItem('familiada.swieta.game.v1')).settings.music.on === false), 'muzykę można wyłączyć');
  await a.click('label.switch:has(#s-music)');
  await a.click('details:has(#s-ai-url) > summary');
  await a.fill('#s-ai-url', aiProxy.url);
  await a.press('#s-ai-url', 'Tab');
  await t.addInitScript(() => localStorage.setItem('familiada.swieta.karol.sleeps.v1', 'true')); // ręczny panel w tej samej przeglądarce
  await t.goto(BASE + 'tv/');
  await t.click('#btn-start');
  await a.waitForSelector('text=TV w tym urządzeniu', { timeout: 8000 });
  await a.click('#btn-test-tts');
  await a.waitForFunction(() => /Lektor działa \(ElevenLabs/.test(document.getElementById('tts-status').textContent), null, { timeout: 8000 });
  ok(aiProxy.ttsLog.some((x) => /Próba mikrofonu/.test(x)), 'test lektora poszedł przez pośrednika do ElevenLabs');
  // Stała kwestia z nagrania: bez pośrednika i bez kosztów.
  const { audioKey } = await import('../../assets/js/core/stock.js');
  const stockText = 'Próba mikrofonu! Raz, dwa, trzy. Proszę państwa, słychać mnie?';
  const key = await audioKey(stockText);
  let played = false;
  await t.route('**/assets/audio/karol/index.json', (r) => r.fulfill({ contentType: 'application/json', body: JSON.stringify({ files: [key] }) }));
  await t.route(`**/assets/audio/karol/${key}.mp3`, async (r) => { played = true; const res = await fetch(aiProxy.url + '/health'); await res.text(); r.fulfill({ contentType: 'audio/wav', body: silentWav() }); });
  await t.evaluate(() => location.reload());
  await t.waitForLoadState('load');
  await t.click('#btn-start');
  await a.waitForSelector('text=TV w tym urządzeniu', { timeout: 8000 });
  const before = aiProxy.ttsLog.length;
  await a.click('#btn-test-tts');
  await t.waitForFunction(() => true);
  for (let i = 0; i < 40 && !played; i++) await t.waitForTimeout(100);
  ok(played && aiProxy.ttsLog.length === before, 'stała kwestia odtworzona z nagrania, bez lektora AI');
  await t.unroute('**/assets/audio/karol/index.json');
  await a.click('[data-go="game"]');
  await a.click('#btn-go-round');
  const q = await a.textContent('#q-text');
  await t.waitForFunction((x) => document.getElementById('question-text').textContent === x && !document.querySelector('.q-hidden'), q, { timeout: 10000 });
  ok(aiProxy.ttsLog.includes('Pytanie: ' + q), 'pytanie czytane osobnym nagraniem (do zapamiętania w pamięci podręcznej)');
  // „Wycisz głos” osobno od muzyki: przy wyciszonym głosie żadnych zapytań do lektora, napis zostaje
  await t.click('#btn-voice');
  ok(await t.evaluate(() => document.getElementById('btn-voice').classList.contains('off') && !document.getElementById('btn-music').classList.contains('off')), 'głos wyciszony, muzyka nie');
  const quiet = aiProxy.ttsLog.length;
  await a.evaluate(() => document.getElementById('btn-test-tts').click()); // przycisk w ustawieniach, teraz ukrytych
  await t.waitForTimeout(1500);
  ok(aiProxy.ttsLog.length === quiet, 'wyciszony głos nie wysyła nic do lektora');
  await t.click('#btn-voice');
  await t.click('#btn-music');
  ok(await t.evaluate(() => document.getElementById('btn-music').classList.contains('off')), 'muzyka wyciszona osobno');
  await t.click('#btn-music');
  await ctx.close();
});

await step('Telefony graczy: QR, profil z selfie, „Znam!” w pojedynku, odpowiedź do panelu', async () => {
  const actx = await prepCtx(await browser.newContext({ viewport: PHONE, hasTouch: true, isMobile: true }));
  const ad = await newPage(actx, 'admin-players', PHONE);
  await ad.goto(BASE + 'admin/');
  await ad.waitForSelector('#loading', { state: 'hidden' });
  await ad.click('[data-go="people"]');
  await ad.waitForSelector('#players-join a', { timeout: 10000 });
  const url = await ad.getAttribute('#players-join a', 'href');
  ok(/\/join\/#j=\d\./.test(url), 'link dla graczy: ' + url.slice(0, 60));
  // zdjęcie testowe (PNG 2x2)
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGP8z8DAwMDAxMDAwMDAAAANHQEDasKb6QAAAABJRU5ErkJggg==', 'base64');
  const phones = [];
  for (const [name, job] of [['Halina', 'pielęgniarka'], ['Kuba', 'uczeń']]) {
    const ctx = await prepCtx(await browser.newContext({ viewport: PHONE, hasTouch: true, isMobile: true }), { unlock: false });
    const pg = await newPage(ctx, 'player-' + name, PHONE);
    await pg.goto(url);
    ok(!(await pg.isVisible('#lock')), 'gracz nie potrzebuje kodu dostępu');
    await pg.fill('[name="name"]', name);
    await pg.fill('[name="job"]', job);
    await pg.waitForFunction(() => document.getElementById('j-conn').classList.contains('on'), null, { timeout: 10000 }).catch(async () => { throw new Error('telefon gracza nie połączył się: ' + await pg.textContent('#j-conn')); });
    await pg.click('#j-form button[type="submit"]');
    // pierwsze dołączenie: ankieta, potem podstrona „Zdjęcie”, potem „Dodatki” (można pominąć)
    await pg.waitForSelector('#p-src', { state: 'visible' });
    ok(await pg.isHidden('#p-tools'), 'na podstronie „Zdjęcie” nie ma dodatków');
    await pg.setInputFiles('#j-photo', { name: 'me.png', mimeType: 'image/png', buffer: png });
    await pg.click('#p-ok:not([disabled])');
    await pg.waitForSelector('#p-tools', { state: 'visible' });
    ok(await pg.isHidden('#p-src'), 'na podstronie „Dodatki” nie ma aparatu');
    await pg.click('#p-cancel');
    await pg.waitForFunction(() => /data:image\/jpeg/.test(document.getElementById('j-me-avatar').style.backgroundImage));
    phones.push({ ctx, pg, name });
  }
  await ad.waitForFunction(() => document.querySelectorAll('#people-list .person .ph').length === 2, null, { timeout: 10000 }).catch(async () => { throw new Error('panel: ' + await ad.textContent('#people-list')); });
  ok(true, 'panel widzi obu graczy ze zdjęciami');
  // „Dodatki” w trakcie gry, także gdy telefon pamięta tylko gotowe zdjęcie (starszy profil): bez włączania aparatu
  {
    const pg = phones[0].pg;
    await pg.evaluate(() => { const k = 'familiada.swieta.myprofile.v1'; const p = JSON.parse(localStorage.getItem(k)); delete p.photoRaw; delete p.acc; localStorage.setItem(k, JSON.stringify(p)); });
    await pg.reload();
    let camera = 0;
    pg.on('filechooser', () => { camera++; });
    await pg.waitForFunction(() => document.getElementById('j-conn').classList.contains('on'), null, { timeout: 10000 });
    const phId = await pg.evaluate(() => JSON.parse(localStorage.getItem('familiada.swieta.pid.v1')));
    const onPanel = () => ad.evaluate((id) => document.querySelector(`.person:has([data-edit="${id}"]) .ph`)?.src || '', phId);
    const before = await onPanel();
    await pg.click('#j-edit');
    await pg.click('#m-acc');
    await pg.click('.p-item[data-id="czapka"]');
    await pg.waitForSelector('.p-item[data-id="czapka"][aria-pressed="true"]');
    await pg.waitForSelector('#p-ok:not([disabled])', { timeout: 15000 });
    ok(await pg.isEnabled('#p-plus'), 'rozmiar dodatku można zmienić');
    // drugi dodatek naraz (Jan: najwyżej 2); trzeci zastępuje zaznaczony, więc zawsze są najwyżej dwa
    await pg.click('.p-item[data-id="broda"]');
    await pg.waitForSelector('.p-item[data-id="broda"][aria-pressed="true"]');
    ok(await pg.evaluate(() => document.querySelectorAll('.p-item[aria-pressed="true"]').length) === 2, 'dwa dodatki naraz');
    await pg.click('.p-item[data-id="nos"]');
    await pg.waitForSelector('.p-item[data-id="nos"][aria-pressed="true"]');
    ok(await pg.evaluate(() => document.querySelectorAll('.p-item[aria-pressed="true"]').length) === 2, 'najwyżej dwa dodatki');
    await pg.click('.p-item[data-id="nos"]'); // drugie dotknięcie zdejmuje
    await pg.waitForSelector('.p-item[data-id="nos"][aria-pressed="false"]');
    await pg.click('.p-item[data-id="broda"]');
    await pg.waitForSelector('.p-item[data-id="broda"][aria-pressed="true"]');
    // czapka znów zaznaczona do skalowania: dotknij jej na zdjęciu
    await pg.click('#p-plus');
    const box = await pg.locator('#p-canvas').boundingBox();
    await pg.mouse.move(box.x + 100, box.y + 100); await pg.mouse.down(); await pg.mouse.move(box.x + 130, box.y + 120, { steps: 4 }); await pg.mouse.up();
    await pg.click('#p-ok');
    ok(await pg.isVisible('#j-game'), 'po „Gotowe” gracz wraca prosto do gry');
    ok(camera === 0, 'zmiana dodatku nie włącza aparatu');
    const saved = await pg.evaluate(() => JSON.parse(localStorage.getItem('familiada.swieta.myprofile.v1')));
    ok(Array.isArray(saved.acc) && saved.acc.map((x) => x.id).join() === 'czapka,broda' && saved.acc.some((x) => x.w > x.w0) && saved.photoRaw, 'dwa dodatki i rozmiar zapisane');
    for (let i = 0; i < 40 && (await onPanel()) === before; i++) await pg.waitForTimeout(200);
    ok((await onPanel()) !== before, 'nowe zdjęcie dociera do Karola bez wysyłania ankiety');
    // anulowanie niczego nie zmienia
    await pg.click('#j-edit');
    await pg.click('#m-acc');
    await pg.click('.p-item[data-id=""]');
    await pg.click('#p-cancel');
    ok(await pg.evaluate((x) => localStorage.getItem('familiada.swieta.myprofile.v1') === x, JSON.stringify(saved)), '„Anuluj” zostawia poprzednie zdjęcie');
    // „Moje dane” to sam formularz: zapis nie rusza zdjęcia ani dodatku
    await pg.click('#j-edit');
    await pg.click('#m-form');
    ok(await pg.isHidden('#j-photo-ed'), '„Moje dane” bez zdjęcia i dodatków');
    await pg.fill('[name="hobbies"]', 'szachy');
    await pg.click('#j-submit');
    ok(await pg.isVisible('#j-game'), 'po „Zapisz” gracz wraca do gry');
    const after = await pg.evaluate(() => JSON.parse(localStorage.getItem('familiada.swieta.myprofile.v1')));
    ok(after.hobbies === 'szachy' && after.photo === saved.photo && after.acc?.[0]?.id === 'czapka', 'dane zapisane, zdjęcie i dodatek bez zmian');
  }
  const ids = await ad.evaluate(() => JSON.parse(localStorage.getItem('familiada.swieta.game.v1')).players.map((p) => p.id));
  await ad.click(`[data-assign="A"][data-id="${ids[0]}"]`);
  await ad.click(`[data-assign="B"][data-id="${ids[1]}"]`);
  await phones[0].pg.waitForFunction(() => /^Ekipa (Nos Pluta|Ogon Mela)$/.test(document.getElementById('j-me-team').textContent), null, { timeout: 8000 });
  await ad.click('[data-go="game"]');
  await ad.click('#btn-go-round');
  await phones[0].pg.waitForFunction(() => /Karol czyta/.test(document.getElementById('j-status').textContent), null, { timeout: 8000 });
  ok(await phones[0].pg.isHidden('#j-q'), 'pytanie ukryte, dopóki Karol czyta');
  await phones[0].pg.waitForSelector('#j-buzz', { state: 'visible', timeout: 25000 });
  ok(await phones[0].pg.isVisible('#j-q'), 'po przeczytaniu pytanie widać na telefonie');
  await phones[0].pg.click('#j-buzz');
  await ad.waitForFunction(() => /Pierwsza ręka/.test(document.getElementById('toasts').textContent), null, { timeout: 8000 });
  ok(true, 'Karol ogłasza, kto był pierwszy');
  await phones[1].pg.waitForSelector('#j-buzz', { state: 'hidden', timeout: 8000 });
  await phones[0].pg.waitForSelector('#j-answer', { state: 'visible', timeout: 8000 });
  await phones[0].pg.fill('#j-text', 'karp');
  await phones[0].pg.click('#j-send');
  await ad.waitForFunction(() => document.getElementById('answer-input').value === 'karp', null, { timeout: 8000 });
  ok(/Halina/.test(await ad.textContent('#phone-answer')), 'odpowiedź z telefonu w panelu: ' + await ad.textContent('#phone-answer'));
  for (const ph of phones) await ph.ctx.close();
  await actx.close();
});

await step('Karol prowadzi sam: TV bez prowadzącego, gracze z telefonów, cała gra z finałem i zmianą ekranu', async () => {
  const fast = async (ctx) => { await ctx.addInitScript(() => { if (location.protocol !== 'about:') localStorage.setItem('familiada.test.fast', '1'); }); return ctx; };
  const tvc = await fast(await prepCtx(await browser.newContext({ viewport: { width: 1280, height: 720 } })));
  let t = await newPage(tvc, 'karol-tv', { width: 1280, height: 720 });
  await t.goto(BASE + 'tv/');
  await t.click('#btn-start');
  await t.waitForSelector('#join-box', { state: 'visible', timeout: 20000 });
  ok(await t.isHidden('#pair-overlay'), 'TV nie pokazuje kodu dla telefonu prowadzącego');
  await t.waitForFunction(() => document.getElementById('conn-text').textContent === 'Prowadzi Karol', null, { timeout: 10000 });
  const joinUrl = async (page) => page.evaluate(() => JSON.parse(localStorage.getItem('familiada.swieta.tvview.v1') || 'null')?.join);
  await t.waitForFunction(() => JSON.parse(localStorage.getItem('familiada.swieta.tvview.v1') || 'null')?.join, null, { timeout: 15000 });
  let url = await joinUrl(t);
  ok(/\/join\/#j=/.test(url || ''), 'QR dla graczy: ' + url);
  const names = [['Ala', 9], ['Bartek', 35], ['Celina', 62], ['Darek', 41], ['Edek', 50]]; // 3 na 2: w większej drużynie kapitan wybiera finalistów
  const phones = [];
  for (const [name, age] of names) {
    const ctx = await prepCtx(await browser.newContext({ viewport: PHONE, hasTouch: true, isMobile: true }), { unlock: false });
    const pg = await newPage(ctx, 'karol-' + name, PHONE);
    await pg.goto(url);
    await pg.fill('[name="name"]', name);
    await pg.fill('[name="age"]', String(age));
    await pg.fill('[name="job"]', 'testuję grę');
    await pg.fill('[name="hobbies"]', 'narty');
    await pg.waitForFunction(() => document.getElementById('j-conn').classList.contains('on'), null, { timeout: 10000 });
    await pg.click('#j-form button[type="submit"]');
    await pg.click('#p-cancel'); // bez zdjęcia
    phones.push({ ctx, pg, name });
  }
  await phones[0].pg.waitForSelector('#j-start', { state: 'visible', timeout: 15000 });
  await t.waitForTimeout(800); await t.screenshot({ path: path.join(OUT, 'karol-lobby.png') });
  await phones[0].pg.click('#j-start');
  const game = (page) => page.evaluate(() => JSON.parse(localStorage.getItem('familiada.swieta.game.v1') || 'null'));
  // Gracze „grają”: zgłaszają się, odpowiadają (czasem dobrze, czasem źle), w finale też.
  let k = 0;
  let stop = false;
  const seen = new Set();
  let interrupts = 0, rereads = 0, choices = 0, passes = 0, chains = 0, topCuts = 0;
  // Przycisk mógł zniknąć w międzyczasie (np. kliknął go obserwator): bez krótkiego limitu cała pętla stałaby 30 s.
  const QUICK = { timeout: 1000 };
  const play = async () => {
    while (!stop) {
      const s = await game(t).catch(() => null);
      if (s?.finale?.mode === 'teams' && s.finale.phase === 'reveal' && s.finale.revealed?.[1]?.B && !play.revShot) { play.revShot = 1; await t.screenshot({ path: path.join(OUT, 'karol-finale-reveal.png') }).catch(() => {}); }
      const lt = s?.host?.line?.text || '';
      if (/Stop! Słucham!/.test(lt) && play.last !== lt + s.host.line.at) { interrupts++; play.last = lt + s.host.line.at; }
      if (/posłuchaj całego pytania|Całe pytanie brzmiało/.test(lt) && play.re !== s.host.line.at) { rereads++; play.re = s.host.line.at; }
      if (/Pytanie przechodzi dalej/.test(lt) && play.ch !== s.host.line.at) { chains++; play.ch = s.host.line.at; }
      for (const ph of phones) {
        if (stop) break;
        // Dopóki nie widzieliśmy przerwania, gracz klika „Znam!” od razu po pojawieniu się przycisku (niezależnie od szybkości maszyny).
        const st = await ph.pg.evaluate((eager) => {
          window.__eager = eager;
          if (window.__buzzObs) return;
          const b = document.getElementById('j-buzz');
          window.__buzzObs = new MutationObserver(() => { if (window.__eager && !b.hidden) setTimeout(() => { if (!b.hidden) b.click(); }, 30); });
          window.__buzzObs.observe(b, { attributes: true, attributeFilter: ['hidden'] });
        }, rereads === 0 || topCuts === 0).then(() => ph.pg.evaluate(() => ({
          ready: !document.getElementById('j-ready').hidden,
          buzz: !document.getElementById('j-buzz').hidden,
          choice: !document.getElementById('j-choice').hidden,
          props: !document.getElementById('j-props').hidden,
          conf: !document.getElementById('j-confer').hidden,
          fin2: !document.getElementById('j-fin2').hidden && !document.getElementById('j-fin2-q').hidden,
          capWait: /Drużyna wpisuje propozycje/.test(document.getElementById('j-status').textContent),
          finpick: !document.getElementById('j-finpick').hidden,
          ans: !document.getElementById('j-answer').hidden,
          q: document.getElementById('j-q').hidden ? '' : document.getElementById('j-q').textContent,
        }))).catch(() => ({}));
        for (const k of ['ready', 'buzz', 'choice', 'props', 'conf', 'fin2', 'ans']) if (st[k] && !(play.shots ||= {})[k]) { play.shots[k] = 1; await ph.pg.screenshot({ path: path.join(OUT, `phone-${k}.png`) }).catch(() => {}); }
        if (st.ready) { await ph.pg.click('#j-ready', QUICK).catch(() => {}); continue; }
        if (st.buzz && !(rereads === 0 || topCuts === 0)) { await ph.pg.click('#j-buzz', QUICK).catch(() => {}); continue; }
        if (st.choice) { choices++; const pass = choices % 2 === 0; if (pass) passes++; await ph.pg.click(pass ? '#j-pass' : '#j-play', QUICK).catch(() => {}); continue; }
        if (st.finpick) { play.fin = (play.fin || 0) + 1; for (const n of [1, 0]) await ph.pg.click(`#j-finpick-list .j-prop >> nth=${n}`, QUICK).catch(() => {}); await ph.pg.click('#j-finpick-ok', QUICK).catch(() => {}); continue; } // kapitan wybiera finalistów
        if (st.fin2) {
          play.fin2 = (play.fin2 || 0) + 1;
          if (play.fin2 === 6) await t.screenshot({ path: path.join(OUT, "karol-finale-qs.png") }).catch(() => {});
          const fqText = await ph.pg.textContent('#j-fin2-q').catch(() => '');
          const fq = s?.finale?.questions.find((q) => q.question === fqText);
          const ans = fq ? fq.answers[play.fin2 % 2].text : 'nie wiem'; // czasem ta sama odpowiedź u obojga – powtórka i poprawka kapitana
          await ph.pg.fill('#j-fin2-text', ans, QUICK).catch(() => {}); await ph.pg.click('#j-fin2-send', QUICK).catch(() => {}); continue;
        }
        if (st.conf && ph.confRound !== s?.game?.roundIndex) { ph.confRound = s?.game?.roundIndex; play.confs = (play.confs || 0) + 1; await ph.pg.fill('#j-conf-text', 'opłatek', QUICK).catch(() => {}); await ph.pg.click('#j-conf-send', QUICK).catch(() => {}); }
        if (st.capWait) continue; // kapitan czeka na propozycje drużyny (sam też mógłby odpowiedzieć)
        if (st.props) { play.picks = (play.picks || 0) + 1; await ph.pg.click('.j-prop', QUICK).catch(() => {}); continue; } // kapitan wybiera propozycję
        if (!st.ans || !s) continue;
        const now = (await game(t).catch(() => null)) || s; // świeży stan: poprzedni mógł być jeszcze sprzed pytania
        let text = 'lubię pierniki';
        if (now.game.status === 'finale' && now.finale) {
          const fq = now.finale.questions.find((q) => q.question === st.q);
          text = fq ? fq.answers[(k++) % 3].text : 'nie wiem';
        } else if (now.round && now.game.status === 'playing') {
          seen.add(now.game.roundIndex);
          const open = now.round.answers.filter((a) => !a.revealed);
          // przerwane czytanie i od razu najlepsza odpowiedź: Karol ma doczytać pytanie i grać dalej (kiedyś gra tu stawała)
          const topCut = now.round.phase === 'faceoff' && !st.q && topCuts === 0;
          // potem, aż do skutku (w dowolnej rundzie), obie osoby z pojedynku pudłują – pytanie ma przejść do kolejnych osób
          const forceMiss = !topCut && now.round.phase === 'faceoff' && now.game.roundIndex >= 1 && chains === 0;
          if (topCut) topCuts++;
          // jedna runda kończy się trzema błędami: przejęcie z naradą i wyborem kapitana
          const forceStrike = now.round.phase === 'play' && now.game.roundIndex === 2 && !play.picks;
          text = topCut ? now.round.answers[0].text : (forceMiss || forceStrike || k++ % 4 === 3 || !open.length) ? 'zupełnie nie wiem' : open[k % open.length].text;
        }
        await ph.pg.fill('#j-text', text, QUICK).catch(() => {});
        await ph.pg.click('#j-send', QUICK).catch(() => {});
      }
      await new Promise((r) => setTimeout(r, 250));
    }
  };
  const loop = play();
  const waitGame = async (page, pred, ms, what) => {
    const end = Date.now() + ms;
    while (Date.now() < end) { const s = await game(page).catch(() => null); if (s && pred(s)) return s; await new Promise((r) => setTimeout(r, 400)); }
    const s = await game(page).catch(() => null);
    const sts = await Promise.all(phones.map((ph) => ph.pg.textContent('#j-status').catch(() => '?')));
    console.log('   telefony:', sts.join(' | '), '| kontrola:', s?.round?.controlling, 'pytanie widoczne:', !!s?.round?.question);
    throw new Error(`${what}: status=${s?.game?.status} runda=${s?.game?.roundIndex} faza=${s?.round?.phase} linia=${s?.host?.line?.text} finał=${s?.finale ? JSON.stringify({ ph: s.finale.phase, pl: s.finale.players, e: s.finale.entries?.map((x) => x.map((y) => (y ? y.text : null))), t: s.finale.timer }) : "-"}`);
  };
  await waitGame(t, (s) => s.game.status === 'intro', 15000, 'rozmowa się nie zaczęła');
  await waitGame(t, (s) => s.players.every((p) => p.team), 120000, 'Karol nie wylosował drużyn');
  await waitGame(t, (s) => s.game.status === 'playing' && s.game.roundIndex >= 1, 150000, 'nie ma drugiej rundy');
  await t.screenshot({ path: path.join(OUT, 'karol-round.png') });
  // Telewizor „padł”: podłączamy laptop (nowa przeglądarka), gracze skanują nowy kod, gra wraca z telefonów.
  await t.waitForTimeout(2500); // kopia stanu dociera do telefonów (wysyłana co chwilę)
  const before = await game(t);
  await t.close();
  const lap = await fast(await prepCtx(await browser.newContext({ viewport: { width: 1366, height: 768 } })));
  t = await newPage(lap, 'karol-laptop', { width: 1366, height: 768 });
  await t.goto(BASE + 'tv/');
  await t.click('#btn-start');
  await t.waitForSelector('#join-box', { state: 'visible', timeout: 20000 });
  url = await joinUrl(t);
  for (const ph of phones) await ph.pg.goto(url);
  const after = await waitGame(t, (s) => s.game.status !== 'setup', 30000, 'laptop nie przejął gry z telefonów');
  ok(after.game.roundIndex >= before.game.roundIndex && after.teams[0].score + after.teams[1].score >= before.teams[0].score + before.teams[1].score - 1, `stan po zmianie ekranu: runda ${after.game.roundIndex} (było ${before.game.roundIndex}), wyniki ${after.teams.map((x) => x.score)} (było ${before.teams.map((x) => x.score)})`);
  const awardWatch = (async () => { // plansze nagród mijają szybko (mowa w testach jest skrócona) – patrzymy od razu
    const gp = await t.waitForSelector('#award-board[data-kind="gp"]:not([hidden])', { timeout: 420000 }).then(() => true).catch(() => false);
    if (gp) await t.waitForTimeout(1100), await t.screenshot({ path: path.join(OUT, 'karol-award-gp.png') }).catch(() => {});
    const mvp = await t.waitForSelector('#award-board[data-kind="mvp"]:not([hidden])', { timeout: 60000 }).then(() => true).catch(() => false);
    if (mvp) await t.waitForTimeout(1100), await t.screenshot({ path: path.join(OUT, 'karol-award-mvp.png') }).catch(() => {});
    return gp && mvp;
  })();
  const fin = await waitGame(t, (s) => s.game.status === 'finished', 360000, 'gra nie dobiegła końca');
  stop = true;
  ok(play.picks > 0, 'przejęcie: kapitan wybrał propozycję drużyny na telefonie');
  ok(play.confs > 0, 'narada: gracze wpisali propozycje na telefonach (' + (play.confs || 0) + ')');
  {
    const g = await game(t);
    const size = g?.finale ? g.players.filter((p) => p.team === g.finale.team).length : 0;
    if (g?.finale?.mode === 'teams') ok(g.finale.players.length === g.players.filter((p) => p.team).length, 'finał drużynowy: grają wszyscy (' + g.finale.players.length + ')');
    else {
      if (size > 2) ok(play.fin > 0, 'kapitan wybrał finalistów na telefonie');
      if (g?.finale) ok(g.finale.players.length === 2, 'dwie osoby w finale');
    }
  }
  await loop;
  await t.waitForTimeout(800);
  await t.screenshot({ path: path.join(OUT, 'karol-end.png') });
  if (fin.finale?.mode === 'teams') {
    ok(fin.finale.revealed.every((rv) => rv.A && rv.B), 'finał drużynowy: sprawdzone wszystkie pytania obu drużyn');
    ok(fin.finale.awards?.gp?.name && fin.finale.awards?.mvp?.name, `Grand Prix: ${fin.finale.awards?.gp?.name} (${fin.finale.awards?.gp?.points}), MVP: ${fin.finale.awards?.mvp?.name} (${fin.finale.awards?.mvp?.points})`);
    ok(fin.game.winner === fin.finale.winnerTeam, `wygrywa drużyna z finału: ${fin.finale.totals.A} : ${fin.finale.totals.B}`);
    ok(await awardWatch, 'osobne plansze: Grand Prix, potem MVP');
    await t.waitForSelector('#endcard:not([hidden])', { timeout: 40000 }).catch(() => {});
    ok(await t.isVisible('#endcard') && !(await t.isVisible('#award-board')), 'po nagrodach plansza końcowa');
    ok(await t.isVisible('#btn-newteams') && /Gramy dalej/.test(await t.textContent('#btn-again')), 'przyciski: Gramy dalej, Nowe składy, Zakończ grę');
    await t.waitForTimeout(3000);
    await t.screenshot({ path: path.join(OUT, 'karol-endcard-awards.png') });
  } else ok(fin.finale ? fin.finale.entries.flat().every(Boolean) : true, 'finał: wszystkie odpowiedzi zapisane');
  if (fin.finale) ok(play.fin2 > 0, 'finał: odpowiedzi wpisane na telefonach (' + (play.fin2 || 0) + ')');
  const ap = await t.evaluate(() => JSON.parse(localStorage.getItem('familiada.swieta.apstats.v1') || '{}')).catch(() => ({}));
  interrupts = Math.max(interrupts, ap.interrupts || 0);
  rereads = Math.max(rereads, ap.rereads || 0);
  chains = Math.max(chains, ap.chains || 0);
  console.log(`   przerwania „Znam!” w trakcie pytania: ${interrupts}, ponowne czytanie pytania: ${rereads}`);
  console.log(`   wybór po pojedynku: ${choices} (oddane: ${passes}), pytanie przechodzi dalej po pudłach: ${chains}`);
  ok(interrupts > 0 && rereads > 0, 'Karol przerywa czytanie po „Znam!” i czyta pytanie jeszcze raz drugiej osobie');
  ok(choices > 0 && passes > 0, 'zwycięzca pojedynku wybiera „Gramy” albo „Oddajemy” na telefonie');
  ok(topCuts > 0, 'przerwane pytanie z najlepszą odpowiedzią nie zatrzymuje gry');
  ok(chains > 0, 'po pudłach obu osób z pojedynku pytanie przechodzi do kolejnych osób');
  console.log(`   rundy: ${fin.game.roundIndex + 1}, wynik ${fin.teams.map((x) => `${x.name} ${x.score}`).join(' : ')}, finał: ${fin.finale ? fin.finale.total + ' pkt' : 'brak'}, przejęcia z wyborem kapitana: ${play.picks || 0}, finaliści wybrani przez kapitana: ${play.fin ? 'tak' : 'nie'}`);
  // Plansza końcowa: zwycięska drużyna, fajerwerki, „Graj dalej” = nowa gra z tymi samymi graczami
  await t.waitForSelector('#endcard:not([hidden])', { timeout: 15000 });
  await t.waitForTimeout(1500);
  await t.screenshot({ path: path.join(OUT, 'karol-endcard.png') });
  const nPl = fin.players.length;
  ok(await t.isVisible('#btn-again'), 'plansza końcowa z przyciskiem „Graj dalej”');
  await t.click('#btn-again');
  await waitGame(t, (s) => s.game.status !== 'finished' && s.players.length === nPl, 20000, '„Graj dalej” nie zaczęło nowej gry');
  ok(true, '„Graj dalej”: nowa gra, ci sami gracze');
  for (const ph of phones) await ph.ctx.close();
  await tvc.close(); await lap.close();
});

await step('„Od nowa” i „Zakończ grę” na TV: stara gra nie wraca z kopii na telefonach', async () => {
  const fast = async (ctx) => { await ctx.addInitScript(() => { if (location.protocol !== 'about:') localStorage.setItem('familiada.test.fast', '1'); }); return ctx; };
  const tvc = await fast(await prepCtx(await browser.newContext({ viewport: { width: 1280, height: 720 } })));
  const t = await newPage(tvc, 'reset-tv', { width: 1280, height: 720 });
  await t.goto(BASE + 'tv/');
  await t.click('#btn-start');
  await t.waitForFunction(() => JSON.parse(localStorage.getItem('familiada.swieta.tvview.v1') || 'null')?.join, null, { timeout: 20000 });
  const url = await t.evaluate(() => JSON.parse(localStorage.getItem('familiada.swieta.tvview.v1')).join);
  const phones = [];
  for (const name of ['Ola', 'Piotr', 'Rysiek']) {
    const ctx = await prepCtx(await browser.newContext({ viewport: PHONE, hasTouch: true, isMobile: true }), { unlock: false });
    const pg = await newPage(ctx, 'reset-' + name, PHONE);
    await pg.goto(url);
    await pg.fill('[name="name"]', name);
    await pg.fill('[name="age"]', '30');
    await pg.fill('[name="job"]', 'test');
    await pg.fill('[name="hobbies"]', 'test');
    await pg.waitForFunction(() => document.getElementById('j-conn').classList.contains('on'), null, { timeout: 10000 });
    await pg.click('#j-form button[type="submit"]');
    await pg.click('#p-cancel'); // bez zdjęcia
    phones.push({ ctx, pg });
  }
  const view = () => t.evaluate(() => JSON.parse(localStorage.getItem('familiada.swieta.tvview.v1') || 'null'));
  const waitView = async (pred, ms, what) => { const end = Date.now() + ms; while (Date.now() < end) { const v = await view(); if (v && pred(v)) return v; await t.waitForTimeout(300); } throw new Error(what); };
  await phones[0].pg.waitForSelector('#j-start', { state: 'visible', timeout: 15000 });
  await phones[0].pg.click('#j-start');
  // gracze klikają „Gotowy!”, aż gra ruszy
  const end = Date.now() + 60000;
  while (Date.now() < end) {
    for (const ph of phones) if (await ph.pg.isVisible('#j-ready').catch(() => false)) await ph.pg.click('#j-ready').catch(() => {});
    const v = await view();
    if (v?.game?.status === 'playing') break;
    await t.waitForTimeout(400);
  }
  await waitView((v) => v.game.status === 'playing', 5000, 'gra nie ruszyła');
  await t.waitForTimeout(1500); // telefony dostają kopię stanu
  ok(await phones[0].pg.evaluate(() => !!localStorage.getItem('familiada.swieta.snap.v1')), 'telefon ma kopię gry');
  await t.click('#btn-restart'); await t.click('#btn-restart');
  await waitView((v) => v.game.status === 'setup' && v.players.length === 3 && v.players.every((p) => !p.team), 8000, '„Od nowa” nie wróciło do poczekalni z tymi samymi graczami');
  await t.waitForTimeout(1000);
  ok(await phones[0].pg.evaluate(() => !localStorage.getItem('familiada.swieta.snap.v1')), 'telefon skasował starą kopię');
  for (const ph of phones) await ph.pg.reload();
  await t.waitForTimeout(6000);
  ok((await view()).game.status === 'setup', 'po odświeżeniu telefonów stara gra nie wraca');
  await t.click('#btn-end'); await t.click('#btn-end');
  await waitView((v) => v.game.status === 'setup' && v.players.length <= 3, 8000, '„Zakończ grę” nie zadziałało');
  await t.waitForURL((u) => !/\/tv\//.test(u.pathname), { timeout: 8000 });
  ok(await t.evaluate(() => !document.querySelector('iframe[title="Karol"]')), '„Zakończ grę”: TV wraca do ekranu głównego, Karol wyłączony');
  ok(!(await t.evaluate(() => JSON.parse(localStorage.getItem('familiada.swieta.game.v1') || 'null')?.players || [])).length, '„Zakończ grę”: nowa gra bez starych graczy');
  await t.goto(BASE + 'tv/');
  await t.click('#btn-start');
  await t.waitForSelector('#join-box', { state: 'visible', timeout: 20000 });
  await t.click('#btn-stop');
  await t.waitForSelector('#stop-overlay', { state: 'visible', timeout: 3000 });
  await t.waitForTimeout(1200);
  ok(await t.evaluate(() => !document.querySelector('iframe[title="Karol"]')), 'STOP: Karol (mózg gry) wyłączony');
  await t.reload();
  await t.waitForTimeout(1500);
  ok(await t.isVisible('#stop-overlay') && await t.evaluate(() => !document.querySelector('iframe[title="Karol"]')), 'STOP trzyma po odświeżeniu TV');
  await t.click('#btn-unstop');
  await t.waitForFunction(() => !!document.querySelector('iframe[title="Karol"]'), null, { timeout: 5000 });
  for (const ph of phones) await ph.ctx.close();
  await tvc.close();
});

await step('Awaryjnie: telefon prowadzącego przejmuje grę od Karola i oddaje ją z powrotem', async () => {
  const tvc = await prepCtx(await browser.newContext({ viewport: { width: 1280, height: 720 } }));
  const pc = await prepCtx(await browser.newContext({ viewport: PHONE, hasTouch: true, isMobile: true }));
  const t = await newPage(tvc, 'sleep-tv', { width: 1280, height: 720 });
  const ad = await newPage(pc, 'sleep-admin', PHONE);
  await t.goto(BASE + 'tv/');
  await t.click('#btn-start');
  await t.waitForFunction(() => document.getElementById('conn-text').textContent === 'Prowadzi Karol', null, { timeout: 15000 });
  // Karol ma już gracza (dodany „ręcznie” w stanie mózgu przez telefon gracza zastępczo – tu: wpis do stanu)
  await t.waitForFunction(() => JSON.parse(localStorage.getItem('familiada.swieta.tvview.v1') || 'null')?.join, null, { timeout: 15000 });
  const url = await t.evaluate(() => JSON.parse(localStorage.getItem('familiada.swieta.tvview.v1')).join);
  const gp = await newPage(pc, 'sleep-player', PHONE);
  await gp.goto(url);
  await gp.fill('[name="name"]', 'Halina');
  await gp.waitForFunction(() => document.getElementById('j-conn').classList.contains('on'), null, { timeout: 10000 });
  await gp.click('#j-form button[type="submit"]');
  await gp.click('#p-cancel');
  await t.waitForFunction(() => JSON.parse(localStorage.getItem('familiada.swieta.game.v1') || '{}').players?.length === 1, null, { timeout: 15000 });
  await t.click('#btn-pair');
  await t.click('#set-host');
  await t.waitForSelector('#relay-qr svg', { timeout: 15000 });
  const code = await t.evaluate(() => document.getElementById('relay-qr').dataset.url);
  await ad.goto(code);
  await ad.waitForSelector('#loading', { state: 'hidden' });
  await t.waitForFunction(() => document.getElementById('conn-text').textContent === 'Prowadzi telefon', null, { timeout: 20000 });
  await ad.waitForFunction(() => JSON.parse(localStorage.getItem('familiada.swieta.game.v1') || '{}').players?.some((p) => p.name === 'Halina'), null, { timeout: 10000 });
  ok(await t.evaluate(() => !document.querySelector('iframe[title="Karol"]')), 'Karol śpi (mózg wyłączony)');
  ok(true, 'telefon prowadzącego przejął stan gry od Karola (z graczem)');
  await ad.click('[data-go="settings"]');
  await ad.waitForSelector('#btn-handback', { state: 'visible', timeout: 10000 });
  await ad.click('#btn-handback');
  await t.waitForFunction(() => document.getElementById('conn-text').textContent === 'Prowadzi Karol', null, { timeout: 20000 });
  ok(await t.evaluate(() => JSON.parse(localStorage.getItem('familiada.swieta.game.v1')).players.some((p) => p.name === 'Halina')), 'Karol wrócił z tym samym stanem');
  await tvc.close(); await pc.close();
});

await step('„Uzupełnij składy”: wirtualni goście grają sami i znikają z końcem gry', async () => {
  const tvc = await prepCtx(await browser.newContext({ viewport: { width: 1280, height: 720 } }));
  await tvc.addInitScript(() => { if (location.protocol !== 'about:') localStorage.setItem('familiada.test.fast', '1'); });
  const t = await newPage(tvc, 'bots-tv', { width: 1280, height: 720 });
  await t.goto(BASE + 'tv/');
  await t.click('#btn-start');
  await t.waitForSelector('#join-box', { state: 'visible', timeout: 20000 });
  await t.waitForFunction(() => JSON.parse(localStorage.getItem('familiada.swieta.tvview.v1') || 'null')?.join, null, { timeout: 15000 });
  const url = await t.evaluate(() => JSON.parse(localStorage.getItem('familiada.swieta.tvview.v1')).join);
  const ctx = await prepCtx(await browser.newContext({ viewport: PHONE, hasTouch: true, isMobile: true }), { unlock: false });
  const ph = await newPage(ctx, 'bots-phone', PHONE);
  await ph.goto(url);
  await ph.fill('[name="name"]', 'Halina');
  await ph.fill('[name="age"]', '44');
  await ph.waitForFunction(() => document.getElementById('j-conn').classList.contains('on'), null, { timeout: 10000 });
  await ph.click('#j-form button[type="submit"]');
  await ph.click('#p-cancel');
  const game = () => t.evaluate(() => JSON.parse(localStorage.getItem('familiada.swieta.game.v1') || 'null'));
  await t.waitForFunction(() => JSON.parse(localStorage.getItem('familiada.swieta.game.v1') || 'null')?.players?.length === 1, null, { timeout: 10000 });
  await t.waitForSelector('#btn-fill', { state: 'visible', timeout: 5000 });
  await t.screenshot({ path: path.join(OUT, 'bots-lobby.png') });
  await t.click('#btn-fill');
  await t.waitForFunction(() => JSON.parse(localStorage.getItem('familiada.swieta.game.v1') || 'null')?.players?.length >= 3, null, { timeout: 5000 });
  let s = await game();
  const bots = s.players.filter((p) => p.bot);
  ok(bots.length === 2 && bots.every((b) => b.name && b.age), 'dolosowani goście: ' + bots.map((b) => b.name).join(', '));
  await t.waitForSelector('#btn-fill', { state: 'hidden', timeout: 5000 });
  await ph.waitForSelector('#j-start', { state: 'visible', timeout: 15000 });
  await ph.click('#j-start');
  // Człowiek tylko klika „Gotowy” i, gdy musi, mówi „nie wiem”; resztę grają goście.
  const end = Date.now() + 150000;
  let botHits = 0;
  while (Date.now() < end) {
    const st = await ph.evaluate(() => ({ ready: !document.getElementById('j-ready').hidden, choice: !document.getElementById('j-choice').hidden, ans: !document.getElementById('j-answer').hidden })).catch(() => ({}));
    if (st.ready) await ph.click('#j-ready').catch(() => {});
    else if (st.choice) await ph.click('#j-play').catch(() => {});
    else if (st.ans) { await ph.fill('#j-text', 'nie wiem').catch(() => {}); await ph.click('#j-send').catch(() => {}); }
    if (await t.isVisible('#spotlight:not([hidden])').catch(() => false)) { const dv = await t.evaluate(() => document.getElementById('spotlight').className); if (!globalThis.__sp?.[dv.includes('duel') ? 'd' : 's']) { (globalThis.__sp ||= {})[dv.includes('duel') ? 'd' : 's'] = 1; await t.waitForTimeout(1200); await t.screenshot({ path: path.join(OUT, 'spot-' + (dv.includes('duel') ? 'duel' : 'solo') + '.png') }); } }
    s = await game().catch(() => s);
    botHits += (s?.round?.answers || []).filter((a) => a.revealed && a.by && !a.free).length > 0 && !botHits ? 1 : 0; // człowiek mówi tylko „nie wiem”, więc trafienia są gości
    if (s && s.game.roundIndex >= 1 && botHits) break;
    await t.waitForTimeout(500);
  }
  ok(s.game.roundIndex >= 1, 'gra doszła do 2. pytania z gośćmi (runda ' + (s.game.roundIndex + 1) + ')');
  ok(botHits > 0, 'goście sami trafiają odpowiedzi');
  const stats = await t.evaluate(() => JSON.parse(localStorage.getItem('familiada.swieta.apstats.v1') || '{}'));
  console.log('   statystyki Karola:', JSON.stringify(stats));
  ok(stats.calls > 0, 'Karol wywołuje kolejne osoby do odpowiedzi');
  // small talk tylko z prawdziwymi graczami (z gośćmi Karol nie rozmawia), więc tu go nie sprawdzamy
  // Log Karola: pobierany z TV, zawiera czytanie pytania i wywołania graczy
  await t.evaluate(() => { document.getElementById('settings-overlay').hidden = false; });
  const [dl] = await Promise.all([t.waitForEvent('download', { timeout: 8000 }), t.click('#set-log')]);
  const logTxt = fs.readFileSync(await dl.path(), 'utf8');
  ok(/Pytanie: /.test(logTxt) && logTxt.split('\n').length > 10, 'log Karola ma wypowiedzi i czytanie pytania (' + logTxt.split('\n').length + ' linii)');
  await t.evaluate(() => { document.getElementById('settings-overlay').hidden = true; });
  await t.hover('#conn');
  await t.click('#btn-end'); await t.click('#btn-end');
  await t.waitForURL((u) => !/\/tv\//.test(u.pathname), { timeout: 8000 });
  await t.waitForFunction(() => (JSON.parse(localStorage.getItem('familiada.swieta.game.v1') || 'null')?.players || []).every((p) => !p.bot), null, { timeout: 8000 });
  s = await game();
  ok(s.game.status === 'setup' && !s.players.some((p) => p.bot), 'po „Zakończ grę” gości nie ma');
  await ctx.close();
  await tvc.close();
});

await step('Gracz wychodzi z gry i wraca: w poczekalni, po odświeżeniu i w trakcie gry (ta sama osoba, ta sama drużyna)', async () => {
  const tvc = await prepCtx(await browser.newContext({ viewport: { width: 1280, height: 720 } }));
  await tvc.addInitScript(() => { if (location.protocol !== 'about:') localStorage.setItem('familiada.test.fast', '1'); });
  const t = await newPage(tvc, 'rejoin-tv', { width: 1280, height: 720 });
  await t.goto(BASE + 'tv/');
  await t.click('#btn-start');
  await t.waitForFunction(() => JSON.parse(localStorage.getItem('familiada.swieta.tvview.v1') || 'null')?.join, null, { timeout: 20000 });
  const url = await t.evaluate(() => JSON.parse(localStorage.getItem('familiada.swieta.tvview.v1')).join);
  const game = () => t.evaluate(() => JSON.parse(localStorage.getItem('familiada.swieta.game.v1') || 'null'));
  const players = async () => ((await game())?.players || []);
  const ctx = await prepCtx(await browser.newContext({ viewport: PHONE, hasTouch: true, isMobile: true }), { unlock: false });
  const ph = await newPage(ctx, 'rejoin-phone', PHONE);
  await ph.goto(url);
  await ph.fill('[name="name"]', 'Halina');
  await ph.fill('[name="age"]', '44');
  await ph.waitForFunction(() => document.getElementById('j-conn').classList.contains('on'), null, { timeout: 10000 });
  await ph.click('#j-form button[type="submit"]');
  await t.waitForFunction(() => JSON.parse(localStorage.getItem('familiada.swieta.game.v1') || 'null')?.players?.some((p) => p.name === 'Halina'), null, { timeout: 10000 });
  const pid = (await players()).find((p) => p.name === 'Halina').id;
  const closeEditor = async () => { for (let i = 0; i < 3 && await ph.isVisible('#j-photo-ed'); i++) { await ph.click('#p-cancel').catch(() => {}); await ph.waitForTimeout(300); } };
  await closeEditor();
  const leave = async () => {
    await ph.click('#j-edit');
    await ph.click('#m-leave'); await ph.click('#m-leave');
    await ph.waitForSelector('#j-form', { state: 'visible', timeout: 5000 });
  };
  const rejoin = async () => {
    await ph.click('#j-form button[type="submit"]');
    await closeEditor();
    await ph.waitForSelector('#j-game', { state: 'visible', timeout: 5000 });
  };
  // 1) poczekalnia: wyjście i powrót
  await leave();
  await t.waitForFunction((id) => !JSON.parse(localStorage.getItem('familiada.swieta.game.v1')).players.some((p) => p.id === id), pid, { timeout: 8000 });
  ok(true, 'wyjście z poczekalni usuwa gracza z TV');
  await rejoin();
  await t.waitForFunction((id) => JSON.parse(localStorage.getItem('familiada.swieta.game.v1')).players.some((p) => p.id === id), pid, { timeout: 8000 });
  ok(true, 'powrót do poczekalni: ta sama osoba');
  // 2) odświeżenie telefonu w poczekalni
  await ph.reload();
  await ph.waitForSelector('#j-game', { state: 'visible', timeout: 10000 });
  ok((await players()).filter((p) => p.name === 'Halina').length === 1, 'po odświeżeniu jedna Halina');
  // 3) w trakcie gry
  await t.click('#btn-fill');
  await t.waitForFunction(() => JSON.parse(localStorage.getItem('familiada.swieta.game.v1')).players.length >= 3, null, { timeout: 5000 });
  await ph.waitForSelector('#j-start', { state: 'visible', timeout: 15000 });
  await ph.click('#j-start');
  await t.waitForFunction(() => JSON.parse(localStorage.getItem('familiada.swieta.game.v1')).game.status === 'playing', null, { timeout: 90000 });
  const team = (await players()).find((p) => p.id === pid).team;
  ok(team === 'A' || team === 'B', 'Halina w drużynie ' + team);
  await ph.waitForSelector('#j-game', { state: 'visible', timeout: 5000 });
  await leave();
  await t.waitForFunction((id) => !JSON.parse(localStorage.getItem('familiada.swieta.game.v1')).players.some((p) => p.id === id), pid, { timeout: 8000 });
  ok(true, 'wyjście w trakcie gry: gracz znika z TV');
  await ph.waitForTimeout(1000);
  await rejoin();
  await t.waitForFunction((id) => JSON.parse(localStorage.getItem('familiada.swieta.game.v1')).players.some((p) => p.id === id), pid, { timeout: 8000 });
  let me = (await players()).find((p) => p.id === pid);
  ok(me.team === team, `po powrocie ta sama drużyna (${me.team} = ${team})`);
  // 4) odświeżenie telefonu w trakcie gry
  await ph.reload();
  await ph.waitForSelector('#j-game', { state: 'visible', timeout: 10000 });
  await ph.waitForFunction(() => /^Ekipa (Ogon Mela|Nos Pluta)$/.test(document.getElementById('j-me-team').textContent), null, { timeout: 10000 });
  me = (await players()).find((p) => p.id === pid);
  ok(me && me.team === team, 'po odświeżeniu w grze ta sama drużyna');
  const s = await game();
  ok(['playing', 'roundEnd', 'finale', 'finished'].includes(s.game.status), 'gra trwa dalej: ' + s.game.status);
  await t.hover('#conn'); await t.click('#btn-end'); await t.click('#btn-end');
  await ctx.close(); await tvc.close();
});

await step('Zdjęcia po finale: Grand Prix, MVP i drużyna z selfie (atrapa Gemini), zdjęcie na telefonie zdobywcy', async () => {
  const tvc = await prepCtx(await browser.newContext({ viewport: { width: 1280, height: 720 }, ...(process.env.REC_AWARDS ? { recordVideo: { dir: process.env.REC_AWARDS, size: { width: 1280, height: 720 } } } : {}) }));
  await tvc.addInitScript(() => { if (location.protocol !== 'about:') localStorage.setItem('familiada.test.fast', '1'); });
  const ad = await newPage(tvc, 'img-admin', PHONE);
  await ad.goto(BASE + 'admin/');
  await ad.waitForSelector('#loading', { state: 'hidden' });
  await ad.click('[data-go="settings"]');
  await ad.click('details:has(#s-ai-url) > summary');
  await ad.fill('#s-ai-url', aiProxy.url);
  await ad.press('#s-ai-url', 'Tab');
  await ad.close();
  const t = await newPage(tvc, 'img-tv', { width: 1280, height: 720 });
  await t.goto(BASE + 'tv/');
  await t.click('#btn-start');
  await t.waitForFunction(() => JSON.parse(localStorage.getItem('familiada.swieta.tvview.v1') || 'null')?.join, null, { timeout: 15000 });
  const url = await t.evaluate(() => JSON.parse(localStorage.getItem('familiada.swieta.tvview.v1')).join);
  const png = fs.readFileSync(new URL('../../assets/images/druzyny/melo.webp', import.meta.url));
  const ctx = await prepCtx(await browser.newContext({ viewport: PHONE, hasTouch: true, isMobile: true }), { unlock: false });
  const pg = await newPage(ctx, 'img-phone', PHONE);
  await pg.goto(url);
  await pg.fill('[name="name"]', 'Halina');
  await pg.fill('[name="age"]', '44');
  await pg.waitForFunction(() => document.getElementById('j-conn').classList.contains('on'), null, { timeout: 10000 });
  await pg.click('#j-form button[type="submit"]');
  await pg.waitForSelector('#p-src', { state: 'visible' });
  await pg.setInputFiles('#j-photo', { name: 'me.webp', mimeType: 'image/webp', buffer: png });
  await pg.click('#p-ok:not([disabled])');
  await pg.waitForSelector('#p-tools', { state: 'visible' });
  await pg.click('#p-cancel');
  await t.waitForSelector('#btn-test-fin', { state: 'visible', timeout: 20000 });
  await t.click('#btn-test-fin');
  const rules = await t.waitForSelector('#fin-rules:not([hidden])', { timeout: 90000 }).then(() => true).catch(() => false);
  if (rules) { await t.waitForTimeout(150); await t.screenshot({ path: path.join(OUT, 'fin-rules.png') }); }
  ok(rules, 'TV pokazuje osobny ekran z instrukcją finału');
  const game = () => t.evaluate(() => JSON.parse(localStorage.getItem('familiada.swieta.game.v1') || 'null'));
  // Halina wpisuje najlepsze odpowiedzi, żeby jej drużyna wygrała i dostała Grand Prix
  const until = Date.now() + 240000;
  let typed = 0;
  while (Date.now() < until) {
    const s = await game().catch(() => null);
    if (s?.game?.status === 'finished') break;
    if (await pg.isVisible('#j-ready').catch(() => false)) await pg.click('#j-ready', { timeout: 1000 }).catch(() => {});
    if (await pg.isVisible('#j-fin2-q').catch(() => false)) {
      const q = await pg.textContent('#j-fin2-q').catch(() => '');
      const fq = s?.finale?.questions?.find((x) => x.question === q);
      if (fq && !typed) await pg.screenshot({ path: path.join(OUT, 'phone-fin2-big.png') }).catch(() => {});
      if (fq) { await pg.fill('#j-fin2-text', fq.answers[0].text, { timeout: 1000 }).catch(() => {}); await pg.click('#j-fin2-send', { timeout: 1000 }).catch(() => {}); typed++; }
    }
    await pg.waitForTimeout(300);
  }
  const s = await game();
  ok(s?.finale?.mode === 'teams' && s.game.status === 'finished', 'finał drużynowy dobiegł końca (' + s?.game?.status + ', wpisane: ' + typed + ')');
  ok(aiProxy.imageLog.length >= 2, 'Worker dostał zlecenia zdjęć: ' + aiProxy.imageLog.length);
  ok(aiProxy.imageLog.some((x) => /BOTH teams/.test(x.prompt) && /WINNING team/.test(x.prompt)), 'jest zlecenie zdjęcia obu drużyn (wygrani z pucharem, przegrani klaszczą)');
  const trophy = await t.waitForSelector('#award-trophy:not([hidden])', { timeout: 60000 }).then(() => true).catch(() => false);
  if (trophy) { await t.waitForTimeout(3500); await t.screenshot({ path: path.join(OUT, 'award-trophy.png') }); }
  ok(trophy, 'TV pokazuje wejście pucharu (klip) przed zdjęciem');
  const full = await t.waitForSelector('#award-full:not([hidden])', { timeout: 60000 }).then(() => true).catch(() => false);
  if (full) { await t.waitForTimeout(900); await t.screenshot({ path: path.join(OUT, 'award-full.png') }); }
  ok(full, 'TV pokazuje zdjęcie obu drużyn na pełnym ekranie');
  ok(aiProxy.imageLog.every((x) => x.photos >= 1 && /Christmas sweater in (red|green)/.test(x.prompt)), 'zdjęcia z selfie i sweterkiem w kolorze drużyny');
  const sus = await t.waitForSelector('.award-board.suspense[data-kind="gp"]', { timeout: 60000 }).then(() => true).catch(() => false);
  if (sus) { await t.waitForTimeout(700); await t.screenshot({ path: path.join(OUT, 'award-suspense.png') }); }
  ok(sus, 'Grand Prix: najpierw kategoria, zwycięzca ukryty (napięcie)');
  const post = await t.waitForSelector('.award-board.has-post #award-post:not([hidden])', { timeout: 60000 }).then(() => true).catch(() => false);
  if (post) { await t.waitForTimeout(900); await t.screenshot({ path: path.join(OUT, 'award-post.png') }); }
  ok(post, 'TV pokazuje zdjęcie jak post z social mediów');
  for (const [sel, name] of [['.award-board[data-kind="special"]:not(.suspense)', 'award-special'], ['#award-stats:not([hidden])', 'award-stats'], ['#award-cover:not([hidden])', 'award-cover']]) {
    const seen = await t.waitForSelector(sel, { timeout: 60000 }).then(() => true).catch(() => false);
    if (seen) { await t.waitForTimeout(1500); await t.screenshot({ path: path.join(OUT, name + '.png') }); }
    ok(seen || name === 'award-special', 'plansza po finale: ' + name);
  }
  const gift = await pg.waitForSelector('#j-gifts:not([hidden]) [data-gift]', { timeout: 40000 }).then(() => true).catch(() => false);
  if (gift) await pg.screenshot({ path: path.join(OUT, 'phone-gift.png') });
  ok(gift, 'telefon zdobywcy ma swoje zdjęcie z przyciskiem „Zapisz”');
  await t.hover('#conn').catch(() => {}); await t.click('#btn-end').catch(() => {}); await t.click('#btn-end').catch(() => {});
  await ctx.close(); await tvc.close();
});

await step('Konsola i sieć bez błędów', async () => {
  const filtered = consoleErrors.filter((e) => !/favicon|about:blank/.test(e));
  ok(filtered.length === 0, filtered.join('\n'));
});

await browser.close();
await broker.close();
await aiProxy.close();
const failed = results.filter((r) => !r.pass);
fs.writeFileSync(path.join(OUT, 'report.json'), JSON.stringify({ date: new Date().toISOString(), base: BASE, results }, null, 2));
console.log(`\n${results.length - failed.length}/${results.length} scenariuszy zaliczonych`);
process.exit(failed.length ? 1 : 0);
