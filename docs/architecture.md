# 架构与设计

> 部署形态：**Linux 服务器只做控制面；夸克与剪映全部在 Windows / macOS 节点执行**。
> 控制器经反向 SSH 隧道调用节点上的 `qj-worker`，`qj-worker` 同时代理夸克官方 CLI
> 与剪映官方 MCP（`@capcut/jianying-mcp`）。

## 1. 结论

业务链路可以满足：

```text
[Linux] DSH + 插件（选片 / 简报 / 队列 / 无头控制）
   │ 反向 SSH 隧道 + Bearer token
   ▼
[Windows/macOS 节点] qj-worker
   ├─ 夸克官方 CLI：搜索 / 浏览 / 下载 / 上传 / 建目录 / 分享
   └─ 剪映官方 MCP：建稿 / AI 剪辑 / 轮询 / 导出
```

- 夸克与剪映都在节点本地：素材不需要跨机传输，成片直接回传夸克，控制器不占磁盘、
  不需要夸克授权。
- 唯一硬限制：**剪映官方 MCP 只能在装有剪映专业版的 Windows x64 / macOS 本机运行**，
  所以 Linux 不能单独完成 AI 剪辑。
- **AI 提示词只能到“自然语言创作简报”层**：剪映没有开放逐节点提示词 / 模型参数，
  最终由剪映 Agent 解释执行。

## 2. 需求逐条判定

| 需求 | 判定 | 说明 |
|---|---|---|
| 多选夸克视频 | ✅ | `browse --all` / `search` 返回全量 artifact，控制器多选；下载一次一个 FID，worker 串行循环 |
| 推送到剪映 | ✅ | 节点本地绝对路径直接作为 `attachments`；单批 ≤ 10 |
| 剪映 AI 剪辑 | ✅ | `editor`：去水词、按稿粗剪、字幕、智能包装、切片 |
| 剪映 AI 创作 | ✅（耗积分） | `hub`：故事成片、Code2Video、Seedance、资产组 |
| 给视频写 AI 提示词 | 🟡 部分 | 生成结构化创作简报，确认后作为 `user_request`；无逐节点字段 |
| 成片回传夸克 | ✅ | `export_video` 得 `videoPath` → `upload` → 可选 `share` |
| 控制器只做控制 | ✅ | 选片、简报、排队、状态、重试都在控制器；执行在节点 |
| 控制器单机全流程 | ❌ | 剪映不支持 Linux |

## 3. 官方硬约束

- 剪映 MCP 约 30 个工具；显式 `kind: "hub" | "editor"`；单任务附件 ≤ 10，
  超过 10 走“分批导入核对 → 统一制作”。
- 导出：多轨 `export_video({projectId, requestId, confirmed: true, ...})`；
  Hub 用 `taskId` / `workspaceId`。
- 夸克：`download --fid` 单文件、`--output-dir`、支持 `list` / `resume`；
  `upload` 支持多路径；完整结果读取 artifact jsonl。
- 夸克 CLI 需要 agent 环境标识；worker 为子进程补 `DSH_HOME`，由任务计划启动也可用。
- DSH 不支持 MCP App 卡片：预览看剪映客户端，积分 / 付费确认走对话回执 +
  `respond_interaction`。

## 4. 部署拓扑

| 角色 | 运行内容 |
|---|---|
| Linux 控制面 | DSH（profile `web`，回环端口）+ 插件、作业库；**不登夸克、不存素材、不跑剪映** |
| Windows/macOS 节点 | 夸克官方 Skill/CLI + 剪映专业版 + 官方 MCP + `qj-worker` |

连接：节点主动建立反向隧道。

```bash
ssh -N -o BatchMode=yes -o ExitOnForwardFailure=yes -o ServerAliveInterval=15 \
  -R 18080:127.0.0.1:18080 <user>@<controller-host>
```

控制器侧只监听回环 `127.0.0.1:18080`；worker 只绑 `127.0.0.1`。

## 5. 交互流程

1. **选片**：`qj_quark` 浏览 / 搜索 → 展示编号清单 → 用户多选 → 显示数量 / 体积 / 批次数。
2. **节点检查**：`qj_preflight`（worker、磁盘、夸克账号、剪映状态、上传目录）。
3. **创作设置**：合集 / 逐条、editor / hub、画幅、时长、字幕、配音、BGM、风格。
4. **AI 简报**：控制器生成 → 用户修改 → 确认（确认文本即 `user_request`）。
5. **预检**：节点磁盘、≥10 分批、积分提示、首次数据告知。
6. **执行**：worker 下载到节点缓存 → 提交剪映任务 → 轮询 → 预览。
7. **导出**：用户确认后 `export_video`，节点校验文件。
8. **回传**：worker 上传到夸克目录（可创建 / 分享）。
9. **记录**：作业库记录 taskId / projectId / 夸克 FID / 路径 / 错误，可重试续跑。

异常：节点离线 → `worker_unreachable`；剪映未运行 / 未登录 → 引导；
积分确认 → 对话；上传空间不足 → 保留本地；卡片不支持 → 文字 + 剪映客户端。

## 6. 组件

```text
DSH Bundle: dsh-quark-jianying-bridge
├─ Host tools        状态 / 选片 / 预检 / 下载 / 发布 / 作业（走 worker HTTP）
├─ SKILL.md          工作流、简报模板、安全边界
└─ job store         JSON 原子写，可恢复

qj-worker
├─ HTTP API          /v1/health /v1/tools /v1/call /v1/quark /v1/quark/downloads*
├─ MCP stdio client  单一官方剪映 MCP 子进程，崩溃自动重启
└─ Quark bridge      白名单命令，补 DSH_HOME，解析 NDJSON 与 artifact
```

### 6.1 Worker API

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/v1/health` | MCP 就绪、版本、工具数、平台、磁盘余量（免鉴权） |
| GET | `/v1/tools` | 官方剪映工具清单（Bearer） |
| POST | `/v1/call` | `{tool, arguments}` 透传官方 MCP（Bearer，工具白名单） |
| POST | `/v1/quark` | `{command, args, sessionInput, sessionId, checkInstall}` 代理官方夸克 CLI（Bearer，命令白名单） |
| POST | `/v1/quark/downloads` | 启动后台下载批次（Bearer） |
| GET | `/v1/quark/downloads/{batchId}` | 查询批次进度（Bearer） |
| POST | `/v1/quark/downloads/{batchId}/cancel` | 取消批次（Bearer） |

### 6.2 数据模型

```json
{
  "jobId": "qj-<timestamp>-<hex>",
  "mode": "collection|per_video",
  "route": "editor|hub",
  "brief": "用户确认后的创作简报",
  "briefConfirmed": true,
  "sources": [
    {
      "fid": "...",
      "name": "a.mp4",
      "size": 123,
      "winPath": "D:\\QuarkJianying\\jobs\\qj-...\\a.mp4",
      "status": "downloaded",
      "download": { "state": "completed", "percent": 100, "speedBps": 0, "etaSec": 0 }
    }
  ],
  "jianying": {
    "kind": "editor",
    "projectId": "...",
    "taskId": "...",
    "agentSessionId": "...",
    "contextVersion": "..."
  },
  "outputs": [
    { "localFiles": ["..."], "quarkFids": ["..."], "quarkPath": "...", "uploadedAt": "..." }
  ],
  "stage": "selected|downloading|downloaded|submitting|editing|waiting_user|completed|published|failed|cancelled",
  "error": null
}
```

### 6.3 关键决策

1. 夸克 / 剪映只在节点：控制器不持有夸克 token、不落素材。
2. 单一剪映连接器：worker 内只起一个官方 MCP 子进程。
3. 夸克 CLI 通过 worker 代理，白名单命令；`checkInstall` 每个新用户输入一次。
4. 下载串行并复用 `download resume`；节点缓存目录可配。
5. 简报经用户确认后原样作为 `user_request`；逐素材指令按附件顺序写文件名。
6. 不代登录、不代付费、不改 AIGC 水印；不读 `quark-drive.cjs`。

## 7. 后续可选

1. Web 面板向导（DSH Client slot）——目前为对话驱动。
2. > 10 附件串行准备协议进一步脚本化（现已写入 SKILL.md 规则）。
3. 隧道 / worker 日志轮转与健康告警。
4. 逐条批量、定时、分享链接、成本护栏。

## 8. 风险

1. 节点是单点：节点关机 / 休眠 / 隧道断则任务停；需保活与自动重连。
2. 官方 MCP 迭代快，需固定版本并冒烟测试。
3. 剪映 AI 对简报的执行效果依赖真实素材迭代。
4. > 10 附件串行协议状态复杂。
5. Hub 积分无预估接口。
6. 插件与 DSH 版本存在耦合，升级 DSH 后需回归验证。
