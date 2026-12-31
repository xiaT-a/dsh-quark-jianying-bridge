# 使用说明

本文面向**已经部署完成**的使用者（部署步骤见 [deployment.md](deployment.md)，
夸克与剪映的授权配置见 [setup-accounts.md](setup-accounts.md)）。
想先通过具体场景摸清能力边界，见 [13 类复杂用法示例](examples.md)。
装好之后，你只需要在 DSH 对话里用自然语言提需求，Agent 会按
`plugin/SKILL.md` 的流程调用 13 个 `qj_*` 工具完成整个链路。

## 1. 最简单的用法

在 DSH 里直接说你要做什么：

```text
把夸克网盘里的《旅行合集》用剪映剪成一条 30 秒竖屏短片，加字幕、保留原声，成片放回夸克。
```

也可以显式点名工具做检查：

```text
用 qj_status 看一下节点状态
用 qj_preflight 检查一下能不能提交剪映
```

一次完整的对话大致是这样：

```text
你：把夸克网盘里 12 月的两个旅行视频做成一条 30 秒竖屏短片，放回夸克
Agent：先检查节点 …（qj_status / qj_preflight）
       找到 2 个视频：
       1. 示例视频A.mp4（45 MB）
       2. 示例视频B.mp4（117 MB）
       请回复要选哪几个（如 1、2），以及"做成一条"还是"每条各出一条"。
你：1、2，做成一条，竖屏 30 秒，有字幕，保留原声
Agent：给出创作简报原文请你确认 …
你：确认
Agent：创建作业 → 后台下载（进度 / 速度 / ETA）→ 提交剪映 → 轮询 → 预览 …
你：导出，放回夸克「剪映AI成片」
Agent：export_video → qj_publish → 返回草稿名、成片路径、夸克路径与积分信息
```

> Agent 在提交剪映前会**逐字请你确认创作简报**，在导出前会请你确认导出，
> 回传夸克前会确认目标目录。这些确认请直接回复"确认"或修改意见。

## 2. 双方对接能力

插件本身不实现网盘或剪辑算法，而是把**夸克网盘官方 Skill/CLI** 与
**剪映官方 MCP（`@capcut/jianying-mcp`）** 的一部分能力经 `qj-worker` 暴露给 DSH。

### 2.1 夸克网盘侧（官方 CLI，7 个命令白名单）

| 官方命令 | 通过哪些工具调用 | 对接能力 |
|---|---|---|
| `get-user-info` | `qj_status`、`qj_preflight`、`qj_quark` | 查询节点上已授权的夸克账号 |
| `search` | `qj_quark` | 按关键词检索文件，返回预览表格与完整 artifact 清单 |
| `browse` | `qj_quark` | 按目录 FID 浏览全部文件（`--all`） |
| `download` | `qj_quark`、`qj_download`、`qj_wait_download` | 按 FID 下载到节点本地；支持 `--output-dir`、`download resume`、后台批次（百分比 / 速度 / ETA）与逐文件重试 |
| `create-folder` | `qj_preflight`、`qj_quark` | 创建回传目录（默认「剪映AI成片」） |
| `upload` | `qj_publish`、`qj_quark` | 把节点本地成片上传到指定目录（`--parent-fid`）；失败时查 `upload list` 并按 `record-id` 续传（最多 3 轮） |
| `share` | `qj_quark` | 为已回传文件创建分享链接 |

> 只开放这 7 个命令；官方 Skill 的相册整理、批量重命名、AI 总结 / 问答等未接入。
> 下载与上传都在 Windows 节点本地执行，控制器不持有夸克账号凭据、不落素材。

### 2.2 剪映侧（官方 MCP，27 个工具白名单）

| 能力分组 | 官方 MCP 工具 | 通过哪些工具调用 | 说明 |
|---|---|---|---|
| 环境与登录状态 | `get_jianying_state`、`get_jianying_installation`、`get_jianying_login_state` | `qj_preflight`、`qj_jianying` | 检查剪映是否运行、已登录、Agent 能力是否开启 |
| 工程管理 | `list_projects`、`create_project`、`open_project` | `qj_jianying` | 列出草稿、新建 / 打开工程（会话绑定冲突时按 `boundProject` 打开） |
| AI 任务提交 | `create_and_submit_task`、`open_and_submit_task`、`resume_open_and_submit_task`、`submit_task` | `qj_jianying` | 以 `kind=editor\|hub` 提交创作简报与节点本地附件（单批 ≤ 10） |
| 任务轮询与取消 | `get_task`、`cancel_task` | `qj_jianying`、`qj_wait_task`、`qj_job_resume` | 按官方 heartbeat 跟到终态 / 待用户处理，或取消任务 |
| 预览与导出 | `preview_video`、`preview_export_artifact`、`export_video` | `qj_jianying` | 预览草稿、按官方规则导出成片并拿到真实 `videoPath` |
| 交互与会话 | `respond_interaction`、`show_task_interaction`、`interaction_card_action`、`video_card_action`、`video_card_player`、`get_agent_sessions`、`switch_agent_session` | `qj_jianying` | 处理剪映回执里的卡片、权益 / 确认与多会话上下文 |
| 编辑器辅助 | `find_nodes`、`set_editor_window_layout`、`set_assistant`、`get_deeplink`、`claim_invite_reward` | `qj_jianying` | 节点查询、窗口布局、助手与客户端联动 |

> 附件必须是**节点本地绝对路径**；剪辑 / 生成由剪映客户端内的 Agent 执行，
> 提示词只到「自然语言创作简报」层，没有逐节点参数控制。
> 插件不直接读写剪映草稿文件，不代登录、不代付费、不改 AIGC 水印。

**特效 / 包装 / 模板 / 参考搜索怎么提**：插件没有「选一个特效或模板并设定参数」的独立工具，
这些都写在 `user_request` 里用自然语言交给剪映 Agent。按官方剪映 MCP 的原生能力，
转场、变速、字幕文本、音量与淡入淡出、降噪响度、防抖调色、智能包装（可在简报中写
「加载并使用智能包装Skill」）、从抖音搜索参考视频（写「使用抖音视频搜索技能搜索…作为参考」）、
AI 补镜等可由剪映内 Agent 调度；但官方没有暴露
「列出模板 / 按模板 ID 套用」的接口，不能保证指定某个具体模板或精确特效参数，
以剪映回执与实际草稿为准。

### 2.3 组合起来的端到端能力

```text
夸克 search/browse → 用户选片 → 夸克 download（节点本地）
  → 剪映 get_jianying_state / create_and_submit_task（附件为节点路径）
  → 剪映 get_task 轮询 / preview_video → 用户确认后 export_video
  → 夸克 create-folder / upload（必要时 resume）→ 夸克 share（可选）
```

控制器侧的作业记录（`qj_job_*`）把这段流程串起来，保存选片 FID、节点路径、
`projectId / taskId`、导出路径与夸克回传路径，支持 `qj_job_resume` 续跑。

## 3. 首次使用检查

先在对话里让 Agent 或自己调用：

1. `qj_status` — 确认节点 worker 在线、剪映 MCP 就绪、夸克账号已绑定。
2. `qj_preflight({ "kind": "editor" })` — 提交前预检，检查项：

| 检查项 | 含义 | 失败时你要做什么 |
|---|---|---|
| `worker` | worker / 隧道在线、MCP 就绪 | 启动节点 worker 与反向隧道 |
| `disk` | 节点磁盘余量 ≥ 2 GB | 清理节点磁盘 |
| `quark` | 节点上的夸克账号已授权 | 在节点重新登录夸克官方 Skill |
| `jianying` | 剪映专业版运行 / 已登录 / MCP 可用 | 打开剪映并登录；等已有任务结束 |
| `uploadDir` | 夸克回传目录 | 手动创建后重试，或查看 `userAction` |

预检返回的 `uploadDir.fid` 就是回传夸克时要用的目标目录。

## 4. 标准流程

| 步骤 | 工具 | 说明 |
|---|---|---|
| 1. 节点检查 | `qj_status` | 首次任务先调用 |
| 2. 选片 | `qj_quark`（`search` / `browse`） | 展示编号清单，由你回复编号 / 名称 |
| 3. 预检 | `qj_preflight` | `ok=true` 才能继续提交 |
| 4. 建作业 | `qj_job_create` | 在你确认简报原文后 `briefConfirmed: true` |
| 5. 下载 | `qj_download` → `qj_wait_download` | 后台串行下载，可反复等待，完成前不提交剪映 |
| 6. 提交剪映 | `qj_jianying`（`create_and_submit_task` 等） | 附件为节点本地绝对路径，单批 ≤ 10 |
| 7. 轮询 | `qj_wait_task`（带 `jobId` 自动回写阶段） | 直到完成 / 失败 / 需要你处理 |
| 8. 预览 / 导出 | `qj_jianying`（`preview_video` / `export_video`） | 导出必须由你明确要求 |
| 9. 回传夸克 | `qj_publish` | 传 `parentFid`（通常用 `uploadDir.fid`） |
| 10. 分享（可选） | `qj_quark`（`share`） | 需要分享链接时 |

### 4.1 选片

```json
{ "command": "search", "args": ["--keyword", "旅行"],
  "sessionInput": "找夸克里的旅行视频", "sessionId": "1767220000-Ab3xY9", "checkInstall": true }
```

```json
{ "command": "browse", "args": ["--parent-fid", "<目录 FID>", "--all"] }
```

- `qj_quark` 返回 `result`、`artifactItems`（完整清单）、`lists` 等；后续操作以完整清单为准。
- 每个新用户输入后的首次调用传 `checkInstall: true`，并传 `sessionInput`（你的原话）与稳定的
  `sessionId`（`<unix秒>-<6位字母数字>`）。

### 4.2 下载

小文件可以直接等；大文件（超过约 2 GB 或预计超过 30 分钟）先估算体积 / 耗时并确认。

```json
{ "jobId": "qj-20261231130421-abcd",
  "items": [{ "fid": "<FID>", "name": "a.mp4", "size": 47185920 }],
  "sessionInput": "下载选中的视频", "sessionId": "1767220000-Ab3xY9",
  "checkInstall": true, "waitMs": 120000 }
```

返回 `{ "ok", "batchId", "state", "outputDir", "items", "pending", "next" }`。
`pending: true` 时反复调用：

```json
{ "batchId": "dl-xxxx", "jobId": "qj-20261231130421-abcd", "timeoutMs": 300000 }
```

每个文件给出 `percent / speedBps / etaSec / attempts / error`；批次 `state=completed` 后才提交剪映。
已完成的文件不会重下，失败文件可用 `qj_download` 单独重试。

### 4.3 提交剪映

先取状态，再提交（`requestId` 用随机 UUID，重试时保持不变）：

```json
{ "tool": "get_jianying_state", "arguments": { "kind": "editor" } }
```

```json
{ "tool": "create_and_submit_task", "arguments": {
  "kind": "editor",
  "requestId": "<uuid>",
  "hostConversationId": "<本对话稳定 id>",
  "user_request": "<你确认后的简报原文>",
  "attachments": [{ "path": "D:\\QuarkJianying\\jobs\\qj-...\\a.mp4" }]
} }
```

- `kind`：`editor`（已有素材 AI 剪辑）/ `hub`（画布生成，耗积分）。
- `attachments` 必须是**节点本地的绝对路径**；控制器 / 服务器路径对剪映无效。
- 单批最多 10 个附件；超过 10 个时先分批提交"仅导入核对"的准备任务，全部导入后再提交完整制作。
- 提交后把它返回的 `projectId / taskId / agentSessionId / contextVersion / hostConversationId`
  记入作业（`qj_job_update` 或由后续工具回写）。

### 4.4 轮询与恢复

```json
{ "kind": "editor", "taskId": "<任务 ID>", "jobId": "qj-20261231130421-abcd", "timeoutMs": 300000 }
```

- 一直跟到终态或需要你处理（`waiting_user`）；单次最多等 600000 ms，可反复调用。
- 出现 `cardPresentation(s)` / `waiting_user` 时要按回执处理；本宿主不支持交互卡片时，
  按文字提示你在剪映专业版窗口里完成。
- 你处理完卡片（登录 / 权益 / 积分）后回复"继续"，用 `qj_wait_task` 或
  `qj_job_resume` 查询**原任务**，不要重新提交。

### 4.4.1 多轮续聊修改（同一工程）

支持在同一宿主对话里连续提修改要求（例如"把开头节奏加快、加转场和字幕、换一版包装"），
前提是仍针对**同一个已绑定工程 / 会话**：

1. 复用首次提交时的 `hostConversationId`，先恢复原绑定并读取上下文版本：

   ```json
   { "tool": "get_agent_sessions", "arguments": {
     "kind": "editor", "projectId": "<工程 ID>",
     "hostConversationId": "<同一对话稳定 id>", "resumeBoundSession": true } }
   ```

2. 在原绑定会话续聊交任务（不新建工程、不重新 `create_and_submit_task`）：

   ```json
   { "tool": "submit_task", "arguments": {
     "kind": "editor",
     "projectId": "<工程 ID>",
     "requestId": "<本轮新 uuid>",
     "agentSessionId": "<get_agent_sessions 返回的 boundAgentSessionId>",
     "contextVersion": "<刚读取的 context.contextVersion>",
     "hostConversationId": "<同一对话稳定 id>",
     "user_request": "<本轮新增的修改要求>" } }
   ```

   `requestId / agentSessionId / contextVersion / projectId` 都是官方必填字段；
   每次续聊用新的 `requestId`，并传刚读到的 `contextVersion`。

3. `qj_wait_task` 按原 `taskId` 轮询到终态；导出仍须你明确要求后走 `export_video`，
   不用 `submit_task` 转发导出。

边界：切换工程 / 会话需按官方 `project_switch_required`、`agent_project_binding_mismatch`
回执确认后再操作；一次只跑一个任务、不并发；任务超时只查原 `taskId`，不重复提交。

```json
{ "jobId": "qj-20261231130421-abcd", "timeoutMs": 60000 }
```

`qj_job_resume` 返回 `{ jobId, stage, nextAction, task }`，`nextAction` 含义：

| nextAction | 含义 |
|---|---|
| `submit_to_jianying` | 尚未提交剪映，可以提交 |
| `manual_review` | 需要人工查看作业 |
| `wait_or_rewait` | 任务未结束，继续等待 |
| `ask_user_in_jianying` | 需要你在剪映里处理卡片 / 登录 / 权益 |
| `export` | 任务已完成，尚未导出 |
| `done` | 已发布或已导出完成 |
| `report_failure` / `report_cancelled` | 任务失败 / 已取消，按错误信息反馈 |

### 4.5 导出与回传

导出仅在**你明确要求**时进行。`editor` 多轨：

```json
{ "tool": "export_video", "arguments": {
  "projectId": "<工程 ID>", "requestId": "<uuid>", "confirmed": true } }
```

`hub` 用 `{ "taskId": "<任务 ID>" }`（或 `workspaceId` / `videoId`），不传 `projectId / confirmed`。
按回执 `heartbeat` 反复查询原导出直到拿到真实 `videoPath`。

回传夸克：

```json
{ "jobId": "qj-20261231130421-abcd",
  "files": ["C:\\Users\\me\\Videos\\成片.mp4"],
  "parentFid": "<qj_preflight 返回的 uploadDir.fid>",
  "timeoutMs": 3600000 }
```

- 不传 `parentFid` 时夸克可能返回 `[upload dir blank]`，所以通常显式传预检得到的目录 FID。
- 失败会自动查询官方 `upload list` 并用 `upload resume --record-id` 续传（最多 3 轮，返回 `resumes`）。
- 大文件请传更大的 `timeoutMs`（例如 `3600000`）。
- 成功且带了 `jobId` 时，作业记录 `outputs` 并把 `stage` 置为 `published`。

## 5. 工具参考

| 工具 | 用途 | 关键参数 |
|---|---|---|
| `qj_status` | 节点健康、剪映 MCP 工具数、夸克绑定账号 | `checkQuark` |
| `qj_preflight` | 提交前预检；返回 `checks` 与 `uploadDir` | `kind`、`ensureUploadDir`、`uploadDirName` |
| `qj_quark` | 调夸克官方 CLI | `command`、`args`、`sessionInput`、`sessionId`、`checkInstall`、`timeoutMs` |
| `qj_jianying` | 调剪映官方 MCP 工具 | `tool`、`arguments`、`timeoutMs` |
| `qj_download` | 启动后台下载批次并等待若干毫秒 | `fids` 或 `items`、`jobId`、`outputDir`、`retries`、`waitMs` |
| `qj_wait_download` | 等待 / 查询下载批次，回写作业 | `batchId`、`jobId`、`timeoutMs`（≤ 600000） |
| `qj_publish` | 成片上传回夸克，失败自动续传 | `files`、`jobId`、`parentFid`、`timeoutMs` |
| `qj_wait_task` | 按官方 heartbeat 轮询剪映任务 | `kind`、`taskId`、`jobId`、`timeoutMs`（≤ 600000） |
| `qj_job_resume` | 续做作业：查询原任务、更新阶段、给出下一步 | `jobId`、`timeoutMs` |
| `qj_job_create` | 创建作业记录 | `mode`、`route`、`brief`、`briefConfirmed`、`sources` |
| `qj_job_update` | 浅合并更新作业字段 | `jobId`、`patch` |
| `qj_job_get` | 读取单个作业 | `jobId` |
| `qj_job_list` | 列出最近作业（新的在前） | `limit`（1–100，默认 20） |

`qj_quark` 允许的命令：`search`、`browse`、`download`、`upload`、`create-folder`、
`share`、`get-user-info`。

`qj_jianying` 允许的工具：`list_projects`、`get_jianying_state`、`get_jianying_installation`、
`create_project`、`open_project`、`create_and_submit_task`、`open_and_submit_task`、
`resume_open_and_submit_task`、`submit_task`、`get_task`、`cancel_task`、`preview_video`、
`preview_export_artifact`、`export_video`、`respond_interaction`、`show_task_interaction`、
`get_jianying_login_state`、`get_agent_sessions`、`switch_agent_session`、`find_nodes`、
`set_editor_window_layout`、`set_assistant`、`interaction_card_action`、`video_card_action`、
`video_card_player`、`get_deeplink`、`claim_invite_reward`。

### 作业（job）说明

- `jobId` 格式：`qj-<UTC 时间戳到秒>-<4 位十六进制>`，例如 `qj-20261231130421-abcd`。
- 记录保存在 `jobDir/<jobId>.json`（默认 `~/.dsh/quark-jianying/jobs/`，权限 600，原子写入）。
- 作业创建示例：

```json
{ "mode": "collection", "route": "editor",
  "brief": "目标：30 秒竖屏旅行短片；画幅 9:16；…",
  "briefConfirmed": true,
  "sources": [{ "fid": "<FID>", "name": "a.mp4", "size": 47185920 }] }
```

- `mode`：`collection`（合集一条）/ `per_video`（每条各一条）；`route`：`editor` / `hub`。
- 阶段 `stage` 取值：`selected`、`downloading`、`downloaded`、`submitting`、`editing`、
  `waiting_user`、`completed`、`published`、`failed`、`cancelled`。
  `published` 不会被后续轮询降级。

## 6. 交互契约与安全边界

**必须由你确认**：选片清单（数量 / 体积）；合集还是逐条；`editor` 还是 `hub`；
画幅 / 时长 / 字幕 / 配音 / BGM；将原样提交给剪映的创作简报；导出；回传夸克目标目录。

**可以自动**：搜索 / 浏览、下载、一次重试、状态查询、预览准备、错误分类、作业记录。

**永不自动**：登录、付费 / 权益 / 积分确认、系统授权、覆盖已有草稿、删除、修改 AIGC 水印。

**费用**：`editor` 剪辑与 `hub` 生成都可能消耗剪映积分，以剪映回执为准；本插件不代付费、不代登录。

## 7. 常见问题与排障

| 现象 / 错误码 | 原因 | 处理 |
|---|---|---|
| `worker_unreachable` | 节点 worker 或反向隧道离线（例如终端关闭、会话重启后前台进程退出） | 在节点跑 `curl http://127.0.0.1:18080/v1/health`；若不通用 `qj-worker-service.cmd` / `qj-tunnel-service.cmd`（或 Startup 目录的 `QJ-Worker.vbs` / `QJ-Tunnel.vbs`）常驻启动；再在控制器 `curl http://127.0.0.1:18080/v1/health`，最后 `qj_status` |
| `worker_auth`（HTTP 401） | 控制器与节点 token 不一致 | 对齐插件 `workerToken` 与节点 `QJ_TOKEN` / `worker-token.txt` |
| `upload_dir_missing`（`[upload dir blank]`） | 上传未带目标目录 | 用 `qj_preflight` 的 `uploadDir.fid` 作为 `parentFid` 重试 `qj_publish` |
| `invalid_input` | `jobId` 格式非法或缺必填参数 | 检查参数后重试 |
| `invalid_tool_arguments`（`expected a JSON object`） | 剪映官方 MCP 收到字符串而非对象参数（旧版插件把 `arguments` 声明为 `type: 'json'`，DSH 会按无类型处理） | 更新到新版插件（`arguments` 已声明为 `type: 'object'`） |
| 剪映未运行 / 未登录 / 版本低 | 剪映未就绪 | 打开剪映专业版并登录，跑 `qj_preflight` |
| `entitlement_required` / `waiting_user` | 剪映提示权益 / 积分 / 登录 | 在剪映窗口处理卡片后回复"继续"，查询**原任务**，不要重新提交 |
| `agent_project_binding_mismatch` | 该对话已绑定另一个剪映工程 | 按回执 `boundProject` 打开工程，`get_agent_sessions(resumeBoundSession:true)` 后原工程提交 |
| 任务超时 / `unknown` | 状态未知 | 只按原 `taskId` 查询（`qj_wait_task` / `qj_job_resume`），不要重复 `create_and_submit_task` |
| 附件超过 10 个 | 官方单任务限制 | 分批"仅导入核对"准备任务，全部导入后在原会话提交完整制作 |
| 下载慢 / 大文件 | 节点带宽与夸克限速 | 先估算并告知，`qj_wait_download` 反复等待；批次完成前不要提交剪映 |
| 服务器路径无效 | 剪映只认节点本地路径 | 用 `qj_download` 下载，或直接把节点上的本地绝对路径作为附件 |
| 找不到作业 | `jobDir` 不一致 | `qj_job_list` 查看最近作业；确认插件配置的 `jobDir` |

## 8. 手工验证与调试

在控制器上验证 worker（经隧道）：

```bash
curl -s http://127.0.0.1:18080/v1/health
curl -s -H "Authorization: Bearer $QJ_WORKER_TOKEN" http://127.0.0.1:18080/v1/tools
curl -s -H "Authorization: Bearer $QJ_WORKER_TOKEN" -H "Content-Type: application/json" \
  -d '{"tool":"list_projects","arguments":{}}' http://127.0.0.1:18080/v1/call
```

- 节点上可直接运行 `qj-worker/scripts/jianying-mcp-smoke.mjs` 独立验证官方剪映 MCP。
- worker 日志写到 stderr；使用自启模板时写入 `qj-worker/worker.log`。

## 9. 已知限制

- 节点需要装有剪映专业版（当前 `qj-worker` 的默认启动命令与路径面向 Windows；
  剪映官方 MCP 也支持 macOS，但在 macOS 上运行本 worker 需自行适配启动命令与路径）。
- Linux 控制器不能单独完成 AI 剪辑（剪映不支持 Linux）。
- Hub 积分没有预估接口；AI 提示词只能到自然语言创作简报层，由剪映 Agent 解释执行。
- 预览与交互卡片依赖剪映客户端；本宿主不支持卡片时只能按文字提示操作。
- 没有官方模板库接口，不能按模板 ID 精确套用模板；特效与包装由剪映 Agent 按自然语言简报解释执行，参数和效果不可精确编程控制。
