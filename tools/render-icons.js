// Rasterises the SVG masters into every required PNG size (sharp / librsvg), lossless + max compression.
const sharp = require('sharp'), fs = require('fs'), path = require('path');
const ROOT = path.resolve(__dirname, '..'), A = p => path.join(ROOT, 'assets', p);
const png = s => s.png({ compressionLevel: 9, adaptiveFiltering: true});
async function svgToPng(src, out, w, h) {
  const svg = fs.readFileSync(A(src));
  const meta = await sharp(svg).metadata();
  const density = Math.ceil(72 * Math.max(w / meta.width, (h || w) / meta.height) * 1.02);
  let img = sharp(svg, { density: Math.min(density, 4800) }).resize(w, h || null, { fit: 'fill' });
  if (/ios|store/.test(out)) img = img.flatten({ background: '#05080D' }); // App Store icons must be opaque
  await png(img).toFile(A(out)); console.log(out);
}
// Every app icon on every platform (iOS, web, Android / Google Play) is made from one master: the final chrome artwork
// (assets/icon/pocket-rta-icon-1024-chrome.png, 1024 x 1024 RGB, no alpha). Same icon everywhere.
const CHROME = A('icon/pocket-rta-icon-1024-chrome.png');
const EDGE = { r: 2, g: 8, b: 14 };   // the artwork's own background colour at its edges, so scaled-down art has no seam
const resize = (s, w) => sharp(s).resize(w, w, { kernel: 'lanczos3' });
const roundMask = w => Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${w}"><rect width="${w}" height="${w}" rx="${w * 228 / 1024}"/></svg>`);
async function rounded(w) { return sharp(await resize(CHROME, w).png().toBuffer()).composite([{ input: roundMask(w), blend: 'dest-in' }]); }
async function chromeIcons() {
  const out = async (img, p) => { await png(img).toFile(A(p)); console.log(p); };
  // iOS: Xcode AppIcon, App Store icon, and every size (opaque squares; iOS rounds the corners itself)
  for (const s of [1024, 180, 167, 152, 120, 87, 80, 76, 58, 40, 29]) {
    if (s === 1024) { fs.copyFileSync(CHROME, A('icon/ios/icon-1024.png')); console.log('icon/ios/icon-1024.png'); }
    else await out(resize(CHROME, s), `icon/ios/icon-${s}.png`);
  }
  fs.copyFileSync(CHROME, A('icon/pocket-rta-icon-1024-appstore.png'));
  fs.copyFileSync(CHROME, path.join(ROOT, 'ios/App/App/Assets.xcassets/AppIcon.appiconset/AppIcon-512@2x.png'));
  // Web: browser and home-screen icons (opaque squares), and the rounded icon the About screen shows
  await out(resize(CHROME, 192), 'icon/web/icon-192.png');
  await out(resize(CHROME, 512), 'icon/web/icon-512.png');
  await out(await rounded(1024), 'icon/pocket-rta-icon-rounded-1024.png');
  await out(await rounded(216), 'icon/web/icon-rounded-216.png');
  // Google Play: 512 x 512 opaque square (Play rounds it itself); legacy launcher densities as rounded squares
  await out(resize(CHROME, 512).flatten({ background: EDGE }), 'icon/android/playstore-icon-512.png');
  for (const [d, s] of [['mdpi', 48], ['hdpi', 72], ['xhdpi', 96], ['xxhdpi', 144], ['xxxhdpi', 192]]) await out(await rounded(s), `icon/android/ic_launcher-${d}-${s}.png`);
  // Android adaptive icon (108 dp canvas, 432 px at xxxhdpi). Any launcher mask may cut everything outside the centre
  // 66 dp circle, so the whole artwork is scaled to sit inside it (its bright parts reach 528 of 512 px from the centre).
  const C = 432, art = 256, off = (C - art) / 2;
  await out(sharp({ create: { width: C, height: C, channels: 3, background: EDGE } }), 'icon/android/adaptive-background-432.png');
  const feather = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${art}" height="${art}"><defs><filter id="f"><feGaussianBlur stdDeviation="7"/></filter></defs><rect x="14" y="14" width="${art - 28}" height="${art - 28}" fill="#fff" filter="url(#f)"/></svg>`);
  const fg = await sharp(await resize(CHROME, art).png().toBuffer()).ensureAlpha().composite([{ input: feather, blend: 'dest-in' }]).png().toBuffer();
  await out(sharp({ create: { width: C, height: C, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).composite([{ input: fg, left: off, top: off }]), 'icon/android/adaptive-foreground-432.png');
  // Themed (monochrome) layer: the chrome rings and bars as a white silhouette
  const lum = await resize(CHROME, art).greyscale().linear(255 / 120, -60 * 255 / 120).raw().toBuffer();
  const mono = await sharp({ create: { width: art, height: art, channels: 3, background: '#ffffff' } }).joinChannel(lum, { raw: { width: art, height: art, channels: 1 } }).png().toBuffer();
  await out(sharp({ create: { width: C, height: C, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).composite([{ input: mono, left: off, top: off }]), 'icon/android/adaptive-monochrome-432.png');
}
(async () => {
  await chromeIcons();
  if (process.argv.includes('--app-icons-only')) return;
  for (const v of ['dark', 'light']) {
    const svg = fs.readFileSync(A(`logo/pocket-rta-wordmark-${v}.svg`)), m = await sharp(svg).metadata();
    await svgToPng(`logo/pocket-rta-wordmark-${v}.svg`, `logo/pocket-rta-wordmark-${v}-4096.png`, 4096, Math.round(4096 * m.height / m.width));
  }
  for (const v of ['balance-digital-logo-dark', 'balance-digital-logo-light', 'balance-digital-waveform-logo']) {
    const svg = fs.readFileSync(A(`brand/${v}.svg`)), m = await sharp(svg).metadata();
    await svgToPng(`brand/${v}.svg`, `brand/${v}-4096.png`, 4096, Math.round(4096 * m.height / m.width));
  }
  await svgToPng('icon/pocket-rta-mark.svg', 'logo/pocket-rta-mark-2048.png', 2048, 2048);
})();
