# 宿主打不开时的恢复

症状：跑完一次同步后，DSH app 启动即退 / 白屏 / 一直转圈。日志里通常是：

```
Package: @deepseek-ai/dsh-agent
failed to import: TypeError: z.string(...).min(...).transform(...).exactOptional is not a function
```

这是 profile 里的副本加载到了错版本的依赖（详见 README §3）。**原安装树完好，删掉副本即可回到原状。**

麻烦之处在于：宿主本身起不来，`envsync.sh` 也跑不了。所以要用宿主之外的手段动文件。

---

## 一、要删的东西

```
<DSH_HOME>/profiles/web/node_modules/@deepseek-ai
<DSH_HOME>/profiles/web/node_modules/@earendil-works
```

`<DSH_HOME>` 一般是 app 沙盒里的 `~/.dsh`（日志路径里能直接看到，例如 `/home/dsh/.dsh`）。
删掉这两个目录后，引擎立刻回去读只读的 `/opt` 安装树，宿主就能启动——补丁回到 pending，但 app 可用。

可选，更干净：

```
<DSH_HOME>/profiles/web/node_modules/@deepseek-ai/node_modules     # 依赖落位目录
<DSH_HOME>/dsh-purge-shadow/env-sync-manifest.json
```

插件那两个文件的改动不影响启动，想一并还原就找同目录下最新的备份：

```
<插件目录>/lib/core.js.bak-envsync-*
<插件目录>/lib/index.js.bak-envsync-*
```

---

## 二、三条路，按可行性排

### 1. 文件管理器（最快）

已装 Fish Pocket / Filza / 系统「文件」App 时：

1. 进入 app 沙盒目录，定位到 `profiles/web/node_modules/`
2. 选中 `@deepseek-ai` 与 `@earendil-works`，删除
3. 完全退出 DSH（上滑杀掉），重新打开

前提是 DSH 的 Documents 目录对外可见（`UIFileSharingEnabled`）。看不到沙盒时走第 2 条。

### 2. 别的终端 / SSH

有任何能执行命令的通道（a-Shell、SSH、越狱终端），一行即可：

```sh
rm -rf "$HOME/.dsh/profiles/web/node_modules/@deepseek-ai" \
       "$HOME/.dsh/profiles/web/node_modules/@earendil-works"
```

路径按日志里的实际 `DSH_HOME` 改。

### 3. 重装 app

前两条都不通时：删掉 app 重装（iOS 通常保留容器数据）。装好后**先别启动**，
用文件管理器按第 1 条删掉那两个目录，再启动。

如果重装后数据被清空，等于全新环境：先装 `dsh-purge` 插件，再跑 `envsync.sh --check`。

---

## 三、恢复之后

1. 先确认宿主能起来，面板补丁数回到「x/y applied, 大量 pending」——这说明引擎回到读只读树。
2. 用新版 `envsync.sh`（带两道闸门）再同步：

   ```sh
   curl -fsSL https://raw.githubusercontent.com/summit-leen/dsh-purge-ios-writable-host/main/envsync.sh -o /tmp/envsync.sh
   bash /tmp/envsync.sh --check
   bash /tmp/envsync.sh
   ```

3. 如果卡在闸门（退出码 4 / 5），把输出贴回来：那是脚本在**主动拒绕**写坏你的环境，
   不是失败。此时 app 仍可正常启动。

---

## 四、为什么新版不会再这样

| 闸门 | 拦截的失败 |
|---|---|
| 版本一致性（退出码 4） | 副本会解析到与引擎不同版本的依赖 → 一个补丁都不写 |
| 加载冒烟（退出码 5） | 副本 `import` 就抛错 → 撤掉该副本 / 全失败则终止 |
| 清单 + `--rollback` | 任何时刻可精确回退到同步前 |
