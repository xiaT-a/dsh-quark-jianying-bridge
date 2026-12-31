// DSH controller plugin for the Quark Drive -> Jianying node pipeline.
// Runs on the Linux controller. All Quark CLI and Jianying MCP work happens on
// the Windows worker node (qj-worker). This plugin only stores jobs and
// forwards calls over the reverse SSH tunnel.
import { defineTool } from '@deepseek-ai/dsh-tools';
import z from '@deepseek-ai/schemastery';
import { readFile, writeFile, mkdir, readdir, rename } from 'node:fs/promises';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { randomBytes } from 'node:crypto';

export const name = 'quark-jianying-bridge';
export const inject = ['tools'];

// Settings forms in DSH expose volatile Config fields; edits take effect without
// a restart because apply() reads the live refs on every call below.
export const Config = z.object({
  workerUrl: z.string().pattern(/^https?:\/\/\S+$/)
    .description('qj-worker HTTP 地址，通常是通过反向 SSH 隧道的 http://127.0.0.1:18080')
    .volatile(),
  workerToken: z.string().role('secret')
    .description('qj-worker Bearer token，与节点 QJ_TOKEN 或 worker-token.txt 一致')
    .volatile(),
  jobDir: z.string().min(1)
    .description('作业记录目录，默认 ~/.dsh/quark-jianying/jobs')
    .volatile(),
});

const QUARK_COMMANDS = ['search', 'browse', 'download', 'upload', 'create-folder', 'share', 'get-user-info'];
const JIANYING_TOOLS = [
  'list_projects', 'get_jianying_state', 'get_jianying_installation',
  'create_project', 'open_project', 'create_and_submit_task',
  'open_and_submit_task', 'resume_open_and_submit_task', 'submit_task',
  'get_task', 'cancel_task', 'preview_video', 'preview_export_artifact',
  'export_video', 'respond_interaction', 'show_task_interaction',
  'get_jianying_login_state', 'get_agent_sessions', 'switch_agent_session',
  'find_nodes', 'set_editor_window_layout', 'set_assistant',
  'interaction_card_action', 'video_card_action', 'video_card_player',
  'get_deeplink', 'claim_invite_reward',
];

const textOutput = {
  schema: { type: 'string' },
  render: (_args, value) => [{ type: 'text', text: value }],
};

function readConfigField(ref, fallback) {
  const value = ref && typeof ref.get === 'function' ? ref.get() : ref;
  return value === undefined || value === null || value === '' ? fallback : value;
}

function resolveConfig(config = {}) {
  return {
    workerUrl: String(readConfigField(config.workerUrl, process.env.QJ_WORKER_URL || 'http://127.0.0.1:18080')).replace(/\/+$/, ''),
    workerToken: String(readConfigField(config.workerToken, process.env.QJ_WORKER_TOKEN || '')),
    jobDir: String(readConfigField(config.jobDir, join(homedir(), '.dsh', 'quark-jianying', 'jobs'))),
  };
}

async function workerRequest(cfg, path, init = {}, timeoutMs = 60000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`${cfg.workerUrl}${path}`, {
      ...init,
      headers: {
        'content-type': 'application/json',
        ...(cfg.workerToken ? { authorization: `Bearer ${cfg.workerToken}` } : {}),
        ...(init.headers || {}),
      },
      signal: controller.signal,
    });
    const bodyText = await res.text();
    let data;
    try { data = JSON.parse(bodyText); } catch { data = { raw: bodyText.slice(0, 4000) }; }
    if (!res.ok) throw new Error(`worker ${path} HTTP ${res.status}: ${data.error || data.raw || ''}`);
    return data;
  } finally {
    clearTimeout(timer);
  }
}

async function callJianying(cfg, tool, args, timeoutMs = 300000) {
  if (!JIANYING_TOOLS.includes(tool)) throw new Error(`jianying tool not allowed: ${tool}`);
  return workerRequest(cfg, '/v1/call', {
    method: 'POST',
    body: JSON.stringify({ tool, arguments: args ?? {} }),
  }, timeoutMs);
}

async function callQuark(cfg, command, args, opts = {}, timeoutMs = 1800000) {
  if (!QUARK_COMMANDS.includes(command)) throw new Error(`quark command not allowed: ${command}`);
  return workerRequest(cfg, '/v1/quark', {
    method: 'POST',
    body: JSON.stringify({
      command,
      args: args ?? [],
      sessionInput: opts.sessionInput,
      sessionId: opts.sessionId,
      checkInstall: Boolean(opts.checkInstall),
      timeoutMs,
    }),
  }, timeoutMs + 15000);
}

function parseMaybeJson(value, fallback) {
  if (value === undefined || value === null || value === '') return fallback;
  if (typeof value === 'string') {
    try { return JSON.parse(value); } catch { return fallback; }
  }
  return value;
}

function validateJobId(jobId) {
  if (typeof jobId !== 'string' || !/^qj-[a-z0-9][a-z0-9-]{4,60}$/.test(jobId)) {
    throw new Error('invalid jobId');
  }
}

function jobPath(cfg, jobId) {
  validateJobId(jobId);
  return join(cfg.jobDir, `${jobId}.json`);
}

async function readJob(cfg, jobId) {
  return JSON.parse(await readFile(jobPath(cfg, jobId), 'utf8'));
}

async function writeJob(cfg, jobId, job) {
  await mkdir(cfg.jobDir, { recursive: true });
  const file = jobPath(cfg, jobId);
  const tmp = `${file}.${process.pid}.${randomBytes(3).toString('hex')}.tmp`;
  await writeFile(tmp, JSON.stringify(job, null, 2), { encoding: 'utf8', mode: 0o600 });
  await rename(tmp, file);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function summarizeBatch(batch) {
  return {
    batchId: batch.batchId,
    state: batch.state,
    outputDir: batch.outputDir,
    updatedAt: batch.updatedAt ?? null,
    items: (batch.items || []).map((i) => ({
      fid: i.fid,
      name: i.name ?? i.fileName ?? null,
      state: i.state,
      bytes: i.bytes ?? 0,
      total: i.total ?? null,
      percent: i.percent ?? 0,
      speedBps: i.speedBps ?? 0,
      etaSec: i.etaSec ?? null,
      fileName: i.fileName ?? null,
      filePath: i.filePath ?? null,
      attempts: i.attempts ?? 0,
      error: i.error ?? null,
    })),
  };
}

async function applyDownloadBatchToJob(cfg, jobId, batch) {
  try {
    const job = await readJob(cfg, jobId);
    const map = new Map((batch.items || []).map((i) => [i.fid, i]));
    const sources = (job.sources || []).map((s) => {
      const m = map.get(s.fid);
      if (!m) return s;
      const next = {
        ...s,
        download: {
          state: m.state,
          percent: m.percent ?? 0,
          bytes: m.bytes ?? 0,
          speedBps: m.speedBps ?? 0,
          etaSec: m.etaSec ?? null,
          attempts: m.attempts ?? 0,
          error: m.error ?? null,
        },
      };
      if (m.state === 'completed' && m.filePath) {
        next.winPath = m.filePath;
        next.fileName = m.fileName ?? s.name;
        next.status = 'downloaded';
      } else if (m.state === 'failed') {
        next.status = 'download_failed';
      }
      return next;
    });
    const items = batch.items || [];
    const allDone = items.length > 0 && items.every((i) => i.state === 'completed');
    const anyRunning = items.some((i) => ['pending', 'downloading', 'retrying'].includes(i.state));
    const stage = allDone ? 'downloaded' : (anyRunning ? 'downloading' : job.stage);
    await writeJob(cfg, jobId, { ...job, sources, stage, updatedAt: new Date().toISOString() });
  } catch { /* job update is best effort */ }
}

function friendlyError(stage, error) {
  const message = String(error?.message ?? error);
  let code = 'unknown';
  let userAction = '请稍后重试；若持续失败，调用 qj_status 检查节点。';
  let retryable = true;
  if (/not allowed|invalid jobId|is required|invalid/i.test(message)) {
    code = 'invalid_input';
    userAction = '检查参数后重试。';
    retryable = false;
  } else if (/HTTP 401|unauthorized|worker token/i.test(message)) {
    code = 'worker_auth';
    userAction = '检查 worker token 与隧道配置。';
    retryable = false;
  } else if (/upload dir blank/i.test(message)) {
    code = 'upload_dir_missing';
    userAction = '先调用 qj_preflight 获取上传目录 fid，再带 parentFid 重试 qj_publish。';
    retryable = false;
  } else if (/fetch failed|ECONNREFUSED|abort|timeout/i.test(message)) {
    code = 'worker_unreachable';
    userAction = '确认 Windows worker 与反向隧道在线（可调用 qj_status）。';
  }
  return JSON.stringify({ ok: false, stage, code, message: message.slice(0, 500), userAction, retryable }, null, 2);
}

function stageFromTask(summary) {
  switch (summary.status) {
    case 'completed': return 'completed';
    case 'failed': return 'failed';
    case 'cancelled': return 'cancelled';
    case 'waiting_user': return 'waiting_user';
    default: return 'editing';
  }
}

async function waitTask(cfg, kind, taskId, timeoutMs = 120000) {
  const deadline = Date.now() + Math.min(600000, Math.max(5000, timeoutMs));
  let hb = { arguments: { kind, taskId }, pollAfterMs: 4000 };
  let last = null;
  while (Date.now() < deadline) {
    const r = await callJianying(cfg, 'get_task', hb.arguments, 120000);
    const text = r.result?.content?.map((c) => c.text).join('\n') ?? '';
    let j;
    try { j = JSON.parse(text); } catch { j = { raw: text.slice(0, 2000) }; }
    last = j;
    const stop = j.terminal
      || ['completed', 'failed', 'cancelled', 'waiting_user'].includes(j.status)
      || j.interaction?.requiresUserAction
      || j.cardPresentation || j.cardPresentations;
    if (stop) break;
    hb = j.heartbeat ?? hb;
    const wait = Math.min(15000, Math.max(1000, hb.pollAfterMs ?? 4000));
    if (Date.now() + wait > deadline) break;
    await new Promise((resolve) => setTimeout(resolve, wait));
  }
  const j = last ?? {};
  return {
    taskId, kind,
    status: j.status,
    terminal: j.terminal,
    cursor: j.cursor,
    events: (j.events ?? []).slice(-5),
    interaction: j.interaction,
    userGuidance: j.userGuidance ? { code: j.userGuidance.code, message: j.userGuidance.message } : undefined,
    cardPresentation: j.cardPresentation,
    cardPresentations: j.cardPresentations,
    heartbeat: j.heartbeat,
    previewAction: j.previewAction,
    lastMessage: j.lastMessage,
    answer: j.answer,
    projectId: j.projectId,
    raw: !j.status ? j.raw : undefined,
  };
}

export function apply(ctx, config) {
  // Live getters: DSH Settings edits take effect immediately, while env vars
  // and lower-layer profile config keep working as fallbacks.
  const cfg = {
    get workerUrl() { return resolveConfig(config).workerUrl; },
    get workerToken() { return resolveConfig(config).workerToken; },
    get jobDir() { return resolveConfig(config).jobDir; },
  };

  ctx.tools.register(defineTool({
    name: 'qj_status',
    description: 'Check the Quark/Jianying worker node: MCP readiness, tool count and the Quark account bound on the node.',
    parameters: {
      checkQuark: { type: 'boolean', description: 'Also query the Quark account bound on the worker (default true).' },
    },
    output: textOutput,
    async execute(args) {
      try {
        const health = await workerRequest(cfg, '/v1/health', {}, 20000);
        const out = { worker: health };
        if (args.checkQuark !== false) {
          try {
            const r = await callQuark(cfg, 'get-user-info', [], {}, 60000);
            out.quark = { ok: r.ok, result: r.result };
          } catch (e) {
            out.quark = { ok: false, error: String(e?.message ?? e) };
          }
        }
        return JSON.stringify(out, null, 2);
      } catch (e) { return friendlyError('status', e); }
    },
  }));

  ctx.tools.register(defineTool({
    name: 'qj_preflight',
    description: 'Preflight before creating a Jianying task: worker/tunnel, Quark account, Jianying state, disk space and the Quark upload folder. Returns structured checks with userAction for anything that needs the user.',
    parameters: {
      kind: { type: 'string', enum: ['editor', 'hub'], description: 'Target scene (default editor).' },
      ensureUploadDir: { type: 'boolean', description: 'Ensure the default Quark upload folder exists (default true).' },
      uploadDirName: { type: 'string', description: 'Folder name under the Quark default location (default 剪映AI成片).' },
    },
    output: textOutput,
    async execute(args) {
      const kind = args.kind || 'editor';
      const checks = [];
      let health = null;
      try {
        health = await workerRequest(cfg, '/v1/health', {}, 20000);
      } catch (e) {
        return JSON.stringify({
          ok: false, checks: [{ name: 'worker', ok: false, message: String(e?.message ?? e), userAction: '启动 Windows worker 与反向隧道后重试 qj_preflight' }],
          userAction: '启动 Windows worker 与反向隧道',
        }, null, 2);
      }
      checks.push({ name: 'worker', ok: Boolean(health.ok), detail: { mcp: health.mcp, toolCount: health.toolCount, diskFreeGB: health.diskFreeGB ?? null }, userAction: health.ok ? undefined : '启动 Windows worker 与反向隧道后重试' });
      const free = health.diskFreeBytes;
      if (typeof free === 'number' && free < 2 * 1024 * 1024 * 1024) {
        checks.push({ name: 'disk', ok: false, detail: { freeGB: health.diskFreeGB ?? null }, userAction: '清理 Windows 节点磁盘后重试' });
      } else {
        checks.push({ name: 'disk', ok: true, detail: { freeGB: health.diskFreeGB ?? null } });
      }
      try {
        const q = await callQuark(cfg, 'get-user-info', [], {}, 60000);
        const ok = Boolean(q.ok && q.result?.code === 0);
        checks.push({ name: 'quark', ok, detail: { nickname: q.result?.data?.userInfo?.nickname }, userAction: ok ? undefined : '在 Windows 节点重新授权夸克网盘（官方 Skill login）' });
      } catch (e) {
        checks.push({ name: 'quark', ok: false, message: String(e?.message ?? e), userAction: '在 Windows 节点重新授权夸克网盘' });
      }
      try {
        const r = await callJianying(cfg, 'get_jianying_state', { kind }, 60000);
        const text = r.result?.content?.map((c) => c.text).join('\n') ?? '';
        let st = null;
        try { st = JSON.parse(text); } catch { /* keep null */ }
        const ok = Boolean(st && (st.ready || st.agentFeatureEnabled));
        checks.push({
          name: 'jianying', ok,
          detail: st ? { ready: st.ready, agentReady: st.agentReady, agentFeatureEnabled: st.agentFeatureEnabled, projectName: st.projectName || null, note: st.ready ? undefined : '当前未打开工程，提交时会自动新建（正常）' } : { raw: text.slice(0, 200) },
          userAction: ok ? undefined : '打开剪映专业版并登录；若已有任务在进行请等待其完成',
        });
      } catch (e) {
        checks.push({ name: 'jianying', ok: false, message: String(e?.message ?? e), userAction: '打开剪映专业版并确认官方 MCP 可用' });
      }
      let uploadDir = null;
      if (args.ensureUploadDir !== false) {
        const folderName = args.uploadDirName || '剪映AI成片';
        try {
          const cf = await callQuark(cfg, 'create-folder', ['--dir-path', folderName], {}, 60000);
          const d = cf.result?.data ?? {};
          const basePath = d.full_path || '夸克网盘';
          uploadDir = { fid: d.fid ?? null, name: folderName, path: basePath.endsWith(folderName) ? basePath : `${basePath}/${folderName}` };
          checks.push({ name: 'uploadDir', ok: Boolean(d.fid), detail: uploadDir, userAction: d.fid ? undefined : '在夸克网盘手动创建上传目录后重试' });
        } catch (e) {
          checks.push({ name: 'uploadDir', ok: false, message: String(e?.message ?? e), userAction: '在夸克网盘手动创建上传目录后重试' });
        }
      }
      return JSON.stringify({ ok: checks.every((c) => c.ok), checks, uploadDir, worker: health }, null, 2);
    },
  }));

  ctx.tools.register(defineTool({
    name: 'qj_quark',
    description: 'Call the official Quark Drive CLI on the worker node (search/browse/download/upload/create-folder/share/get-user-info). Returns the CLI result and, for search/browse, the parsed full artifact items.',
    parameters: {
      command: { type: 'string', required: true, enum: QUARK_COMMANDS, description: 'Official Quark CLI subcommand.' },
      args: { type: 'array', items: { type: 'string' }, description: 'CLI arguments for that subcommand, e.g. ["--keyword","视频"] or ["--fid","..."].' },
      sessionInput: { type: 'string', description: 'Original user request text (verbatim) for the official CLI.' },
      sessionId: { type: 'string', description: 'Stable session id: <unix-seconds>-<6 alnum>.' },
      checkInstall: { type: 'boolean', description: 'Run the official install.sh check first (once per new user input).' },
      timeoutMs: { type: 'number', description: 'Timeout in ms (default 1800000).' },
    },
    output: textOutput,
    async execute(args) {
      try {
        const r = await callQuark(cfg, args.command, args.args ?? [], {
          sessionInput: args.sessionInput,
          sessionId: args.sessionId,
          checkInstall: args.checkInstall,
        }, args.timeoutMs ?? 1800000);
        return JSON.stringify(r, null, 2);
      } catch (e) { return friendlyError('quark', e); }
    },
  }));

  ctx.tools.register(defineTool({
    name: 'qj_jianying',
    description: 'Call the official Jianying MCP tool on the worker node (projects, AI editing tasks, polling, preview, export, confirmations). See the quark-jianying-bridge skill for the workflow.',
    parameters: {
      tool: { type: 'string', required: true, enum: JIANYING_TOOLS, description: 'Official Jianying MCP tool name.' },
      arguments: { type: 'object', additionalProperties: true, description: 'Arguments object for that MCP tool.' },
      timeoutMs: { type: 'number', description: 'Timeout in ms (default 300000).' },
    },
    output: textOutput,
    async execute(args) {
      try {
        const jyArgs = parseMaybeJson(args.arguments, {});
        if (!jyArgs || typeof jyArgs !== 'object' || Array.isArray(jyArgs)) {
          throw new Error('arguments must be a JSON object');
        }
        const r = await callJianying(cfg, args.tool, jyArgs, args.timeoutMs ?? 300000);
        return JSON.stringify(r, null, 2);
      } catch (e) { return friendlyError('jianying', e); }
    },
  }));

  ctx.tools.register(defineTool({
    name: 'qj_download',
    description: 'Start a background download batch on the worker node (serial, per-file retries, progress/speed/ETA) and wait up to waitMs. Updates a job as files complete. Returns a batchId for qj_wait_download if still running.',
    parameters: {
      fids: { type: 'array', items: { type: 'string' }, description: 'Quark file FIDs to download (sizes/names are taken from the job when possible).' },
      items: { type: 'array', items: { type: 'object', additionalProperties: true }, description: 'Optional array of {fid, name, size} to include sizes for ETA.' },
      jobId: { type: 'string', description: 'Optional job to update with downloaded paths.' },
      outputDir: { type: 'string', description: 'Windows directory on the worker (default D:\\QuarkJianying\\jobs\\<jobId|adhoc>\\source).' },
      sessionInput: { type: 'string', description: 'Original user request.' },
      sessionId: { type: 'string', description: 'Stable session id.' },
      checkInstall: { type: 'boolean', description: 'Run install.sh check before the first download.' },
      timeoutMs: { type: 'number', description: 'Per-file CLI timeout in ms (default 0 = no timeout, rely on retries).' },
      retries: { type: 'number', description: 'Per-file retries after failure (default 2, max 5).' },
      waitMs: { type: 'number', description: 'How long this call waits before returning partial progress (default 120000, max 600000).' },
    },
    output: textOutput,
    async execute(args) {
      try {
        const job = args.jobId ? await readJob(cfg, args.jobId) : null;
        let items;
        if (args.items) {
          items = parseMaybeJson(args.items, []);
          if (!Array.isArray(items)) items = [];
        } else {
          const fids = (args.fids || []).filter(Boolean);
          items = fids.map((fid) => {
            const src = job?.sources?.find((s) => s.fid === fid);
            return { fid, name: src?.name, size: src?.size };
          });
        }
        if (!items.length) throw new Error('fids or items required');
        const baseDir = args.outputDir || `D:\\QuarkJianying\\jobs\\${args.jobId || 'adhoc'}\\source`;
        const started = await workerRequest(cfg, '/v1/quark/downloads', {
          method: 'POST',
          body: JSON.stringify({
            items,
            outputDir: baseDir,
            sessionInput: args.sessionInput,
            sessionId: args.sessionId,
            checkInstall: Boolean(args.checkInstall),
            retries: args.retries ?? 2,
            timeoutMs: args.timeoutMs ?? 0,
          }),
        }, 30000);
        let batch = started.batch;
        const waitMs = Math.min(600000, Math.max(2000, args.waitMs ?? 120000));
        const deadline = Date.now() + waitMs;
        while (Date.now() < deadline && ['queued', 'running'].includes(batch.state)) {
          await sleep(2000);
          const st = await workerRequest(cfg, `/v1/quark/downloads/${encodeURIComponent(started.batchId)}`, {}, 15000);
          batch = st.batch;
          if (args.jobId) await applyDownloadBatchToJob(cfg, args.jobId, batch);
        }
        if (args.jobId) await applyDownloadBatchToJob(cfg, args.jobId, batch);
        const summary = summarizeBatch(batch);
        const pending = ['queued', 'running'].includes(summary.state);
        return JSON.stringify({
          ok: summary.state === 'completed',
          batchId: summary.batchId,
          state: summary.state,
          outputDir: summary.outputDir,
          items: summary.items,
          pending,
          next: pending ? `call qj_wait_download(batchId="${summary.batchId}")` : (summary.state === 'completed' ? 'proceed' : 'review_failed_items'),
        }, null, 2);
      } catch (e) { return friendlyError('download', e); }
    },
  }));

  ctx.tools.register(defineTool({
    name: 'qj_wait_download',
    description: 'Wait for a background Quark download batch started by qj_download. Returns progress, speed, ETA and per-file results; updates the job.',
    parameters: {
      batchId: { type: 'string', required: true, description: 'Batch id returned by qj_download.' },
      jobId: { type: 'string', description: 'Optional job to update.' },
      timeoutMs: { type: 'number', description: 'Max wait in ms (default 120000, max 600000).' },
    },
    output: textOutput,
    async execute(args) {
      try {
        let batch = null;
        const deadline = Date.now() + Math.min(600000, Math.max(2000, args.timeoutMs ?? 120000));
        while (Date.now() < deadline) {
          const st = await workerRequest(cfg, `/v1/quark/downloads/${encodeURIComponent(args.batchId)}`, {}, 15000);
          batch = st.batch;
          if (args.jobId) await applyDownloadBatchToJob(cfg, args.jobId, batch);
          if (!['queued', 'running'].includes(batch.state)) break;
          await sleep(2000);
        }
        if (!batch) batch = { batchId: args.batchId, state: 'unknown', items: [] };
        const summary = summarizeBatch(batch);
        const pending = ['queued', 'running'].includes(summary.state);
        return JSON.stringify({ ok: summary.state === 'completed', ...summary, pending, next: pending ? 'call qj_wait_download again' : (summary.state === 'completed' ? 'proceed' : 'review_failed_items') }, null, 2);
      } catch (e) { return friendlyError('wait_download', e); }
    },
  }));

  ctx.tools.register(defineTool({
    name: 'qj_publish',
    description: 'Upload finished files from the worker node back to Quark Drive. On failure it looks up the official upload list and resumes with record-id (up to 3 rounds). Optionally records the result into a job.',
    parameters: {
      files: { type: 'array', required: true, items: { type: 'string' }, description: 'Absolute local paths on the worker node.' },
      jobId: { type: 'string', description: 'Optional job to record the published output.' },
      parentFid: { type: 'string', description: 'Quark target folder FID; omit unless the user specified a folder.' },
      sessionInput: { type: 'string', description: 'Original user request.' },
      sessionId: { type: 'string', description: 'Stable session id.' },
      checkInstall: { type: 'boolean', description: 'Run install.sh check first.' },
      timeoutMs: { type: 'number', description: 'Timeout in ms (default 1800000).' },
    },
    output: textOutput,
    async execute(args) {
      try {
        const files = (args.files || []).filter(Boolean);
        if (!files.length) throw new Error('files is required');
        const baseArgs = (extra) => {
          const qargs = [...extra];
          if (args.parentFid) qargs.push('--parent-fid', String(args.parentFid));
          return qargs;
        };
        const opts = {
          sessionInput: args.sessionInput,
          sessionId: args.sessionId,
          checkInstall: Boolean(args.checkInstall),
        };
        const timeoutMs = args.timeoutMs ?? 1800000;
        let r = await callQuark(cfg, 'upload', baseArgs(files), opts, timeoutMs);
        let resumes = 0;
        const baseName = (p) => String(p).split(/[\\/]/).pop();
        while (!r.ok && resumes < 3) {
          resumes++;
          let listRes;
          try {
            listRes = await callQuark(cfg, 'upload', ['list'], { ...opts, checkInstall: false }, 120000);
          } catch { break; }
          const recs = Array.isArray(listRes.lists) ? listRes.lists : [];
          const targets = [];
          for (const file of files) {
            const bn = baseName(file);
            const matches = recs
              .filter((x) => x?.data?.fileName === bn && ['failed', 'paused', 'pending', 'uploading'].includes(String(x?.data?.state || '')))
              .sort((a, b) => Number(b?.data?.createdAt || 0) - Number(a?.data?.createdAt || 0));
            if (matches[0]?.data?.recordId) targets.push({ file, recordId: matches[0].data.recordId });
          }
          if (!targets.length) break;
          let last = r;
          for (const { file, recordId } of targets) {
            last = await callQuark(cfg, 'upload', ['resume', '--record-id', recordId, '--file-path', file], { ...opts, checkInstall: false }, timeoutMs);
            if (last.ok) break;
          }
          r = last;
        }
        if (args.jobId && r.ok) {
          try {
            const job = await readJob(cfg, args.jobId);
            const d = r.result?.data ?? {};
            const outputs = [...(job.outputs || []), {
              localFiles: files,
              quarkFids: d.fids ?? [],
              quarkPath: d.fullPath ?? '',
              uploadedAt: new Date().toISOString(),
            }];
            await writeJob(cfg, args.jobId, { ...job, outputs, stage: 'published', updatedAt: new Date().toISOString() });
          } catch { /* job update is best effort */ }
        }
        return JSON.stringify({ ...r, resumes }, null, 2);
      } catch (e) { return friendlyError('publish', e); }
    },
  }));

  ctx.tools.register(defineTool({
    name: 'qj_wait_task',
    description: 'Poll a Jianying task with the official heartbeat until it finishes, needs the user, or the timeout ends. Optionally updates a job stage. Returns a compact task summary.',
    parameters: {
      kind: { type: 'string', required: true, enum: ['editor', 'hub'], description: 'Task scene.' },
      taskId: { type: 'string', required: true, description: 'Task id from the submission receipt.' },
      jobId: { type: 'string', description: 'Optional job to update with stage and latest receipt fields.' },
      timeoutMs: { type: 'number', description: 'Max waiting time in ms (default 120000, max 600000).' },
    },
    output: textOutput,
    async execute(args) {
      try {
        const summary = await waitTask(cfg, args.kind, args.taskId, args.timeoutMs ?? 120000);
        if (args.jobId) {
          try {
            const job = await readJob(cfg, args.jobId);
            const computed = stageFromTask(summary);
            const stage = job.stage === 'published' ? 'published' : computed;
            await writeJob(cfg, args.jobId, {
              ...job,
              stage,
              error: stage === 'failed' ? (summary.lastMessage || 'jianying task failed') : null,
              jianying: {
                ...(job.jianying || {}),
                kind: args.kind,
                taskId: args.taskId,
                previewAction: summary.previewAction ?? job.jianying?.previewAction,
                lastMessage: summary.lastMessage ?? job.jianying?.lastMessage,
                cursor: summary.cursor ?? job.jianying?.cursor,
              },
              updatedAt: new Date().toISOString(),
            });
          } catch { /* job update is best effort */ }
        }
        return JSON.stringify(summary, null, 2);
      } catch (e) { return friendlyError('wait_task', e); }
    },
  }));

  ctx.tools.register(defineTool({
    name: 'qj_job_resume',
    description: 'Resume a job: query its Jianying task with the official heartbeat, update the job stage, and return the next action needed.',
    parameters: {
      jobId: { type: 'string', required: true, description: 'Job id.' },
      timeoutMs: { type: 'number', description: 'Max waiting time in ms (default 60000).' },
    },
    output: textOutput,
    async execute(args) {
      try {
        const job = await readJob(cfg, args.jobId);
        const jy = job.jianying;
        if (!jy?.taskId) {
          return JSON.stringify({
            jobId: job.jobId, stage: job.stage,
            nextAction: (job.stage === 'selected' || job.stage === 'downloaded') ? 'submit_to_jianying' : 'manual_review',
            job,
          }, null, 2);
        }
        const kind = jy.kind || (job.route === 'hub' ? 'hub' : 'editor');
        const summary = await waitTask(cfg, kind, jy.taskId, args.timeoutMs ?? 60000);
        const computedStage = stageFromTask(summary);
        const stage = job.stage === 'published' ? 'published' : computedStage;
        const updated = {
          ...job,
          stage,
          error: stage === 'failed' ? (summary.lastMessage || 'jianying task failed') : ((stage === 'completed' || stage === 'editing') ? null : job.error),
          jianying: {
            ...jy,
            previewAction: summary.previewAction ?? jy.previewAction,
            lastMessage: summary.lastMessage ?? jy.lastMessage,
            cursor: summary.cursor ?? jy.cursor,
          },
          updatedAt: new Date().toISOString(),
        };
        await writeJob(cfg, job.jobId, updated);
        let nextAction = 'wait_or_rewait';
        if (stage === 'published') nextAction = 'done';
        else if (stage === 'completed') nextAction = (job.outputs && job.outputs.length) ? 'done' : 'export';
        else if (stage === 'waiting_user') nextAction = 'ask_user_in_jianying';
        else if (stage === 'failed') nextAction = 'report_failure';
        else if (stage === 'cancelled') nextAction = 'report_cancelled';
        return JSON.stringify({ jobId: job.jobId, stage, nextAction, task: summary }, null, 2);
      } catch (e) { return friendlyError('resume', e); }
    },
  }));

  ctx.tools.register(defineTool({
    name: 'qj_job_create',
    description: 'Create a pipeline job record (mode, route, user-confirmed creative brief, selected sources). Returns the jobId used by later tools.',
    parameters: {
      mode: { type: 'string', required: true, enum: ['collection', 'per_video'], description: 'collection = one project for all selected videos; per_video = one project per video.' },
      route: { type: 'string', required: true, enum: ['editor', 'hub'], description: 'editor = AI multi-track editing of existing footage; hub = canvas generation.' },
      brief: { type: 'string', required: true, description: 'The user-confirmed creative brief (becomes user_request).' },
      briefConfirmed: { type: 'boolean', description: 'Set true only after the user explicitly confirmed the exact brief text.' },
      sources: { type: 'array', items: { type: 'object', additionalProperties: true }, description: 'Array of selected source records (fid, name, size, ...).' },
    },
    output: textOutput,
    async execute(args) {
      const now = new Date().toISOString();
      const stamp = now.replace(/[-:TZ.]/g, '').slice(0, 14);
      const jobId = `qj-${stamp}-${randomBytes(2).toString('hex')}`;
      const job = {
        jobId,
        mode: args.mode,
        route: args.route,
        brief: args.brief,
        briefConfirmed: Boolean(args.briefConfirmed),
        sources: parseMaybeJson(args.sources, []) ?? [],
        jianying: null,
        outputs: [],
        stage: 'selected',
        error: null,
        createdAt: now,
        updatedAt: now,
      };
      await writeJob(cfg, jobId, job);
      return JSON.stringify(job, null, 2);
    },
  }));

  ctx.tools.register(defineTool({
    name: 'qj_job_update',
    description: 'Update a job record with a shallow patch (stage, sources, jianying, outputs, error...).',
    parameters: {
      jobId: { type: 'string', required: true, description: 'Job id from qj_job_create.' },
      patch: { type: 'object', additionalProperties: true, required: true, description: 'Object of top-level fields to replace.' },
    },
    output: textOutput,
    async execute(args) {
      const job = await readJob(cfg, args.jobId);
      const patch = parseMaybeJson(args.patch, {}) ?? {};
      if (typeof patch !== 'object' || Array.isArray(patch)) throw new Error('patch must be an object');
      const next = { ...job, ...patch, jobId: job.jobId, createdAt: job.createdAt, updatedAt: new Date().toISOString() };
      await writeJob(cfg, args.jobId, next);
      return JSON.stringify(next, null, 2);
    },
  }));

  ctx.tools.register(defineTool({
    name: 'qj_job_get',
    description: 'Read one pipeline job record.',
    parameters: {
      jobId: { type: 'string', required: true, description: 'Job id.' },
    },
    output: textOutput,
    async execute(args) {
      return JSON.stringify(await readJob(cfg, args.jobId), null, 2);
    },
  }));

  ctx.tools.register(defineTool({
    name: 'qj_job_list',
    description: 'List recent pipeline jobs (newest first).',
    parameters: {
      limit: { type: 'number', description: 'Max jobs to return (default 20).' },
    },
    output: textOutput,
    async execute(args) {
      await mkdir(cfg.jobDir, { recursive: true });
      const files = (await readdir(cfg.jobDir)).filter((f) => f.endsWith('.json'));
      const jobs = [];
      for (const f of files) {
        try { jobs.push(JSON.parse(await readFile(join(cfg.jobDir, f), 'utf8'))); } catch { /* skip corrupt */ }
      }
      jobs.sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
      const limit = Math.max(1, Math.min(100, Number(args.limit) || 20));
      return JSON.stringify(jobs.slice(0, limit), null, 2);
    },
  }));
}
