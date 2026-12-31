# 部署手册：Linux 控制面 + Windows 执行节点

> 夸克网盘 OAuth 与剪映专业版登录的具体步骤见 [setup-accounts.md](setup-accounts.md)。

## 1. 角色

| 角色 | 要求 |
|---|---|
| Linux 控制面 | Node.js ≥ 20，DSH 已安装并以 `dsh web --host 127.0.0.1 --port <port>` 运行（profile 示例 `web`）；**不需要夸克登录、不存素材** |
| Windows 节点 | 剪映专业版已安装并登录；官方 MCP（`@capcut/jianying-mcp`）；夸克官方 Skill/CLI（已授权）；Node.js ≥ 20；`qj-worker` |

## 2. 网络：节点主动外连

在节点上建立反向隧道，把节点的 `18080` 映射到控制器的回环地址：

```bash
ssh -N -o BatchMode=yes -o ExitOnForwardFailure=yes -o ServerAliveInterval=15 \
  -o ServerAliveCountMax=3 -o StrictHostKeyChecking=accept-new \
  -R 18080:127.0.0.1:18080 <user>@<controller-host>
```

控制器侧出现 `127.0.0.1:18080`（默认仅回环）。长期运行请使用 systemd /
任务计划 + 自动重连（`qj-worker/deploy/qj-tunnel-service.cmd.example`），并保证节点不休眠。

验证（在控制器上）：

```bash
curl -s http://127.0.0.1:18080/v1/health
```

应返回 `{"ok": true, "mcp": {...}, "toolCount": ...}`。

## 3. 节点（Windows）

```powershell
cd qj-worker
$env:QJ_TOKEN = "<至少 32 字节的随机字符串>"
node worker.mjs
```

- 监听 `127.0.0.1:18080`；不要绑 `0.0.0.0`。
- 内部只起一个官方剪映 MCP 子进程（默认 `npx -y @capcut/jianying-mcp@latest`，
  可通过 `QJ_MCP_CMD` 覆盖并固定版本）。
- `/v1/quark` 代理官方夸克 CLI，自动补 `DSH_HOME`（默认 `%USERPROFILE%\.dsh`），
  由任务计划启动时也能识别 agent 环境。
- 媒体缓存默认 `D:\QuarkJianying\jobs\<jobId>\`，可用 `qj_download` 的 `outputDir` 覆盖。
- 环境变量：`QJ_PORT`、`QJ_HOST`、`QJ_TOKEN`、`QJ_TOOL_TIMEOUT`、`QJ_ALLOW_TOOLS`、
  `QJ_QUARK_SKILL_DIR`、`QJ_GIT_BASH`、`QJ_MCP_CMD`。

开机自启（Windows）：把 `qj-worker/deploy/*.cmd.example` 复制为不带 `.example`
的脚本，替换占位符后放入任务计划或 Startup 目录。`worker-token.txt` 与本地
`*.cmd` 已被 `.gitignore` 排除，不会进入仓库。

## 4. Linux 控制面

1. 运行已有的 `dsh web`（回环端口，例如 `127.0.0.1:3080`）。
2. 复制插件目录到控制器，例如 `/opt/dsh/plugins/quark-jianying-bridge`。
3. 安装到 profile：

   ```bash
   dsh plugin --profile web add /opt/dsh/plugins/quark-jianying-bridge
   ```

4. 在 profile 的 `package.json` 的 `dsh.profile.bundles` 中加入
   `"dsh-quark-jianying-bridge"`。
5. 配置连接参数（任选其一）：

   **推荐：DSH 设置面板** —— 打开本插件的设置栏，填写 `workerUrl`、`workerToken`、`jobDir`，
   保存后立即生效，无需重启；`workerToken` 以 secret 字段脱敏显示。

   **或：profile 的 `cordis.patch.yml`** 追加：

   ```yaml
   - id: quark-jianying-bridge
     name: dsh-quark-jianying-bridge
     config:
       workerUrl: http://127.0.0.1:18080
       workerToken: "<worker token>"
       jobDir: ~/.dsh/quark-jianying/jobs
   ```

6. 把 `plugin/SKILL.md` 安装到 `~/.dsh/skills/quark-jianying-bridge/SKILL.md`。
7. 重启 DSH 服务。

> 配置优先级：设置面板 > 环境变量（`QJ_WORKER_URL` / `QJ_WORKER_TOKEN`）> 内置默认值。

需要远程访问面板时走现有 remote 通道或 SSH 端口转发；不要把面板端口或
`18080` 暴露公网。

## 5. 数据流（全部在节点本地）

```text
控制器面板 / Agent
  → POST /v1/quark {search|browse}          （节点查夸克）
  → POST /v1/quark {download --fid ...}     （节点下载到本地）
  → POST /v1/call  {create_and_submit_task, attachments:[节点路径]}
  → POST /v1/call  {get_task / preview_video / export_video}
  → POST /v1/quark {upload <成片路径> ...}   （节点上传回夸克）
```

控制器只保存作业记录（FID、节点路径、taskId、导出路径、夸克回传路径）。

## 6. 安全

- worker 只绑回环；隧道 `-R` 默认只绑控制器回环；token ≥ 32 字节随机。
- 白名单：剪映工具集（不含任意命令）；夸克仅
  `search` / `browse` / `download` / `upload` / `create-folder` / `share` / `get-user-info`。
- 不代登录、不代付费、不改 AIGC 水印。
- 控制器 SSH 建议限制来源 / 使用专用用户；SSH 密钥妥善保管。
- 不要提交 `worker-token.txt`、本地 `.cmd` 脚本或含真实地址的配置。

## 7. 验收清单

- [ ] 控制器 `curl http://127.0.0.1:18080/v1/health` 返回 `ok: true` 且工具数正常。
- [ ] 无 token 调用 `/v1/tools` 返回 401，带 token 返回工具清单。
- [ ] DSH 插件加载成功，`qj_status` 能看到节点与夸克账号。
- [ ] `qj_preflight` 全部通过（磁盘、夸克、剪映、上传目录）。
- [ ] 小文件走通：下载 → 提交剪映 → 轮询 → 导出 → 回传夸克。
- [ ] 大文件：下载批次可查询进度，失败可重试，上传失败可续传。
