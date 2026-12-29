// Writes the full licence and notice texts of the packages listed under "Packages the app runs on" in THIRD_PARTY_NOTICES.md.
// Use: node third-party-licenses.mjs <project folder> <output file>      (run after pnpm install; built-ins only)
// A package that carries no licence file takes its text from scripts/license-texts/<name, with + for />.txt, written by hand.
import fs from "node:fs";
import path from "node:path";
const [root, out] = process.argv.slice(2);
const notices = fs.readFileSync(path.join(root, "THIRD_PARTY_NOTICES.md"), "utf8");
const part = notices.split("## Packages the app runs on (npm)")[1].split("\n## ")[0];
const rows = [...part.matchAll(/^\| (\S+) \| (\S+)[^|]*\| ([^|]+) \|$/gm)].filter((m) => m[1] !== "Package" && m[1] !== "---");
const store = path.join(root, "node_modules", ".pnpm");
const dirs = fs.readdirSync(store);
const missing = [];
const noText = [];
let text = "";
for (const [, name, version, licence] of rows) {
  const stem = `${name.replace("/", "+")}@${version}`;
  const hit = dirs.find((d) => d === stem || d.startsWith(`${stem}_`));
  const dir = hit && path.join(store, hit, "node_modules", name);
  if (!dir || !fs.existsSync(dir)) { missing.push(`${name}@${version}`); continue; }
  const files = fs.readdirSync(dir).filter((f) => /^(licen[cs]e|copying|notice)/i.test(f) && fs.statSync(path.join(dir, f)).isFile()).sort().map((f) => path.join(dir, f));
  const byHand = path.join(root, "scripts", "license-texts", `${name.replace("/", "+")}.txt`);
  if (files.length === 0 && fs.existsSync(byHand)) files.push(byHand);
  if (files.length === 0) noText.push(`${name}@${version} (${licence.trim()})`);
  text += `\n${"=".repeat(78)}\n${name} ${version} (${licence.trim()})\n${"=".repeat(78)}\n`;
  for (const f of files) text += `\n${fs.readFileSync(f, "utf8").trim()}\n`;
}
fs.writeFileSync(out, text);
console.log(`${rows.length} listed, ${rows.length - missing.length} found, ${missing.length} not installed, ${noText.length} without a licence file`);
console.log(`not installed: ${missing.join(", ")}`);
console.log(`no licence file: ${noText.join(", ")}`);
