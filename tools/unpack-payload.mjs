// 从 dist/envsync.b64.part1 + part2 还原运行时源码到 src/run.mjs。
// 用法：node tools/unpack-payload.mjs
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const DIST = path.join(ROOT, "dist");
const OUT = path.join(ROOT, "src", "run.mjs");

const parts = ["envsync.b64.part1", "envsync.b64.part2"].map((n) => path.join(DIST, n));
for (const p of parts) {
  if (!fs.existsSync(p)) {
    console.error(`缺少 ${p}`);
    process.exit(1);
  }
}
const b64 = parts.map((p) => fs.readFileSync(p, "utf8")).join("").replace(/\s+/g, "");
fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, zlib.gunzipSync(Buffer.from(b64, "base64")));
console.log(`已还原 ${path.relative(ROOT, OUT)}（${fs.statSync(OUT).size} bytes）`);
