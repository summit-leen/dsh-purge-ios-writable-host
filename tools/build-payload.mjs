// 生成 dist/envsync.b64.part1 / part2（gzip + base64 后按行对半切），
// 并把拼接后的 sha256 写回 envsync.sh。
// 用法：node tools/build-payload.mjs [src] [distDir] [entry]
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const SRC = process.argv[2] || path.join(ROOT, "src", "run.mjs");
const DIST = process.argv[3] || path.join(ROOT, "dist");
const ENTRY = process.argv[4] || path.join(ROOT, "envsync.sh");

if (!fs.existsSync(SRC)) {
  console.error(`缺少 ${SRC}`);
  process.exit(1);
}
fs.mkdirSync(DIST, { recursive: true });

const raw = fs.readFileSync(SRC);
const gz = zlib.gzipSync(raw, { level: 9 });
const b64 = gz.toString("base64").replace(/(.{76})/g, "$1\n").trimEnd() + "\n";
const lines = b64.split("\n").filter((l) => l.length > 0);
const h = Math.floor(lines.length / 2);
const part1 = lines.slice(0, h).join("\n") + "\n";
const part2 = lines.slice(h).join("\n") + "\n";
fs.writeFileSync(path.join(DIST, "envsync.b64.part1"), part1);
fs.writeFileSync(path.join(DIST, "envsync.b64.part2"), part2);

const sha = crypto.createHash("sha256").update(part1 + part2).digest("hex");
let entry = fs.readFileSync(ENTRY, "utf8");
entry = entry.replace(/^EXPECTED_SHA256=.*$/m, `EXPECTED_SHA256="${sha}"`);
fs.writeFileSync(ENTRY, entry);

console.log(`源文件   ${raw.length} bytes`);
console.log(`压缩后   ${gz.length} bytes`);
console.log(`分片     ${part1.length} + ${part2.length} chars（${lines.length} 行）`);
console.log(`sha256   ${sha}`);
