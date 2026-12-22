# Familiada Świąteczna

Rodzinny teleturniej w przeglądarce na święta. Laptop podłączony do telewizora pokazuje planszę, a telefon prowadzącego służy do sterowania. Prowadzący, **Karol**, to autorska postać: wita gości, rozmawia z każdą osobą, żartuje coraz odważniej z rundy na rundę i czyta swoje kwestie polskim głosem, jeśli urządzenie go ma.

Aplikacja to statyczny frontend (HTML, CSS, czysty JavaScript w modułach ES). Nie ma serwera, bazy danych ani kluczy API. Jest przeznaczona na GitHub Pages pod adresem `https://prografit.pl/swieta/`.

## Spis treści
1. [Uruchomienie lokalne](#uruchomienie-lokalne)
2. [Jak grać](#jak-grać)
3. [Architektura](#architektura)
4. [Połączenie TV–telefon bez backendu](#połączenie-tvtelefon-bez-backendu)
5. [Mikrofon i głos](#mikrofon-i-głos)
6. [Dane i prywatność](#dane-i-prywatność)
7. [Pytania i kwestie prowadzącego](#pytania-i-kwestie-prowadzącego)
8. [Testy](#testy)
9. [Publikacja na GitHub Pages pod prografit.pl/swieta/](#publikacja-na-github-pages-pod-prografitplswieta)
10. [Ograniczenia](#ograniczenia)

## Uruchomienie lokalne

Wymagany Node.js 20 lub nowszy (tylko do testów, budowania i lokalnego serwera; sama aplikacja nie potrzebuje Node).

```bash
npm install          # narzędzie do testów w przeglądarce (playwright-core)
npm test             # testy jednostkowe
npm run build        # walidacja danych, ścieżek i sekretów + kopia do dist/
npm run serve        # serwer: http://localhost:8080/swieta/
npm run e2e          # testy w Chrome (w drugim terminalu, gdy działa serve)
```

`npm run dev` serwuje pliki źródłowe bez budowania. Lokalny serwer udaje produkcję: aplikacja działa wyłącznie pod `/swieta/`.

Do testu z prawdziwym telefonem potrzebny jest HTTPS (kamera i mikrofon w przeglądarce działają tylko na `https://` albo `localhost`). Najprościej testować po publikacji na GitHub Pages.

## Jak grać

1. W przeglądarce telewizora (albo na laptopie podłączonym przez HDMI) otwórz stronę gry, naciśnij **Graj** (`/swieta/tv/`) i naciśnij „Włącz ekran TV” (OK na pilocie; to włącza dźwięk i pełny ekran).
2. Zeskanuj aparatem telefonu kod QR z telewizora i wpisz kod dostępu. Otworzy się **panel prowadzącego** i połączy się z TV sam. Telewizor nie potrzebuje kamery.
3. Po odświeżeniu TV albo telefonu połączenie wraca samo (ten sam kod pokoju).
4. W panelu: zakładka **Osoby** (dodaj uczestników, przydziel do drużyn), potem **Rozmowa** (prowadzący poznaje każdą osobę), potem **Gra**.

W trakcie rundy prowadzący wpisuje albo dyktuje odpowiedź, a aplikacja podpowiada pasującą pozycję z tablicy. Prowadzący stuka podpowiedź (lub dowolną pozycję na liście), żeby ją odsłonić, albo „✕ Błąd”. Na dole jest zawsze „Cofnij”.

Skróty na ekranie TV: **F** pełny ekran, **P** parowanie, **M** wyciszenie głosu na TV.

## Architektura

```
index.html            strona startowa (wznów grę, zasady, instrukcja połączenia)
tv/index.html         ekran teleturnieju 16:9
admin/index.html      panel prowadzącego (mobile-first)
assets/js/core/       logika bez DOM (testowana w Node):
  engine.js           silnik rund i punktacji – czysta funkcja reduce(stan, akcja)
  normalize.js        normalizacja i dopasowanie odpowiedzi
  host.js             prowadzący: rozmowa, personalizacja, rosnący humor, bez powtórzeń
  questions.js        baza pytań + lokalne zmiany, własne zestawy
  storage.js          localStorage, wersjonowanie, eksport/import JSON
assets/js/net/        sdpcodec.js (kompresja SDP), link.js (WebRTC + BroadcastChannel)
assets/js/ui/         QR, kamera, dźwięki (Web Audio), synteza i rozpoznawanie mowy, efekty
assets/vendor/        qrcode-generator (MIT), jsQR (Apache-2.0)
data/questions.json   216 pytań, 1080 odpowiedzi (generowane z data/source/questions.txt)
data/host-lines.json  biblioteka kwestii prowadzącego (~300)
scripts/              build, generator bazy pytań, lokalny serwer
tests/unit, tests/e2e testy jednostkowe i przeglądarkowe
```

**Źródłem prawdy jest telefon.** Każda akcja przechodzi przez `reduce()`, jest zapisywana w `localStorage` i wysyłana do TV jako pełny widok planszy z numerem rewizji. Dzięki temu wyniki na obu urządzeniach są zawsze identyczne, a po ponownym połączeniu TV od razu dostaje aktualny stan. TV wyświetla, odtwarza efekty i czyta kwestie. Treść zakrytych odpowiedzi i dane z profili (poza imieniem) nie trafiają na TV.

Ochrona przed podwójnym kliknięciem działa na dwóch poziomach: przyciski blokują się na chwilę po naciśnięciu, a silnik ignoruje powtórzone identyfikatory akcji i ponowne odsłonięcie tego samego pola.

## Format gry (jak w regulaminie teleturnieju)

- Gra główna: 5 pytań. Pytania 1–3: 6 odpowiedzi, ×1. Pytanie 4: 5 odpowiedzi, ×2. Pytanie 5: 3 odpowiedzi, ×3. Na tablicę trafiają najwyżej punktowane odpowiedzi pytania.
- Kto pierwszy zdobędzie 300 pkt, wygrywa (także przed 5. pytaniem). Jeśli po 5 pytaniach nikt nie ma 300 pkt (albo jest remis): dogrywka ×3 z 3 odpowiedziami, aż ktoś przekroczy próg.
- Pojedynek: odpowiada pierwszy, kto naciśnie „Znam!”; druga osoba, jeśli pierwsza nie trafiła najwyżej punktowanej. Gdy obie spudłują, pytanie idzie do kolejnych osób na zmianę, zaczynając od drużyny, która zgłosiła się pierwsza. Zwycięzca wybiera „Gramy” albo „Oddajemy”.
- Od 2. błędu drużyna przeciwna może się naradzać; po 3. błędzie ma jedną odpowiedź na przejęcie całej puli.
- Finał dla prowadzącej drużyny: dwie osoby, te same 5 pytań, 15 s i 20 s (zegar na TV), druga osoba nie słyszy pierwszej, odpowiedzi pierwszej są zasłonięte, powtórzona odpowiedź daje sygnał. Razem trzeba zdobyć 200 pkt.
- Wszystko można zmienić w Opcjach (liczba pytań, mnożniki, liczba odpowiedzi, próg, finał) i przywrócić przyciskiem „Format klasyczny”.

## Połączenie TV–telefon bez własnego backendu

**Tryb domyślny – sam telewizor (przekaźnik):** TV losuje pokój (16 B) i klucz AES-GCM (16 B) i pokazuje QR z linkiem `…/swieta/admin/#r=<broker>.<pokój>.<klucz>`. Telefon i TV łączą się przez WebSocket z publicznym brokerem MQTT (HiveMQ, zapasowo EMQX i Mosquitto; minimalny klient w `net/mqtt.js`). Każda wiadomość jest szyfrowana AES-GCM, więc broker widzi tylko losową nazwę tematu i szyfrogram. Klucz jest w części `#` adresu i nie trafia do żadnego serwera. Wymaga internetu na obu urządzeniach. Publiczne brokery są darmowe i bez gwarancji działania; aplikacja próbuje kolejnych. (ntfy.sh odpada: blokuje publikowanie ze stron internetowych.)

**Kod dostępu do panelu** (7309) to tylko lekka zapora: na stronie statycznej jego skrót jest w publicznym kodzie, a 4 cyfry da się zgadnąć. Rzeczywistą ochroną połączenia jest losowy klucz w QR.

**Tryb bez internetu – WebRTC (laptop z kamerą):** na ekranie TV rozwiń „Połączenie bez internetu”. GitHub Pages nie daje serwera ani kanału realtime, a WebRTC wymaga wymiany danych (SDP) przed połączeniem. Rozwiązanie:

1. TV tworzy ofertę WebRTC (DataChannel) i pokazuje ją jako QR z linkiem `…/swieta/admin/#p=<kod>`. Kod jest w części `#`, więc nie trafia do żadnego serwera. Panel usuwa go z paska adresu zaraz po odczycie.
2. Telefon tworzy odpowiedź i pokazuje ją jako QR. Kamera laptopa odczytuje kod (BarcodeDetector albo jsQR).
3. Kanał danych zestawia się bezpośrednio między urządzeniami (szyfrowany DTLS).

**Rozmiar danych (zmierzony w Chrome):** pełne SDP kanału danych ma ok. 590 znaków. `sdpcodec.js` zostawia tylko pola, których nie da się odtworzyć z szablonu (ICE ufrag/pwd, odcisk certyfikatu DTLS, rola, kandydaci UDP) i pakuje je binarnie. Wynik: **122 znaki** kodu, link w QR ma 160 znaków, co daje QR w wersji 9, łatwo czytelny z kanapy i dla kamery laptopa. Dzielenie na sekwencję kodów okazało się niepotrzebne.

**Alternatywy:**
- Laptop bez kamery: na telefonie „Kod tekstowy” → Kopiuj/Udostępnij (np. wyślij sobie wiadomością) i wklej na TV.
- Tryb jednego urządzenia: panel i ekran TV w dwóch oknach tej samej przeglądarki (np. okno TV przeciągnięte na telewizor jako drugi ekran). Łączą się przez `BroadcastChannel`, bez sieci. W panelu: Opcje → „Otwórz ekran TV w nowym oknie”.
- Panel może też zeskanować QR z TV własnym skanerem (Opcje → „Zeskanuj kod z TV w aplikacji”), bez otwierania nowej karty.

**Utrata połączenia:** oba urządzenia wysyłają „puls” co 2 s. Brak odpowiedzi przez 7 s oznacza zerwanie. TV automatycznie generuje nowy kod, a telefon pokazuje komunikat. Ponowne zeskanowanie trwa kilka sekund, stan gry nie ginie. Kod odpowiedzi do starego QR jest odrzucany z czytelnym komunikatem.

**STUN:** domyślnie używany jest publiczny serwer STUN Google (`stun.l.google.com`), który pomaga, gdy urządzenia są w różnych sieciach. Serwer ten widzi publiczny adres IP urządzenia, nie widzi treści gry. Można go wyłączyć w panelu (Opcje → Połączenie). TURN nie jest używany.

## Mikrofon i głos

- **Rozpoznawanie mowy** (Web Speech API) działa w Chrome na Androidzie, Safari na iOS i Edge. Firefox go nie obsługuje. W Chrome nagranie jest domyślnie przetwarzane na serwerach Google, a w Safari przez usługi Apple. Dlatego mikrofon włącza się dopiero po świadomej zgodzie w okienku, które to wyjaśnia. Jeśli przeglądarka oferuje rozpoznawanie lokalne (`processLocally`, nowsze Chrome), aplikacja z niego korzysta i pozwala pobrać polski model. Bez mikrofonu działa ręczne wpisywanie.
- **Mikrofon RØDE** podłączony do telefonu jest dla przeglądarki zwykłym mikrofonem systemowym. Strona nie wybiera wejścia audio, robi to system telefonu.
- **Głos prowadzącego Karola** (`speechSynthesis`) gra na TV, jeśli przeglądarka telewizora ma polski głos (Windows: „Paulina”, macOS: „Zosia”, Chrome: głosy Google). Przeglądarki telewizorów często go nie mają – wtedy (ustawienie „Automatycznie”) mówi telefon prowadzącego, a na TV są napisy. Można też wybrać „Tylko telefon” albo „Telewizor i telefon”. Panel ma wyciszenie, „Powtórz”, regulację szybkości i głośności. Brzmienie zależy od urządzenia i nie będzie identyczne wszędzie.
- **Efekty dźwiękowe** są syntezowane w Web Audio, bez plików i bez cudzych nagrań.

## Karol z AI (opcjonalnie)

Gdy pośrednik AI działa, Karol na żywo prowadzi rozmowę z graczami, ripostuje i komentuje grę. Pomaga to też w grze, w której gracze przedstawiają się sami, pod prawdziwym albo wymyślonym imieniem. Przycisk „Ułóż pytania pod graczy” przygotowuje pytania nawiązujące do zawodów i pasji graczy.

Klucze Gemini i OpenRouter są wyłącznie w sekretach Cloudflare Workera (`worker/`), nigdy na stronie ani w repozytorium. Gdy AI nie odpowie w ciągu kilku sekund, Karol mówi kwestią z szablonów. Punkty w pytaniach od AI to szacunek modelu, a nie prawdziwa ankieta. Instrukcja uruchomienia jest w [worker/README.md](worker/README.md).

W trybie AI do dostawcy (Google lub OpenRouter) trafiają imiona, wiek, zajęcie, pasje i tematy tabu graczy oraz przebieg gry. Tryb można wyłączyć w Opcjach.


## Dźwięk: lektor, efekty, muzyka

W zakładce **Ustawienia** (karta „Dźwięk”) są przełączniki: lektor AI, głos Karola, efekty dźwiękowe i muzyka w tle, a także głośność muzyki i jakość lektora. Lektor AI mówi na telewizorze głosem z ElevenLabs przez pośrednika (szczegóły w `worker/README.md`). Pytanie jest nagrywane osobno, a gotowe nagrania pośrednik zapamiętuje. Gdy lektor nie odpowie w 5 s, Karol mówi głosem urządzenia. Muzyka jest autorska, generowana w przeglądarce (bez plików i cudzych melodii) i ściszana, gdy Karol mówi.

## Telefony graczy

Każdy uczestnik może grać własnym telefonem (iPhone albo Android). Na ekranie TV, przed grą, widać jeden kod QR dla wszystkich. Gracz go skanuje, wpisuje imię (prawdziwe albo zmyślone), wiek, zajęcie, pasje i tematy tabu, robi selfie i dołącza. Kodu PIN nie podaje. W pojedynku naciska „Znam!”, a Karol ogłasza, kto był pierwszy. Odpowiada do mikrofonu swojego telefonu (rozpoznawanie mowy w przeglądarce, a gdy go brak, nagranie przepisuje Gemini przez pośrednika) albo wpisuje tekst. Kanał graczy jest osobny i szyfrowany (AES-GCM, ten sam przekaźnik MQTT). Zdjęcia trafiają tylko do panelu i na TV, nie do AI. Osoby bez telefonu dodaje prowadzący.

Karol najpierw czyta pytanie na głos, a dopiero potem pytanie pojawia się na ekranie.

## Dane i prywatność

- Profile, pytania własne, zestawy i stan gry są zapisane wyłącznie w `localStorage` przeglądarki telefonu. TV trzyma tylko kopię ostatniego widoku planszy.
- Nic nie jest wysyłane na serwer. W QR i w URL są wyłącznie techniczne dane połączenia.
- Panel → Opcje: eksport i import konfiguracji JSON (format `familiada-swieta-config`, wersja 1), czyszczenie wyników i historii, usunięcie wszystkich danych.
- Tematy tabu z profilu wyłączają żarty na dany temat i blokują użycie pola, w którym występują.

## Pytania i kwestie prowadzącego

- `data/source/questions.txt` to wygodne źródło do edycji. `npm run questions` (wywoływane też przez build) generuje `data/questions.json` i sprawdza: 6 odpowiedzi, punkty malejąco, suma ≤ 100, brak duplikatów, co najmniej 200 pytań. **Nowe pytania dopisuj na końcu kategorii**, żeby identyfikatory (`sw-001`, `je-014`…) się nie zmieniały.
- Punkty to redakcyjna symulacja ankiety, a nie wyniki prawdziwego sondażu.
- W panelu (zakładka Pytania) można edytować pytania, dodawać własne, ukrywać, przywracać i układać własne zestawy grane po kolei.
- Dopasowanie odpowiedzi to proste porównywanie tekstu, a nie AI: normalizacja wielkości liter, polskich znaków i interpunkcji, usuwanie typowych końcówek, synonimy, tolerancja literówek. Jedno przypadkowe wspólne słowo w dłuższej wypowiedzi nie wystarcza. Wynik jest tylko podpowiedzią, a decyzję podejmuje prowadzący.
- `data/host-lines.json`: kwestie w kategoriach (powitania, pytania do uczestników, riposty, reakcje na trafienia i błędy, przejęcia, przejścia, finał, gratulacje, pocieszenie) z poziomami humoru 1–4, plus riposty dopasowane do ok. 20 zawodów i 25 pasji. Zwroty do uczestników są neutralne płciowo. Prowadzący nie powtarza kwestii, dopóki nie wyczerpie puli w danej kategorii.

## Testy

Szczegóły wyników: [TESTY.md](TESTY.md).

- `npm test`: 42 testy jednostkowe (punktacja, przejęcia, cofanie, podwójne kliknięcia, mnożniki, normalizacja i dopasowanie, rozmowa i tabu, narastający humor, unikanie powtórzeń, baza pytań, eksport/import, kodek SDP).
- `npm run e2e`: 15 scenariuszy w prawdziwym Chrome (dwa osobne profile przeglądarki jako TV i telefon, prawdziwe połączenie WebRTC). Zrzuty ekranu trafiają do `tests/e2e/out/`.
- GitHub Actions uruchamia oba zestawy przy każdym pushu i publikuje stronę tylko wtedy, gdy testy przejdą.

## Publikacja na GitHub Pages pod prografit.pl/swieta/

GitHub Pages nie przypisuje domeny do podkatalogu, ale **strona projektu** (repozytorium inne niż `<login>.github.io`) jest automatycznie dostępna pod `<domena strony użytkownika>/<nazwa repozytorium>/`. Stąd plan:

| Repozytorium | Rola | Adres |
|---|---|---|
| `jppal-lang.github.io` | strona użytkownika z domeną `prografit.pl` (może być prosta strona główna) | `https://prografit.pl/` |
| `swieta` (to repozytorium) | aplikacja | `https://prografit.pl/swieta/` |

Nazwa repozytorium aplikacji musi brzmieć dokładnie `swieta`, bo wyznacza ścieżkę.

**Kroki (każdy wymaga zgody właściciela):**

1. Utwórz repozytorium `swieta`, wypchnij kod. W *Settings → Pages* wybierz źródło **GitHub Actions**. Workflow `.github/workflows/pages.yml` zbuduje, przetestuje i opublikuje `dist/`. Do czasu podpięcia domeny aplikacja działa pod `https://jppal-lang.github.io/swieta/`.
2. Utwórz repozytorium `jppal-lang.github.io` z plikiem `index.html` (strona główna PROGRAFIT.pl). W *Settings → Pages → Custom domain* wpisz `prografit.pl` (GitHub sam doda plik `CNAME`).
3. W panelu OVH (*Domeny → prografit.pl → Strefa DNS*):
   - usuń istniejące rekordy `A`/`AAAA` dla `prografit.pl`, jeśli wskazują gdzie indziej (np. parking OVH),
   - dodaj rekordy `A` dla `prografit.pl`: `185.199.108.153`, `185.199.109.153`, `185.199.110.153`, `185.199.111.153`,
   - opcjonalnie `AAAA`: `2606:50c0:8000::153`, `2606:50c0:8001::153`, `2606:50c0:8002::153`, `2606:50c0:8003::153`,
   - dodaj `CNAME` dla `www` → `jppal-lang.github.io.`
4. Zalecane: zweryfikuj domenę w *GitHub → Settings (konto) → Pages → Add a domain* (rekord TXT `_github-pages-challenge-jppal-lang`). Chroni to przed przejęciem domeny.
5. Po propagacji DNS (zwykle od kilkunastu minut do kilku godzin) zaznacz *Enforce HTTPS* w ustawieniach Pages strony użytkownika. HTTPS jest konieczny dla kamery i mikrofonu.

Adresy IP GitHub Pages warto sprawdzić przed zmianą w aktualnej dokumentacji: https://docs.github.com/pages/configuring-a-custom-domain-for-your-github-pages-site/managing-a-custom-domain-for-your-github-pages-site

Wszystkie ścieżki w aplikacji są względne, więc działa ona pod `/swieta/`, pod `jppal-lang.github.io/swieta/` i lokalnie bez zmian.

## Ograniczenia

- **Tryb przekaźnika zależy od darmowych publicznych brokerów MQTT** (bez gwarancji dostępności). Gdy żaden nie działa, zostaje WebRTC albo tryb jednego urządzenia.
- **Przeglądarki telewizorów** bywają stare: tryb przekaźnika wymaga WebSocket i WebCrypto (HTTPS). Polski głos syntezy jest na TV rzadkością – stąd głos z telefonu.
- **Połączenie WebRTC bez TURN nie zadziała w każdej sieci.** Najpewniej działa, gdy laptop i telefon są w tej samej sieci Wi-Fi. Sieci z izolacją klientów (część sieci gościnnych, hotelowych, firmowych) blokują połączenie. Wtedy pomaga hotspot z telefonu, do którego podłącza się laptop, albo tryb jednego urządzenia.
- Po zerwaniu połączenia trzeba ponownie zeskanować kody (kilka sekund). Automatyczne wznowienie bez ponownej wymiany kodów nie jest możliwe bez serwera sygnalizacyjnego.
- Gdy telefon ma kilka otwartych kart panelu, wszystkie pracują na tym samym zapisie, ale sterować należy z jednej.
- Rozpoznawanie mowy zależy od przeglądarki i często korzysta z usług w chmurze (patrz wyżej). Jakość rozpoznawania nazw własnych i krótkich słów bywa słaba, dlatego zawsze jest pole tekstowe.
- Synteza mowy zależy od głosów zainstalowanych w systemie laptopa.
- Pełny ekran i dźwięk wymagają jednego kliknięcia na TV (zasada przeglądarek).
- Testy end-to-end przeprowadzono w Chrome na Linuksie (headless). Nie testowano na fizycznym telefonie, Safari ani prawdziwym telewizorze. Zalecana jest próba generalna przed świętami.
