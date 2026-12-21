import { requirePin, isUnlocked } from './ui/gate.js';
import { hasSavedGame } from './core/storage.js';

const saved = hasSavedGame();
if (saved && (saved.players || saved.status !== 'setup') && document.getElementById('resume')) {
  const status = { setup: 'przygotowanie', intro: 'rozmowa z uczestnikami', playing: `pytanie ${saved.round} z ${saved.rounds}`, roundEnd: `po pytaniu ${saved.round} z ${saved.rounds}`, finished: 'gra zakończona' }[saved.status] || '';
  document.getElementById('resume-info').textContent = [saved.players ? `Uczestnicy: ${saved.players}` : '', status, saved.teams].filter(Boolean).join(' · ');
  document.getElementById('resume').hidden = false;
}

// Po wpisaniu kodu (np. pilotem na telewizorze) fokus od razu na „Ekran TV”.
const gated = !isUnlocked();
requirePin().then(() => { if (gated) document.querySelector('.medal-tv')?.focus({ preventScroll: true }); });
