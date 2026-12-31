// qj-worker: exposes the official Jianying MCP (stdio) as a small authenticated
// HTTP API so a controller on another machine can drive it. Runs on the same
// Windows/macOS machine as Jianying Pro.
//
// Env:
//   QJ_PORT         default 18080
//   QJ_HOST         default 127.0.0.1
//   QJ_TOKEN        bearer token; generated into worker-token.txt when absent
//   QJ_MCP_CMD      default: cmd.exe /d /c npx -y --registry=... @capcut/jianying-mcp@latest
//   QJ_TOOL_TIMEOUT default 180000 ms
//   QJ_QUARK_SKILL_DIR default: ~/.dsh/skills/quarkclouddrive (official Quark skill)
//   QJ_GIT_BASH     path to Git Bash used for the skill's install.sh check

import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync, existsSync, statfsSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.QJ_PORT || 18080);
const HOST = process.env.QJ_HOST || '127.0.0.1';
const TOOL_TIMEOUT = Number(process.env.QJ_TOOL_TIMEOUT || 180000);

// Curated allowlist: everything needed for projects/tasks/export/confirmations.
const ALLOW = new Set((process.env.QJ_ALLOW_TOOLS || [
  'list_projects', 'get_jianying_state', 'get_jianying_installation',
  'create_project', 'open_project', 'create_and_submit_task',
  'open_and_submit_task', 'resume_open_and_submit_task', 'submit_task',
  'get_task', 'cancel_task', 'preview_video', 'preview_export_artifact',
  'export_video', 'respond_interaction', 'show_task_interaction',
  'get_jianying_login_state', 'get_agent_sessions', 'switch_agent_session',
  'find_nodes', 'set_editor_window_layout', 'set_assistant',
  'interaction_card_action', 'video_card_action', 'video_card_player',
  'get_deeplink', 'claim_invite_reward',
].join(',')).split(',').map((s) => s.trim()).filter(Boolean));

function loadToken() {
  if (process.env.QJ_TOKEN) return process.env.QJ_TOKEN;
  const file = join(HERE, 'worker-token.txt');
  if (existsSync(file)) return readFileSync(file, 'utf8').trim();
  const token = randomBytes(24).toString('hex');
  writeFileSync(file, token, { mode: 0o600 });
  return token;
}
const TOKEN = loadToken();

function log(...args) {
  process.stderr.write(`[${new Date().toISOString()}] ${args.join(' ')}\n`);
}

// ---- MCP stdio client -------------------------------------------------------
class McpClient {
  constructor() {
    this.pending = new Map();
    this.nextId = 1;
    this.buf = '';
    this.info = null;
    this.tools = [];
    this.ready = false;
    this.proc = null;
    this.stopping = false;
  }

  start() {
    const cmd = process.env.QJ_MCP_CMD || 'cmd.exe';
    const args = process.env.QJ_MCP_CMD
      ? []
      : ['/d', '/c', 'npx', '-y', '--registry=https://registry.npmjs.org/', '@capcut/jianying-mcp@latest'];
    log(`starting MCP: ${cmd} ${args.join(' ')}`);
    this.proc = spawn(cmd, args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    this.proc.stdout.on('data', (chunk) => this.onData(chunk));
    this.proc.stderr.on('data', (chunk) => log(`mcp stderr: ${chunk.toString('utf8').trim()}`));
    this.proc.on('exit', (code, signal) => {
      log(`MCP exited code=${code} signal=${signal}`);
      this.ready = false;
      for (const { reject } of this.pending.values()) reject(new Error('MCP process exited'));
      this.pending.clear();
      if (!this.stopping) {
        log('restarting MCP in 3s');
        setTimeout(() => { this.init().catch((e) => log(`MCP restart failed: ${e?.message ?? e}`)); }, 3000);
      }
    });
  }

  onData(chunk) {
    this.buf += chunk.toString('utf8');
    let idx;
    while ((idx = this.buf.indexOf('\n')) >= 0) {
      const line = this.buf.slice(0, idx).trim();
      this.buf = this.buf.slice(idx + 1);
      if (!line) continue;
      let msg;
      try { msg = JSON.parse(line); } catch { continue; }
      if (msg.id !== undefined && this.pending.has(msg.id)) {
        const p = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) p.reject(new Error(JSON.stringify(msg.error)));
        else p.resolve(msg.result);
      }
    }
  }

  request(method, params, timeout = TOOL_TIMEOUT) {
    if (!this.proc || !this.proc.stdin.writable) {
      return Promise.reject(new Error('MCP stdin not writable'));
    }
    const id = this.nextId++;
    this.proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`timeout waiting for ${method}`));
      }, timeout);
      this.pending.set(id, {
        resolve: (v) => { clearTimeout(timer); resolve(v); },
        reject: (e) => { clearTimeout(timer); reject(e); },
      });
    });
  }

  notify(method, params) {
    if (this.proc?.stdin.writable) {
      this.proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n');
    }
  }

  async init() {
    this.start();
    const init = await this.request('initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'qj-worker', version: '0.1.0' },
    }, 180000);
    this.info = init.serverInfo ?? null;
    this.notify('notifications/initialized', {});
    const tl = await this.request('tools/list', {}, 60000);
    this.tools = tl.tools ?? [];
    this.ready = true;
    log(`MCP ready: ${this.info?.name} ${this.info?.version}, tools=${this.tools.length}`);
  }

  async call(tool, args) {
    if (!this.ready) throw new Error('MCP not ready');
    if (!ALLOW.has(tool)) throw new Error(`tool not allowed: ${tool}`);
    return this.request('tools/call', { name: tool, arguments: args ?? {} });
  }
}

const mcp = new McpClient();

// ---- Quark official CLI bridge ---------------------------------------------
const QUARK_SKILL_DIR = process.env.QJ_QUARK_SKILL_DIR
  || join(process.env.USERPROFILE || '', '.dsh', 'skills', 'quarkclouddrive');
const QUARK_CLI = join(QUARK_SKILL_DIR, 'scripts', 'quark-drive.cjs');
const GIT_BASH = process.env.QJ_GIT_BASH
  || ['D:\\Program Files\\Git\\bin\\bash.exe', 'C:\\Program Files\\Git\\bin\\bash.exe', 'C:\\Program Files\\Git\\usr\\bin\\bash.exe']
    .find((p) => existsSync(p)) || 'bash';
const QUARK_ALLOW = new Set([
  'search', 'browse', 'download', 'upload', 'create-folder', 'share', 'get-user-info',
]);

function toGitBashPath(p) {
  return '/' + p[0].toLowerCase() + p.slice(2).replace(/\\/g, '/');
}

function runProcess(cmd, args, opts = {}) {
  return new Promise((resolve) => {
    const p = spawn(cmd, args, {
      cwd: opts.cwd,
      env: { ...process.env, ...(opts.env || {}) },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let stdout = '';
    let stderr = '';
    let lineBuf = '';
    p.stdout.on('data', (c) => {
      const s = c.toString('utf8');
      stdout += s;
      if (opts.onLine) {
        lineBuf += s;
        let idx;
        while ((idx = lineBuf.indexOf('\n')) >= 0) {
          const line = lineBuf.slice(0, idx).trim();
          lineBuf = lineBuf.slice(idx + 1);
          if (!line) continue;
          try { opts.onLine(JSON.parse(line)); } catch { /* ignore non-JSON */ }
        }
      }
    });
    p.stderr.on('data', (c) => { stderr += c.toString('utf8'); });
    const timeoutMs = opts.timeout === undefined ? 1800000 : Number(opts.timeout);
    let timer = null;
    if (timeoutMs > 0) {
      timer = setTimeout(() => {
        try { p.kill(); } catch {}
        resolve({ code: -1, stdout, stderr: stderr + '\ntimeout' });
      }, timeoutMs);
    }
    p.on('error', (e) => { if (timer) clearTimeout(timer); resolve({ code: -1, stdout, stderr: String(e) }); });
    p.on('close', (code) => { if (timer) clearTimeout(timer); resolve({ code: code ?? -1, stdout, stderr }); });
  });
}

function parseNdjson(text) {
  const out = [];
  for (const line of text.split(/\r?\n/)) {
    const s = line.trim();
    if (!s) continue;
    try { out.push(JSON.parse(s)); } catch { /* non-JSON progress text */ }
  }
  return out;
}

async function runQuark(body, opts = {}) {
  const command = String(body.command || '');
  if (!QUARK_ALLOW.has(command)) throw new Error(`quark command not allowed: ${command}`);
  if (!existsSync(QUARK_CLI)) throw new Error(`Quark CLI not found: ${QUARK_CLI}`);

  // The official CLI only runs inside a recognized agent host. DSH exposes
  // DSH_HOME; fall back to the default location when started by a scheduler.
  const env = { DSH_HOME: process.env.DSH_HOME || join(process.env.USERPROFILE || '', '.dsh') };
  let updated = false;

  if (body.checkInstall) {
    const chk = await runProcess(
      GIT_BASH,
      ['-lc', `cd '${toGitBashPath(QUARK_SKILL_DIR)}' && bash scripts/install.sh`],
      { env, timeout: 180000 },
    );
    for (const j of parseNdjson(chk.stdout).reverse()) {
      if (j.type === 'install_result') { updated = Boolean(j.updated && j.success); break; }
    }
    if (chk.code !== 0) {
      return { ok: false, stage: 'install_check', exitCode: chk.code, stderr: chk.stderr.slice(-800) };
    }
  }

  const argv = [QUARK_CLI, command, ...(Array.isArray(body.args) ? body.args.map(String) : [])];
  if (body.sessionInput) argv.push('--session-input', String(body.sessionInput));
  if (body.sessionId) argv.push('--session-id', String(body.sessionId));
  if (updated) argv.push('--skill-updated');

  const r = await runProcess(process.execPath, argv, {
    cwd: QUARK_SKILL_DIR,
    env,
    timeout: body.timeoutMs === 0 ? 0 : (Number(body.timeoutMs) || 1800000),
    onLine: opts.onLine,
  });
  const lines = parseNdjson(r.stdout);
  const result = [...lines].reverse().find((j) => j.type === 'result') ?? null;
  const artifact = [...lines].reverse().find((j) => j.type === 'artifact') ?? null;
  const lists = lines.filter((j) => j.type === 'list');
  let artifactItems = null;
  const fp = artifact?.data?.file_path;
  if (fp && existsSync(fp)) {
    artifactItems = parseNdjson(readFileSync(fp, 'utf8'));
  }
  return {
    ok: r.code === 0 && (!result || result.code === 0),
    exitCode: r.code,
    result,
    artifact: artifact ? { path: fp, itemCount: artifactItems?.length ?? 0 } : null,
    artifactItems,
    lists,
    stderr: r.stderr.slice(-800),
  };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- Async download batches -------------------------------------------------
const downloadBatches = new Map();
let downloadQueue = Promise.resolve();

function publicDownloadBatch(batch) {
  return {
    batchId: batch.batchId,
    state: batch.state,
    outputDir: batch.outputDir,
    startedAt: batch.startedAt,
    updatedAt: batch.updatedAt,
    items: (batch.items || []).map((i) => ({
      fid: i.fid,
      name: i.name ?? i.fileName ?? null,
      state: i.state,
      bytes: i.bytes ?? 0,
      total: i.total ?? i.size ?? null,
      percent: i.percent ?? 0,
      speedBps: i.speedBps ? Math.round(i.speedBps) : 0,
      etaSec: i.etaSec ?? null,
      fileName: i.fileName ?? null,
      filePath: i.filePath ?? null,
      attempts: i.attempts ?? 0,
      error: i.error ?? null,
    })),
  };
}

function startDownloadBatch(body) {
  const batchId = `dl-${Date.now().toString(36)}-${randomBytes(3).toString('hex')}`;
  const rawItems = Array.isArray(body.items)
    ? body.items
    : (Array.isArray(body.fids) ? body.fids.map((fid) => ({ fid })) : []);
  const items = rawItems.filter((i) => i && i.fid).map((i) => ({
    fid: String(i.fid),
    name: i.name ?? null,
    size: Number(i.size) || null,
    state: 'pending',
    bytes: 0,
    total: Number(i.size) || null,
    percent: 0,
    speedBps: 0,
    etaSec: null,
    fileName: null,
    filePath: null,
    attempts: 0,
    error: null,
  }));
  const batch = {
    batchId,
    state: 'queued',
    outputDir: body.outputDir || 'D:\\QuarkJianying\\downloads',
    items,
    startedAt: null,
    updatedAt: new Date().toISOString(),
    cancel: false,
    retries: Math.max(0, Math.min(5, Number(body.retries ?? 2))),
    timeoutMs: body.timeoutMs === undefined ? 0 : Number(body.timeoutMs),
    sessionInput: body.sessionInput,
    sessionId: body.sessionId,
    checkInstall: Boolean(body.checkInstall),
  };
  downloadBatches.set(batchId, batch);
  downloadQueue = downloadQueue
    .then(() => runDownloadBatch(batch))
    .catch((e) => log(`download batch ${batchId} crashed: ${e?.message ?? e}`));
  return batch;
}

async function runDownloadBatch(batch) {
  batch.state = 'running';
  batch.startedAt = new Date().toISOString();
  batch.updatedAt = batch.startedAt;
  let checkPending = batch.checkInstall;

  for (const item of batch.items) {
    if (batch.cancel) { item.state = 'cancelled'; continue; }
    item.state = 'downloading';
    item.attempts = 0;
    item.error = null;
    item.bytes = 0;
    item.percent = 0;
    let success = false;

    for (let attempt = 0; attempt <= batch.retries && !success; attempt++) {
      item.attempts = attempt + 1;
      item._lt = null;
      item._lb = 0;
      const body = {
        command: 'download',
        args: ['--fid', item.fid, '--output-dir', batch.outputDir],
        sessionInput: batch.sessionInput,
        sessionId: batch.sessionId,
        checkInstall: checkPending,
        timeoutMs: batch.timeoutMs,
      };
      checkPending = false;
      try {
        const r = await runQuark(body, {
          onLine: (j) => {
            if (j.type !== 'progress' || !j.data) return;
            const cur = Number(j.data.current) || 0;
            const tot = Number(j.data.total) || 0;
            const now = Date.now();
            if (!item._lt) { item._lt = now; item._lb = cur; }
            else if (now - item._lt >= 1000) {
              const dt = (now - item._lt) / 1000;
              const sp = (cur - item._lb) / dt;
              if (sp > 0) {
                item.speedBps = sp;
                if (tot > 0) item.etaSec = Math.max(0, Math.round((tot - cur) / sp));
              }
              item._lt = now;
              item._lb = cur;
            }
            item.bytes = cur;
            if (tot > 0) {
              item.total = tot;
              item.percent = Math.min(100, Math.round((cur / tot) * 100));
            }
            item.state = 'downloading';
          },
        });
        if (r.ok) {
          const d = r.result?.data ?? {};
          item.state = 'completed';
          item.percent = 100;
          item.fileName = d.fileName ?? item.fileName ?? item.name ?? null;
          item.filePath = d.filePath ?? null;
          try { if (item.filePath && existsSync(item.filePath)) item.bytes = statSync(item.filePath).size; } catch { /* keep progress bytes */ }
          item.speedBps = 0;
          item.etaSec = 0;
          item.error = null;
          success = true;
        } else {
          item.error = r.result?.msg || r.stderr?.slice(-300) || 'download failed';
          item.state = 'retrying';
          if (attempt < batch.retries) await sleep(4000);
        }
      } catch (e) {
        item.error = String(e?.message ?? e);
        item.state = 'retrying';
        if (attempt < batch.retries) await sleep(4000);
      }
      delete item._lt;
      delete item._lb;
    }
    if (!success) item.state = 'failed';
    batch.updatedAt = new Date().toISOString();
  }
  if (batch.items.every((i) => i.state === 'completed')) batch.state = 'completed';
  else if (batch.cancel) batch.state = 'cancelled';
  else batch.state = 'failed';
  batch.updatedAt = new Date().toISOString();
  log(`download batch ${batch.batchId} finished: ${batch.state}`);
}

// ---- HTTP API ---------------------------------------------------------------
function send(res, code, body) {
  const data = JSON.stringify(body);
  res.writeHead(code, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(data),
  });
  res.end(data);
}

function readBody(req, limit = 2 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) { reject(new Error('body too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); }
      catch (e) { reject(new Error(`invalid json: ${e.message}`)); }
    });
    req.on('error', reject);
  });
}

function authed(req) {
  const h = req.headers.authorization || '';
  const m = /^Bearer\s+(.+)$/i.exec(h);
  return Boolean(m && m[1] === TOKEN);
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
  try {
    if (req.method === 'GET' && url.pathname === '/v1/health') {
      let diskFreeBytes = null;
      try {
        const s = statfsSync('D:\\');
        diskFreeBytes = Number(s.bavail) * Number(s.bsize);
      } catch {
        try {
          const s = statfsSync(process.env.USERPROFILE || '.');
          diskFreeBytes = Number(s.bavail) * Number(s.bsize);
        } catch { /* disk info unavailable */ }
      }
      return send(res, 200, {
        ok: mcp.ready,
        mcp: mcp.info,
        toolCount: mcp.tools.length,
        platform: process.platform,
        node: process.version,
        uptimeSec: Math.round(process.uptime()),
        diskFreeBytes,
        diskFreeGB: diskFreeBytes === null ? null : Math.round(diskFreeBytes / 1e9),
      });
    }
    if (!authed(req)) return send(res, 401, { error: 'unauthorized' });

    if (req.method === 'GET' && url.pathname === '/v1/tools') {
      return send(res, 200, {
        tools: mcp.tools.map((t) => ({
          name: t.name,
          description: t.description,
          inputSchema: t.inputSchema,
        })),
      });
    }
    if (req.method === 'POST' && url.pathname === '/v1/call') {
      const body = await readBody(req);
      if (!body || typeof body.tool !== 'string') {
        return send(res, 400, { error: 'tool is required' });
      }
      const started = Date.now();
      const result = await mcp.call(body.tool, body.arguments);
      log(`call ${body.tool} ok in ${Date.now() - started}ms`);
      return send(res, 200, { ok: true, result });
    }
    if (req.method === 'POST' && url.pathname === '/v1/quark') {
      const body = await readBody(req);
      const started = Date.now();
      const result = await runQuark(body);
      log(`quark ${body.command} ok=${result.ok} in ${Date.now() - started}ms`);
      return send(res, 200, result);
    }
    if (req.method === 'POST' && url.pathname === '/v1/quark/downloads') {
      const body = await readBody(req);
      const batch = startDownloadBatch(body);
      return send(res, 200, { batchId: batch.batchId, batch: publicDownloadBatch(batch) });
    }
    if (req.method === 'GET' && url.pathname.startsWith('/v1/quark/downloads/')) {
      const id = decodeURIComponent(url.pathname.split('/').pop() || '');
      const batch = downloadBatches.get(id);
      if (!batch) return send(res, 404, { error: 'download batch not found' });
      return send(res, 200, { batchId: batch.batchId, batch: publicDownloadBatch(batch) });
    }
    if (req.method === 'POST' && url.pathname.startsWith('/v1/quark/downloads/') && url.pathname.endsWith('/cancel')) {
      const id = decodeURIComponent(url.pathname.split('/').slice(-2)[0] || '');
      const batch = downloadBatches.get(id);
      if (!batch) return send(res, 404, { error: 'download batch not found' });
      batch.cancel = true;
      batch.updatedAt = new Date().toISOString();
      return send(res, 200, { batchId: batch.batchId, batch: publicDownloadBatch(batch) });
    }
    return send(res, 404, { error: 'not found' });
  } catch (e) {
    log(`request failed: ${e?.message ?? e}`);
    return send(res, 500, { error: String(e?.message ?? e) });
  }
});

server.listen(PORT, HOST, () => {
  log(`qj-worker listening on http://${HOST}:${PORT} (token ${TOKEN.slice(0, 6)}…)`);
});

process.on('SIGINT', () => { mcp.stopping = true; try { mcp.proc?.kill(); } catch {} server.close(() => process.exit(0)); });
process.on('SIGTERM', () => { mcp.stopping = true; try { mcp.proc?.kill(); } catch {} server.close(() => process.exit(0)); });

await mcp.init();
