# dsh-quark-jianying-bridge

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)

用 [DeepSeek Harness (DSH)](https://github.com/deepseek-ai) 把「夸克网盘选片 →
剪映 AI 剪辑/创作 → 成片回传夸克」串成一条可编排的远程流水线。

Linux 控制器只负责编排与作业记录；夸克官方 CLI 与剪映官方 MCP
（`@capcut/jianying-mcp`）始终运行在装有剪映专业版的 Windows 节点上，
素材不跨机传输，成片直接回传夸克网盘。

> 已经部署好了？直接看 **[使用说明](docs/usage.md)**：对话示例、13 个工具的参数、
> 作业状态、排障表都在里面。
> 想先摸清能力边界，看 **[13 类复杂用法示例](docs/examples.md)**。

## 特性

- **远程执行**：控制器通过反向 SSH 隧道调用 `qj-worker` 的 HTTP API，节点无需公网 IP。
- **官方通道**：只代理夸克官方 Skill/CLI 与剪映官方 MCP，不直接读写剪映草稿。
- **13 个 `qj_*` 工具**：状态、预检、夸克/剪映调用、后台下载批次、发布与续传、任务轮询、作业记录。
- **大文件友好**：后台串行下载（进度/速度/ETA、逐文件重试）、上传断点续传、任务 heartbeat 轮询。
- **多轮续聊**：同一绑定工程可在对话中连续提修改要求（`get_agent_sessions` 恢复上下文 + `submit_task` 续聊），特效与包装通过自然语言交剪映 Agent 执行。
- **设置面板可配**：`workerUrl`、`workerToken`（脱敏显示）、`jobDir` 在 DSH 设置中集中修改，即改即生效，无需重启。
- **人机协同**：选片、创作简报、导出与回传目录需用户确认；登录、付费、权益确认永不代操作。
- **安全默认**：worker 只监听回环、Bearer token 鉴权、工具与命令白名单、作业 JSON 原子写入。
- **技能内置**：`SKILL.md` 定义完整工作流、交互契约与异常话术。

## 架构

```mermaid
flowchart LR
    subgraph C["Linux 控制器"]
        A["DSH (profile web)"] --> P["dsh-quark-jianying-bridge<br/>13 × qj_* 工具 + job store"]
    end
    subgraph W["Windows 节点"]
        K["qj-worker<br/>127.0.0.1:18080"] --> Q["夸克官方 CLI"]
        K --> J["剪映官方 MCP<br/>(stdio)"]
        J --> JY["剪映专业版"]
    end
    P -- "反向 SSH 隧道 + Bearer token" --> K
```

## 仓库结构

```text
.
├── plugin/                          # DSH 控制器插件 dsh-quark-jianying-bridge
│   ├── index.js                     # 13 个 qj_* 工具实现
│   ├── SKILL.md                     # Agent 工作流与交互契约
│   ├── package.json                 # DSH bundle 清单
│   └── cordis.patch.yml             # bundle patch
├── qj-worker/                       # 节点 worker（Windows）
│   ├── worker.mjs                   # HTTP API + MCP stdio 客户端
│   ├── deploy/                      # 脱敏后的服务脚本模板
│   └── scripts/jianying-mcp-smoke.mjs  # 剪映 MCP 冒烟脚本
├── docs/
│   ├── architecture.md              # 可行性、官方约束与设计
│   ├── deployment.md                # 部署手册
│   ├── setup-accounts.md            # 夸克网盘与剪映的授权配置
│   ├── examples.md                  # 13 类复杂用法示例与能力边界
│   └── usage.md                     # 使用说明（对话流程、工具、排障）
├── package.json                     # 仓库根 DSH bundle 清单（支持 dsh plugin add 直装）
├── .github/workflows/ci.yml         # 语法检查与清单校验
├── SECURITY.md
├── CHANGELOG.md
└── LICENSE                          # MIT
```

## 前置条件

- **控制器**：Linux（也支持 macOS），Node.js ≥ 20，已安装并运行 DSH。
- **节点**：Windows，已安装剪映专业版并登录；Node.js ≥ 20；
  夸克网盘官方 Skill/CLI（默认位于 `~/.dsh/skills/quarkclouddrive`）。
- 控制器到节点无需入站端口：由节点主动建立 SSH 反向隧道。

## 快速开始

一键从 GitHub 安装到 DSH profile：

```bash
dsh plugin --profile web add github:xiaT-a/dsh-quark-jianying-bridge
```

安装后仍需部署下面的节点 worker 与反向隧道，并在 profile `cordis.patch.yml` 中配置
`workerUrl` / `workerToken`，或在 DSH 设置中打开本插件的配置栏填写（[部署手册](docs/deployment.md)）。

### 1. 启动 Windows 节点 worker

```powershell
cd qj-worker
$env:QJ_TOKEN = "<至少 32 字节的随机字符串>"   # 不设置时会自动生成到 worker-token.txt
node worker.mjs
```

默认监听 `127.0.0.1:18080`。健康检查：`GET http://127.0.0.1:18080/v1/health`。

### 2. 建立反向隧道（节点 → 控制器）

```bash
ssh -N -o BatchMode=yes -o ExitOnForwardFailure=yes -o ServerAliveInterval=15 \
  -o ServerAliveCountMax=3 -o StrictHostKeyChecking=accept-new \
  -R 18080:127.0.0.1:18080 <user>@<controller-host>
```

控制器上访问 `http://127.0.0.1:18080` 即可；不要暴露公网端口。

### 3. 安装控制器插件

```bash
# 1) 复制插件目录到控制器，例如 /opt/dsh/plugins/quark-jianying-bridge
# 2) 安装到 DSH profile（示例 profile 名为 web）
dsh plugin --profile web add /opt/dsh/plugins/quark-jianying-bridge

# 3) 在 profile package.json 的 dsh.profile.bundles 中加入 "dsh-quark-jianying-bridge"
# 4) 在 profile cordis.patch.yml 追加：
#    - id: quark-jianying-bridge
#      name: dsh-quark-jianying-bridge
#      config:
#        workerUrl: http://127.0.0.1:18080
#        workerToken: "<worker token>"
#        jobDir: ~/.dsh/quark-jianying/jobs
# 5) 重启 DSH 服务
```

详细步骤见 [docs/deployment.md](docs/deployment.md)。

## 使用

部署完成后，在 DSH 对话里直接用自然语言提需求即可：

```text
把夸克网盘里的《旅行合集》用剪映剪成一条 30 秒竖屏短片，加字幕、保留原声，成片放回夸克。
```

Agent 会按 `SKILL.md` 流程调用 `qj_*` 工具：节点检查 → 选片确认 → 创作简报确认 →
后台下载 → 提交剪映 → 轮询 → 你确认导出 → 回传夸克，并返回草稿名、成片路径与夸克路径。

完整的对话示例、每个工具的参数与返回、作业状态、交互契约和排障表见
**[使用说明](docs/usage.md)**。

## 配置

### 控制器插件

| 配置 | 默认 | 说明 |
|---|---|---|
| `workerUrl` | `http://127.0.0.1:18080` | worker 地址（经反向隧道的回环地址） |
| `workerToken` | 环境变量 `QJ_WORKER_TOKEN` | worker Bearer token |
| `jobDir` | `~/.dsh/quark-jianying/jobs` | 作业记录目录（JSON，原子写入，权限 600） |

### 节点 worker 环境变量

| 变量 | 默认 | 说明 |
|---|---|---|
| `QJ_PORT` / `QJ_HOST` | `18080` / `127.0.0.1` | 监听地址，保持回环 |
| `QJ_TOKEN` | 自动生成到 `worker-token.txt` | Bearer token |
| `QJ_TOOL_TIMEOUT` | `180000` | 单次剪映工具调用超时（ms） |
| `QJ_ALLOW_TOOLS` | 内置白名单 | 逗号分隔的剪映工具白名单 |
| `QJ_QUARK_SKILL_DIR` | `~/.dsh/skills/quarkclouddrive` | 夸克官方 Skill 目录 |
| `QJ_GIT_BASH` | 自动探测 | 执行官方 `install.sh` 检查用的 Git Bash |
| `QJ_MCP_CMD` | `npx @capcut/jianying-mcp@latest` | 自定义剪映 MCP 启动命令 |

## 控制器工具

`qj_status`、`qj_preflight`、`qj_quark`、`qj_jianying`、`qj_download`、
`qj_wait_download`、`qj_publish`、`qj_wait_task`、`qj_job_resume`、
`qj_job_create`、`qj_job_update`、`qj_job_get`、`qj_job_list`。

典型流程：选片（`qj_quark`）→ 预检（`qj_preflight`）→ 下载（`qj_download` +
`qj_wait_download`）→ 提交剪映（`qj_jianying`，`create_and_submit_task`）→
轮询（`qj_wait_task`）→ 导出（`export_video`）→ 回传夸克（`qj_publish`）。

## 安全设计

- worker 只监听 `127.0.0.1`，所有调用需 Bearer token（`/v1/health` 除外）。
- 剪映工具与夸克命令均走白名单；不提供任意命令执行。
- 不代登录、不代付费、不修改 AIGC 水印；不读取或改动夸克 CLI 内部实现。
- 密钥与本地脚本均不入库，见 [SECURITY.md](SECURITY.md)。

## 开发与检查

```bash
node --check plugin/index.js
node --check qj-worker/worker.mjs
node --check qj-worker/scripts/jianying-mcp-smoke.mjs
```

CI 在每次 push 与 PR 时执行同样的检查。

## 文档

- [使用说明](docs/usage.md)
- [13 类复杂用法示例与能力边界](docs/examples.md)
- [夸克网盘与剪映配置指南](docs/setup-accounts.md)
- [架构与设计](docs/architecture.md)
- [部署手册](docs/deployment.md)
- [插件说明](plugin/README.md) · [worker 说明](qj-worker/README.md)
- [变更记录](CHANGELOG.md)

## 许可证

[MIT](./LICENSE)
