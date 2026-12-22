// Jak Karol mówi pytanie (Jan): w pojedynku z zawieszeniem głosu przed końcówką („Co robimy… w szkole!”),
// a potem do drużyny krócej („Co jeszcze robimy w szkole?”). Czysty kod, bez AI: sens pytania zostaje ten sam.

const PREP = 'w|we|na|do|przy|podczas|po|przed|od|z|ze|za|u|nad|pod|dla';
const DRAMA = new RegExp(`^(\\S+(?:\\s+\\S+){1,6}?)\\s+(${PREP})\\s+([^?,]{3,32})\\?$`, 'i');
const ASK = /^(co|gdzie|kto|czym|czego|kogo|komu|jakie|jaki|jaka|jak|czemu)\s+/i;

/** „Co robimy w szkole?” → „Co robimy… [short pause] w szkole!”; null, gdy nie brzmiałoby naturalnie. */
export function dramaQuestion(q) {
  const t = String(q || '').trim();
  if (!ASK.test(t) || t.split(/\s+/).length > 9 || /\bjeszcze\b/i.test(t)) return null;
  const m = t.match(DRAMA);
  if (!m) return null;
  return `${m[1]}… [short pause] ${m[2]} ${m[3]}!`;
}

/** „Co robimy w szkole?” → „Co jeszcze robimy w szkole?”; null dla pytań, które tak nie brzmią. */
export function moreQuestion(q) {
  const t = String(q || '').trim();
  if (!ASK.test(t) || !t.endsWith('?') || /\bjeszcze\b/i.test(t) || t.split(/\s+/).length > 10) return null;
  return t.replace(ASK, (w) => `${w.trim()} jeszcze `);
}
