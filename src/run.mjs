// env-sync runtime
// 目标：把引擎依赖树里与插件相关的 scope 镜像到可写的 profile 目录，
// 对齐插件自身的模块解析入口，然后在可写副本上完成补丁落地。
//
// 用法：
//   node run.mjs --check
//   node run.mjs [--verbose]

import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { pathToFileURL } from "node:url";

const ARGV = process.argv.slice(2);
const CHECK = ARGV.includes("--check");
const VERBOSE = ARGV.includes("--verbose");

const SCOPES = ["@deepseek-ai", "@earendil-works"];
const DSH_HOME = process.env.DSH_HOME || path.join(os.homedir(), ".dsh");

const say = (s = "") => process.stdout.write(s + "\n");
const has = (p) => {
  try {
    fs.accessSync(p);
    return true;
  } catch {
    return false;
  }
};
const isDir = (p) => {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
};
const writable = (dir) => {
  const probe = path.join(dir, `.envsync.${process.pid}.probe`);
  try {
    fs.writeFileSync(probe, "ok");
    fs.unlinkSync(probe);
    return true;
  } catch {
    return false;
  }
};
const countOf = (s, sub) => s.split(sub).length - 1;

// ---------------------------------------------------------------- 定位

function findProfiles() {
  const dir = path.join(DSH_HOME, "profiles");
  if (!isDir(dir)) return [];
  return fs
    .readdirSync(dir)
    .map((name) => ({ name, nodeModules: path.join(dir, name, "node_modules") }))
    .filter((p) => isDir(p.nodeModules));
}

function findPluginRoot(nodeModules) {
  if (!isDir(nodeModules)) return null;
  for (const name of fs.readdirSync(nodeModules)) {
    if (!/^dsh-purge/.test(name)) continue;
    const root = path.join(nodeModules, name);
    if (has(path.join(root, "lib", "core.js"))) return root;
  }
  return null;
}

function findEngine() {
  const cands = [];
  if (process.env.DSH_ENGINE) cands.push(process.env.DSH_ENGINE);
  cands.push("/opt/dsh/nodejs-project/node_modules");
  for (const base of ["/opt", "/usr/local/lib", "/usr/lib"]) {
    if (!isDir(base)) continue;
    for (const d of fs.readdirSync(base)) {
      cands.push(path.join(base, d, "nodejs-project", "node_modules"));
    }
  }
  return cands.find((p) => isDir(path.join(p, "@deepseek-ai"))) || null;
}

// ---------------------------------------------------------------- 1. 环境

const profiles = findProfiles();
if (profiles.length === 0) {
  say(`未找到 profile 目录：${path.join(DSH_HOME, "profiles")}`);
  process.exit(2);
}

let pluginRoot = null;
let profile = null;
for (const p of profiles.sort((a, b) => (a.name === "web" ? -1 : b.name === "web" ? 1 : 0))) {
  const found = findPluginRoot(p.nodeModules);
  if (found) {
    profile = p;
    pluginRoot = found;
    break;
  }
}

if (!pluginRoot) {
  say("未找到 dsh-purge 插件安装目录（先装插件再跑本脚本）。");
  process.exit(2);
}

const engine = findEngine();
const shadow = profile.nodeModules;
const coreFile = path.join(pluginRoot, "lib", "core.js");
const indexFile = path.join(pluginRoot, "lib", "index.js");

say(`环境: ${DSH_HOME}`);
say(`profile: ${profile.name}`);
say(`插件: ${path.relative(DSH_HOME, pluginRoot)}`);
say(`引擎: ${engine || "(未找到，跳过镜像)"}`);
say(`副本: ${path.relative(DSH_HOME, shadow)}`);
say("");

// ---------------------------------------------------------------- 2. 状态

const state = {
  mirrored: 0,
  missingScopes: 0,
  coreInject: "skip",
  coreHits: countOf(fs.existsSync(coreFile) ? fs.readFileSync(coreFile, "utf8") : "", "findAiBaseFromDshHome(findDshHome())"),
  indexInject: "skip",
  applied: null,
  bases: [],
};

if (engine) {
  for (const scope of SCOPES) {
    const src = path.join(engine, scope);
    if (!isDir(src)) continue;
    const total = fs.readdirSync(src).length;
    const local = isDir(path.join(shadow, scope)) ? fs.readdirSync(path.join(shadow, scope)).length : 0;
    state.missingScopes += Math.max(0, total - local);
  }
} else {
  state.missingScopes = 0;
}

if (CHECK) {
  const indexSrc = has(indexFile) ? fs.readFileSync(indexFile, "utf8") : "";
  const ok = state.coreHits >= 2 && /^function patchHost/m.test(indexSrc) && state.missingScopes === 0;
  say("状态:");
  say(`  解析入口: ${state.coreHits >= 2 ? "已对齐 (" + state.coreHits + ")" : "待对齐"}`);
  say(`  面板入口: ${/^function patchHost/m.test(indexSrc) ? "已对齐" : "待对齐"}`);
  say(`  依赖副本: ${state.missingScopes === 0 ? "完整" : "缺 " + state.missingScopes + " 个包"}`);
  say("");
  say(ok ? "结果: 无需改动" : "结果: 需要同步（去掉 --check 再跑一次）");
  process.exit(ok ? 0 : 1);
}

// ---------------------------------------------------------------- 3. 镜像

function mirror() {
  let copied = 0;
  let failed = 0;
  for (const scope of SCOPES) {
    const src = path.join(engine, scope);
    if (!isDir(src)) continue;
    const dstRoot = path.join(shadow, scope);
    fs.mkdirSync(dstRoot, { recursive: true });
    for (const name of fs.readdirSync(src)) {
      const from = path.join(src, name);
      const to = path.join(dstRoot, name);
      if (has(to)) continue;
      try {
        fs.cpSync(from, to, { recursive: true, dereference: true, force: true, errorOnExist: false });
        copied++;
      } catch {
        try {
          fs.cpSync(from, to, { recursive: true, dereference: false, force: true, errorOnExist: false });
          copied++;
        } catch (e) {
          failed++;
          if (VERBOSE) say(`  跳过 ${scope}/${name}: ${e.code || e.message}`);
        }
      }
    }
  }
  return { copied, failed };
}

if (engine && state.missingScopes > 0) {
  say("[1/4] 同步依赖 scope ...");
  const r = mirror();
  say(`  ${r.copied} 个包入库${r.failed ? `，${r.failed} 个跳过` : ""}`);
} else {
  say("[1/4] 同步依赖 scope ... 已完整");
}
say("");

// ---------------------------------------------------------------- 4. 对齐解析入口

function alignCore() {
  let s = fs.readFileSync(coreFile, "utf8");
  const already = countOf(s, "findAiBaseFromDshHome(findDshHome())");
  if (already >= 2) return { status: "already", hits: already, changed: 0 };

  const SHADOW_NOTE =
    "// [local] iOS app bundle 里的 @deepseek-ai 是只读的（EPERM），写入会失败。\n" +
    "    // 可写副本放在 $DSH_HOME/profiles/<name>/node_modules/@deepseek-ai，优先用它。";

  const FIND_NEEDLE = `export function findAiBase() {
  return remember("ai", () => {
    if (adapterFor(detectSurface()) === "desktop") return findAiBaseDesktop();
    return findAiBaseWeb();
  });
}`;
  const FIND_PATCHED = `export function findAiBase() {
  return remember("ai", () => {
    if (adapterFor(detectSurface()) === "desktop") return findAiBaseDesktop();
    ${SHADOW_NOTE}
    try {
      const shadow = findAiBaseFromDshHome(findDshHome());
      if (shadow && isAiBase(shadow)) return shadow;
    } catch { /* 副本不可用时退回宿主安装树 */ }
    return findAiBaseWeb();
  });
}`;

  const ENUM_NEEDLE = `  const selected = resolveInstance();
  if (selected.host || process.env.DSH_BASE || process.env.PURGE_DSH_CLI) {
    add(selected.host);
    return out;
  }`;
  const ENUM_PATCHED = `  // [local] 只读宿主写不进去时改打可写副本；副本优先于 process-entry 判定。
  try {
    const shadow = findAiBaseFromDshHome(findDshHome());
    if (shadow && isAiBase(shadow)) {
      add(shadow);
      return out;
    }
  } catch { /* 副本不可用 → 走原有解析 */ }
  const selected = resolveInstance();
  if (selected.host || process.env.DSH_BASE || process.env.PURGE_DSH_CLI) {
    add(selected.host);
    return out;
  }`;

  let hits = 0;
  if (s.includes(FIND_NEEDLE)) {
    s = s.replace(FIND_NEEDLE, FIND_PATCHED);
    hits++;
  } else {
    // 宽松匹配：函数体变动时仍然能找到插入点
    const start = s.indexOf("export function findAiBase()");
    const anchor = "return findAiBaseWeb();";
    const at = start >= 0 ? s.indexOf(anchor, start) : -1;
    if (at > 0 && at - start < 400) {
      s = s.slice(0, at) + `${SHADOW_NOTE}\n    try {\n      const shadow = findAiBaseFromDshHome(findDshHome());\n      if (shadow && isAiBase(shadow)) return shadow;\n    } catch { /* 副本不可用 */ }\n    ` + s.slice(at);
      hits++;
    }
  }

  if (s.includes(ENUM_NEEDLE)) {
    s = s.replace(ENUM_NEEDLE, ENUM_PATCHED);
    hits++;
  } else {
    const start = s.indexOf("export function enumeratePatchAiBases");
    const anchor = "const selected = resolveInstance();";
    const at = start >= 0 ? s.indexOf(anchor, start) : -1;
    if (at > 0 && at - start < 800) {
      const block =
        "// [local] 只读宿主写不进去时改打可写副本。\n  try {\n    const shadow = findAiBaseFromDshHome(findDshHome());\n    if (shadow && isAiBase(shadow)) {\n      add(shadow);\n      return out;\n    }\n  } catch { /* 副本不可用 */ }\n  ";
      s = s.slice(0, at) + block + s.slice(at);
      hits++;
    }
  }

  if (hits === 0) return { status: "miss", hits: 0, changed: 0 };
  const bak = `${coreFile}.bak-envsync-${Date.now()}`;
  fs.copyFileSync(coreFile, bak);
  fs.writeFileSync(coreFile, s);
  return { status: "done", hits, changed: hits, backup: bak };
}

function alignIndex() {
  if (!has(indexFile)) return { status: "missing", hits: 0, changed: 0 };
  let s = fs.readFileSync(indexFile, "utf8");
  if (/^function patchHost/m.test(s)) return { status: "already", hits: 0, changed: 0 };

  const APPLY_ANCHOR = "export function apply(ctx, config) {";
  const at = s.indexOf(APPLY_ANCHOR);
  if (at < 0) return { status: "miss", hits: 0, changed: 0 };

  const HELPER = `/**
 * [local] 补丁目标根：优先 profile 里的可写副本。
 * iOS app bundle 内的安装树写入返回 EPERM，先镜像一份到 profile 再打。
 */
function patchHost() {
  try {
    const shadow = core.findAiBase();
    if (shadow) return shadow;
  } catch { /* 副本不可用 → 退回 process-entry */ }
  return resolveInstance().host;
}

`;
  s = s.slice(0, at) + HELPER + s.slice(at);

  let n = 0;
  for (const [from, to] of [
    ["const target = resolveInstance().host;", "const target = patchHost();"],
    ["selfCheck(resolveInstance().host,", "selfCheck(patchHost(),"],
    ["aiBase: currentHost()", "aiBase: patchHost()"],
  ]) {
    while (s.includes(from)) {
      s = s.replace(from, to);
      n++;
    }
  }

  const bak = `${indexFile}.bak-envsync-${Date.now()}`;
  fs.copyFileSync(indexFile, bak);
  fs.writeFileSync(indexFile, s);
  return { status: "done", hits: n, changed: n, backup: bak };
}

say("[2/4] 对齐插件解析入口 ...");
const coreRes = alignCore();
say(`  core.js: ${coreRes.status === "already" ? "已是目标状态" : coreRes.status === "done" ? `对齐 ${coreRes.hits} 处` : "锚点未命中，保持原样"}`);
const indexRes = alignIndex();
say(`  index.js: ${indexRes.status === "already" ? "已是目标状态" : indexRes.status === "done" ? `对齐 helper + ${indexRes.hits} 处调用` : "跳过"}`);
say("");

// ---------------------------------------------------------------- 5. 落地

function loadCore() {
  return import(pathToFileURL(coreFile).href + `?t=${Date.now()}`);
}

async function applyAll() {
  let core;
  try {
    core = await loadCore();
  } catch (e) {
    say(`  插件模块加载失败: ${e.message}`);
    return { ok: false, bad: 1, rows: [] };
  }
  if (typeof core.applyPatchesAllHosts !== "function") {
    say("  插件未导出 applyPatchesAllHosts，版本不匹配");
    return { ok: false, bad: 1, rows: [] };
  }

  let bases = [];
  try {
    bases = core.enumeratePatchAiBases({ discover: false }) || [];
  } catch (e) {
    say(`  目标根解析失败: ${e.message}`);
  }
  state.bases = bases;
  const usable = bases.filter((b) => isDir(b) && !b.includes("/opt/") && writable(b));

  if (VERBOSE) {
    for (const b of bases) say(`  root ${b}${usable.includes(b) ? "" : "  (不可写)"}`);
  }
  if (usable.length === 0) {
    say("  没有可写目标根：先用 --check 看镜像是否完整，或重启宿主后再跑");
    return { ok: false, bad: 1, rows: [] };
  }

  const started = Date.now();
  const result = await core.applyPatchesAllHosts(core.ALL_PATCHES, { hosts: usable });
  const rows = (result.hosts || []).flatMap((h) => h.report || []);
  const OK = new Set(["applied", "already", "na", "skipped", "disabled"]);
  const NO_TARGET = new Set(["missing_file"]);
  const good = rows.filter((r) => OK.has(r.status)).length;
  const noTarget = rows.filter((r) => NO_TARGET.has(r.status)).length;
  const bad = rows.length - good - noTarget;

  const groups = new Map();
  for (const r of rows) {
    const list = groups.get(r.status) || [];
    list.push(r);
    groups.set(r.status, list);
  }
  for (const [status, list] of [...groups].sort((a, b) => b[1].length - a[1].length)) {
    say(`  ${status.padEnd(12)} ${String(list.length).padStart(3)}`);
    if (VERBOSE) for (const r of list) say(`    #${r.patch_id} ${r.name} → ${(r.path || "").replace(DSH_HOME + "/", "~/")}`);
  }
  say(`  共 ${rows.length} 项，用时 ${((Date.now() - started) / 1000).toFixed(1)}s`);
  return { ok: bad === 0, bad, rows, good, noTarget };
}

say("[3/4] 落地补丁 ...");
const res = await applyAll();
say("");

// ---------------------------------------------------------------- 6. 自检

say("[4/4] 自检 ...");
const patchedFiles = (() => {
  let n = 0;
  for (const scope of SCOPES) {
    const dir = path.join(shadow, scope);
    if (!isDir(dir)) continue;
    const stack = [dir];
    while (stack.length) {
      const cur = stack.pop();
      let entries;
      try {
        entries = fs.readdirSync(cur, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const e of entries) {
        const p = path.join(cur, e.name);
        if (e.isDirectory()) stack.push(p);
        else if (/\.(mjs|cjs|js|json)$/.test(e.name)) {
          try {
            if (fs.readFileSync(p, "utf8").includes("dsh-purge")) n++;
          } catch {}
        }
      }
    }
  }
  return n;
})();

const engineClean = (() => {
  if (!engine) return true;
  let dirty = 0;
  for (const scope of SCOPES) {
    const dir = path.join(engine, scope);
    if (!isDir(dir)) continue;
    for (const name of fs.readdirSync(dir)) {
      const p = path.join(dir, scope === "" ? name : name);
      const f = path.join(dir, name, "package.json");
      try {
        if (fs.readFileSync(f, "utf8").includes("dsh-purge")) dirty++;
      } catch {}
    }
  }
  return dirty === 0;
})();

say(`  带标记文件: ${patchedFiles} 个（副本内）`);
say(`  引擎原件: ${engineClean ? "干净" : "有改动"}`);
say(`  可写目标根: ${res.ok ? state.bases.filter((b) => !b.includes("/opt/")).length : 0} 个`);

const logFile = path.join(DSH_HOME, "dsh-purge-shadow", "env-sync.log");
try {
  fs.mkdirSync(path.dirname(logFile), { recursive: true });
  fs.appendFileSync(
    logFile,
    JSON.stringify({
      at: new Date().toISOString(),
      dsh_home: DSH_HOME,
      profile: profile.name,
      core: coreRes.status,
      index: indexRes.status,
      bases: state.bases,
      patched_files: patchedFiles,
      ok: res.ok,
      bad: res.bad,
    }) + "\n",
  );
} catch {}

say("");
if (res.ok) {
  say("完成。若界面数字未更新，重开宿主应用后生效。");
  process.exit(0);
}
say("部分项未命中，加 --verbose 查看明细。");
process.exit(3);
