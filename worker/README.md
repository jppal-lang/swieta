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
