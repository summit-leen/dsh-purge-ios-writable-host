# dsh-purge 补丁落地 Runbook（给智能体照着做）

本文件是给「在本机执行」的智能体看的操作手册：先查清自己这台有哪些补丁、叫什么名字、现在什么状态；再落地；最后自检。

## 0. 背景与硬约束

- DSH 跑在 iOS app 里时，引擎依赖树 `/opt/dsh/nodejs-project/node_modules` 是**只读**的（写入返回 `EPERM`）。插件的「应用」按钮会在备份阶段就失败，**不要点**。
- 所以补丁必须打在 **profile 里的可写副本** 上：`$DSH_HOME/profiles/<name>/node_modules`。
- 落地脚本必须**整 scope 铺平**（`@deepseek-ai` 全量）。只铺一部分会造成同一个包在 `/opt` 与 profile 各一份实例，运行时会撞「prompt section ... is already registered」。
- 全程不写 `/opt`；回滚只需 `--rollback`。

## 1. 只读探查：这台机器有哪些补丁、叫什么、什么状态

```sh
curl -fsSL https://raw.githubusercontent.com/summit-leen/dsh-purge-ios-writable-host/main/tools/patch-report.mjs -o /tmp/patch-report.mjs
node /tmp/patch-report.mjs
```

输出包含：插件版本、宿主根（`/opt/...` = 还没铺；`~/profiles/...` = 已铺）、自检状态、计数，以及按状态分组的 `#编号 补丁名 层级` 清单。

- 需要机器可读：`node /tmp/patch-report.mjs --json`
- 只看没落地的：`node /tmp/patch-report.mjs --only pending,drifted`

退出码：`0` 没有 pending/drifted；`1` 仍未落地（包括「profile 里还没有副本、宿主根未解析」这种情况）；`2` 没找到插件；`3` 插件依赖不全。

> 注意：铺之前宿主根是 `/opt/...`，脚本会直接报「宿主根未解析」并退出 1 —— 那不是「全部落地」，是「还没铺」。

**网络取不到 raw 时**（`curl: (1) Network error ...`）改用 GitHub API，等价：

```sh
curl -fsSL -H "Accept: application/vnd.github.raw" \
  "https://api.github.com/repos/summit-leen/dsh-purge-ios-writable-host/contents/tools/patch-report.mjs?ref=main" \
  -o /tmp/patch-report.mjs
```

`envsync.sh` 同理把 `contents/tools/patch-report.mjs` 换成 `contents/envsync.sh`。

## 2. 判定：要不要落地

| report 输出 | 含义 | 下一步 |
|---|---|---|
| 宿主根是 `/opt/...`，pending 一堆 | 还没建可写副本，补丁全被只读挡住 | 走第 3 步 |
| 宿主根是 `~/profiles/...`，pending 0 | 已经落好 | 走第 4 步自检即可 |
| 宿主根是 `~/profiles/...`，pending > 0 | 副本在，但有补丁没打上 | 先跑第 3 步，再看 drifted 名单 |

## 3. 落地

```sh
curl -fsSL https://raw.githubusercontent.com/summit-leen/dsh-purge-ios-writable-host/main/envsync.sh -o /tmp/envsync.sh
bash /tmp/envsync.sh --check     # 只读：包体 x/339、两个入口是否对齐
bash /tmp/envsync.sh             # 整 scope 铺平 + 依赖闭包 + 两道闸门 + 落地
```

期望输出（数字按本机实际）：

```
待铺包体 339 个（整 scope）
[1/5] 新复制包体 N 个，依赖落位 M 个
[2/5] K 条依赖，全部同版
[3/5] 可加载 45 个
[4/5] 对齐插件解析入口 ... core.js / index.js
[5/5] 共 74 项，正常 64，无目标 10
完成。若界面数字未更新，重开宿主应用后生效。
```

**闸门不通过会主动中止，这是设计，不是失败**：

| 退出码 | 含义 | 处理 |
|---|---|---|
| 0 | 完成 | 走第 4 步 |
| 4 | 依赖版本与引擎不一致，一个补丁都没写 | 停，贴输出给人 |
| 5 | 副本全部加载不了，已中止 | 停，贴输出给人 |
| 3 | 落地阶段异常 | 停，贴输出给人 |

## 4. 自检

```sh
node /tmp/patch-report.mjs        # 期望：pending 0、drifted 0；宿主根指向 ~/profiles/...
bash /tmp/envsync.sh --check      # 期望：包体 N/N、解析入口/面板入口 已对齐、退出码 0
```

三项都过才算完成：

1. `patch-report` 的 `pending` 与 `drifted` 都是 0（`missing_file` / `na` / `skipped` / `disabled` / `unlisted` 不是失败，是「本机没有那个文件 / 平台不适用 / 插件自己关掉的 / 不在任何层」）；
2. `envsync.sh --check` 退出码 0；
3. 宿主重启后进对话正常（不再出现 `prompt section ... already registered`）。

## 4.1 如果 envsync.sh 取包失败（网络）

分片可以手工取，取完必须校验拼接后的 sha256，再解包执行（与 `envsync.sh` 第 2–3 步等价）：

```sh
BASE=https://raw.githubusercontent.com/summit-leen/dsh-purge-ios-writable-host/main
curl -fsSL -o /tmp/p1 "$BASE/dist/envsync.b64.part1"
curl -fsSL -o /tmp/p2 "$BASE/dist/envsync.b64.part2"
cat /tmp/p1 /tmp/p2 > /tmp/envsync.b64
sha256sum /tmp/envsync.b64     # 必须等于 envsync.sh 里写死的 EXPECTED_SHA256
```

再解包执行（与 `envsync.sh` 内部完全一致）：

```sh
node -e 'const fs=require("fs"),z=require("zlib");const b=fs.readFileSync("/tmp/envsync.b64","utf8").replace(/\s+/g,"");fs.writeFileSync("/tmp/envsync-run.mjs",z.gunzipSync(Buffer.from(b,"base64")))'
node /tmp/envsync-run.mjs --check
node /tmp/envsync-run.mjs
```

sha 对不上就停 —— 说明包在传输中被改过或取错了分支，不要执行。

## 5. 出问题时

```sh
bash /tmp/envsync.sh --rollback   # 删掉本次铺的副本 + 还原插件两个文件
```

回滚后引擎回读 `/opt`，宿主一定能启动，补丁回到 pending —— 这是安全态，不是退步。

## 6. 禁止事项

- 不要点面板的「应用 / purge_apply」：目标在只读树，必然在备份阶段失败。
- 不要用 `--only-targets`：会产生双实例，运行时报 prompt section 重复注册。
- 不要手工删 `~/profiles/.../@deepseek-ai` 下的单个包：会破坏单根不变式。要删就整体 `--rollback`。
- 不要写 `/opt`。

## 7. 贴回给请求者的内容

```
插件 dsh-purge <版本>
宿主根 <report 里的路径>
[1/5] 新复制包体 N 个
[3/5] 可加载 N 个
[5/5] 统计行
自检：pending X, drifted Y, applied Z/Z
envsync --check 退出码 N
```
