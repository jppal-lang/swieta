# Raport z testów

Data: 21 grudnia 2026. Środowisko: Linux, Node.js 22, Google Chrome for Testing 158 (headless), sterowany przez playwright-core 1.63.
Wszystkie wyniki poniżej pochodzą z faktycznie uruchomionych testów. Pozycje z sekcji „Czego nie przetestowano” nie były sprawdzane.

## Build produkcyjny (`npm run build`)
- ✔ Baza pytań wygenerowana i zwalidowana: 208 pytań, 1040 odpowiedzi, 8 kategorii po 26 pytań.
- ✔ Pliki JSON poprawne.
- ✔ Brak ścieżek absolutnych w HTML/CSS/JS (aplikacja działa pod `/swieta/`).
- ✔ Skan sekretów: brak kluczy API, tokenów i haseł w plikach.
- ✔ `dist/`: 30 plików, ok. 660 KB (w tym 250 KB czytnika QR ładowanego tylko przy skanowaniu).

## Aktualizacja 2026-12-21 (lektor): 68/68 jednostkowych, 24/24 scenariuszy e2e

- Jednostkowe: lektor ElevenLabs (mp3, klucz tylko w nagłówku do ElevenLabs), zapas Gemini TTS (WAV), tryb oszczędny (Flash), zapamiętywanie nagrań w KV.
- E2E „Lektor AI i ustawienia dźwięku”: przełączniki w Ustawieniach, test lektora na TV przez lokalny pośrednik z atrapą ElevenLabs, pytanie czytane osobnym nagraniem i pokazywane po przeczytaniu.
- Jeden pełny przebieg e2e dał 3 niepowtarzalne błędy czasowe (parowanie, format klasyczny, finał); kolejne dwa pełne przebiegi przeszły w całości.
- Nie sprawdzono prawdziwego głosu ElevenLabs (brak klucza w pośredniku) ani brzmienia muzyki na telewizorze.

## Aktualizacja 2026-12-21 (wieczór): 64/64 jednostkowych, 23/23 scenariuszy e2e

- Nowy scenariusz „Telefony graczy”: druga przeglądarka jako telefon skanuje link z QR, wypełnia profil z selfie (zdjęcie widać w panelu), po przeczytaniu pytania przez Karola naciska „Znam!”, panel pokazuje, kto pierwszy, odpowiedź z telefonu trafia do panelu i odsłania hasło na tablicy.
- Nie sprawdzono na prawdziwych telefonach (iOS/Android) ani na prawdziwym telewizorze.

## Aktualizacja 2026-12-21 (po południu): 62/62 jednostkowych, 20/20 scenariuszy e2e

- ✔ kod dostępu 7309 na stronie głównej, TV i w panelu (jeden kod dla urządzenia, zły kod nie wpuszcza, skrót P na TV nie działa przed kodem);
- ✔ losowanie drużyn: każdy przydzielony, różnica liczebności ≤ 1, w trybie wyrównanym każda grupa wieku po równo (200 losowań), przypięte osoby zostają, animacja na TV, zapowiedź Karola;
- ✔ pośrednik AI (kod Workera z atrapą dostawcy): obca strona i zły kod odrzucane, Gemini → OpenRouter, darmowy router pomijany na żywo, oczyszczanie kwestii, klucz nie wraca w odpowiedzi;
- ✔ e2e „Karol z AI”: gracze bez imion, Karol pyta o imię, riposty z AI, zawód trafia do pośrednika, pytania pod graczy jako pierwsze w grze.
- Nie przetestowano z prawdziwymi kluczami Gemini/OpenRouter (Worker nie jest jeszcze wdrożony).

## Testy jednostkowe (`npm test`): 52/52 zaliczone (stan z rana 2026-12-21)

Nowe: format klasyczny (6/6/6/5/3, ×1 ×1 ×1 ×2 ×3), dogrywka i finał, migracja starego zapisu, klient MQTT (pakiety), kod pokoju, szyfrowanie AES-GCM (obcy klucz nic nie odczyta), wymiana wiadomości przez lokalny broker.

- ✔ baza pytań: min. 200 pytań, po 5 odpowiedzi, stabilne ID, wszystkie kategorie
- ✔ każda odpowiedź i każdy synonim dopasowuje się do własnej odpowiedzi
- ✔ bank pytań: edycja, własne pytania, ukrywanie, zestawy, losowanie bez powtórzeń
- ✔ eksport/import konfiguracji JSON z wersją formatu
- ✔ migracja stanu: nieznana wersja nie psuje gry
- ✔ cleanQuestion przycina i porządkuje dane
- ✔ trafienie odsłania pole i dodaje punkty do puli, wygrana trafia do drużyny
- ✔ odsłonięcie całej tablicy kończy rundę automatycznie
- ✔ trzy błędy -> przejęcie; udane przejęcie zabiera pulę
- ✔ nieudane przejęcie oddaje pulę drużynie grającej
- ✔ błąd po zakończeniu rundy jest ignorowany
- ✔ ochrona przed podwójnym kliknięciem: to samo id akcji i ponowne odsłonięcie
- ✔ mnożniki rund i finał
- ✔ pojedynek: punkty do puli, potem wybór drużyny; błędy w pojedynku nie liczą się jako X
- ✔ ręczna korekta wyniku i zmiana drużyny
- ✔ pauza i wznowienie
- ✔ statystyki graczy i rotacja odpowiadających
- ✔ zmiana pytania tylko przed pierwszą odpowiedzią
- ✔ widok TV nie zawiera treści zakrytych odpowiedzi ani danych z profili
- ✔ walidacja profilu
- ✔ rev rośnie przy każdej zmianie, a nie przy akcji bez skutku
- ✔ biblioteka: wszystkie kategorie używane w kodzie istnieją i są niepuste
- ✔ rozmowa pyta tylko o brakujące dane
- ✔ kwestie zwracają się po imieniu i nie zostawiają pustych zmiennych
- ✔ przedstawienie nie wymyśla faktów: bez zawodu i pasji nie ma o nich mowy
- ✔ reakcja na zawód z biblioteki słów kluczowych
- ✔ tematy tabu: pole z tabu nie trafia do żartów
- ✔ humor narasta: w finale używane są kwestie z poziomu 4
- ✔ unikanie powtórzeń w jednej rozgrywce
- ✔ reakcje na zdarzenia gry nie zostawiają pustych zmiennych
- ✔ normalizacja: wielkość liter, polskie znaki, interpunkcja, spacje
- ✔ stemming: typowe odmiany sprowadzane do wspólnego tematu
- ✔ dokładne trafienie i synonim
- ✔ odmiana i literówka
- ✔ odpowiedź z wypełniaczami
- ✔ nie zalicza na podstawie jednego przypadkowego wspólnego słowa
- ✔ wielowyrazowa odpowiedź wymaga wszystkich słów
- ✔ brak dopasowania dla innej odpowiedzi
- ✔ etykieta pewności
- ✔ kod jest krótki i odtwarza wszystkie istotne pola
- ✔ odtworzone SDP da się ponownie sparsować
- ✔ uszkodzony kod daje czytelny błąd

## Testy end-to-end w Chrome (`npm run e2e`): 18/18 zaliczone (aktualizacja 2026-12-21)

Nowe scenariusze: kod dostępu do panelu; sam telewizor (QR z TV bez WebRTC i kamery, lokalny broker MQTT zamiast publicznego, broker nie widzi imion ani pytań, wznowienie po odświeżeniu TV i telefonu); format klasyczny z dogrywką; finał (zegar, powtórka, zasłanianie, suma i próg 200).

TV i telefon działały w dwóch oddzielnych profilach przeglądarki (bez wspólnej pamięci), więc połączenie szło prawdziwym kanałem WebRTC zestawionym z kodów, a nie przez kanał lokalny.

- ✔ Ścieżki pod /swieta/ zwracają 200
- ✔ Strona startowa: nawigacja i zasady
- ✔ Profile: dodawanie, szybkie dodawanie, edycja, usuwanie, drużyny
- ✔ Parowanie TV–telefon przez kody WebRTC (QR + kod odpowiedzi)
- ✔ Rozmowa prowadzącego: powitanie, pytania o brakujące dane, przedstawienie, drużyny
- ✔ Runda: pojedynek, trafienia, błędy, przejęcie, synchronizacja z TV
- ✔ Cofnięcie ostatniej operacji (spójne na TV)
- ✔ Odświeżenie telefonu i TV odtwarza stan
- ✔ Utrata połączenia i ponowne parowanie (nowy kod)
- ✔ Kolejne rundy, mnożniki, finał i podsumowanie
- ✔ Tryb jednego urządzenia: panel i TV w jednej przeglądarce (bez WebRTC)
- ✔ Bez mikrofonu i bez syntezy mowy gra działa (pole ręczne, tekst prowadzącego)
- ✔ Panel w układzie telefonu: brak poziomego przewijania, duże przyciski
- ✔ Ekran TV w proporcji 16:9 i w innym oknie (1366×768)
- ✔ Konsola i sieć bez błędów

Zmierzone wartości:
- link w QR z TV: 160 znaków, QR wersja 9 (poprawnie odczytany przez jsQR z wyrenderowanego obrazu),
- kod odpowiedzi z telefonu: 122 znaki,
- wykrycie zerwania połączenia: do 7 s, po czym TV sam pokazuje nowy kod.

Co dokładnie sprawdzają scenariusze:
- **Profile:** dodanie, szybkie dodanie 4 osób, edycja (tabu), usunięcie, przydział do drużyn, nazwy drużyn.
- **Rozmowa:** powitanie, pytania tylko o brakujące dane (osoba z pełnym profilem dostaje jedno pytanie dodatkowe), zapis odpowiedzi do profilu (wiek z tekstu „mam 34 lata”), riposta do zawodu, przedstawienie drużyn, kwestie widoczne na TV.
- **Punktacja:** podpowiedź z pola tekstowego, pojedynek i wybór drużyny, podwójne kliknięcie nie dubluje punktów, 3 błędy → przejęcie widoczne na TV, udane przejęcie, cofnięcie, nieudane przejęcie, zgodność wyników na TV i telefonie, zakryte odpowiedzi nieobecne w HTML ekranu TV.
- **Odtwarzanie stanu:** odświeżenie telefonu i TV.
- **Połączenie:** parowanie, odrzucenie kodu do nieaktualnego QR, ponowne parowanie, wykrycie zamknięcia panelu i ponowne połączenie.
- **Rundy:** 5 rund bez powtórzeń pytań, mnożniki 1,1,2,2,3, plansza finałowa, podsumowanie ze zwycięzcą i kwestią prowadzącego.
- **Tryby awaryjne:** dwa okna jednej przeglądarki bez WebRTC; brak rozpoznawania i syntezy mowy (ukryty mikrofon, komunikat o ręcznym wpisywaniu, kwestie jako tekst, gra działa).
- **Układ:** telefon 390×844 bez poziomego przewijania, przyciski akcji ≥ 56 px; TV 16:9 przy 1920×1080 i 1366×768.
- **Konsola i sieć:** brak błędów JavaScript i odpowiedzi HTTP ≥ 400 we wszystkich scenariuszach.

## Czego nie przetestowano
- Fizyczny telefon (Android/iOS), Safari, Firefox, prawdziwy telewizor i kamera laptopa (skanowanie kamerą sprawdzono tylko pośrednio: QR dekoduje się poprawnie przez jsQR).
- Połączenie między dwoma fizycznymi urządzeniami w domowym Wi-Fi i przez STUN (w środowisku testowym serwer STUN był niedostępny, połączenie szło po kandydatach lokalnych).
- Rozpoznawanie mowy z prawdziwym mikrofonem (RØDE) i jakość polskiego głosu syntezy.
- Publiczne brokery MQTT w testach automatycznych (testy używają lokalnego brokera); sprawdzenie na żywo – patrz wiadomość w wątku.
- Przeglądarka prawdziwego telewizora (Tizen/webOS).
