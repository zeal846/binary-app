import { readFileSync } from "node:fs";
import { execSync } from "node:child_process";
const out = execSync("node final_scan.mjs", { encoding: "utf8" });
const files = [...out.matchAll(/^=== (\S+)/gm)].map((m) => m[1]);
for (const f of files) {
  const lines = readFileSync(f, "utf8").split("\n");
  console.log("=== " + f);
  const re = new RegExp("^" + f.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + " \\((\\d+)\\)");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^\s*(\/\/|\*|\/\*)/.test(line)) continue;
    if (/^\s*"?ref"?:/i.test(line.trim())) continue;
    for (const mm of line.matchAll(/"((?:[^"\\]|\\.){4,})"/g)) {
      if (mm[1].length > 25 && /[A-Za-z]{3,}\s+[A-Za-z]{3,}/.test(mm[1])) {
        console.log(`  ${i + 1}: ${mm[1]}`);
      }
    }
  }
}
