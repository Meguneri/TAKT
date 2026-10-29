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

## Mobile Milky Way

`cosmos-mobile-milky-way.jpg` is the unmodified 1280×2742 screen JPEG of
[Our gleaming Milky Way](https://www.eso.org/public/images/mw_vertical_ut4_pano-cc/).
Credit: Juan Carlos Muñoz-Mateos/ESO. License: CC BY 4.0 under
https://www.eso.org/public/outreach/copyright/.
Downloaded from https://cdn.eso.org/images/screen/mw_vertical_ut4_pano-cc.jpg.
CSS crops out the observatory and applies a dark violet overlay; no generated
detail or pixel edits. The credit is visible above the mobile conversation list.
The photograph is bundled locally, including native and static/Worker builds.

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
