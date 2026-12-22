// Wspólny kod dostępu do wszystkich ekranów (strona główna, TV, panel prowadzącego).
// Uwaga: to tylko lekka zapora na stronie statycznej (4 cyfry da się odgadnąć, a pliki są publiczne).
// Prawdziwą ochroną połączenia jest losowy klucz w kodzie QR wyświetlanym na TV.
import { load, save } from '../core/storage.js';

const BULBS = '<svg class="bulbs" aria-hidden="true"><rect class="off"/><rect class="on"/></svg>';

export const PIN_HASH = 'fe54ce07a18b1cf710c8ac822c198a337d890039cca73e9252b427e189b77738';
export const UNLOCK_KEY = 'familiada.swieta.unlocked.v1';

export const isUnlocked = () => load(UNLOCK_KEY) === PIN_HASH;

async function sha256hex(text) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(d), (b) => b.toString(16).padStart(2, '0')).join('');
}

function buildLock() {
  const box = document.createElement('div');
  box.className = 'lock';
  box.id = 'lock';
  box.innerHTML = `
    <form class="lock-card marquee" id="lock-form" autocomplete="off">
      ${BULBS}
      <h1 class="brand-title">Familiada Świąteczna</h1>
      <p>Podaj kod dostępu</p>
      <input type="password" id="lock-pin" inputmode="numeric" pattern="[0-9]*" maxlength="8" aria-label="Kod dostępu" required>
      <button class="btn gold block" type="submit">Wejdź</button>
      <p class="small lock-err" id="lock-err" role="alert"></p>
    </form>`;
  document.body.appendChild(box);
  return box;
}

/** Pokazuje ekran kodu, jeśli to urządzenie nie zostało jeszcze odblokowane. Kończy się po poprawnym kodzie. */
export function requirePin() {
  const root = document.documentElement;
  if (isUnlocked()) { root.classList.remove('locked'); return Promise.resolve(); }
  root.classList.add('locked');
  const box = document.getElementById('lock') || buildLock();
  box.hidden = false;
  const form = box.querySelector('#lock-form');
  const inp = box.querySelector('#lock-pin');
  const err = box.querySelector('#lock-err');
  setTimeout(() => inp.focus(), 50);
  return new Promise((resolve) => {
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const h = crypto.subtle ? await sha256hex('familiada-swieta:' + inp.value.trim()) : '';
      if (h === PIN_HASH) {
        save(UNLOCK_KEY, PIN_HASH);
        box.hidden = true;
        root.classList.remove('locked');
        resolve();
      } else {
        err.textContent = 'Nieprawidłowy kod.';
        inp.value = '';
        inp.focus();
      }
    });
  });
}
