# Design

Jeden świat na wszystkich ekranach: wieczorne studio teleturnieju w święta. Źródłem prawdy są sceny Jana: `scena-poczekalnia.jpg`, `scena-plansza.jpg`, `scena-telefon.jpg` (granat, złote ramki z żarówkami, czerwona kurtyna, choinki).

Strona startowa ma osobny obraz Jana „Kot vs Pies” (`scena-start.webp`, pionowo `scena-start-telefon.webp`); logo jest w obrazie, więc nie powtarzać tytułu.

## Elementy
- **Scena TV**: układ liczony w `cqw`/`cqh` względem kadru 16:9, bo pola tablicy muszą trafiać w namalowane ramki. Nie używać pikseli.
- **Tablica świetlna** (`assets/js/ui/matrix.js`): odpowiedzi, punkty, wyniki i zegar finału to kropki LED (bursztyn), font 5×7 z polskimi znakami. Pytanie i nazwy zostają zwykłym krojem, żeby były czytelne z kanapy.
- **Światła** (`assets/js/ui/lights.js`): żarówki leżą dokładnie na żarówkach ze zdjęcia. Nastroje: idle, dim (Karol czyta), hit, miss, steal, win.
- **Karol** (`PhotoKarol` w `assets/js/ui/karol.js`): wymyślony prowadzący ze zdjęć (nie wzorować na prawdziwej osobie) w okrągłym kadrze ze złotą obręczą, 14 min w `assets/images/karol/`. Dobór min do kwestii i lista gotowych zdjęć: `assets/js/core/karolface.js`. Starsza postać 3D (`scripts/grafika/karol3d.py`) wraca, gdy w `READY` nie ma „neutralna”.
- **Ramka `.marquee`** z `svg.bulbs`: jedyna ozdobna ramka na telefonach, w środku siedzi to, co gracz ma teraz zrobić. Nie zagnieżdżać.
- **Ikony**: `assets/images/ikony.svg` (Phosphor, MIT) przez `ui/icons.js`. Bez emoji w interfejsie.

## Kolor i krój
- Tokeny w `assets/css/common.css`. Granat to tło, złoto to działanie i światło, czerwień to błąd i drużyna B (pies, „Nos Pluta”, po prawej), zieleń to drużyna A (kot, „Ogon Mela”, po lewej). Znaki drużyn: `assets/images/druzyny/`, przez `teamSign()`.
- Nunito (zmienny, z pliku), 900 na tytuły i przyciski, 700–800 na tekst. Złote przyciski mają ciemny napis.

## Telefon gracza
- Jedna rzecz na raz: gdy gracz ma coś zrobić, w ramce jest duży przycisk; gdy czeka, stoi tam Karol.
- Układ mieści się bez przewijania od 360×640 (poza ankietą i najdłuższymi pytaniami).

## Ruch
- Ruch znaczy zdarzenie w grze: odsłonięcie, lot punktów, trzy krzyże, losowanie. Przy `prefers-reduced-motion` zostaje sama zmiana stanu.
