# Product

<!-- impeccable:product-schema 1 -->

Recorded 2026-12-21 from the owner's brief and his messages during the build (not from a separate interview).

## Platform

web

## Users
A Polish family at Christmas, players aged 7 to 107. One person (the host's operator, usually the owner) runs the evening from a phone; everyone watches a TV or a laptop on HDMI; each player can join from their own phone (iPhone or Android).

## Product Purpose
"Familiada Świąteczna": a family game show in the classic survey-answers format, played at home. Karol, an original host character (not an imitation of any real TV host), talks with the players, reads the questions aloud and leads the show. Success: an evening that feels like a real TV show and is not boring by the second game.

## Positioning
The show is tailored to the people in the room: Karol learns names, jobs and hobbies, and AI writes his lines and questions for them live. TV is the stage, the host phone is the control desk, player phones are buzzers and microphones.

## Operating Context
Living room, evening, TV across the room, often operated with a TV remote. Flow: open the site on the TV, enter the access code, the TV shows one QR; the host phone pairs; players scan one shared QR, fill a profile with a selfie and answer by voice.

## Capabilities and Constraints
- Static site on GitHub Pages at prografit.pl/swieta/; no backend of its own, no database, no Hostinger.
- Access code gates home, TV and host panel. Player join page has no code.
- AI proxy (Cloudflare Worker): Karol's lines and questions (Gemini, OpenRouter), voice (ElevenLabs "Milan", Polish), speech to text (Whisper). Device speech and templates are fallbacks.
- Format: questions with 6/6/6/5/3 answers, ×1 ×1 ×1 ×2 ×3, play to 300, final for 2 players to 200.
- Polish only. No API keys in the repo or in the page.

## Brand Commitments
Name "Familiada Świąteczna". Host "Karol". Audience wording "od 7 do 107 lat". Christmas spirit, warm family humour.

## Evidence on Hand
Host illustration assets/images/host.svg, favicon. No testimonials, press or user numbers exist; do not invent them.

## Product Principles
- The TV is a stage: everything readable from the sofa.
- Fewest steps to start: code once on the TV, one QR for everyone.
- Honest about data: what leaves the device and where it goes is stated plainly.
- Works for a 7-year-old and a grandparent alike.

## Accessibility & Inclusion
Large type and big targets (TV across the room, older players), keyboard/remote focus order on the TV, reduced motion respected.
