# Design

## Start page (index.html): Łowicz paper-cut
- World: Polish wycinanki łowickie. Ink-black paper ground (#0f0e13), layered saturated paper: poppy #e2261c, sun #ffc21a, emerald #138a50 / #2fb36a, magenta #d81b7f, cobalt #2453d6, orange #ff7a1a; cream #f7f0e1 for paper labels and text.
- Depth: every paper layer casts a small offset drop shadow (0 3px 2px, black 55%); medallions lift on hover (larger offset). No glows, no gradients.
- Type: Bricolage Grotesque (self-hosted variable, latin + latin-ext), 800 weight at 78–82% width for display; 420 for body.
- Composition: symmetrical tree of life in a scalloped rosette; three role medallions on it (TV star at the crown, host and player discs on the branches). On phones the medallions become cream paper strips with a colored offset edge under a smaller tree.
- Icons: authored SVG, 3.2 stroke, round caps, currentColor. No emoji.
- Motion: one moment after the code is entered: the rosette settles from a slight turn, medallions drop into place; none with reduced motion.
- TV screen and host panel keep their own navy/gold world (assets/css/tv.css, admin.css).
