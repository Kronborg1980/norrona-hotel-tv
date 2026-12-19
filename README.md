# Norröna Hotel TV

Webside, hvor receptionen på MS Norröna kan sætte tv-kanalerne i fast rækkefølge på kahyt-tv'erne via USB.

**Siden:** https://kronborg1980.github.io/norrona-hotel-tv/

## Sådan virker det
1. Tv'et eksporterer sin kanalliste til en USB-nøgle.
2. Filen åbnes på siden. Al behandling sker lokalt i browseren, så intet bliver uploadet.
3. Kanalerne sorteres med en gemt opsætning, eller man flytter, nummererer og skjuler dem selv.
   Opsætninger gemmes i browseren og kan eksporteres eller importeres som .json-fil.
4. Den nye fil gemmes på USB-nøglen og importeres på tv'et.

Siden guider brugeren trin for trin.

## Understøttede tv
| Mærke | Fil | Årgang |
|---|---|---|
| Samsung | `Channel_list_*.zip` | 2015 og nyere (Tizen) |
| LG | `GlobalClone*.TLL` (XML) | webOS 2–4 (2015–2019) |
| LG | `GlobalClone*.TLL` (JSON i XML) | webOS 5+ (2020 og nyere). LG-tv'et afviser nogle gange importen. |

Disse understøttes ikke: Samsung `.scm` (før 2015), binære LG `xx*.TLL`, LG hotel-`.TLX` og Samsung "Clone TV to USB"-filer.

## Sikkerhed
- Kun kanalnumre og skjult/vist ændres. Alt andet i filen bevares byte for byte.
  - Samsung: `SRV.major`, `hidden`, `hideGuide` og `numSel`
  - LG: `prNum`, `isUserSelCHNo`, `isSkipped` og `isInvisable`. På webOS 5+ også `majorNumber`, `userEditChNumber`, `userSelCHNo`, `skipped` og `Invisible`
- Brugeren skal gemme en sikkerhedskopi af originalen, før man kan gå videre.
- Formaterne følger [ChanSort](https://github.com/PredatH0r/ChanSort). Logikken er testet mod ChanSorts eksempelfiler.

## Ændre standard-rækkefølgen
Rediger `DEFAULT_ORDER` i `index.html`. Man kan også rette listen på siden og trykke "Husk listen på denne computer".

## Filer
- `index.html`: hele siden i én fil
- `core.js`: kerne-logikken (den er også indbygget i `index.html`). Bruges til test.

Bruger [JSZip](https://stuk.github.io/jszip/) og [sql.js](https://sql.js.org/) fra jsDelivr.

Lavet af Lasse Kronborg.
