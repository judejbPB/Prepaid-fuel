# Google Play listing: ALFA Wallet (driver app)

Listing text for the Play Console, one folder per language (fr-FR is the default language; en-US second).
Limits: title 30 characters, short description 80, full description 4,000.

| Play Console field | File |
| --- | --- |
| App name | `wallet/<lang>/title.txt` |
| Short description | `wallet/<lang>/short_description.txt` |
| Full description | `wallet/<lang>/full_description.txt` |
| Privacy policy URL | `https://<your domain>/privacy` (served by the web app) |

## First upload

1. Run **Android release** in GitHub Actions (version e.g. `1.0.0`). It needs the four `ANDROID_*` secrets; see the
   README section "Android apps".
2. Create the app in the Play Console: package `ht.bousol.wallet`, free, category *Finance*.
3. Turn on **Play App Signing** and upload `ALFA-Wallet-<version>.aab` from the workflow artifact to the
   *Internal testing* track first. The key in the secrets is then only the upload key: Google holds the app key.
4. Fill in the listing from the files here, add at least two phone screenshots and the 512×512 icon.
5. Content rating: no user-generated content, no gambling; it handles money (payments for a closed-loop benefit).
6. Target audience: 18 and over.

## Data safety answers

| Data | Collected | Shared | Why | Optional |
| --- | --- | --- | --- | --- |
| Name, phone number | Yes | With the driver's employer and the distributor | Account management | No |
| Purchase history (amount, fuel, station, time) | Yes | With the employer, the station that served it, the distributor | App functionality, fraud prevention | No |
| Device or other IDs | Yes | No | Fraud prevention (wallet tied to one phone) | No |
| Approximate and precise location | Used only on the phone to centre the station map; not sent or stored | No | App functionality | Yes |
| Photos and videos (camera) | Not collected: the camera only reads the station's QR code on the phone | No | App functionality | No |

- Data is encrypted in transit (HTTPS only).
- Drivers ask their company administrator to delete their account (wallet closed, balance returned to the company);
  financial records are kept as the law requires.

## Sideloaded installs

Drivers without Play can install the signed APK from `/app` on the web app. Point `WALLET_APK_URL` on the server
at `https://github.com/<owner>/<repo>/releases/latest/download/ALFA-Wallet.apk` once the first signed release
is published, and set `MIN_WALLET_BUILD` to retire old builds (they then show the update screen).
