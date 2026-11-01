# Cosmos theme imagery

`cosmos-real-sky.jpg` is an optimized derivative of ESO image `eso0932a`, the
GigaGalaxy Zoom Milky Way panorama by ESO/S. Brunier.

- Source: https://www.eso.org/public/images/eso0932a/
- Credit: ESO/S. Brunier
- License: Creative Commons Attribution 4.0, under the ESO public image policy
  at https://www.eso.org/public/copyright/

The required credit is displayed whenever the Cosmos theme is active.

## Desktop resolution variants

The panorama keeps its existing composition, CSS tint, overscan and parallax.
The responsive image and preload select the same candidate from 2560, 3200 and
6000 pixel widths, accounting for the cover crop and display pixel ratio. They
do not load a small preview before replacing it.

## Mobile edge nebula (0.8.157)

`cosmos-mobile-nebula.png` is the selected second concept, generated with the
built-in image_gen tool on 29 October 2026. Size: 841×1870, 1,667,731 bytes.
It is bundled locally in native, browser and Worker builds. CSS adds a slight
edge dimming; it does not filter the interface. The desktop ESO panorama is unchanged.
The former `cosmos-mobile-milky-way.jpg` is retained as an unused source reference;
its source is https://www.eso.org/public/images/mw_vertical_ut4_pano-cc/,
credit Juan Carlos Muñoz-Mateos/ESO, CC BY 4.0.

Generation reference: the user-selected middle panel of the comparison board.
Final prompt (built-in image_gen, not CLI):

> Create the final standalone portrait wallpaper from ONLY the middle panel (number 2) of the reference. The reference is a concept comparison; faithfully reproduce the middle design as a single edge-to-edge portrait image, preferably 1080x2400 or similar tall phone ratio. Remove all board borders, gutters, numbers and labels. Keep its near-black indigo empty center and extremely faint muted violet nebula wisps along the outer edges, with sparse tiny dim stars. No bright central cloud, no Milky Way band, no yellow or warm colors, no bright stars or flares. This is a subtle background behind white messenger text; preserve the dark quiet center, and make the edge haze understated as in the reference. No UI, phone frame or text. Output one wallpaper only.

`cosmos-real-sky-6000.webp` is a 6000×3000 WebP encoding of the same ESO photograph,
downloaded from https://cdn.eso.org/images/large/eso0932a.jpg on 26 October 2026.
Pillow encoding: quality 90, method 6; original dimensions and ICC profile retained,
without cropping, sharpening, colour changes or generated detail. It is 5,286,526
bytes, below the existing 8 MiB per-file static cache limit. The photo and attribution
remain ESO/S. Brunier under the policy linked above. Files are bundled locally for
native builds; startup does not contact ESO, and builds do not re-download the source.

## Social preview

`og.png` is a 1731×909 card generated on 2026-09-03 with one built-in ImageGen
request. It does not replace the application icon. The image metadata uses the
verified Sites origin, never an incoming Host or X-Forwarded-Host header.

Final prompt:

```text
Use case: ads-marketing
Asset type: branded landscape social link preview card, approximately 1200×630 / 1.91:1 aspect ratio.
Primary request: a calm, highly polished Russian messenger brand card for «Такт».
Scene/backdrop: deep navy #0d1525 with restrained soft blue #4f73ed and lilac accents, generous negative space. A subtle abstract dialogue/context motif made from a few soft overlapping conversational contours, understated and secondary to the type.
Style/medium: refined editorial digital brand graphic; crisp professional typography, calm contemporary Onest-like sans serif, meticulous kerning and clear hierarchy.
Composition/framing: spacious landscape canvas; large, confident brand title and smaller supporting line, with the motif balancing the typography and never crowding it. Keep all text comfortably inside safe margins.
Text (verbatim, without quotation marks): title "Такт"; supporting line "Всё важное остаётся"; smaller secondary descriptor "Спокойный мессенджер".
Text accuracy: use exact Cyrillic characters, including ё in "Всё" and "остаётся"; render each phrase exactly once with no extra text. The title is Т-а-к-т.
Mood: quiet, warm, composed, quietly premium; readable at thumbnail scale.
Constraints: no invented logo or standalone brand mark; no other brands; no fake UI, screenshots, app windows, devices, buttons, or message text; no people; no privacy, security, encryption, or E2EE claims; no watermark; no extra text.
```

## Character wallpapers (0.8.158)

wallpaper-evelynn.png, wallpaper-kaisa.png, wallpaper-ahri.png and wallpaper-akali.png
are byte-for-byte copies of the four user-provided illustrations. Searches for
original-resolution versions did not confirm matching higher-resolution sources.
No upscaling or re-encoding was applied. The artwork and signatures are preserved.
Device-local rotation starts with Evelynn; static choices include the earlier
nebula, Milky Way and vector stars. Settings do not alter the desktop backdrop.


## Desktop KDA FIRESTARTER landscapes (prepared 2026-11-01)

`kda-desktop-{evelynn,kaisa,ahri,akali}.webp` are unmodified 1200×675
landscape frames from the FIRESTARTER music video, reproduced by
[GameSaiyan](https://gamesaiyan.com/league-of-legends/lol-kda-firestarter-skins).
Artwork: Riot Games / Fortiche. These are HD sources, not 4K originals;
no artificial upscaling or re-encoding was applied. Exact source URLs,
byte counts and SHA-256 hashes are recorded in `kda-desktop-sources.json`.
They apply above 820 px in the explicit KDA theme; mobile portrait artwork
and other themes remain unchanged. The same device-local identity/rotation
selects the appropriate portrait or landscape for the viewport.
