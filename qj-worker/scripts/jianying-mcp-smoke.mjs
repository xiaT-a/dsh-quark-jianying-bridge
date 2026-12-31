// Smoke test for the official Jianying MCP connector (@capcut/jianying-mcp).
// Spawns the connector over stdio, performs MCP initialize, lists tools,
// then calls the read-only list_projects tool.
import { spawn } from 'node:child_process';

const PKG = '@capcut/jianying-mcp@latest';
const child = spawn(
  'cmd.exe',
  ['/d', '/c', 'npx', '-y', '--registry=https://registry.npmjs.org/', PKG],
  { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true },
);

let buf = '';
let stderr = '';
const pending = new Map();
let nextId = 1;

function send(method, params) {
  const id = nextId++;
  const msg = { jsonrpc: '2.0', id, method, params };
  child.stdin.write(JSON.stringify(msg) + '\n');
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
  });
}
function notify(method, params) {
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n');
}

child.stdout.on('data', (chunk) => {
  buf += chunk.toString('utf8');
  let idx;
  while ((idx = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, idx).trim();
    buf = buf.slice(idx + 1);
    if (!line) continue;
    let msg;
    try { msg = JSON.parse(line); } catch { continue; }
    if (msg.id !== undefined && pending.has(msg.id)) {
      const p = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) p.reject(new Error(JSON.stringify(msg.error)));
      else p.resolve(msg.result);
    }
  }
});
child.stderr.on('data', (c) => { stderr += c.toString('utf8'); });

function withTimeout(promise, ms, label) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`timeout waiting for ${label}`)), ms);
    promise.then((v) => { clearTimeout(t); resolve(v); }, (e) => { clearTimeout(t); reject(e); });
  });
}

const out = {};
try {
  const init = await withTimeout(
    send('initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'dsh-smoke', version: '0.0.1' },
    }),
    180000,
    'initialize',
  );
  out.serverInfo = init.serverInfo;
  out.instructions = typeof init.instructions === 'string' ? init.instructions.slice(0, 300) : undefined;
  notify('notifications/initialized', {});

  const tl = await withTimeout(send('tools/list', {}), 60000, 'tools/list');
  out.toolCount = tl.tools?.length ?? 0;
  out.toolNames = (tl.tools ?? []).map((t) => t.name);

  const lp = await withTimeout(
    send('tools/call', { name: 'list_projects', arguments: {} }),
    120000,
    'tools/call list_projects',
  );
  out.listProjects = lp;
} catch (e) {
  out.error = String(e?.message ?? e);
} finally {
  try { child.stdin.end(); } catch {}
  try { child.kill(); } catch {}
}
out.stderrTail = stderr.slice(-1500);
console.log(JSON.stringify(out, null, 2));
process.exit(out.error ? 1 : 0);
