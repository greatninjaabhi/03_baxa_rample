Caption fonts, drawn by FFmpeg on top of every video and served to the browser
(live preview) and to Shotstack by /api/fonts/<file>.

| Choice in the app | File | License |
|---|---|---|
| Classic | DejaVuSans-Bold.ttf | Bitstream Vera / DejaVu license (https://dejavu-fonts.github.io/License.html) |
| Modern | Montserrat-ExtraBold.ttf | SIL Open Font License 1.1 (licenses/montserrat.txt) |
| Headline | Anton-Regular.ttf | SIL Open Font License 1.1 (licenses/anton.txt) |
| Rounded | Fredoka-SemiBold.ttf | SIL Open Font License 1.1 (licenses/fredoka.txt) |
| Elegant | PlayfairDisplay-Bold.ttf | SIL Open Font License 1.1 (licenses/playfair-display.txt) |
| Marker | PermanentMarker-Regular.ttf | Apache License 2.0 (licenses/permanent-marker.txt) |
| Script | Pacifico-Regular.ttf | SIL Open Font License 1.1 (licenses/pacifico.txt) |
| Typewriter | CourierPrime-Bold.ttf | SIL Open Font License 1.1 (licenses/courier-prime.txt) |

The Google Fonts files come from the @expo-google-fonts npm packages. After adding or
changing a font, run `python3 scripts/font-metrics.py` (needs `pip install fonttools`)
to regenerate src/lib/core/font-metrics.ts, the width tables used for wrapping.
