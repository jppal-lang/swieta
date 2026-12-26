// Build produkcyjny: walidacja danych, kontrola ścieżek i sekretów, kopia plików do dist/.
// Aplikacja to czysty statyczny frontend (ES modules) — build nie bundluje, tylko sprawdza i kopiuje.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = path.join(root, 'dist');
const INCLUDE = ['index.html', 'tv', 'admin', 'join', 'assets', 'data/questions.json', 'data/host-lines.json', '.nojekyll', '404.html'];
const problems = [];

// 1. Baza pytań aktualna względem źródła
execFileSync(process.execPath, [path.join(root, 'scripts/build-questions.mjs')], { stdio: 'inherit' });

// 2. JSON poprawny
for (const f of ['data/questions.json', 'data/host-lines.json']) {
  try { JSON.parse(fs.readFileSync(path.join(root, f), 'utf8')); } catch (e) { problems.push(`${f}: ${e.message}`); }
}

function walk(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    return e.isDirectory() ? walk(p) : [p];
  });
}

// 3. Brak ścieżek absolutnych (aplikacja musi działać pod /swieta/)
const files = INCLUDE.flatMap((f) => {
  const p = path.join(root, f);
  if (!fs.existsSync(p)) return [];
  return fs.statSync(p).isDirectory() ? walk(p) : [p];
});
for (const f of files.filter((x) => /\.(html|css|js|mjs)$/.test(x) && !x.includes('/vendor/') && !x.endsWith('404.html'))) {
  const src = fs.readFileSync(f, 'utf8');
  const rel = path.relative(root, f);
  const abs = src.match(/(?:href|src)=["']\/(?!\/)[^"']*/g) || [];
  const absCss = src.match(/url\(\s*["']?\/(?!\/)[^)]*\)/g) || [];
  const absFetch = src.match(/fetch\(\s*["']\/(?!\/)/g) || [];
  [...abs, ...absCss, ...absFetch].forEach((m) => problems.push(`${rel}: ścieżka absolutna ${m}`));
}

// 4. Brak sekretów
const SECRET = /(api[_-]?key|secret|token|password|passwd)\s*[:=]\s*["'][A-Za-z0-9_\-]{12,}["']|AKIA[0-9A-Z]{16}|sk-[A-Za-z0-9]{20,}|ghp_[A-Za-z0-9]{30,}|AIza[0-9A-Za-z_-]{35}/i;
for (const f of files) {
  if (/\.(png|jpg|ico|mp4|webm)$/.test(f)) continue;
  const src = fs.readFileSync(f, 'utf8');
  if (SECRET.test(src)) problems.push(`${path.relative(root, f)}: wygląda na sekret`);
}

if (problems.length) {
  console.error('BUILD PRZERWANY:\n' + problems.join('\n'));
  process.exit(1);
}

// 5. Kopia do dist/
fs.rmSync(dist, { recursive: true, force: true });
for (const f of files) {
  const out = path.join(dist, path.relative(root, f));
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.copyFileSync(f, out);
}
// 6. Numer wersji: TV pokazuje go w ustawieniach i sam wczytuje nową wersję między grami.
let sha = process.env.GITHUB_SHA || '';
try { if (!sha) sha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root }).toString().trim(); } catch { /* bez gita */ }
fs.writeFileSync(path.join(dist, 'version.json'), JSON.stringify({ v: (sha || 'lokalna').slice(0, 7), at: new Date().toISOString() }));
// 7. Znacznik wersji w adresach plików (Jan 26.12: po publikacji przeglądarka trzymała stary kod do 10 minut).
const V = (sha || String(Date.now())).slice(0, 7);
for (const f of walk(dist)) {
  if (f.includes('/vendor/')) continue;
  if (f.endsWith('.html')) {
    const src = fs.readFileSync(f, 'utf8');
    fs.writeFileSync(f, src.replace(/((?:src|href)=["'])((?:\.\.?\/)[^"'?#]+\.(?:js|css))(["'])/g, `$1$2?v=${V}$3`));
  } else if (f.endsWith('.js')) {
    const src = fs.readFileSync(f, 'utf8');
    fs.writeFileSync(f, src.replace(/((?:\bfrom\s*|\bimport\s*\(\s*|^\s*import\s*)["'])(\.\.?\/[^"'?#]+\.js)(["'])/gm, `$1$2?v=${V}$3`));
  }
}
const size = walk(dist).reduce((n, f) => n + fs.statSync(f).size, 0);
console.log(`dist/: ${walk(dist).length} plików, ${(size / 1024).toFixed(0)} KB`);
