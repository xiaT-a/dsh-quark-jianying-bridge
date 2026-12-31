# 夸克网盘与剪映配置指南

本插件**不持有夸克登录凭据，也不代登录/代付费**。两个外部服务的账号授权
都在 **Windows 节点本机**完成；Linux 控制器只保存 worker 的 Bearer token 与作业记录。

配置顺序：Windows 节点授权夸克 → Windows 节点启动剪映并准备 MCP → 启动 `qj-worker` →
建立反向隧道 → 在 Linux 控制器配置插件 → 验证。

## 1. 夸克网盘（Windows 节点）

### 1.1 安装官方 Skill

夸克能力来自夸克网盘官方 Skill/CLI（`quarkclouddrive`），默认目录为
`%USERPROFILE%\.dsh\skills\quarkclouddrive`。如果节点上还没有，先安装官方 Skill，
然后用 Git Bash 执行安装脚本：

```powershell
bash "$env:USERPROFILE\.dsh\skills\quarkclouddrive\scripts\install.sh"
```

脚本会检测 Node.js、拉取最新 CLI 并自检；以后升级也用同一条命令。
`qj-worker` 在 `checkInstall: true` 时也会自动执行这个检查（每个新用户输入一次）。

验证 CLI 可用：

```powershell
node "$env:USERPROFILE\.dsh\skills\quarkclouddrive\scripts\quark-drive.cjs" --help
```

### 1.2 浏览器 OAuth 授权

```powershell
node "$env:USERPROFILE\.dsh\skills\quarkclouddrive\scripts\quark-drive.cjs" login
```

命令会启动本地授权服务并自动打开浏览器，在夸克授权页确认即可；命令会阻塞直到授权完成。

如果浏览器没有弹出或授权回调超时，按 CLI 输出的授权链接在浏览器中打开并完成授权，
然后从跳转后的 URL 中复制 `code` 参数的值，再执行：

```powershell
node "$env:USERPROFILE\.dsh\skills\quarkclouddrive\scripts\quark-drive.cjs" login --token <授权码>
```

- 授权状态保存在 `%USERPROFILE%\.dsh\skills\quarkclouddrive\deepseek\config.json`，
  **不要提交、复制或分享该文件**。
- 已有账号仍有效时重复 `login` 会提示已授权（`code: -118`），不会重复登录。
- 需要换账号时先执行官方 `unauthorize`，再重新 `login`。
- 授权范围可在「夸克网盘 App → 我的 → 登录授权管理 → 其他 AI 助手授权」中调整。
- 不要读取或修改 `scripts/quark-drive.cjs`。

### 1.3 让 worker 找到夸克 Skill

`qj-worker` 默认读取 `%USERPROFILE%\.dsh\skills\quarkclouddrive`；如果装在别处，
在启动 worker 前设置 `QJ_QUARK_SKILL_DIR` 指向该目录。worker 会为夸克 CLI 子进程补上
`DSH_HOME`，所以由任务计划启动时也能识别 agent 环境。

验证：在 DSH 对话里调用 `qj_status`（`checkQuark: true`）或 `qj_preflight`，
`quark` 检查项应 `ok: true`。

### 1.4 回传目录

`qj_preflight` 会自动创建（或使用）夸克中的「剪映AI成片」文件夹，并在返回结果中给出
`uploadDir.fid`。之后调用 `qj_publish` 时把它作为 `parentFid` 传入，避免夸克返回
`[upload dir blank]`。也可以在 `qj_preflight` 用 `uploadDirName` 指定其他目录名。

## 2. 剪映专业版与官方 MCP（Windows 节点）

### 2.1 客户端

1. 从官方渠道安装**剪映专业版**（建议 11.9.1 以上）。
2. 打开剪映并**登录账号**（登录方式由剪映客户端提供，本插件不代登录、不代付费）。
3. 使用期间保持剪映运行、节点不要休眠；提交任务、预览和导出都由剪映客户端执行。

### 2.2 官方 MCP 连接器

`qj-worker` 会自行以 stdio 启动剪映官方连接器：

```
cmd.exe /d /c npx -y --registry=https://registry.npmjs.org/ @capcut/jianying-mcp@latest
```

- 需要 Node.js ≥ 18.17 且 `npx` 在 `PATH` 中；首次启动会下载连接器，已缓存则秒起。
- 连接器通过本机 native bridge 与剪映通信；剪映未运行或未登录时，相关检查会失败。
- 如需固定连接器版本或自定义启动方式，可写一个不含参数的启动脚本（例如 `.cmd`，
  内部调用 `npx -y @capcut/jianying-mcp@<版本>`），再把 `QJ_MCP_CMD` 设为该脚本的
  可执行文件路径。注意 `QJ_MCP_CMD` 只接受可执行文件路径，不接受带参数的命令行字符串。

### 2.3 验证

在节点上直接跑只读冒烟脚本（不会修改任何草稿）：

```powershell
cd qj-worker
node scripts/jianying-mcp-smoke.mjs
```

它会依次执行 MCP `initialize`、`tools/list` 与只读的 `list_projects`，输出工具数与结果。

在 DSH 对话里验证：

- `qj_status`：查看 `mcp`、`toolCount` 是否正常。
- `qj_preflight({ "kind": "editor" })`：`jianying` 检查项应 `ok: true`。

若返回 `client_upgrade_required` / `mcp_upgrade_required`，说明剪映客户端与连接器版本
不匹配：升级剪映客户端（需你确认）或按 2.2 固定匹配的 MCP 版本。

## 3. 控制器侧（Linux）

1. 安装插件（见 [deployment.md](deployment.md)）与配套技能 `plugin/SKILL.md`
   （装到 `~/.dsh/skills/quark-jianying-bridge/SKILL.md`）。
2. 配置插件连接参数（推荐在 DSH 设置中打开本插件配置栏填写 `workerUrl`、`workerToken`、
   `jobDir`，保存即生效；也可写入 profile 的 `cordis.patch.yml`）：

   ```yaml
   - id: quark-jianying-bridge
     name: dsh-quark-jianying-bridge
     config:
       workerUrl: http://127.0.0.1:18080
       workerToken: "<与节点 QJ_TOKEN 相同的 token>"
       jobDir: ~/.dsh/quark-jianying/jobs
   ```

   `workerToken` 也可通过环境变量 `QJ_WORKER_TOKEN` 提供；必须与节点的 `QJ_TOKEN`
   或 `worker-token.txt` 一致，否则会返回 HTTP 401 / `worker_auth`。
   优先级：设置面板 > 环境变量 > 内置默认值。
3. 重启 DSH 服务，让插件加载。

## 4. 启动顺序与验收

```text
Windows 节点：夸克 login → 剪映登录并保持运行 → node qj-worker/worker.mjs
              → ssh -N -R 18080:127.0.0.1:18080 <user>@<controller-host>
Linux 控制器：插件配置 workerUrl/workerToken → 重启 DSH
```

验收清单：

- [ ] 节点 `curl http://127.0.0.1:18080/v1/health` 返回 `ok: true`、工具数正常。
- [ ] `qj_status` 能同时看到节点 MCP 状态与夸克绑定账号。
- [ ] `qj_preflight` 的 `worker / disk / quark / jianying / uploadDir` 全部 `ok: true`。
- [ ] 按 [使用说明](usage.md) 跑通一次小文件：选片 → 下载 → 提交剪映 → 导出 → 回传。

更多错误码与处理见 [使用说明](usage.md) 的「常见问题与排障」。
