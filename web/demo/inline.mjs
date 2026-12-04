// demo-dist/index.html に JS と CSS を埋め込み、1ファイルにする
import { readFileSync, writeFileSync, readdirSync } from "node:fs";
const dir = new URL("../demo-dist/", import.meta.url);
let html = readFileSync(new URL("index.html", dir), "utf8");
const assets = readdirSync(new URL("assets/", dir));
for (const a of assets) {
  const body = readFileSync(new URL(`assets/${a}`, dir), "utf8");
  if (a.endsWith(".js")) html = html.replace(new RegExp(`<script[^>]*src="[^"]*${a}"[^>]*></script>`), () => `<script type="module">${body}</script>`);
  if (a.endsWith(".css")) html = html.replace(new RegExp(`<link[^>]*href="[^"]*${a}"[^>]*>`), () => `<style>${body}</style>`);
}
writeFileSync(new URL("wiki-dashboard-demo.html", dir), html);
console.log("demo-dist/wiki-dashboard-demo.html", html.length);
