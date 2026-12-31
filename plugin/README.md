# dsh-quark-jianying-bridge

DSH 控制器插件：在 Linux 上编排，通过 `qj-worker` 远程驱动 Windows 节点上的
夸克官方 CLI 和剪映官方 MCP（`@capcut/jianying-mcp`）。

## 安装（Linux profile）

```bash
# 1. 把本目录放到控制器
scp -r plugin <user>@<controller-host>:/opt/dsh/plugins/quark-jianying-bridge

# 2. 安装到 profile（示例 profile 名为 web）
dsh plugin --profile web add /opt/dsh/plugins/quark-jianying-bridge

# 3. 在 profile package.json 的 dsh.profile.bundles 中加入 "dsh-quark-jianying-bridge"
# 4. 在 profile cordis.patch.yml 追加：
#    - id: quark-jianying-bridge
#      name: dsh-quark-jianying-bridge
#      config:
#        workerUrl: http://127.0.0.1:18080
#        workerToken: "<worker token>"
#        jobDir: ~/.dsh/quark-jianying/jobs
# 5. 重启 DSH 服务
```

## 配置

插件导出了 `Config`（三个 `.volatile()` 字段），在 DSH 的**设置 → 插件配置**中即可集中填写，
修改后立即生效、无需重启；`workerToken` 标记为 secret，界面不回显明文。

| 配置 | 默认 | 说明 |
|---|---|---|
| `workerUrl` | `http://127.0.0.1:18080` | 经反向 SSH 隧道的 worker 地址 |
| `workerToken` | 环境 `QJ_WORKER_TOKEN` | worker Bearer token |
| `jobDir` | `~/.dsh/quark-jianying/jobs` | 作业记录目录 |

也可继续通过 profile `cordis.patch.yml` 或环境变量（`QJ_WORKER_URL`、`QJ_WORKER_TOKEN`）配置，
优先级：设置项 > 环境变量 > 内置默认值。

本地目录链接安装（`dsh plugin add /path/to/repo`）前，需先在该目录运行一次 `pnpm install`
以生成 `node_modules`（仓库已附带 `pnpm-lock.yaml`）；从 GitHub 或 npm 安装则无需此步。

## 工具

- `qj_status`、`qj_preflight`、`qj_quark`、`qj_jianying`
- `qj_download`、`qj_wait_download`、`qj_publish`
- `qj_wait_task`、`qj_job_resume`
- `qj_job_create`、`qj_job_update`、`qj_job_get`、`qj_job_list`

大文件：`qj_download` 返回 `batchId` 后用 `qj_wait_download` 反复等待（进度 / 速度 / ETA
写回 job）；`qj_publish` 失败会自动 `upload list/resume`（最多 3 轮）。

## 技能

`SKILL.md` 是配套的 Agent 技能：定义选片、简报确认、提交、轮询、导出与回传的完整流程，
以及必须用户确认 / 可以自动 / 永不自动的交互契约。安装到
`~/.dsh/skills/quark-jianying-bridge/SKILL.md`。

详见仓库根目录的 [README](../README.md) 与 [部署手册](../docs/deployment.md)。
