# Jednorazowo: dodaje znaczniki emocji ElevenLabs (np. [excited]) na początku kwestii Karola.
# Wybór deterministyczny (kolejność w kategorii), więc nagrania stałych kwestii mają stały klucz.
import json, re, sys
P = 'data/host-lines.json'
d = json.load(open(P, encoding='utf-8'))
TAGS = {
  'opening': ['[excited]', '[cheerfully]'], 'rules': ['[cheerfully]'],
  'greet': ['[warmly]', '[excited]'], 'greet_anon': ['[curious]'],
  'ask_age': ['[curious]'], 'ask_name': ['[warmly]'], 'ask_job': ['[curious]'], 'ask_hobbies': ['[curious]'], 'ask_followup': ['[playfully]'],
  'react_age_kid': ['[delighted]'], 'react_age_teen': ['[playfully]'], 'react_age_adult': ['[chuckles]'],
  'react_name': ['[delighted]'], 'react_job': ['[impressed]', '[chuckles]'], 'react_hobby': ['[delighted]', '[laughs]'], 'react_followup': ['[laughs]', '[chuckles]'],
  'present_open': ['[excited]'], 'present_job': ['[playfully]'], 'present_hobby': ['[playfully]'], 'present_trivia': ['[mischievously]'], 'present_close': ['[warmly]'],
  'teams_intro': ['[excited]'], 'teams_intro_short': ['[excited]'], 'teams_draw': ['[dramatically]', '[excited]'],
  'game_start': ['[shouting]', '[excited]'], 'round_start': ['[excited]', '[dramatically]'], 'final_announce': ['[dramatically]', '[shouting]'],
  'control': ['[excited]'], 'switch_team': ['[excited]'],
  'faceoff_hit': ['[excited]'], 'faceoff_miss': ['[sighs]', '[disappointed]'],
  'hit': ['[excited]', '[happily]', '[shouting]'], 'hit_top': ['[shouting]', '[excited]'], 'hit_hobby': ['[laughs]'], 'hit_job': ['[laughs]'],
  'miss': ['[sighs]', '[disappointed]', '[dramatically]'], 'miss2': ['[sighs]', '[dramatically]'], 'miss_hobby': ['[chuckles]'], 'miss_job': ['[chuckles]'],
  'steal_chance': ['[dramatically]', '[whispers]'], 'steal_success': ['[shouting]', '[excited]'], 'steal_fail': ['[gasps]', '[sighs]'],
  'board_cleared': ['[shouting]'], 'round_end': ['[excited]'], 'round_end_zero': ['[sighs]'], 'reveal_rest': ['[curious]'],
  'score_adjust': ['[calmly]'], 'pause': ['[calmly]'], 'resume': ['[excited]'],
  'winner': ['[shouting]', '[excited]'], 'consolation': ['[warmly]'], 'draw': ['[gasps]'],
  'tiebreak_announce': ['[dramatically]', '[shouting]'], 'finale_start': ['[dramatically]', '[excited]'], 'finale_timer': ['[excited]'],
  'finale_second': ['[dramatically]'], 'finale_duplicate': ['[gasps]'], 'finale_hit': ['[excited]', '[happily]'], 'finale_zero': ['[sighs]'],
  'finale_win': ['[shouting]', '[excited]'], 'finale_lose': ['[warmly]', '[sighs]'], 'finale_none': ['[sighs]'],
}
TAG = re.compile(r'^\s*\[[a-z ]+\]\s*')
def tag(v, tags, i=[0]):
  if isinstance(v, str):
    t = TAG.sub('', v)
    out = f"{tags[i[0] % len(tags)]} {t}"
    i[0] += 1
    return out
  if isinstance(v, list): return [tag(x, tags) for x in v]
  if isinstance(v, dict): return {k: tag(x, tags) if k != 'when' else x for k, x in v.items()}
  return v
for k, v in d['lines'].items():
  tags = TAGS.get(k)
  if not tags: print('bez znacznika:', k, file=sys.stderr); continue
  d['lines'][k] = tag(v, tags, [0])
json.dump(d, open(P, 'w', encoding='utf-8'), ensure_ascii=False, indent=1)
open(P, 'a').write('\n')
