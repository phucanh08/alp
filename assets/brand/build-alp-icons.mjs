// Generates the Alp wordmark ("alp", lowercase, JetBrains Mono Bold, SIL OFL 1.1) and every asset
// that carries it: the master SVG, the in-app logo path, the web favicons and the desktop icons.
//
//   node assets/brand/build-alp-icons.mjs
//
// Glyphs are converted to <path> so no SVG depends on an installed font. Mobile (iOS/Android)
// assets keep the Paseo butterfly because the Paseo store apps still ship there; this script never
// writes them. sharp and opentype.js resolve from the workspace root.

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

const tile = (radius, fill) => `<rect width="700" height="700" rx="${radius}" fill="${fill}"/>`;
const svg = (size, body, defs = "") =>
  `<svg width="${size}" height="${size}" viewBox="0 0 700 700" fill="none" xmlns="http://www.w3.org/2000/svg">${defs}${body}</svg>\n`;

const write = (file, data) => {
  const target = path.join(repoRoot, file);
  mkdirSync(path.dirname(target), { recursive: true });
  writeFileSync(target, data);
};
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

// ICO: directory of PNG entries (size byte 0 = 256).
const entries = [];
for (const size of [32, 16, 24, 48, 64, 256]) entries.push({ size, data: await png(flat, size) });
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
write(`${assets}/icon.ico`, Buffer.concat([header, ...dir, ...entries.map((e) => e.data)]));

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
// Light and dark share the same black tile, as before. Running/attention add a status dot.
const faviconBody = (dot) =>
  `${tile(156, "#000")}<path d="${ALP}" fill="#fff"/>${dot ? `<circle cx="570" cy="570" r="130" fill="${dot}"/>` : ""}`;
const images = "packages/app/assets/images";
const variants = { "": null, "-running": "#3b82f6", "-attention": "#22c55e" };
for (const scheme of ["light", "dark"]) {
  for (const [suffix, dot] of Object.entries(variants)) {
    const source = svg(48, faviconBody(dot));
    write(`${images}/favicon-${scheme}${suffix}.svg`, source);
    write(`${images}/favicon-${scheme}${suffix}.png`, await png(source, 48));
  }
}
write(`${images}/favicon.png`, await png(svg(48, faviconBody(null)), 48));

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
