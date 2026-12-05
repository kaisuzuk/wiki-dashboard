// tests/fixtures/wiki からデモ用の fixture.json を作る（画像は data: URL にする）
import { readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../tests/fixtures/wiki/", import.meta.url));
const SKIP = new Set(["0_inbox", "99_secrets"]);
const IMAGE = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp", ".svg": "image/svg+xml" };
const out = {};

function walk(dir) {
  for (const name of readdirSync(dir).sort()) {
    if (SKIP.has(name) || name.startsWith(".")) continue;
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walk(full);
    else {
      const rel = relative(root, full).split(sep).join("/");
      const ext = name.slice(name.lastIndexOf(".")).toLowerCase();
      if (ext === ".md") out[rel] = readFileSync(full, "utf8");
      else if (IMAGE[ext]) out[rel] = `data:${IMAGE[ext]};base64,${readFileSync(full).toString("base64")}`;
    }
  }
}
walk(root);
writeFileSync(new URL("fixture.json", import.meta.url), JSON.stringify(out, null, 1) + "\n");
console.log("demo/fixture.json", Object.keys(out).length, "files");
