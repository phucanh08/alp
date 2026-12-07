// Rebuilds catalog.json from a local TavrixUI checkout.
//   node scripts/design-mcp/sync.mjs /path/to/TavrixUI
// The snapshot keeps catalog metadata and docs only. Component source stays upstream.
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const checkout = process.argv[2];
if (!checkout) {
  console.error("usage: node scripts/design-mcp/sync.mjs <TavrixUI checkout>");
  process.exit(2);
}

const git = (...args) =>
  execFileSync("git", ["-C", checkout, ...args], { encoding: "utf8" }).trim();
const revision = git("rev-parse", "HEAD");
const committedAt = git("log", "-1", "--format=%cI");
const upstream = {
  name: "TavrixUI",
  repo: "https://github.com/phucanh08/TavrixUI",
  upstreamRepo: "https://github.com/cavaldos/TavrixUI",
  revision,
  committedAt,
  license:
    "MIT notice in public/catalog/AFFECTUI-LICENSE.txt; entries with access=pro are not installable from the registry",
};

const manifest = JSON.parse(
  readFileSync(path.join(checkout, "public/catalog/components.json"), "utf8"),
);
const designs = manifest.map((item) => ({
  id: item.id,
  name: item.name,
  section: item.section,
  access: item.access,
  status: item.status ?? null,
  description: item.description ?? "",
  source: {
    code: `src/catalog/code/${item.section}/${item.id}/index.tsx`,
    style: item.stylePath ? `src/catalog/code/${item.section}/${item.id}/index.css` : null,
    url: `${upstream.repo}/blob/${revision}/src/catalog/code/${item.section}/${item.id}/index.tsx`,
  },
  docs: item.docs ?? {},
}));

const out = path.join(path.dirname(fileURLToPath(import.meta.url)), "catalog.json");
writeFileSync(out, `${JSON.stringify({ upstream, designs }, null, 2)}\n`);
console.log(`wrote ${designs.length} designs from ${revision} to ${out}`);
