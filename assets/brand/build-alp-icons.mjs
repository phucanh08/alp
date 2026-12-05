// Generates the Alp wordmark ("alp", lowercase, JetBrains Mono Bold, SIL OFL 1.1) and every asset
// that carries it: the master SVG, the in-app logo path, the web favicons, the PWA icons, the
// website logo, favicon and Open Graph image, and the desktop icons.
//
//   node assets/brand/build-alp-icons.mjs
//
// Glyphs are converted to <path> so no SVG depends on an installed font. Mobile (iOS/Android)
// assets keep the Paseo butterfly because the Paseo store apps still ship there; this script never
// writes them, and nothing regenerates them. sharp and opentype.js resolve from the workspace root.

import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadSync } from "opentype.js";
import sharp from "sharp";

const brandDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(brandDir, "../..");
const font = loadSync(path.join(brandDir, "fonts/JetBrainsMono-Bold.ttf"));

const BOX = 700;

// Path data for `text`, scaled so its ink is `inkWidth` wide and centred in the 700 box.
function wordmark(text, inkWidth, centreX = BOX / 2, centreY = BOX / 2) {
  const probe = font.getPath(text, 0, 0, 1000);
  const box = probe.getBoundingBox();
  const scale = inkWidth / (box.x2 - box.x1);
  const x = centreX - ((box.x1 + box.x2) / 2) * scale;
  const y = centreY - ((box.y1 + box.y2) / 2) * scale;
  const outline = font.getPath(text, x, y, 1000 * scale);
  return outline.toPathData(2);
}

const ALP = wordmark("alp", 470);
// The in-app logo has no tile, so the wordmark takes more of the box to stay legible at 16-20px.
const ALP_LOGO = wordmark("alp", 600);
const DEV = wordmark("dev", 150, BOX / 2, 590);
// Shifted up a touch in the dev icon to leave room for the label.
const ALP_DEV = wordmark("alp", 440, BOX / 2, 330);

// Path data for `text`, scaled so its ink is `inkHeight` tall, centred in a `width` x `height` box.
function wordmarkByHeight(text, inkHeight, width, height) {
  const probe = font.getPath(text, 0, 0, 1000);
  const box = probe.getBoundingBox();
  const scale = inkHeight / (box.y2 - box.y1);
  const x = width / 2 - ((box.x1 + box.x2) / 2) * scale;
  const y = height / 2 - ((box.y1 + box.y2) / 2) * scale;
  return font.getPath(text, x, y, 1000 * scale).toPathData(2);
}

const tile = (radius, fill) => `<rect width="700" height="700" rx="${radius}" fill="${fill}"/>`;
const svg = (size, body, defs = "") =>
  `<svg width="${size}" height="${size}" viewBox="0 0 700 700" fill="none" xmlns="http://www.w3.org/2000/svg">${defs}${body}</svg>\n`;

const write = (file, data) => {
  const target = path.join(repoRoot, file);
  mkdirSync(path.dirname(target), { recursive: true });
  writeFileSync(target, data);
};
// Opaque PNG: flatten onto black so a square tile never carries an alpha channel.
const opaque = async (source, size) =>
  sharp(await png(source, size))
    .flatten({ background: "#000" })
    .png({ compressionLevel: 9 })
    .toBuffer();

// ICO: directory of PNG entries (size byte 0 = 256).
function ico(entries) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(entries.length, 4);
  let offset = 6 + entries.length * 16;
  const dir = entries.map(({ size, data }) => {
    const e = Buffer.alloc(16);
    e[0] = size === 256 ? 0 : size;
    e[1] = size === 256 ? 0 : size;
    e.writeUInt16LE(1, 4);
    e.writeUInt16LE(32, 6);
    e.writeUInt32LE(data.length, 8);
    e.writeUInt32LE(offset, 12);
    offset += data.length;
    return e;
  });
  return Buffer.concat([header, ...dir, ...entries.map((e) => e.data)]);
}
const png = (source, size) =>
  sharp(Buffer.from(source), { density: 300 })
    .resize(size, size)
    .png({ compressionLevel: 9 })
    .toBuffer();

// --- master + desktop ------------------------------------------------------------------------
const masterSvg = svg(1024, `${tile(185, "#000")}<path d="${ALP}" fill="#fff"/>`);
const devSvg = svg(
  1024,
  `${tile(185, "url(#sky)")}<path d="${ALP_DEV}" fill="#fff"/><path d="${DEV}" fill="#fff" fill-opacity="0.85"/>`,
  `<defs><linearGradient id="sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#05C2FE"/><stop offset="0.5" stop-color="#0191FD"/><stop offset="1" stop-color="#026CFA"/></linearGradient></defs>`,
);
const assets = "packages/desktop/assets";
write(`${assets}/alp-icon-master.svg`, masterSvg);

// Tile on a canvas: macOS leaves the Dock margin (824/1024), Windows/Linux fill more (928/1024).
const onCanvas = (inner, fraction) => {
  const units = BOX / fraction;
  const origin = (BOX - units) / 2;
  return inner.replace(/viewBox="[^"]+"/, `viewBox="${origin} ${origin} ${units} ${units}"`);
};
const flat = onCanvas(masterSvg, 928 / 1024);
const mac = onCanvas(masterSvg, 824 / 1024);

for (const [file, size] of [
  ["icon.png", 512],
  ["32x32.png", 32],
  ["64x64.png", 64],
  ["128x128.png", 128],
  ["128x128@2x.png", 256],
]) {
  write(`${assets}/${file}`, await png(flat, size));
}
write(`${assets}/icon-dev.png`, await png(onCanvas(devSvg, 824 / 1024), 1024));

const desktopEntries = [];
for (const size of [32, 16, 24, 48, 64, 256]) {
  desktopEntries.push({ size, data: await png(flat, size) });
}
write(`${assets}/icon.ico`, ico(desktopEntries));

// ICNS via macOS iconutil.
const work = mkdtempSync(path.join(os.tmpdir(), "alp-iconset-"));
try {
  const set = path.join(work, "alp.iconset");
  mkdirSync(set);
  for (const base of [16, 32, 128, 256, 512]) {
    writeFileSync(path.join(set, `icon_${base}x${base}.png`), await png(mac, base));
    writeFileSync(path.join(set, `icon_${base}x${base}@2x.png`), await png(mac, base * 2));
  }
  execFileSync("iconutil", ["-c", "icns", set, "-o", path.join(work, "alp.icns")]);
  write(`${assets}/icon.icns`, readFileSync(path.join(work, "alp.icns")));
} finally {
  rmSync(work, { recursive: true, force: true });
}

// Icon Composer bundle: macOS draws the tile, so the layer is the wordmark alone, white on clear.
const composerInk = 470 * 0.9;
write(
  `${assets}/icon.icon/Assets/alp.svg`,
  svg(1024, `<path d="${wordmark("alp", composerInk)}" fill="#fff"/>`),
);
write(
  `${assets}/icon.icon/icon.json`,
  `${JSON.stringify(
    {
      fill: { solid: "srgb:0.00000,0.00000,0.00000,1.00000" },
      groups: [
        {
          layers: [{ "image-name": "alp.svg", name: "alp" }],
          shadow: { kind: "neutral", opacity: 0.5 },
          translucency: { enabled: false, value: 0.5 },
        },
      ],
      "supported-platforms": { squares: ["macOS"] },
    },
    null,
    2,
  )}\n`,
);

// --- web favicons ----------------------------------------------------------------------------
// Light and dark share the same black tile, as before. Running/attention add a status dot in the
// top-right corner: the bottom-right is taken by the descender of the "p", while the area above
// the "p" (its x-height top is at y=268) is empty. The wordmark stays put across variants so the
// tab icon does not jump when the status changes.
const DOT = { cx: 566, cy: 134, r: 96 };
const faviconBody = (dot) =>
  `${tile(156, "#000")}<path d="${ALP}" fill="#fff"/>${dot ? `<circle cx="${DOT.cx}" cy="${DOT.cy}" r="${DOT.r}" fill="${dot}"/>` : ""}`;
const images = "packages/app/assets/images";
const variants = { "": null, "-running": "#3b82f6", "-attention": "#22c55e" };
for (const scheme of ["light", "dark"]) {
  for (const [suffix, dot] of Object.entries(variants)) {
    const source = svg(48, faviconBody(dot));
    write(`${images}/favicon-${scheme}${suffix}.svg`, source);
    write(`${images}/favicon-${scheme}${suffix}.png`, await png(source, 48));
  }
}
const faviconSvg = svg(48, faviconBody(null));
write(`${images}/favicon.png`, await png(faviconSvg, 48));

// --- web PWA icons ---------------------------------------------------------------------------
// The manifest lists `any` (rounded, transparent corners) and `maskable` (full-bleed opaque, ink
// inside the central 80% safe circle, radius 280 in the 700 box) icons. The 440-wide wordmark has
// its bounding-box corners ~251 from the centre, inside that circle.
const pwa = "packages/app/public";
const squareTile = (ink) =>
  svg(512, `${tile(0, "#000")}<path d="${wordmark("alp", ink)}" fill="#fff"/>`);
const roundedTile = svg(512, faviconBody(null));
write(`${pwa}/apple-touch-icon.png`, await opaque(squareTile(470), 180));
write(`${pwa}/pwa-icon-192.png`, await png(roundedTile, 192));
write(`${pwa}/pwa-icon-512.png`, await png(roundedTile, 512));
write(`${pwa}/pwa-icon-maskable-192.png`, await opaque(squareTile(440), 192));
write(`${pwa}/pwa-icon-maskable-512.png`, await opaque(squareTile(440), 512));

// --- website ---------------------------------------------------------------------------------
// The site renders `marks/alp-white.svg` and `lockups/alp-white.svg` through
// packages/website/src/components/alp-brand.tsx, so the page logo, favicon and Open Graph image
// all share this wordmark.
const markSvg = `<svg width="700" height="700" viewBox="0 0 700 700" fill="none" xmlns="http://www.w3.org/2000/svg">\n  <path d="${ALP_LOGO}" fill="#FFFFFF"/>\n</svg>\n`;
const LOCKUP_H = 144;
const LOCKUP_INK_H = 120;
const alpBox = font.getPath("alp", 0, 0, 1000).getBoundingBox();
const lockupInkW = Math.round(((alpBox.x2 - alpBox.x1) / (alpBox.y2 - alpBox.y1)) * LOCKUP_INK_H);
const LOCKUP_W = lockupInkW + 24;
const lockupSvg = `<svg width="${LOCKUP_W}" height="${LOCKUP_H}" viewBox="0 0 ${LOCKUP_W} ${LOCKUP_H}" fill="none" xmlns="http://www.w3.org/2000/svg">\n  <path d="${wordmarkByHeight("alp", LOCKUP_INK_H, LOCKUP_W, LOCKUP_H)}" fill="#FFFFFF"/>\n</svg>\n`;
write("assets/brand/marks/alp-white.svg", markSvg);
write("assets/brand/lockups/alp-white.svg", lockupSvg);
write("packages/website/public/logo.svg", markSvg);
write("packages/website/public/favicon.svg", faviconSvg);

const site = [];
for (const size of [48, 32, 16]) site.push({ size, data: await png(faviconSvg, size) });
write("packages/website/public/favicon.ico", ico(site));

// Open Graph image: a screenshot with the logo in the top band. Paint that band over with the
// background gradient (each row interpolated between clean pixels either side of the old logo),
// then draw the wordmark. Re-running is safe: the band is repainted from its own edges.
const ogFile = path.join(repoRoot, "packages/website/public/og-image.png");
const { data: ogPixels, info: ogInfo } = await sharp(ogFile)
  .removeAlpha()
  .raw()
  .toBuffer({ resolveWithObject: true });
const BAND = { x1: 470, x2: 730, y1: 36, y2: 112 };
for (let y = BAND.y1; y < BAND.y2; y++) {
  const at = (x, c) => ogPixels[(y * ogInfo.width + x) * 3 + c];
  for (let x = BAND.x1; x < BAND.x2; x++) {
    const t = (x - BAND.x1) / (BAND.x2 - BAND.x1);
    for (let c = 0; c < 3; c++) {
      ogPixels[(y * ogInfo.width + x) * 3 + c] = Math.round(
        at(BAND.x1 - 1, c) * (1 - t) + at(BAND.x2, c) * t,
      );
    }
  }
}
const OG_INK_H = 46;
const ogMark = `<svg width="1200" height="630" viewBox="0 0 1200 630" xmlns="http://www.w3.org/2000/svg"><path d="${wordmarkByHeight("alp", OG_INK_H, 1200, 630)}" fill="#fff" transform="translate(0 ${72 - 315})"/></svg>`;
write(
  "packages/website/public/og-image.png",
  await sharp(ogPixels, { raw: { width: ogInfo.width, height: ogInfo.height, channels: 3 } })
    .composite([{ input: Buffer.from(ogMark), density: 72 }])
    .png({ compressionLevel: 9 })
    .toBuffer(),
);

// --- in-app logo path ------------------------------------------------------------------------
const logoFile = path.join(repoRoot, "packages/app/src/components/icons/alp-logo.tsx");
const logoSource = readFileSync(logoFile, "utf8");
const patched = logoSource.replace(
  /const ALP_PATH =\s*"[^"]*";/,
  `const ALP_PATH =\n  "${ALP_LOGO}";`,
);
if (patched === logoSource && !logoSource.includes(ALP_LOGO))
  throw new Error("ALP_PATH not found in alp-logo.tsx");
writeFileSync(logoFile, patched);
