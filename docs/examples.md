# 复杂用法示例与能力边界（13 类）

本文用 13 个不同类型的真实场景说明**插件能做什么、怎么做、哪里做不到**，
重点覆盖多轮对话迭代、中途补充/替换素材与跨场景边界。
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

## 例 3：同一工程 4 轮对话迭代（预览 → 改稿 → 再改 → 导出）

- **用户怎么说**：
  1. 首轮：「用这 3 个视频剪一条 45 秒竖屏旅行短片，加字幕和轻快 BGM。」
  2. 看完预览：「开头太慢，前 5 秒加快节奏，镜头之间加转场。」
  3. 再看预览：「字幕改成逐句，配一版简洁智能包装，别改已确认的 BGM。」
  4. 「可以了，导出成片并传回夸克。」
- **背后调用链**：
  1. 首轮：`qj_download` → `qj_preflight` →
     `create_and_submit_task({kind:"editor", hostConversationId, requestId, user_request, attachments})`
     → `qj_wait_task` → `preview_video({projectId})`；
  2. 第 2、3 轮：每轮先 `get_agent_sessions({kind, projectId, hostConversationId, resumeBoundSession:true})`
     读 `boundAgentSessionId` / `contextVersion`，再在同一绑定会话
     `submit_task({kind, projectId, requestId:<新 uuid>, agentSessionId, contextVersion, hostConversationId, user_request})`
     → `qj_wait_task` → 预览确认；
  3. 第 4 轮：单独 `export_video({projectId, requestId, confirmed:true})` → `qj_publish(parentFid=uploadDir.fid)`。
- **边界**：每轮修改都绑定在**同一工程 / 会话**，复用同一个 `hostConversationId`；
  不能并发 `submit_task`，上一轮未到终态时不得提交下一轮；续聊要保留前几轮的约束
  （如「别改 BGM」写在 `user_request` 里）；`unknown`/超时只查原 `taskId`，不重发；
  **导出不能通过 `submit_task` 转发**，必须单独 `export_video`；遇到
  `project_switch_required` / `agent_project_binding_mismatch` 需按回执确认后处理。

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

## 例 11：制作中途补充 / 替换素材（多轮 + 追加下载）

- **用户怎么说**：「先按这 3 段剪一版；……我刚又往夸克传了 2 段航拍，补进去放到开头，
  顺便把原来那段模糊的替换掉，字幕重新核对。」
- **背后调用链**：
  1. 首轮按已有 3 段走完 `qj_download` / `create_and_submit_task` / `qj_wait_task` / 预览；
  2. 新素材：`qj_quark(search 或 browse, [..., "--session-input","<本轮原话>"])` →
     编号确认新 FID → `qj_download(items=[新素材], jobId)` / `qj_wait_download`
     下载到节点本地（已完成文件不重下）；
  3. 恢复原绑定：`get_agent_sessions({kind, projectId, hostConversationId, resumeBoundSession:true})`；
  4. 续聊提交：`submit_task` 带 `projectId / requestId / agentSessionId / contextVersion /
     hostConversationId`，`user_request:"把两段航拍插到开头、替换模糊那段、重核字幕"`，
     `attachments:[{path:"<新素材1>"},{path:"<新素材2>"}]`（此前已导入的素材不用重复传，
     在 `user_request` 里按文件名/顺序指明即可）；
  5. `qj_wait_task` → 预览 → 用户确认后 `export_video` → `qj_publish`。
- **边界**：追加素材仍须先落到**节点本地绝对路径**，单批 ≤ 10，超过则按例 1 分批；
  「插到开头 / 替换某段」由剪映 Agent 在时间线上解释执行，不能保证帧级时间码精确，
  以预览与回执为准；若文件已从夸克删除或节点本地被清理，需要用户重新提供；
  删除旧素材、覆盖草稿等不会被自动执行，须用户明确同意。

## 例 12：跨场景（Hub 生成 + 多轨剪辑）与 A/B 版本对比

- **用户怎么说**：「先用 Hub 生成一段 10 秒片头动画，再把我录屏里的内容剪进去合成成片；
  另外这版节奏太紧，再出一版慢一点的，我对比后选一版回传夸克。」
- **背后调用链**：
  1. 片头：`create_and_submit_task({kind:"hub", ...})` → `resume_open_and_submit_task` →
     `qj_wait_task` → `export_video({taskId})` 拿到 Hub 生成的片头文件（节点本地路径）；
  2. 合成：另起 `kind:"editor"` 的 `create_and_submit_task`，把「Hub 片头 + 录屏」作为
     `attachments` 提交，按 `editor` 流程轮询预览；
  3. A/B 对比：恢复绑定会话后，在同一 `editor` 会话用 `submit_task`（带必填的
     `projectId / requestId / agentSessionId / contextVersion / hostConversationId`）提交
     「保留原草稿内容，另做一版节奏更慢的版本用于对比」→ 预览 / 分别导出两版，由用户选定；
  4. 只对选中的成片调用 `qj_publish`。
- **边界**：`hub` 与 `editor` 是两条不同的官方场景，**工程 / 绑定会话不互通**，
  不能假设 Hub 的上下文直接延续到多轨工程；跨场景合成靠「先导出成文件，再作为新附件导入」，
  不是同一时间线里直接混剪；「另做一版」是否生成独立工程或时间线副本由剪映决定
  （`timeline_operation` 复制时间线 ≠ 复制项目），不要承诺一定保留两版草稿；
  两版制作与导出须串行，都已消耗积分时不退。

## 例 13：从抖音搜索参考视频，再决定是否照风格改稿

- **用户怎么说**：「用剪映的抖音搜索技能搜『旅行 vlog』作为参考，只告诉我找到哪些、
  怎么参考，别动当前时间线也别导出。」（随后可选：「照第 7 条的轻量开场风格改我这版。」）
- **背后调用链**：
  1. `qj_jianying(get_agent_sessions, {kind, projectId, hostConversationId, resumeBoundSession:true})`
     读取 `agentSessionId` / `contextVersion`；
  2. `qj_jianying(submit_task, {kind, projectId, requestId:<新 uuid>, agentSessionId,
     contextVersion, hostConversationId, user_request:"请使用剪映的抖音视频搜索技能搜索…只返回参考信息，不要修改时间线/导出"})`；
  3. `qj_wait_task` 按原 `taskId` 轮询，从 `lastMessage` 拿到参考视频标题 / 时长 / 参考建议；
  4. 只有用户选定某条参考后，再发一轮 `submit_task` 做风格修改。
- **边界**：抖音搜索是**剪映客户端内 Agent 的技能**，官方 MCP 30 个工具中并没有独立的
  「抖音搜索」工具；插件做的是把 `user_request` 原样传进去，能否搜索取决于剪映客户端版本与
  技能可用性。搜索结果会在剪映端生成候选卡片，DSH 不支持 MCP App 卡片，
  只能在 `lastMessage` 里拿到文字清单与建议；**搜索本身也消耗剪映积分**（实测一次只搜索
  不改稿为 6 积分，具体以回执为准）。

---

## 能力边界速查

| 分类 | 内容 |
|---|---|
| **能做** | 夸克选片/下载/上传/建目录/分享；剪映建稿、AI 剪辑与画布生成、轮询、预览、导出；同一工程多轮续聊改稿与中途补充素材；通过剪映内 Agent 技能从抖音搜索参考视频；后台大文件批次与断点续传；作业记录与恢复；自然语言提字幕/转场/变速/智能包装/调色需求 |
| **必须用户确认** | 选片清单、合集/逐条、`editor`/`hub`、画幅时长字幕配音 BGM、**提交给剪映的简报原文**、导出、回传目录、切换工程/会话 |
| **可以自动** | 搜索/浏览、下载、一次重试、状态查询、预览准备、错误分类、作业记录、上传自动续传 |
| **不能 / 永不自动** | 代登录、代付费、代确认权益/积分、覆盖已有草稿、删除、改 AIGC 水印；按模板 ID 套用或精确设定特效参数；帧级时间码精确插入或保证 A/B 草稿都保留；跨 `hub`/`editor` 继承上下文；直接读写剪映草稿；在 DSH 中展示剪映候选卡片；把 Linux 服务器路径传给剪映；控制器持有夸克账号凭据；并发提交多个剪映任务 |
