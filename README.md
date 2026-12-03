# env-sync：iOS 只读引擎树上的补丁落地

> 实测：DSH `0.2.2-rc.4` · iOS 内嵌引擎 · `dsh-purge-community` 1.7.24
> 结果：`5/69 applied, 59 pending` → **`64/69 applied, 0 pending`**，只读安装树 **零字节改动**
>
> 一句话：**不改只读的树，改「谁被读取」——但副本必须拿得到和引擎完全同版的依赖。**

---

## 0. 快速开始

```bash
bash envsync.sh --check     # 只读检查，0 = 已就绪，1 = 待同步
bash envsync.sh             # 同步 + 落地
bash envsync.sh --rollback  # 撤掉本次同步（回到同步前）
```

没 clone：

```bash
curl -fsSL https://raw.githubusercontent.com/summit-leen/dsh-purge-ios-writable-host/main/envsync.sh -o /tmp/envsync.sh
bash /tmp/envsync.sh --check
```

交给助手执行时，把这段原样发过去：

```
本机 DSH 里插件一直报补丁落地失败，先跑一下仓库里的环境同步脚本看看状态：
curl -fsSL https://raw.githubusercontent.com/summit-leen/dsh-purge-ios-writable-host/main/envsync.sh -o /tmp/envsync.sh && bash /tmp/envsync.sh --check
```

`--check` 只读；要落地就去掉 `--check`。**落地前会先跑两道闸门，闸门不过就中止，不会留下起不来的状态。**

跑完重开宿主应用。面板插件根应指向 `$DSH_HOME/profiles/<name>/node_modules`，pending 归零。

---

## 1. 问题：`EPERM`，不是 `EROFS`

DSH 跑在 iOS app 里时，引擎依赖树在 `/opt/dsh/nodejs-project/node_modules`，**只读**，但不是挂载只读：

```bash
$ stat -c '%n %A %U:%G' /opt/dsh/nodejs-project/node_modules/@deepseek-ai
.../@deepseek-ai drwxr-xr-x user group      # 40755，看起来可写

$ touch .../@deepseek-ai/.probe
touch: cannot touch '.../.probe': EPERM     # 是 EPERM
```

| errno | 含义 | 能否绕过 |
|---|---|---|
| `EROFS` | 挂载只读 | 需要 remount |
| `EPERM` | 策略层拒绝 | 改不了这棵树，**只能换目标** |

插件落补丁前要在源文件旁边写 `.dshpurge.bak`，备份阶段就整体失败：

```
Error: Host backup failed (65 files); patch writes cancelled.
```

---

## 2. 思路：profile 里放副本，引擎读副本

引擎自带的解析规则（`runtime/module-redirects.mjs` 注释）：

> **A copy the profile installed itself still wins, being found first.**

三个条件同时满足才成立：引擎解析 profile 优先（自带行为）、profile 可写（`$DSH_HOME` 一向可写）、插件装在 profile 里（所以插件代码可改）。

---

## 3. 但这套做法有一个坑（v1 踩过）

把 `@deepseek-ai` 下 300+ 个包整棵拷到 profile，副本里的 `import "zod"` 会从 **profile 根目录** 解析，
而不是引擎里的那份。两处 zod 版本不同，宿主启动时直接炸：

```
Package: @deepseek-ai/dsh-agent
failed to import: TypeError: z.string(...).min(...).transform(...).exactOptional is not a function
```

同类：`z.json is not a function`、`z$1.looseObject is not a function`、`z.url is not a function` —— 全是同一个病：
**副本拿到了错版本的依赖**。整棵拷过去 = 把引擎的包塞进一个依赖版本不同的目录里。

v3 改成：**只拷补丁真正会写到的包，并把这些包的依赖按引擎侧解析结果原样复制一份到同一层**，
让副本里的每一次 import 都命中与引擎完全同版的实例。

---

## 4. envsync 的五步

全部发生在 `$DSH_HOME` 内，只读树零改动。

| 步骤 | 做什么 |
|---|---|
| 1 | 定位 `$DSH_HOME`、`profiles/*`、插件目录、引擎树 |
| 2 | 从插件自己的 `targetFiles()` 反推「补丁会写到的包」，只复制这些（本机 45 个），再把它们的 import 闭包按引擎解析结果落到 `@deepseek-ai/node_modules/`（本机 134 个 / 18M） |
| 3 | **闸门一 · 版本一致性**：逐条比对副本与引擎侧解析到的依赖版本，不一致即中止（退出码 4），一个字节的补丁都不写 |
| 4 | **闸门二 · 加载冒烟**：把每个副本真 `import` 一遍，加载失败的副本就地撤掉；全部失败则终止（退出码 5） |
| 5 | 对齐 `lib/core.js` 两处目标根、`lib/index.js` 的 `patchHost()`（改前留 `.bak-envsync-*`），然后在可写副本上跑 `applyPatchesAllHosts` |

退出码：`0` 完成 / `1` 待同步 / `2` 环境未找到 / `3` 落地异常 / `4` 依赖版本不一致（已中止）/ `5` 副本全部加载不了（已中止）。

清单写在 `$DSH_HOME/dsh-purge-shadow/env-sync-manifest.json`，`--rollback` 按它精确回退（不会误删 profile 里本来就有的包）。

---

## 5. 验证

| # | 检查 | 期望 |
|---|---|---|
| 1 | `bash envsync.sh --check` | 0 |
| 2 | `ls $D/@deepseek-ai \| wc -l` | 目标包数（本机 45） |
| 3 | `grep -rl 'dsh-purge' /opt/dsh/nodejs-project/node_modules/@deepseek-ai \| wc -l` | **0**（原件没被碰） |
| 4 | `curl -s http://127.0.0.1:3080/dsh-purge/status` | `ai_base` 指向 profile，`patches_pending: 0` |
| 5 | 行为探针：#22 把单行读上限抬到 1e4，读一行 6007 字符，末尾 `ENDMARK` 可见 | 说明引擎真的在读副本 |

第 5 条同时证明两件事：补丁在运行时生效，且引擎读的是副本。**重启前后各测一次**才有对照意义。

数字有两套口径，别混：工具 `purge_status` 只统计可写子集（`64/69`），面板按 surface 统计（`71/76`）。都是 0 pending 就对。

---

## 6. 维护

| 触发 | 做什么 |
|---|---|
| 插件升级（注入被覆盖） | `bash envsync.sh`，重启 |
| App / 引擎升级 | 先 `--rollback` 再同步，否则引擎会读旧副本 |
| `pnpm install` / 清过 node_modules | 重跑一次 |
| 面板突然大量 pending | `--check` 定位是入口丢了还是副本缺了 |

---

## 7. 回滚

```bash
bash envsync.sh --rollback      # 删本次同步的包 + 还原插件两个文件
```

副本是纯拷贝，原安装树一个字节没动过；最坏回到「补丁全 pending」的起点。

**宿主已经起不来时**看 [docs/rescue.md](./docs/rescue.md)：不需要宿主本身就能恢复。

---

## 8. 目录

| 文件 | 作用 |
|---|---|
| `envsync.sh` | 入口：取包 → sha256 校验 → 解码 → 执行 |
| `dist/envsync.b64` | 运行时包（gzip + base64） |
| `tools/unpack-payload.mjs` | 从包里还原 `src/run.mjs` |
| `tools/build-payload.mjs` | 改完源码重新打包并回写校验值 |
| `apply.mjs` | 只跑补丁应用，不碰副本 |
| `rebuild.sh` / `install.sh` | 旧版手工流程（heredoc 注入，本环境不可靠） |
| `docs/methodology.md` | 逐层排查长文 |

改运行时：

```bash
node tools/unpack-payload.mjs    # 还原 src/run.mjs
$EDITOR src/run.mjs
bash tools/build-payload.sh      # 重打包 + 回写 sha256
```

---

## 9. 相近方案

| 路线 | 代表 | 适用 |
|---|---|---|
| **改解析（本项目）** | 本仓库；[ASAR 明文目录优先](https://www.electronjs.org/docs/latest/tutorial/asar-archives)、[Node loader hooks](https://nodejs.org/api/module.html) | 宿主只读、不可重签，但引擎留了「用户层优先」通道 |
| 改文件 | [pnpm patch](https://pnpm.io/cli/patch)、[patch-package](https://github.com/ds300/patch-package) | 目标 node_modules 可写 |
| 改安装包 | [TrollStore](https://github.com/opa334/TrollStore)、自签 IPA | 能自行签名 |
| 改运行时 | [Frida](https://github.com/frida/frida)、[fishhook](https://github.com/facebook/fishhook) | 有注入能力 |

---

## 10. 许可

仅用于你**自己拥有并获授权**的本机环境。脚本按 MIT 发布，不附带任何担保。

Licensed under the [MIT License](./LICENSE).
