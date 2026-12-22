// Ikony z jednego pliku (assets/images/ikony.svg).
const FILE = new URL('../../images/ikony.svg', import.meta.url).href;
export const icon = (name) => `<svg class="ic" aria-hidden="true"><use href="${FILE}#${name}"></use></svg>`;
/** Zmienia sam napis na przycisku, ikona zostaje. */
export function setLabel(btn, text) { (btn.querySelector('.lbl') || btn).textContent = text; }
