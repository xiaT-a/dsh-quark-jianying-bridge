# qj-worker

把剪映官方 MCP（`@capcut/jianying-mcp`，stdio）封装成一个带 Bearer 鉴权的小型 HTTP API，
并代理夸克官方 Skill/CLI，供远程控制器调用。只在装有剪映专业版的 Windows 上运行
（剪映官方 MCP 也支持 macOS，但本 worker 的默认启动命令与路径面向 Windows，
在 macOS 上需自行适配）。

## 启动

```powershell
cd qj-worker
$env:QJ_TOKEN = "<至少 32 字节的随机字符串>"
node worker.mjs
```

默认监听 `127.0.0.1:18080`。首次启动由 npx 拉取官方连接器（已缓存则秒起）。

## 接口

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/v1/health` | 连接器状态、版本、工具数、磁盘余量（无需鉴权） |
| GET | `/v1/tools` | 剪映工具清单（需鉴权） |
| POST | `/v1/call` | `{ "tool": "list_projects", "arguments": {} }`（需鉴权） |
| POST | `/v1/quark` | `{ "command": "search", "args": ["--keyword","视频"], "sessionInput": "...", "sessionId": "...", "checkInstall": true }`（需鉴权） |
| POST | `/v1/quark/downloads` | 启动后台下载批次（需鉴权） |
| GET | `/v1/quark/downloads/{batchId}` | 查询批次进度（需鉴权） |
| POST | `/v1/quark/downloads/{batchId}/cancel` | 取消批次（需鉴权） |

`/v1/quark` 代理本机已安装并授权的夸克官方 Skill/CLI（默认 `~/.dsh/skills/quarkclouddrive`）。
允许的命令：`search`、`browse`、`download`、`upload`、`create-folder`、`share`、`get-user-info`。
返回最后一次 `result` 行、artifact 路径与解析后的条目。`checkInstall` 为 true 时先执行官方
`scripts/install.sh` 检查（每个新用户输入一次即可）。

Worker 会给子进程补上 `DSH_HOME`，因此即使由任务计划启动、没有 DSH 环境变量，
夸克 CLI 也能识别 agent 环境。

## 跨机接入（节点无法被直连时）

在节点主动建立反向隧道：

```bash
ssh -N -o BatchMode=yes -o ExitOnForwardFailure=yes -o ServerAliveInterval=15 \
  -R 18080:127.0.0.1:18080 <user>@<controller-host>
```

控制器上访问 `http://127.0.0.1:18080`，不要暴露公网端口。

## 开机自启（Windows）

`deploy/` 下提供两个模板：

- `deploy/qj-worker-service.cmd.example`：循环启动 `worker.mjs` 并写 `worker.log`。
- `deploy/qj-tunnel-service.cmd.example`：循环建立反向隧道，主机地址用
  `QJ_CONTROLLER_HOST` 环境变量提供。

复制为不带 `.example` 的脚本、按需修改后放入任务计划或 Startup 目录。
仓库已忽略 `qj-worker/*.cmd` 与 `worker-token.txt`，本地脚本和密钥不会入库。

## 环境变量

- `QJ_PORT` / `QJ_HOST`：监听地址，默认 `127.0.0.1:18080`
- `QJ_TOKEN`：鉴权 token；未设置时生成到 `worker-token.txt`
- `QJ_TOOL_TIMEOUT`：单次工具调用超时，默认 180000 ms
- `QJ_ALLOW_TOOLS`：逗号分隔的剪映工具白名单
- `QJ_QUARK_SKILL_DIR`：夸克官方 Skill 目录
- `QJ_GIT_BASH`：执行官方 `install.sh` 检查用的 Git Bash 路径
- `QJ_MCP_CMD`：自定义剪映 MCP 启动命令

## 冒烟测试

`scripts/jianying-mcp-smoke.mjs` 直接以 stdio 启动官方连接器，执行 `initialize`、
`tools/list` 与只读的 `list_projects`，用于独立验证官方 MCP 是否可用：

```powershell
node scripts/jianying-mcp-smoke.mjs
```
