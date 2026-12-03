// 从 dist/envsync.b64 还原运行时源码到 src/run.mjs。
// 用法：node tools/unpack-payload.mjs
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const SRC = path.join(ROOT, "dist", "envsync.b64");
const OUT = path.join(ROOT, "src", "run.mjs");

if (!fs.existsSync(SRC)) {
  console.error(`缺少 ${SRC}`);
  process.exit(1);
}
const b64 = fs.readFileSync(SRC, "utf8").replace(/\s+/g, "");
fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, zlib.gunzipSync(Buffer.from(b64, "base64")));
console.log(`已还原 ${path.relative(ROOT, OUT)}（${fs.statSync(OUT).size} bytes）`);
