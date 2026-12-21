// Baza pytań: pytania wbudowane (data/questions.json) + lokalne zmiany organizatora.
import { load, save, KEYS } from './storage.js';

export const CATEGORIES = {
  swieta: 'Święta i tradycje',
  rodzina: 'Rodzina i codzienność',
  jedzenie: 'Jedzenie',
  szkola: 'Szkoła',
  zwierzeta: 'Zwierzęta',
  podroze: 'Podróże i przyroda',
  kultura: 'Kultura',
  sport: 'Sport i rozrywka',
};

export function emptyOverrides() {
  return { version: 1, edited: {}, custom: [], hidden: [], sets: [] };
}

export function loadOverrides() {
  const o = load(KEYS.questions);
  return o && o.version === 1 ? { ...emptyOverrides(), ...o } : emptyOverrides();
}
export function saveOverrides(o) { save(KEYS.questions, o); }

export function validateQuestion(q) {
  const errors = [];
  if (!q.question || q.question.trim().length < 5) errors.push('Treść pytania jest za krótka.');
  if (!CATEGORIES[q.category]) errors.push('Nieznana kategoria.');
  const answers = (q.answers || []).filter((a) => a.text && a.text.trim());
  if (answers.length < 3) errors.push('Pytanie potrzebuje co najmniej 3 odpowiedzi (zalecane 6 – pierwsze rundy mają 6 odpowiedzi).');
  answers.forEach((a, i) => {
    if (!(Number(a.points) > 0)) errors.push(`Odpowiedź ${i + 1}: punkty muszą być dodatnie.`);
  });
  return errors;
}

export function cleanQuestion(q) {
  const answers = (q.answers || [])
    .filter((a) => a.text && a.text.trim())
    .slice(0, 6)
    .map((a) => ({
      text: a.text.trim().slice(0, 40),
      points: Math.max(1, Math.round(Number(a.points) || 1)),
      synonyms: (Array.isArray(a.synonyms) ? a.synonyms : String(a.synonyms || '').split(','))
        .map((s) => s.trim()).filter(Boolean).slice(0, 20),
    }))
    .sort((a, b) => b.points - a.points);
  return { id: q.id, category: q.category, question: q.question.trim().slice(0, 160), answers, custom: !!q.custom, ...(q.ai ? { ai: true } : {}) };
}

export class QuestionBank {
  constructor(base, overrides = emptyOverrides()) {
    this.base = base.questions || base;
    this.o = overrides;
  }

  all() {
    const hidden = new Set(this.o.hidden);
    const list = this.base.filter((q) => !hidden.has(q.id)).map((q) => this.o.edited[q.id] || q);
    return [...list, ...this.o.custom.filter((q) => !hidden.has(q.id))];
  }

  get(id) { return this.all().find((q) => q.id === id) || null; }

  upsert(q) {
    const clean = cleanQuestion(q);
    const errs = validateQuestion(clean);
    if (errs.length) throw new Error(errs.join(' '));
    if (!clean.id) {
      clean.id = 'w' + Date.now().toString(36);
      clean.custom = true;
    }
    if (clean.custom) {
      const i = this.o.custom.findIndex((x) => x.id === clean.id);
      if (i >= 0) this.o.custom[i] = clean; else this.o.custom.push(clean);
    } else {
      this.o.edited[clean.id] = clean;
    }
    return clean;
  }

  restore(id) { delete this.o.edited[id]; this.o.hidden = this.o.hidden.filter((x) => x !== id); }
  hide(id) {
    if (this.o.custom.some((q) => q.id === id)) this.o.custom = this.o.custom.filter((q) => q.id !== id);
    else if (!this.o.hidden.includes(id)) this.o.hidden.push(id);
    this.o.sets.forEach((s) => { s.ids = s.ids.filter((x) => x !== id); });
  }

  saveSet(name, ids, id) {
    const set = { id: id || 's' + Date.now().toString(36), name: name.trim().slice(0, 40) || 'Mój zestaw', ids: [...new Set(ids)] };
    const i = this.o.sets.findIndex((s) => s.id === set.id);
    if (i >= 0) this.o.sets[i] = set; else this.o.sets.push(set);
    return set;
  }
  deleteSet(id) { this.o.sets = this.o.sets.filter((s) => s.id !== id); }

  /** Losuje nieużyte pytanie wg ustawień. */
  pickNext(settings, usedIds = [], rng = Math.random, minAnswers = 0) {
    const used = new Set(usedIds);
    const enough = (q) => q.answers.length >= minAnswers;
    let pool;
    if (settings.questionSource?.startsWith('set:')) {
      const set = this.o.sets.find((s) => 'set:' + s.id === settings.questionSource);
      const ids = set ? set.ids : [];
      // zestaw gra się po kolei
      const next = ids.map((id) => this.get(id)).find((q) => q && !used.has(q.id));
      if (next) return next;
      pool = [];
    } else {
      const cats = settings.categories?.length ? new Set(settings.categories) : null;
      pool = this.all().filter((q) => (!cats || cats.has(q.category)) && !used.has(q.id));
    }
    if (pool.some(enough)) pool = pool.filter(enough);
    if (!pool.length) pool = this.all().filter((q) => !used.has(q.id) && enough(q));
    if (!pool.length) pool = this.all().filter((q) => !used.has(q.id));
    if (!pool.length) pool = this.all();
    return pool[Math.floor(rng() * pool.length)] || null;
  }
}
