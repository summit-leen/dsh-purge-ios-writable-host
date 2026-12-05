# dsh-purge 补丁落地（iOS 只读引擎树）

> 实测：DSH `0.2.2-rc.4` · iOS 内嵌引擎 · `dsh-purge-community` 1.7.24 / 1.7.26
> 结果：1.7.24 起步 `5/69 applied, 59 pending`、1.7.26 起步 `7/57 applied, 49 pending` → 全部落地（**`58/58`**、**`57/57`**，pending 0），只读安装树 **零字节改动**
>
> 总结：**不改只读的树，改「谁被读取」；但副本必须整 scope 铺平，否则同一个包会有两份实例。**

---

## 1. 问题：`EPERM`，不是 `EROFS`

DSH 跑在 iOS app 里时，引擎依赖树在 `/opt/dsh/nodejs-project/node_modules`，**只读**：

```bash
$ stat -c '%n %A' /opt/dsh/nodejs-project/node_modules/@deepseek-ai
.../@deepseek-ai drwxr-xr-x        # 40755，看起来可写

$ touch .../@deepseek-ai/.probe
touch: cannot touch '.../.probe': EPERM     # 是 EPERM（策略层），不是 EROFS（挂载）
```

插件落补丁前要在源文件旁写 `<file>.dshpurge.bak`，备份阶段就整体失败：

```
Error: Host backup failed (65 files); patch writes cancelled.
```

所以面板长期停在 `x/y applied, 大量 pending`，点「应用」也没用。

---

## 2. 思路

引擎自带的解析规则：**profile 里的副本会先被找到**（`runtime/module-redirects.mjs` 注释：*A copy the profile installed itself still wins, being found first*）。

于是把 `@deepseek-ai` / `@earendil-works` 整 scope 复制到可写的 `$DSH_HOME/profiles/<name>/node_modules`，补丁打在副本上，引擎读的也是副本。原文零改动，回滚只需删副本。

**关键约束（踩过事故）**：必须**整 scope 铺平**。只铺一部分（比如只铺补丁目标的那 45 个包）会让同一个包在 `/opt` 和 profile 各存在一份模块实例，运行时报：

```
prompt section "deployment:persona-prefix" is already registered
```

原因是 `dsh-persona` 的提示段名全局唯一，两份实例各注册一次。详见 §8。

---

## 3. 30 秒上手

```bash
# 1) 只读检查（断网也能跑，见 §7）
curl -fsSL https://raw.githubusercontent.com/summit-leen/dsh-purge-ios-writable-host/main/envsync.sh -o /tmp/envsync.sh
bash /tmp/envsync.sh --check

# 2) 落地（整 scope 铺平 + 两道闸门 + 打补丁）
bash /tmp/envsync.sh

# 3) 完全退出宿主再重新打开（插件在进程内缓存了目标根）
```

先决条件只有一个：**`dsh-purge` 插件已经装在 profile 里**（`$DSH_HOME/profiles/web/node_modules/dsh-purge-community` 存在）。

---

## 4. 交给智能体执行（整段可复制）

把下面整段发给自己机器的智能体。它包含四步、期望输出和停止条件，不需要你再解释。

```
本机 DSH 跑在 iOS 里，dsh-purge 的补丁一直落不了盘。按下面四步做，不要跳步、不要自己改文件：

【1】只读探查：这台机器有哪些补丁、叫什么、现在什么状态
curl -fsSL https://raw.githubusercontent.com/summit-leen/dsh-purge-ios-writable-host/main/tools/patch-report.mjs -o /tmp/patch-report.mjs
node /tmp/patch-report.mjs
判读：
- 宿主根是 /opt/... → 还没铺，继续第 2 步
- 宿主根是 ~/profiles/... 且 pending 0、drifted 0 → 已经落好，直接做第 4 步
- 宿主根是 ~/profiles/... 但 pending > 0 → 也做第 2 步

【2】落地（整 scope 铺平，中途不要打开对话窗口）
curl -fsSL https://raw.githubusercontent.com/summit-leen/dsh-purge-ios-writable-host/main/envsync.sh -o /tmp/envsync.sh
bash /tmp/envsync.sh --check
bash /tmp/envsync.sh
期望看到：待铺包体 N 个（整 scope）→ [1/5] 新复制包体 N 个 → [2/5] K 条依赖，全部同版 → [3/5] 可加载 N 个 → [5/5] 统计行。
退出码 0 才算完成；4 / 5 / 3 一律停下，不要重试，把原样输出贴回来。

【3】重启宿主
我手动上滑杀掉 app 再打开（你无法重启本 app）。

【4】自检三点，任一不过就停下贴输出
node /tmp/patch-report.mjs      # 期望：宿主根指向 ~/profiles/...，pending 0，drifted 0
bash /tmp/envsync.sh --check    # 期望：包体 N/N，解析入口/面板入口 已对齐，退出码 0
grep -rl 'dsh-purge' /opt/dsh/nodejs-project/node_modules/@deepseek-ai | wc -l   # 期望 0

最后贴回：插件版本 / 宿主根 / [1/5] 新复制包体数 / [3/5] 可加载数 / [5/5] 统计行 / 自检三点结果。
如果点开对话出现 "prompt section ... already registered"，立刻执行 bash /tmp/envsync.sh --rollback，并把报错发我。
```

仓库根目录还有一份 [`AGENTS.md`](./AGENTS.md)，是给智能体看的同款 runbook（含网络异常时的备用取法等细节），可以直接让它读。

---

## 5. 手工执行（人自己敲）

不想让智能体碰，就自己按这四步走。

### 5.1 探查

```bash
curl -fsSL https://raw.githubusercontent.com/summit-leen/dsh-purge-ios-writable-host/main/tools/patch-report.mjs -o /tmp/patch-report.mjs
node /tmp/patch-report.mjs
```

输出长这样（补丁名来自**本机插件**，不是快照，版本不同也不会错位）：

```
插件 dsh-purge-community 1.7.24
宿主根 /home/xxx/.dsh/profiles/web/node_modules/@deepseek-ai  引擎 0.2.2-rc.4
自检 ok  needsApply=false
插件计数 applied 58/58  pending 0  na 12  skipped 1  disabled 2  missing_file 0

[pending] …
[absent] 9
  #28  LIANGSHEN_PHASE1_KEEP_INJECT   Prompt
```

`--json` 给机器读，`--only pending,drifted` 只看没落地的。

### 5.2 落地

```bash
curl -fsSL https://raw.githubusercontent.com/summit-leen/dsh-purge-ios-writable-host/main/envsync.sh -o /tmp/envsync.sh
bash /tmp/envsync.sh --check     # 只读：包体 x/339、两个入口是否对齐
bash /tmp/envsync.sh             # 真正落地
```

期望输出：

```
待铺包体 339 个（整 scope）
[1/5] 新复制包体 339 个，依赖落位 76 个，沿用现有 103 个
[2/5] 247 条依赖，全部同版
[3/5] 可加载 45 个
[4/5] 对齐插件解析入口 ... core.js / index.js
[5/5] 共 74 项，正常 64，无目标 10
完成。若界面数字未更新，重开宿主应用后生效。
```

（`[5/5]` 的项数按插件版本与 surface 不同会变：1.7.24 是 74 项、1.7.26 是 57 项，都是对的。）

### 5.3 重启

上滑杀掉 app 再打开。插件在进程内缓存了目标根，不重启不生效。

### 5.4 自检

```bash
node /tmp/patch-report.mjs       # pending 0、drifted 0、宿主根指向 profile
bash /tmp/envsync.sh --check     # 包体 N/N、两个入口已对齐、退出码 0
grep -rl 'dsh-purge' /opt/dsh/nodejs-project/node_modules/@deepseek-ai | wc -l   # 0
```

### 5.5 行为探针（唯一能证明「运行期真的生效」的一步）

补丁 #22 把单行读取上限从 2e3 抬到 1e4。造一行 6007 字符：

```bash
python3 -c "open('/tmp/probe.txt','w').write('X'*6000+'ENDMARK')"
```

用文件读取工具读它：

- 读到 2000 字符截断、看不到 `ENDMARK` → 引擎还在读 `/opt`
- **整行 6007 字符读完、末尾出现 `ENDMARK`** → 引擎读的是副本，补丁真实生效

重启前后各测一次，两者对照才有意义。

---

## 6. 数字怎么读

| 状态 | 含义 | 算失败吗 |
|---|---|---|
| `applied` | 已落地 | — |
| `pending` | 有目标可写但还没打上 | **算** |
| `drifted` | 目标文件变了，锚点对不上（等插件更新） | **算** |
| `absent` / `missing_file` | 本机没有那个目标文件（hooks 系列、desktop 系列、liangshen 预设等） | 不算 |
| `unlisted` | 不落在任何自检层里（该版本/surface 不适用） | 不算 |
| `na` | 平台不适用 | 不算 |
| `skipped` | 条件不满足，插件主动跳过 | 不算 |
| `disabled` | 作者主动关闭 | 不算 |

两套计数口径会不一样，别当成矛盾：

- **插件自检** `applied/total`（例：`58/58`、`57/57`、`pending 0`）
- **面板/接口**按 surface 统计（例：`71/76`）

只要两边 `pending` 都是 0 就是对的。

---

## 7. 出问题怎么办

### 退出码

| 码 | 出现阶段 | 含义 | 处理 |
|---|---|---|---|
| 0 | 全部 | 完成 | — |
| 1 | `--check` | 待同步 / 宿主根未解析（还没铺） | 去掉 `--check` 再跑 |
| 2 | 运行期 | 找不到 `$DSH_HOME` 或插件目录 | 确认插件已装 |
| 3 | 落地 | 落地阶段异常 | 停，贴输出 |
| 4 | 闸门一 | 依赖版本与引擎不一致，**一个补丁都没写** | 停，贴输出 |
| 5 | 闸门二 | 副本全部加载不了，**已中止** | 停，贴输出 |

4 / 5 是**主动拒绝**，不是失败：脚本宁可不动，也不把宿主写到起不来。

### 断网

`envsync.sh` 落地成功后会把**已校验**的包缓存在 `$DSH_HOME/dsh-purge-shadow/envsync-payload.cache`；之后取不到远端会自动改用缓存，仍然按 `EXPECTED_SHA256` 校验：

```
网络不可用，改用本地缓存: ~/.dsh/dsh-purge-shadow/envsync-payload.cache
校验: ok
```

`raw.githubusercontent.com` 抖动时也可以直接用 GitHub API 取：

```bash
curl -fsSL -H "Accept: application/vnd.github.raw" \
  "https://api.github.com/repos/summit-leen/dsh-purge-ios-writable-host/contents/envsync.sh?ref=main" \
  -o /tmp/envsync.sh
```

### 点开对话报 `prompt section ... already registered`

说明出现了「同一个包两份实例」（混根）。一条命令回到安全态：

```bash
bash /tmp/envsync.sh --rollback
```

回滚后引擎回读 `/opt`，app 必定能启动，补丁回到 pending。然后：

```bash
ls ~/.dsh/profiles/web/node_modules/@deepseek-ai | wc -l      # 铺了没
ls /opt/dsh/nodejs-project/node_modules/@deepseek-ai | wc -l  # 引擎侧包数
```

两个数差得多就是没铺满，重跑 `envsync.sh` 补齐（别手工删单个包）。

### 宿主已经起不来

看 [`docs/rescue.md`](./docs/rescue.md)：不需要宿主本身就能恢复（删两个目录 / 文件管理器 / 重装）。

---

## 8. 为什么必须整 scope 铺平

模块解析是**就近**的，不是全局重定向。`module-redirects.mjs` 的 hook 只在「找不到」时回退到引擎：

```js
try { return nextResolve(specifier, context); }
catch (error) {
  if (error?.code !== 'ERR_MODULE_NOT_FOUND' || !fromEngine(packageOf(specifier))) throw error;
  return nextResolve(specifier, { ...context, parentURL: ENGINE_PARENT });   // 找不到才回退
}
```

于是：

| 铺法 | 每个包的实例数 | 结果 |
|---|---|---|
| 不铺 | 1（都在 `/opt`） | 能启动，补丁全 pending |
| **只铺一部分** | **部分包 2 份** | **`persona` 之类全局唯一注册的包撞名，会话起不来** |
| 整 scope 全铺 | 1（都在 profile） | 能启动，补丁全绿 |

`dsh-persona` 的源码注释写得很清楚：

> `dsh-system-prompt` owns the global persona as its own config, and registers that section unconditionally — so this row is **scope-only**. … mounted globally it collides with the registry's own registration and fails loud.

所以脚本默认整 scope 铺平；`--only-targets` 虽然还在，但**不要用**。

---

## 9. 维护

| 触发 | 做什么 |
|---|---|
| 插件升级 | 重跑 `bash /tmp/envsync.sh`，重启 |
| App / 引擎升级 | 先 `--rollback`，再重跑（否则引擎会读旧副本） |
| `pnpm install` / 清过 node_modules | 重跑一次 |
| 面板突然大量 pending | 先 `--check` 定位：入口丢了还是副本缺了 |
| 想改运行时 | 见 §10 的 `unpack-payload` / `build-payload` |

---

## 10. 目录

| 文件 | 作用 |
|---|---|
| `envsync.sh` | 入口：取分片 → 拼接 → sha256 校验 → 解码 → 执行（断网用缓存） |
| `dist/envsync.b64.part1` `.part2` | 打包好的运行时（gzip + base64，分两片便于传输与校验） |
| `tools/patch-report.mjs` | 只读：列本机补丁名称/状态/宿主根，支持 `--json` |
| `tools/unpack-payload.mjs` | 从分片还原出 `src/run.mjs` |
| `tools/build-payload.mjs` | 从 `src/run.mjs` 重新打包并回写 `EXPECTED_SHA256` |
| `AGENTS.md` | 给智能体照做的 runbook |
| `docs/rescue.md` | 宿主起不来时的救援 |
| `docs/methodology.md` | 逐层排查长文（EPERM 定位等） |
| `apply.mjs` / `rebuild.sh` / `install.sh` | 早期手工流程，已被 `envsync.sh` 取代 |

改运行时：

```bash
node tools/unpack-payload.mjs    # 还原 src/run.mjs
$EDITOR src/run.mjs
bash tools/build-payload.sh      # 重新打包 + 回写 sha256
```

---

## 11. 实测数据（rc.4）

| 项 | 值 |
|---|---|
| 副本 | 339 个包（`@deepseek-ai` 336 + `@earendil-works` 3），~116M + 依赖闭包 ~12–18M |
| 依赖 | 247 条全部与引擎同版 |
| 补丁 | 1.7.24：`58/58`，1.7.26：`57/57`，pending 全为 0 |
| 引擎原件污染 | 0 |
| 行为探针 | 6007 字符单行完整读出，结尾 `ENDMARK` 可见 |

---

## 12. 许可

仅用于你**自己拥有并获授权**的本机环境。脚本按 MIT 发布，不附带任何担保。

Licensed under the [MIT License](./LICENSE).
