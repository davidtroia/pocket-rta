# Pocket RTA by Balance Digital LLC — GUI prototype and asset pack (v1.0)

A working, mobile-first prototype of Pocket RTA, a measurement app for sound engineers, plus store-ready artwork.

## Open the prototype

Microphone access only works over `http://localhost` or HTTPS, so serve the folder rather than opening the file directly:

```bash
cd pocket-rta
python3 -m http.server 8765
# then open http://localhost:8765
```

- On a desktop the app appears inside a phone frame (390 × 844). On a phone it fills the screen. Add `?frame=0` or `?frame=1` to force either layout.
- **Every platform behaves the same: the microphone starts on its own** in the iOS app and in a browser. First launch asks for microphone permission straight away; after that the app opens, and comes back from the background, already listening. The input button (top right) is pause/resume: **LIVE** while listening, **PAUSED** when stopped. A pause you choose holds when you switch apps; a fresh launch always starts listening. If permission is off, a full-screen panel explains it, with an **Open Settings** button in the app and **Try again** in a browser (a browser can't open its own settings). If the platform ever wants a tap before audio may run, a single full-screen **Tap to start listening** panel appears. The app lets go of the mic when it leaves the screen (another app or tab, a call, Siri) and opens a fresh one when it returns, so you never need to restart it.
- The **simulated signal** (pink noise through a typical room response, with an occasional ringing tone) is one tap away on the permission panel or in Settings. `?sim=1` starts on it with the old MIC/SIM switch; that is for screenshots and tests only.
- Pro stays locked in the store apps and unlocked in a browser, which cannot take payments.
- Desktop keys: `1`–`5` switch screens, `F` freeze, `R` reset peaks, `M` mic on/off. Touch or hover over the RTA or waterfall to read the frequency and level at the cursor.

## Screens

| Screen | What it does |
|---|---|
| **RTA** | 1/1, 1/3 (31 bands, 20 Hz–20 kHz), 1/6 and 1/12-octave bars. Smoothed curve, peak hold, Z/A/C weighting, Fast (125 ms) / Slow (1 s) / Infinite averaging, Freeze, Reset peaks. |
| **SPL** | Large dB SPL readout, A/C/Z weighting, Fast/Slow. Leq, Max, Min, integration time and a 2-minute level history with an 85 dB line. |
| **Waterfall** | Scrolling spectrogram at 1/24-octave resolution. 10/30/60 s history, 40/60/80 dB range, live dominant-frequency readout. |
| **Generator** | Pink noise, white noise, sine (20 Hz–20 kHz, ±⅓-octave steps, presets) and a log sweep (1/5/10/20 s), all played through Web Audio. Level is set in dBFS RMS, with a live output meter and output spectrum. |
| **GEQ view / ring-out tips** (RTA screen, Pro) | A 1/3-octave view limited to the bands of your console's graphic EQ (28-band 31.5 Hz–16 kHz or 31-band 20 Hz–20 kHz, set in Settings). The ring-out helper flags a narrow peak that stays well above its surroundings for a second and says which fader to pull down and roughly how far (2 to 6 dB, a starting point). It listens only: you move the faders. Use it with the mics open and no music playing. |
| **Settings** | Input source, device picker, sample rate, analyzer details. Mic calibration (manual offset, or 3-second auto-calibration against a 94/104/114 dB reference). Display scale. About screen. |

Settings are saved in `localStorage`. Live input uses `getUserMedia` with AGC, echo cancellation and noise suppression turned off, feeding an 8192-point AnalyserNode for the RTA/waterfall and an AudioWorklet for SPL (`js/spl-worklet.js`). The worklet meters every sample on the audio thread: IEC 61672 A and C weighting filters (biquads), Z unweighted, then Fast (125 ms) and Slow (1 s) exponential time weighting, Max/Min and Leq energy, reported to the page about every 20 ms. Readings therefore do not depend on the screen's frame rate. Where AudioWorklet is unavailable the app falls back to weighting a 2048-point AnalyserNode once per frame.

## Files

```
index.html, css/app.css, js/app.js   the prototype (no dependencies, fonts bundled in fonts/)
js/spl-worklet.js                    SPL meter on the audio thread (AudioWorklet; also loads in Node for tests)
assets/icon/
  pocket-rta-icon-1024-chrome.png    THE app icon master for every platform (1024 RGB, no alpha)
  pocket-rta-icon-1024-appstore.png  App Store icon (the master, opaque)
  pocket-rta-icon-rounded-1024.png   the master with rounded corners, for marketing
  pocket-rta-mark.svg                the in-app header mark (vector), transparent
  pocket-rta-icon.svg, -rounded.svg  the earlier ring icon, kept as vector masters for the mark; not an app icon any more
  ios/icon-{1024,180,167,152,120,87,80,76,58,40,29}.png
  android/playstore-icon-512.png                                       Google Play icon (opaque square)
  android/adaptive-{foreground,background,monochrome}-432.png          adaptive icon layers (108 dp @ xxxhdpi; art kept inside the 66 dp safe zone)
  android/ic_launcher-{mdpi..xxxhdpi}.png                              legacy launcher icons (rounded)
  web/icon-192.png, icon-512.png, icon-rounded-216.png (About screen)
assets/logo/
  pocket-rta-wordmark-{dark,light}.svg / -4096.png   dark = for dark backgrounds, light = for light backgrounds (transparent PNG)
  pocket-rta-mark-2048.png
assets/brand/                        Balance Digital parent brand
  balance-digital-logo-{dark,light}.svg / -4096.png  "bo" lockup, rebuilt as vector from the official artwork
  balance-digital-mark-dark.svg
  balance-digital-waveform-logo.svg / -4096.png      waveform lockup, rebuilt as vector
  source/                                            the original logo files as supplied
assets/splash/splash-1290x2796.png, splash-1242x2688.png
assets/screenshots/appstore/         5 captioned App Store screenshots, 1290 × 2796
assets/screenshots/raw/              the same 5 screens without captions, 1290 × 2796 (rendered from the prototype)
assets/feature/play-feature-graphic-1024x500.png
previews/                            headless verification captures of every screen
tools/                               scripts that rebuild every asset (see below)
```

Palette: teal `#1A8FC0` / `#2BB3E8`, steel blue `#6F86B8` and lavender `#A98BD0` / `#C3AEEA` come from the Balance Digital logos. Green `#3DDC84`, amber `#FFB020` and red `#FF4D4F` are used for metering. Fonts are Geist (UI and readouts), Geist Mono (labels) and Montserrat (wordmark), all SIL OFL (licences in `fonts/`; Inter stays only for the store-artwork templates).

## Rebuilding the assets

**One icon everywhere.** The app icon on every platform and store is the final chrome artwork, `assets/icon/pocket-rta-icon-1024-chrome.png` (1024 × 1024 RGB, no alpha). `tools/render-icons.js` makes every iOS, web, Android and Google Play size, the Android adaptive layers and the Xcode `AppIcon` from it (`--app-icons-only` makes just those). Replace that one file to change the icon everywhere.

Needs Node 18+ and `npm i playwright sharp opentype.js @fontsource/montserrat && npx playwright install chromium`.

```bash
python3 -m http.server 8765 &                      # from the project root
node tools/build-vectors.js      # SVG masters (text converted to outlines)
node tools/render-icons.js       # all icon / logo PNG sizes
node tools/render-marketing.js   # screenshots, splash screens, feature graphic
node tools/verify.js             # headless test of every screen and control, writes previews/
```

## Measurement limits

- **Uncalibrated by default.** The default 120 dB offset assumes a typical phone MEMS mic (94 dB SPL ≈ −26 dBFS). Actual mics vary by several dB, so calibrate with an acoustic calibrator for absolute SPL. Phone and browser inputs are not Class 1 or Class 2 instruments.
- Browsers and operating systems may still filter the input (for example a low-cut filter on some phones) even with processing turned off. Below ~40 Hz and above ~16 kHz, phone mics roll off.
- The analyzer window is 171 ms at 48 kHz, so the lowest 1/12-octave bands are interpolated from FFT bins.
- The SPL weighting filters follow IEC 61672-1 within 0.03 dB from 10 Hz to 12.5 kHz at 44.1 and 48 kHz; at 16 kHz they read 0.2 to 0.3 dB high, and at 20 kHz 0.8 to 1.3 dB high, well inside Class 1 tolerances. The low-frequency poles use the bilinear transform; the 12.2 kHz pole pair uses a magnitude-matched biquad, because the bilinear transform would pull 10 kHz down 1.2 dB and 16 kHz down 6 dB at 48 kHz. Z weighting has a 2 Hz DC blocker (−0.17 dB at 10 Hz). The meter's accuracy is limited by the phone's microphone, not by this processing.
- GEQ Assist cannot separate 1/3-octave bands below about 40 Hz: at 25 Hz one band is roughly one FFT bin wide, so a ringing tone there may be placed on a neighbouring fader.
- Generator noise levels are RMS and stop at −12 dBFS so 12 dB peaks never clip. Sine and sweep stop at −3 dBFS RMS (0 dBFS peak).
- The simulated signal is labelled **SIM** everywhere it is in use and is never mixed with a live mic input.

© 2026 Balance Digital LLC · Mississippi, USA

## Free and Pro

Pro is one in-app purchase: `com.balancedigitalllc.pocketrta.pro`, a StoreKit 2 non-consumable, one time, no subscription. The price on the paywall always comes from the App Store (`Product.displayPrice`), never from the app.

| | Free | Pro |
|---|---|---|
| RTA views | 1/3 octave | adds 1/1, 1/6, 1/12, 1/24 octave and FFT |
| Averaging | Fast, Slow | adds Infinite |
| Weighting, Curve overlay, Auto scale, readouts | ✓ | ✓ |
| Peak hold (caps and Reset peaks) | | ✓ |
| Freeze, Compare (reference overlay) | | ✓ |
| Export (picture of the analyzer and CSV of the bands, iOS share sheet) | | ✓ |
| Ring-out tips (GEQ view, 28/31-band setting) | locked entry that says how many ringing bands were found | ✓ which fader to pull, and how far |
| SPL meter (Z/A/C, Fast/Slow, Leq, Max, integration) | ✓ | ✓ |
| Waterfall | | ✓ |
| Generator | pink and white noise, level, output spectrum | adds sine 20 Hz – 20 kHz (including 1 kHz) and sweeps |
| Calibration, input device, settings | ✓ | ✓ |

How it works (`js/app.js`, "Free vs Pro"): `isPro()` is the one place that reads the entitlement. It is the App Store's answer, cached in settings so it holds after a relaunch and offline, checked again at every launch, and updated at once when a purchase or refund arrives from outside the app (`Transaction.updates`). Every Pro control carries `data-pro="<feature>"`: it stays visible with a lock badge, and one capture-phase listener turns a tap (or a keyboard shortcut) into the paywall for that feature. After a purchase the tapped control takes effect. `enforceFree()` returns the app to the free state whenever Pro is not owned (at launch, after a refund), so a saved setting or a URL parameter can't open a Pro feature.

The paywall only applies where purchases exist, so the browser build stays fully unlocked. The native app defines `window.PocketRTANative` before `js/app.js` loads:

```js
window.PocketRTANative = {
  price: '$1.99',                    // the store's localized price, once loaded
  getPrice:  async () => price,      // asks the store again (the paywall calls it when no price is known)
  isPro:      async () => bool,      // checked at every launch; a refund locks Pro again
  buyPro:     async () => ({ pro, status }),   // status: purchased, cancelled, pending, unverified, failed; throws if the store fails
  restorePro: async () => bool,      // true if a previous purchase was found
  onEntitlement: cb => {},           // cb(pro) when a purchase or refund happens outside the app
  shareFiles: async files => bool,   // the iOS share sheet (Export)
};
```

Add `?gate=1` to the URL to preview the locked state in a browser.

## Tests and deployment

```bash
npm ci
npx playwright install chromium
npm test
```

`npm test` runs the app tests in order, including Pro gating and a check that a leftover TestFlight preview setting cannot unlock Pro. The SPL meter tests (`test/dsp.test.js`) check weighting filter response against IEC 61672-1 at 44.1 and 48 kHz, time weighting, Max and Leq on synthetic signals. They then run the real app in Chromium, play generated WAV files through Chromium's fake microphone and check the meter state: absolute level and A/C/Z weighting (a −26 dBFS 1 kHz tone must read 94 dB), Leq as an energy average, Fast time weighting on a 100 ms burst (also with the page's CPU throttled 24x, to show the reading does not depend on the frame rate), and 1/3-octave band levels for a tone and for flat noise (including the lowest bands). Fixtures are generated at test time.

CI runs the tests on every pull request and on `main`. There is no web deployment: the app ships as the iOS app.

## iOS app

The app ships as an iOS app built with Capacitor (`capacitor.config.json`, `ios/`). The web files are packed into the app by `npm run build:web` (copies only what the app loads into `www/`) and `npx cap sync ios`.

- **Bundle ID:** `com.balancedigitalllc.pocketrta`. iPhone and iPad, dark. iPhone is portrait; iPad allows portrait and landscape.
- **Privacy and support:** `privacy.html` and `support.html`. After they are on `main`, GitHub Pages serves them at `https://davidtroia.github.io/pocket-rta/privacy.html` and `https://davidtroia.github.io/pocket-rta/support.html`. Settings → About links to both. Support email: `support@balancedigitalllc.com`.
- **Native pieces** (`ios/App/App/`): `ProPlugin.swift` (the one-time Pro purchase, StoreKit 2; product ID `com.balancedigitalllc.pocketrta.pro`, a non-consumable to create in App Store Connect), `AudioSessionPlugin.swift` (measurement mode and loudspeaker output while the microphone is on), `SharePlugin.swift` (the iOS share sheet for Export), `MainViewController.swift` (registers them; `SceneDelegate.swift` must launch it). `js/native-bridge.js` exposes them to the web app as `window.PocketRTANative`.
- **CI** (`.github/workflows/ios.yml`) compiles the app for the simulator on every change, unsigned. It proves the project builds, not that purchases or audio work: that needs a real iPhone and an Apple Developer account.
- **Build on a Mac:** `npm ci && npm run build:web && npx cap sync ios`, open `ios/App/App.xcodeproj`, pick your team under Signing & Capabilities, and run.
