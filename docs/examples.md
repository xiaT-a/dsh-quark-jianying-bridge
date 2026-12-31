# 复杂用法示例与能力边界（10 类）

本文用 10 个不同类型的真实场景说明**插件能做什么、怎么做、哪里做不到**。
通用流程见 [使用说明](usage.md)，授权配置见 [setup-accounts.md](setup-accounts.md)。

> 约定：`qj_jianying(tool, args)` 表示通过 `qj_jianying` 调用对应的剪映官方 MCP 工具；
> `qj_quark(command, args)` 同理表示调用夸克官方 CLI。

## 例 1：超过 10 个视频合成一条合集（分批导入）

- **用户怎么说**：「把夸克『旅行素材』文件夹里这 15 个视频合成一条 60 秒竖屏合集，加字幕和转场，成片放回夸克。」
- **背后调用链**：
  1. `qj_quark(browse, ["--parent-fid","<目录FID>","--all"])` 取完整清单，给用户编号选择；
  2. `qj_job_create(mode="collection", route="editor", briefConfirmed=true, sources=[...])`；
  3. `qj_download` 启动后台批次 → 反复 `qj_wait_download` 直到 `state=completed`；
  4. `qj_preflight({kind:"editor"})` 确认节点/磁盘/夸克/剪映/上传目录全绿，记下 `uploadDir.fid`；
  5. 分两批（10 + 5）调用 `qj_jianying(create_and_submit_task)`，每批用新 `requestId`，
     `user_request` 明确写「仅接收/导入并核对可用性、不提前剪辑」；
  6. 两批都导入成功后，在原 `hostConversationId` 与绑定会话提交完整制作，传 `attachments: []`；
  7. `qj_wait_task` 按 heartbeat 轮询 → 预览 → 用户确认后 `export_video` → `qj_publish(parentFid=uploadDir.fid)`。
- **边界**：官方单任务附件 ≤ 10，必须分批；任一批取消即停止后续批次；所有附件必须是
  **Windows 节点本地绝对路径**，不能传 Linux 控制器路径；一次只跑一个任务，不并发。

## 例 2：多条视频逐条出片并各自回传（`per_video`）

- **用户怎么说**：「这 5 个视频每条各剪一条 15 秒竖屏，加自动字幕，分别传回夸克。」
- **背后调用链**：`qj_quark(search/browse)` → 编号确认 → `qj_job_create(mode="per_video", ...)` →
  `qj_download` / `qj_wait_download` → 逐条 `create_and_submit_task` / `qj_wait_task` /
  `export_video` → 每条 `qj_publish(files=[该条成片], parentFid=uploadDir.fid)` → 可选 `qj_quark(share)`。
- **边界**：`mode` 决定合集还是逐条；搜索结果表格只展示前 5 条预览，后续操作必须读完整
  `artifactItems`；多任务需串行，等待期间用 `qj_wait_task` 而非重新提交。

## 例 3：同一工程多轮续聊改稿

- **用户怎么说**：「先剪一版；……（预览后）把开头节奏加快，加个转场和智能包装，字幕改成逐句。」
- **背后调用链**：
  1. 首轮 `create_and_submit_task({kind:"editor", hostConversationId, requestId, user_request, attachments})` →
     `qj_wait_task` → 预览；
  2. 续聊前 `qj_jianying(get_agent_sessions, {kind, projectId, hostConversationId, resumeBoundSession:true})`
     读 `boundAgentSessionId` / `contextVersion`；
  3. 在原绑定会话调 `qj_jianying(submit_task, {kind, user_request:"..."})` → `qj_wait_task`；
  4. 满意后单独 `export_video`。
- **边界**：续聊上下文绑定在**同一工程 / 会话**，复用同一个 `hostConversationId`；
  不能新建工程后继承旧上下文；遇到 `project_switch_required` /
  `agent_project_binding_mismatch` 需按回执确认后切换，并用原 `requestId` 重跑被拦请求；
  **导出不能通过 `submit_task` 转发**，必须单独 `export_video`。

## 例 4：Hub 画布创作（剧本 / 参考图 → Code2Video 或故事成片）

- **用户怎么说**：「用这份剧本 PDF 和两张参考图，做一个 30 秒科普动画短片，加字幕配乐。」
- **背后调用链**：`qj_job_create(route="hub", briefConfirmed=true)` →
  `qj_jianying(create_and_submit_task, {kind:"hub", requestId, hostConversationId, user_request, attachments})`
  → Hub 首次只返回画布入口 `browserAction` / `resumeToken` →
  `qj_jianying(resume_open_and_submit_task, {resumeToken})` 续接 → `qj_wait_task` →
  `export_video({taskId})`（Hub 不传 `projectId/confirmed`）→ `qj_publish`。
- **边界**：主体画面由程序化动画 / 生成素材呈现才走 `hub`；Hub 需账号开通，
  返回 `hub_not_authorized` 时会询问是否改用多轨 `editor`；**耗剪映积分**；
  首次交接必须真的打开画布看到入口；本宿主不支持 MCP App 卡片，确认项按文字提示在剪映里操作。

## 例 5：口播粗剪、去水词与智能包装（`editor`）

- **用户怎么说**：「把这段 1 小时公开课录屏去掉停顿和重复，按这份逐字稿粗剪，校对字幕，再做一版简洁包装。」
- **背后调用链**：下载到节点 → `qj_preflight({kind:"editor"})` →
  `create_and_submit_task({kind:"editor", user_request:"去停顿、按稿粗剪、校对字幕、简洁智能包装"})`
  → `qj_wait_task` → 预览 → 导出 → 回传。
- **边界**：粗剪、字幕识别与纠错、降噪响度、防抖调色、智能包装、AI 补镜等是
  **剪映客户端内 Agent 的原生能力**，由 `user_request` 自然语言调度；插件没有这些能力的
  参数化接口，也不直接读写草稿时间线；包装类需求可在简报里写「加载并使用智能包装Skill」。

## 例 6：权益 / 登录卡片打断后继续原任务

- **用户怎么说**：「继续刚才那个剪映任务。」
- **背后调用链**：原任务 `get_task` 返回 `waiting_user` / `entitlement_required` 或交互卡片 →
  按文字提示请用户在**剪映专业版窗口**完成登录、权益或积分确认 →
  用户回复「继续」后调用 `qj_wait_task(原 kind/taskId, jobId)` 或 `qj_job_resume(jobId)`
  查询原任务并回写阶段 → 完成后 `export_video`。
- **边界**：插件**永不代登录、不代付费、不代确认积分/权益、不改 AIGC 水印**；
  恢复时只查原 `taskId`，不重新 `create_and_submit_task`；`unknown`/超时也不重发。

## 例 7：15 GB 级大文件下载 + 断点续传上传

- **用户怎么说**：「把这 15 GB 素材下载下来剪成一条，再传回夸克。」
- **背后调用链**：先给出总体积和按节点速度估算的耗时并请用户确认 →
  `qj_download(items=[{fid,name,size}...], retries=2, timeoutMs=0, waitMs≤600000)` →
  反复 `qj_wait_download({batchId, jobId})` 播报 `percent/speedBps/etaSec` →
  批次 `state=completed` 后才提交剪映 → `qj_publish(timeoutMs=3600000, parentFid)`；
  上传失败自动 `upload list` + `upload resume --record-id`（最多 3 轮，返回 `resumes`）。
- **边界**：预计超过 30 分钟必须先告知；批次未完成时**不要提交剪映**；
  节点磁盘预检要求 ≥ 2 GB；大上传要给更大 `timeoutMs`；下载/上传可能持续数小时，
  节点与隧道需保持稳定。

## 例 8：跳过夸克，本地已有素材直接剪

- **用户怎么说**：「不用下载了，我 Windows 电脑 `D:\素材\` 里已经有这几个文件，直接用它们剪一条 30 秒的，导出就行，不用传回夸克。」
- **背后调用链**：`qj_preflight({kind:"editor"})`（仍检查节点与剪映）→
  `create_and_submit_task({kind:"editor", attachments:[{path:"D:\\素材\\a.mp4"}, ...]})`
  → `qj_wait_task` → `export_video` → 拿到 `videoPath` 后即结束（不调 `qj_publish`）。
- **边界**：`attachments` 必须是**节点本地绝对路径**，Linux/服务器路径对剪映无效；
  夸克不是必经环节，`qj_publish` 只在用户要求回传时调用。

## 例 9：隧道断开 / 对话重开后按作业续跑

- **用户怎么说**：「昨天那个任务中断了，帮我接着做。」
- **背后调用链**：`qj_job_list(limit=20)` / `qj_job_get(jobId)` 查看 `stage` 与保存的
  `jianying.projectId/taskId` → 确认 worker 与隧道在线（`qj_status`）→
  `qj_job_resume(jobId)` 查原任务并给出 `nextAction`（`export` / `ask_user_in_jianying` /
  `wait_or_rewait` / `done` 等）→ 按 `nextAction` 继续。
- **边界**：作业记录保存在 Linux 控制器 `jobDir`（JSON 原子写、权限 600），`stage=published`
  不会被后续轮询降级；节点离线时只能看已有记录，拿不到新状态；
  恢复时**只按原 `taskId` 查询，不重复提交**。

## 例 10：指定具体模板或精确特效参数（能力边界示例）

- **用户怎么说**：「套用剪映里的『XX 爆款模板』，把转场时长设成 0.37 秒、滤镜强度设成 62%。」
- **插件能做的**：在 `user_request` / `prompt` 里如实转述这些要求，
  由剪映 Agent 尝试解释执行；可提出「转场」「变速」「智能包装」「字幕样式」「调色」等自然语言需求。
- **做不到的**：官方 MCP **没有模板列表 / 按模板 ID 套用的接口**，也没有逐节点特效参数字段；
  插件不会去改剪映草稿文件来硬套模板或写精确参数；效果是否达成**以剪映回执和实际草稿为准**，
  可能需要在剪映客户端手动调整或触发权益确认。
- **正确预期**：把目标写成「用轻快节奏、竖屏卡点、加转场与烟雾/光效包装」，比指定模板名和
  精确数值更可靠；不要把「任意素材剪成爆款」当作能力承诺。

---

## 能力边界速查

| 分类 | 内容 |
|---|---|
| **能做** | 夸克选片/下载/上传/建目录/分享；剪映建稿、AI 剪辑与画布生成、轮询、预览、导出；多轮续聊改稿；后台大文件批次与断点续传；作业记录与恢复；自然语言提字幕/转场/变速/智能包装/调色需求 |
| **必须用户确认** | 选片清单、合集/逐条、`editor`/`hub`、画幅时长字幕配音 BGM、**提交给剪映的简报原文**、导出、回传目录、切换工程/会话 |
| **可以自动** | 搜索/浏览、下载、一次重试、状态查询、预览准备、错误分类、作业记录、上传自动续传 |
| **不能 / 永不自动** | 代登录、代付费、代确认权益/积分、覆盖已有草稿、删除、改 AIGC 水印；按模板 ID 套用或精确设定特效参数；直接读写剪映草稿；把 Linux 服务器路径传给剪映；控制器持有夸克账号凭据；并发提交多个剪映任务 |
