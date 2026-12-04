#!/usr/bin/env node
// 只读：列出本地 dsh-purge 的补丁清单与落地状态（名称 + 状态 + 目标）。
// 用法：node patch-report.mjs [--json] [--only pending,drifted]
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { pathToFileURL } from "node:url";

const ARGV = process.argv.slice(2);
const JSON_OUT = ARGV.includes("--json");
const onlyArg = ARGV.indexOf("--only");
const ONLY = onlyArg >= 0 ? String(ARGV[onlyArg + 1] || "").split(",").map((s) => s.trim()).filter(Boolean) : null;
const DSH_HOME = process.env.DSH_HOME || path.join(os.homedir(), ".dsh");
const isDir = (p) => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };

function findPlugin() {
  const dir = path.join(DSH_HOME, "profiles");
  if (!isDir(dir)) return null;
  for (const n of fs.readdirSync(dir)) {
    const nm = path.join(dir, n, "node_modules");
    if (!isDir(nm)) continue;
    for (const p of fs.readdirSync(nm)) {
      if (!/^dsh-purge/.test(p)) continue;
      const root = path.join(nm, p);
      if (fs.existsSync(path.join(root, "lib", "core.js"))) return root;
    }
  }
  return null;
}

const plugin = findPlugin();
if (!plugin) {
  console.error("未找到 dsh-purge 插件目录（先装插件）");
  process.exit(2);
}
const lib = path.join(plugin, "lib");
let core;
let sc;
try {
  core = await import(pathToFileURL(path.join(lib, "core.js")).href);
  sc = await import(pathToFileURL(path.join(lib, "selfcheck.js")).href);
} catch (e) {
  const msg = String(e && e.message || e);
  const hint = /Cannot find package/.test(msg)
    ? "插件依赖不全：到插件目录跑 npm ci --omit=dev --ignore-scripts（或重装插件）"
    : "插件模块加载失败，先确认插件版本与宿主版本匹配";
  if (JSON_OUT) console.log(JSON.stringify({ ok: false, error: msg, hint }, null, 2));
  else {
    console.error(`读取插件失败：${msg}`);
    console.error(hint);
  }
  process.exit(3);
}

const bases = (core.enumeratePatchAiBases({ discover: false }) || []).filter((b) => isDir(b));
const root = bases[0] || null;
const meta = (() => { try { return JSON.parse(fs.readFileSync(path.join(plugin, "package.json"), "utf8")); } catch { return {}; } })();

if (!root) {
  const msg = [
    "宿主根未解析：profile 里还没有 @deepseek-ai 副本。",
    "说明补丁还没落地（引擎仍只读 /opt，插件无处可写）。",
    "下一步：跑 envsync.sh --check，再跑 envsync.sh。",
  ];
  if (JSON_OUT) console.log(JSON.stringify({ ok: false, reason: "no_host_root", host_root: null, hint: msg }, null, 2));
  else for (const l of msg) console.error(l);
  process.exit(1);
}

const chk = await sc.selfCheck(root, DSH_HOME, {});
const byId = new Map((core.ALL_PATCHES || []).map((p) => [p.id, p]));
const status = new Map();
for (const L of chk.layers || []) {
  for (const id of L.ids || []) {
    let st = "applied";
    if ((L.broken || []).includes(id)) st = "drifted";
    else if ((L.absent || []).includes(id)) st = "absent";
    else if ((L.pending || []).includes(id)) st = "pending";
    status.set(id, st);
  }
}

const rows = [...byId.values()].map((p) => ({
  id: p.id,
  name: p.name,
  layer: p.layer_en || p.layer || "",
  status: status.get(p.id) || "unlisted",
}));
rows.sort((a, b) => a.id - b.id);

const order = ["pending", "drifted", "absent", "applied", "unlisted"];
const count = {};
for (const r of rows) count[r.status] = (count[r.status] || 0) + 1;

const payload = {
  dsh_home: DSH_HOME,
  plugin: { name: meta.name, version: meta.version, dir: plugin },
  host_root: root,
  host_version: chk.host_version,
  state: chk.state,
  needs_apply: chk.needsApply,
  patch_counts: chk.patch,
  status_counts: count,
  pending_names: rows.filter((r) => r.status === "pending").map((r) => r.name),
  drifted_names: rows.filter((r) => r.status === "drifted").map((r) => r.name),
  rows,
};

if (JSON_OUT) {
  console.log(JSON.stringify(payload, null, 2));
} else {
  console.log(`插件 ${meta.name || "?"} ${meta.version || ""}`);
  const readonly = String(root).startsWith("/opt/");
  console.log(`宿主根 ${root}${readonly ? "  (只读，补丁写不进去)" : ""}  引擎 ${chk.host_version || "?"}`);
  console.log(`自检 ${chk.state || "?"}  needsApply=${chk.needsApply}`);
  const pc = chk.patch || {};
  console.log(`插件计数 applied ${pc.applied ?? "-"}/${pc.total ?? "-"}  pending ${pc.partial ?? 0}  na ${pc.na ?? 0}  skipped ${pc.skipped ?? 0}  disabled ${pc.disabled ?? 0}  missing_file ${pc.missing_file ?? 0}`);
  console.log("（下面按层分组的是逐条状态：absent=本机无目标文件，unlisted=不在任何层；两者都不是失败）");
  console.log("");
  for (const s of order) {
    if (ONLY && !ONLY.includes(s)) continue;
    const list = rows.filter((r) => r.status === s);
    if (!list.length) continue;
    console.log(`[${s}] ${list.length}`);
    for (const r of list) console.log(`  #${String(r.id).padEnd(3)} ${String(r.name).padEnd(44)} ${r.layer}`);
  }
  console.log("");
  console.log(count.pending || count.drifted ? "结果: 仍有未落地项（见上）" : "结果: 全部落地");
}
process.exit(count.pending || count.drifted ? 1 : 0);
