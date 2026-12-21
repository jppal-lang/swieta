import { requirePin } from './ui/gate.js';
import { hasSavedGame } from './core/storage.js';
import { startSnow } from './ui/effects.js';

startSnow(document.getElementById('snow'), { count: 50 });

const saved = hasSavedGame();
if (saved && (saved.players || saved.status !== 'setup')) {
  const status = { setup: 'przygotowanie', intro: 'rozmowa z uczestnikami', playing: `runda ${saved.round}/${saved.rounds}`, roundEnd: `po rundzie ${saved.round}/${saved.rounds}`, finished: 'gra zakończona' }[saved.status] || '';
  document.getElementById('resume-info').textContent = `Uczestnicy: ${saved.players} · ${status} · ${saved.teams}`;
  document.getElementById('resume').hidden = false;
}

const dlg = document.getElementById('dlg-rules');
document.getElementById('btn-rules').addEventListener('click', () => dlg.showModal());

requirePin();
