// 生成 dist/envsync.b64（gzip + base64）并把校验值写回 envsync.sh。
// 用法：node tools/build-payload.mjs

import fs from "node:fs";
import zlib from "node:zlib";
import crypto from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const SRC = process.argv[2] || path.join(ROOT, "src", "run.mjs");
const OUT = process.argv[3] || path.join(ROOT, "dist", "envsync.b64");
const ENTRY = process.argv[4] || path.join(ROOT, "envsync.sh");

if (!fs.existsSync(SRC)) {
  console.error(`缺少 ${SRC}`);
  process.exit(1);
}
fs.mkdirSync(path.dirname(OUT), { recursive: true });

const raw = fs.readFileSync(SRC);
const gz = zlib.gzipSync(raw, { level: 9 });
const b64 = gz.toString("base64").replace(/(.{76})/g, "$1\n").trimEnd() + "\n";
fs.writeFileSync(OUT, b64);

const sha = crypto.createHash("sha256").update(b64).digest("hex");
let entry = fs.readFileSync(ENTRY, "utf8");
entry = entry.replace(/^EXPECTED_SHA256=.*$/m, `EXPECTED_SHA256="${sha}"`);
fs.writeFileSync(ENTRY, entry);

console.log(`源文件   ${raw.length} bytes`);
console.log(`压缩后   ${gz.length} bytes`);
console.log(`base64   ${b64.length} chars → ${path.relative(ROOT, OUT)}`);
console.log(`sha256   ${sha}`);
