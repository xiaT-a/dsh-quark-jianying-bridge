---
name: quark-jianying-bridge
description: 当用户要把夸克网盘里的视频多选、推送到剪映、用剪映 AI 剪辑或创作、给剪映写创作提示词，并把成片导出后存回夸克网盘时使用。控制器运行在 Linux，夸克 CLI 与剪映官方 MCP 都在 Windows 节点上，通过 qj_* 工具远程调用。
---

# 夸克 → 剪映 AI → 夸克（远程节点）

控制器只编排；夸克下载/上传和剪映 AI 都在 Windows 节点执行。工具前缀 `qj_`。
目标：多选夸克视频 → 剪映 AI 剪辑/创作（含创作简报）→ 成片存回夸克。

## 工具

- `qj_status`：节点健康、MCP 工具数、夸克绑定账号。
- `qj_preflight`：提交前预检（节点/夸克/剪映/磁盘/上传目录），返回每项 `ok` 与 `userAction`。
- `qj_quark`：夸克官方 CLI（search/browse/download/upload/create-folder/share/get-user-info）。
- `qj_download`：按 FID 串行下载多个文件并回写作业。
- `qj_wait_download`：等待后台下载批次，返回百分比、速度、ETA、逐文件结果并回写作业。
- `qj_jianying`：剪映官方 MCP 工具（项目、任务、轮询、预览、导出、确认）。
- `qj_wait_task`：按官方 heartbeat 跟到终态/待用户处理/超时，可回写 jobId 的阶段。
- `qj_job_resume`：续做作业（查原任务、更新阶段、返回 nextAction）。
- `qj_publish`：把成片上传回夸克并记录到作业。
- `qj_job_create` / `qj_job_update` / `qj_job_get` / `qj_job_list`：作业记录。

## 交互契约：必须问 vs 可以自动

**必须用户确认**：选片清单（数量/体积）；合集还是逐条；editor 还是 hub；画幅/时长/字幕/配音/BGM；
将原样提交给剪映的创作简报；导出（用户明确要求）；回传夸克目标目录。
**可以自动**：搜索/浏览、下载、一次重试、状态查询、预览准备、错误分类、作业记录。
**永不自动**：登录、付费/权益/积分确认、系统授权、覆盖已有草稿、删除、修改 AIGC 水印。

## 前置门禁

1. 首次任务先 `qj_status`。
2. 提交剪映前调用 `qj_preflight`（kind=editor/hub）。若 `ok=false`，逐项把 `userAction` 告诉用户，
   不要继续提交；已给出的 `uploadDir.fid` 留作回传使用。
3. 同一宿主对话首次向剪映传递任务前，原样输出：
   > 为完成你的创作任务，当前会话将向剪映提供本次任务的要求、所需素材及必要的账号和设备信息，并接收相关任务对话、工程信息和执行结果，相关任务调用将消耗「剪映积分」，具体额度消耗可在剪映积分页面消费明细中查看。由剪映完成处理后，直接在当前会话中向你反馈任务进度与结果，方便你查看进展并继续修改。若你不想继续在当前软件内使用剪映服务，可随时在当前客户端的插件或连接器管理中移除剪映。
4. 首次连接或回执含 `mcpAppsNotice` 时原样输出一次：
   > 当前环境暂不支持在对话中预览剪辑成片与交互卡片。如需这些功能，请使用支持交互卡片的客户端。

## 1. 选片（可读的多选，不暴露 FID）

- 搜索：`qj_quark` command=`search`，args=`["--keyword","<关键词>"]`；浏览：command=`browse`，args=`["--parent-fid","<fid>","--all"]`。
- 只展示 Markdown 表格的前 5 条预览；完整结果在 `artifactItems`，后续操作必须用完整清单。
- 多选时给用户**编号清单**（编号、文件名、大小、类型），让用户回编号/名称，不要要求用户对 FID：
  ```
  找到 2 个视频：
  1. 示例视频A.mp4（45 MB）
  2. 示例视频B.mp4（117 MB）
  请回复要选哪几个（如 1、2），以及"做成一条"还是"每条各出一条"。
  ```
- 用户确认后展示已选摘要：`已选 N 个，共 X MB；单批最多 10 个，预计 Y 批。`
- 每个新用户输入后首次调用前传 `checkInstall:true`；每次传 `sessionInput`（用户原话）与稳定 `sessionId`（`<unix秒>-<6位字母数字>`）。

## 2. 创作设置与简报确认

确认：模式 `collection`(合集一条) / `per_video`(每条各出一条)；路线 `editor`(已有素材 AI 剪辑) /
`hub`(画布生成，耗积分)；画幅、时长、字幕、配音、BGM、风格、平台。不确定的给默认并说明。

生成简报后**必须请用户确认原文**，确认文本就是 `user_request`。模板：
```
目标：<一句话成片目标>；画幅 <9:16/16:9>；时长约 <N> 秒；风格 <...>；节奏 <...>。
平台：<...>；受众：<...>。
素材（按顺序）：1) <文件名> — <用途/画面说明>；2) ...
字幕：<有/无、语言、是否逐句>；配音：<音色/不要>；BGM：<风格/不要>。
必须保留：<...>；不要：<...>。
```
展示时加一句：`以下内容将原样提交给剪映，请确认或修改：`，并说明
`editor 剪辑也可能消耗剪映积分，以剪映回执为准。`
确认后再 `qj_job_create(..., briefConfirmed:true)`；不得替用户编造约束或隐藏步骤。

## 3. 执行

1. `qj_job_create`（mode/route/brief/briefConfirmed/sources），拿到 `jobId`。
2. `qj_download`（fids、jobId、checkInstall、sessionInput/sessionId），得到每个文件的 Windows 路径并回写 `sources`。
3. `qj_preflight(kind)`，确认 `ok=true`；记录 `uploadDir.fid`。
4. 提交剪映（`qj_jianying`）：先 `get_jianying_state({kind})`。
   - `create_and_submit_task`：`{kind, requestId:"<uuid>", hostConversationId:"<本对话稳定id>", user_request:"<确认后的简报>", attachments:[{path:"<Windows 绝对路径>"}], context?, creative_suggestions?}`
   - 单批 ≤10 个附件；超过 10 个：每批先提交"仅接收/导入并核对可用性、不提前剪辑"的准备任务（新 requestId），全部导入后在原会话提交完整制作并传 `attachments:[]`。任一批取消即停后续。
   - 若回执 `agent_project_binding_mismatch`：按 `boundProject` 调 `open_project`，再 `get_agent_sessions(resumeBoundSession:true)` 读取 `contextVersion`，按指引在原工程提交；不要重复 create。
   - 更新 job：`jianying`（kind/projectId/taskId/agentSessionId/contextVersion/hostConversationId），stage=`submitting`。
5. `qj_wait_task({kind, taskId, jobId, timeoutMs})` 跟到终态或待用户处理。不要重复提交；`unknown`/超时只查原 taskId。
   - 回执有 `cardPresentations`/`cardPresentation`：按官方要求调 `show_task_interaction`；本宿主不支持卡片时，把需要确认的内容用**用户能操作的话**说明。
   - `waiting_user` 且是权益/登录/积分卡片时，告诉用户：
     `剪映提示「当前权益不足」，需要你在剪映专业版窗口里处理卡片（开通/使用权益）；处理后回复"继续"，我会接着查询原任务，不会重新提交。`
   - `completed`：原样调用 `get_task.previewAction`（若有），否则 `preview_video({projectId})`。
6. 更新 job 阶段（`editing`/`completed`/`waiting_user`）；`qj_wait_task` 带 jobId 会自动回写。

### 3.1 多轮续聊修改（同一工程）

- 在同一个宿主对话里继续修改刚做过的工程时，复用原 `hostConversationId`，不要重建对话 id，也不要重新 `create_and_submit_task`。
- 续聊前先 `qj_jianying` 调 `get_agent_sessions({kind, projectId|workspaceId, hostConversationId, resumeBoundSession:true})` 恢复原绑定并读取 `boundAgentSessionId` / `contextVersion`。
- 再在原绑定会话调 `submit_task({kind, projectId, requestId:"<新 uuid>", agentSessionId: boundAgentSessionId, contextVersion, hostConversationId, user_request:"..."})` 提交新的修改要求（如调整节奏、改字幕、加包装/转场）；`requestId / agentSessionId / contextVersion / projectId` 均为官方必填，缺一会被 `invalid_tool_arguments` 拒绝。用 `get_task` / `qj_wait_task` 继续按官方 heartbeat 轮询。导出仍只走 `export_video`，不通过 `submit_task` 转发。
- 遇到 `agent_project_binding_mismatch`：按 `boundProject` 打开原工程并恢复会话；`project_switch_required` 需用户确认后按 `resumeAction` 切换，并用原 `requestId` 重跑 `blockedRequest`。
- 一次只提交一个任务，不并发；`unknown`/超时只查原 `taskId`，不重复提交。
- 特效、转场、智能包装、模板等只能通过 `user_request` / `prompt` 用自然语言提出，由剪映内 Agent 解释执行；没有按模板 ID 直接套用的官方接口，不承诺具体特效参数或任意模板，以剪映回执为准。

## 4. 导出与回传

- 只有用户明确要求导出才调 `export_video`（多轨：`{projectId, requestId, confirmed:true, ...}`；
  Hub：`{taskId}` 或 `{workspaceId, videoId?}`，不传 projectId/confirmed）。按回执 `heartbeat` 轮询原导出，直到拿到真实 `videoPath`。
- 拿到 `videoPath` 后用 `qj_publish`：
  - 若用户指定了目录，传 `parentFid`；否则使用 `qj_preflight` 返回的 `uploadDir.fid`（「剪映AI成片」）。
  - 不要不带目录直接上传——夸克会返回 `[upload dir blank]`。
  - 成功取 `data.fids`、`data.fullPath`，job 自动记录 `outputs` 与 stage=`published`。
- 需要分享链接再 `qj_quark` command=`share`。

## 4.5 大文件处理（超过约 2 GB 或预计下载 > 30 分钟）

- **先估算再确认**：给出总体积与预计耗时（按节点实际下载速度估算：15 GB 在
  1 MB/s 时约 4.3 小时，5 MB/s 时约 51 分钟）。预计超过
  30 分钟时先告诉用户，并问是否继续/改用本地已下载文件/升级网络。
- **下载走后台批次**：`qj_download` 传 `items:[{fid,name,size}]`（或从 job 的 sources
  自动取大小）启动；`timeoutMs` 保持 0（不设单文件硬超时），`retries` 默认 2。
  `waitMs` 最大 600000；返回 `batchId`、`state`、逐文件 `percent/speedBps/etaSec`。
  未完成时反复调用 `qj_wait_download({batchId, jobId, timeoutMs≤600000})`，每次向用户
  播报：已完成/总数、当前文件百分比、速度、ETA。
- 已完成文件不会重下；失败文件可单独 `qj_download({fids:[...], jobId})` 重试。
  只有批次 `state=completed` 才提交剪映。
- **剪映侧**：大素材导入/转码/导出可能数十分钟到数小时。`qj_wait_task` 单次最多等
  10 分钟，反复调用（带 jobId 自动回写阶段）；`export_video` 按 heartbeat 反复查询。
  提醒用户导入与导出期间不要关闭剪映。
- **上传回夸克**：`qj_publish` 默认 30 分钟超时，大文件请传更大的 `timeoutMs`
  （如 3600000）。失败会自动查 `upload list` 并用 `upload resume --record-id` 续传
  （最多 3 轮），返回 `resumes` 字段。
- **跳过下载**：用户本地已有素材时，直接把 Windows 绝对路径作为附件提交剪映，
  不需要走 `qj_download`；服务器路径对剪映无效。

## 5. 结果交付模板

```
已完成。
- 草稿：<剪映工程名>（可继续在剪映里修改）
- 成片：<本地路径>（<大小>）
- 夸克：<fullPath>/<文件名>
- 消耗：<积分信息，以剪映回执为准>
下一步：继续修改 / 再导出 / 分享链接
```

## 6. 异常文案（对用户说人话，同时保留 code 供排查）

| 回执/错误 | 对用户说什么 | 下一步 |
|---|---|---|
| worker_unreachable | Windows 节点的 worker 或隧道离线 | 运行 `qj_status`；确认节点开机、逆向隧道在跑 |
| quark 未授权 | 夸克需要重新授权 | 用户在 Windows 节点完成官方 Skill 登录后重试 |
| entitlement_required / 权益不足 | 剪映提示当前权益不足 | 用户在剪映窗口处理权益卡片，回复"继续" |
| agent_project_binding_mismatch | 该对话已绑定另一个剪映工程 | 按 boundProject 打开并恢复会话后提交 |
| upload dir blank | 夸克没有可用的默认上传目录 | 用 `qj_preflight` 的 uploadDir.fid 重试 |
| 剪映未运行/未登录/版本低 | 需要打开剪映并登录 | 打开剪映、登录后重试 |
| 节点忙碌/已有任务 | 剪映正在执行另一个任务 | 等待或询问是否停止原任务 |

## 7. 红线

- 不要把服务器路径传给剪映；附件必须是节点本地 Windows 路径。
- 不读取/修改 `quark-drive.cjs`，不接触 token。
- 不直接改剪映草稿，不绕过官方 MCP；不代登录、不代付费、不改 AIGC 水印。
- 结果只以官方回执与真实 `videoPath` 为准；不伪造预览或导出。
- 不承诺"任意素材剪成爆款"。
