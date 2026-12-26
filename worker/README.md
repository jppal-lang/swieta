# Pośrednik AI (Cloudflare Worker)

Karol z AI potrzebuje kluczy do Gemini i OpenRouter. Na stronie ich być nie może, bo strona i repozytorium są publiczne. Dlatego klucze trzyma ten mały Worker, a strona wysyła do niego tylko opis sytuacji w grze.

**Kolejność dostawców:** Gemini (`gemini-3-flash-preview`) → OpenRouter darmowy (`openrouter/free`, tylko przy układaniu pytań, bo na żywo bywa wolny) → OpenRouter płatny (`deepseek/deepseek-v3.2`). Gdy wszystkie zawiodą, Karol mówi z szablonów.

**Zabezpieczenia:**
- przyjmuje tylko zapytania ze stron z `ALLOWED_ORIGINS`;
- wymaga skrótu kodu dostępu (`ACCESS_CODE` = ten sam kod co na ekranach);
- ma dzienny limit zapytań `DAILY_LIMIT` (gdy podpięte jest KV `LIMITS`);
- przyjmuje zapytania do 12 KB i ma krótkie limity czasu.

Kod dostępu ma tylko 4 cyfry, a nagłówek `Origin` można podrobić poza przeglądarką. Prawdziwym bezpiecznikiem są więc dzienny limit i limit wydatków ustawiony u dostawców (Google AI Studio i OpenRouter).

## Uruchomienie w panelu Cloudflare (bez wiersza poleceń)

1. Załóż darmowe konto na dash.cloudflare.com.
2. Wejdź w **Workers & Pages → Create → Worker**, nazwij go `familiada-ai` i kliknij **Deploy**.
3. Kliknij **Edit code**, zastąp całą treść plikiem `worker/src/index.js` i kliknij **Deploy**.
4. W **Settings → Variables and Secrets** dodaj trzy pozycje typu **Secret**:
   - `GEMINI_API_KEY` – klucz z Google AI Studio;
   - `OPENROUTER_API_KEY` – klucz z OpenRouter;
   - `ACCESS_CODE` – `7309`.
5. Zalecane: w **Storage & Databases → KV** utwórz przestrzeń `familiada-limits`. Potem w Workerze wybierz **Settings → Bindings → Add → KV namespace**, nazwa zmiennej `LIMITS`.
6. Skopiuj adres Workera, np. `https://familiada-ai.twoja-nazwa.workers.dev`. Adres nie jest tajny i trafia do `assets/js/net/ai.js` (`DEFAULT_AI_URL`).

Sprawdzenie działania: w panelu prowadzącego otwórz **Opcje → Karol z AI → Zaawansowane → Sprawdź połączenie**.

## Lektor (głos Karola)

Pośrednik ma też adres `/tts`. Strona wysyła tekst kwestii, a pośrednik zwraca nagranie: najpierw z ElevenLabs, a gdy ElevenLabs nie odpowie, z Gemini TTS (kluczem Gemini). Gdy oba zawiodą, telewizor mówi syntezatorem wbudowanym w urządzenie.

1. W ElevenLabs: Profile → API Keys → Create. Wystarczy uprawnienie „Text to Speech”.
2. W Cloudflare: Workers → familiada-ai → Settings → Variables and Secrets → Add. Typ **Secret**, nazwa `ELEVENLABS_API_KEY`, wartość to klucz.
3. Dodaj zmienną (typ Text albo Secret) `ELEVEN_VOICE_ID` z identyfikatorem głosu z biblioteki ElevenLabs (Voices → wybrany głos → Copy voice ID), np. polskiego lektora. Domyślnie używany jest gotowy głos z biblioteki.

Jakość ustawia się w grze (Ustawienia → Dźwięk): „najlepsza” to `eleven_multilingual_v2` (1 kredyt za znak), „oszczędna” to `eleven_flash_v2_5` (0,5 kredytu za znak). Gra zużywa około 12–15 tys. znaków. Gotowe nagrania pośrednik trzyma w KV `LIMITS` przez 30 dni, więc ten sam tekst (pytanie, powtarzająca się kwestia) nie kosztuje drugi raz. Osobny dzienny limit to `TTS_DAILY_LIMIT` (domyślnie 3000 nagrań).

Gra „Moja wioska” (repozytorium `jppal-lang.github.io`) korzysta z tego samego pośrednika i podaje w `/tts` pole `voice: "guslarz"`. Dostaje wtedy głos z listy `VOICES` w kodzie. Familiada pola nie podaje, więc `ELEVEN_VOICE_ID` nadal dotyczy tylko Karola. Limity, STOP i kredyty są wspólne.

## Mowa na tekst (odpowiedzi graczy)

Telefon gracza najpierw próbuje rozpoznawania mowy wbudowanego w przeglądarkę (Chrome na Androidzie, Safari na iPhonie). Gdy go nie ma albo zawiedzie, nagrywa odpowiedź i wysyła ją do pośrednika. Pośrednik przepisuje ją darmowym Whisperem z Cloudflare Workers AI (wiązanie `AI`: Settings → Bindings → Add binding → Workers AI, nazwa `AI`), z wymuszonym językiem polskim i pytaniem jako podpowiedzią. Gdy Whisper zawiedzie, przepisuje ją Gemini. Darmowy limit Workers AI to 10 tys. „neuronów” dziennie, czyli ok. 200 minut nagrań.

## Wiersz poleceń (alternatywa)

```
cd worker
npx wrangler deploy
npx wrangler secret put GEMINI_API_KEY
npx wrangler secret put OPENROUTER_API_KEY
npx wrangler secret put ACCESS_CODE
```

## Testy

Testy jednostkowe (`tests/unit/worker.test.mjs`) i scenariusz w przeglądarce uruchamiają prawdziwy kod Workera z atrapą dostawcy AI (`scripts/test-ai.mjs`). Nie używają sieci ani kluczy.

## Test człowieka na stronie wyboru gier (Turnstile)

`POST /human` z `{ token }` sprawdza potwierdzenie w Cloudflare Turnstile. Wymaga sekretu `TURNSTILE_SECRET_KEY` (Secret key widżetu). Klucz publiczny (Site key) jest w `gry/brama.js` w repozytorium strony głównej. Bez sekretu zwraca 503, a strona pokazuje wtedy obrazki.
