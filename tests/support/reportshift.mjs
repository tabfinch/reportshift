// Starts ReportShift's server the way the container does (its own process, a data folder, a port) and talks to
// its API the way the window does: a session cookie and the X-ReportShift header on every change.
// With REPORTSHIFT_IMAGE set, the server is that Docker image instead, on the host's network (Linux), so the same
// tests check the container itself.
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, mkdirSync, chmodSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import net from 'node:net';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

export function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
  });
}

// seed: settings written to the data folder before the first start (for example a licence record).
export async function startReportShift({ seed = null, env = {}, dataDir = null } = {}) {
  const dir = dataDir || mkdtempSync(join(tmpdir(), 'rs-data-'));
  mkdirSync(dir, { recursive: true });
  if (seed) writeFileSync(join(dir, 'reportshift.json'), JSON.stringify(seed, null, 2));
  const port = env.PORT ? Number(env.PORT) : await freePort();
  const image = process.env.REPORTSHIFT_IMAGE;
  const container = `reportshift-test-${port}`;
  let proc;
  if (image) {
    // The container's user is not the one running the tests: the data folder must be writable for it.
    chmodSync(dir, 0o777);
    if (seed) chmodSync(join(dir, 'reportshift.json'), 0o666);
    const vars = { PORT: String(port), HOST: '127.0.0.1', ...env };
    proc = spawn('docker', ['run', '--rm', '--name', container, '--network', 'host', '-v', `${dir}:/data`,
      ...Object.entries(vars).flatMap(([k, v]) => ['-e', `${k}=${v}`]), image], { stdio: ['ignore', 'pipe', 'pipe'] });
  } else {
    proc = spawn(process.execPath, [join(ROOT, 'src', 'server.mjs')], {
      cwd: ROOT,
      env: { ...process.env, DATA_DIR: dir, PORT: String(port), HOST: '127.0.0.1', ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  }
  let output = '';
  proc.stdout.on('data', d => { output += d; });
  proc.stderr.on('data', d => { output += d; });
  const base = `http://127.0.0.1:${port}`;
  const end = Date.now() + (image ? 60000 : 20000);
  for (;;) {
    if (proc.exitCode != null) throw new Error(`ReportShift exited: ${output}`);
    try { if ((await fetch(`${base}/healthz`)).ok) break; } catch { /* not listening yet */ }
    if (Date.now() > end) { proc.kill(); throw new Error(`ReportShift did not start: ${output}`); }
    await new Promise(r => setTimeout(r, 200));
  }
  let cookie = '';
  // Returns the parsed JSON, or { pdf, headers } for a PDF answer; throws with the server's own message.
  async function api(method, path, body, { headers = {}, raw = false } = {}) {
    const r = await fetch(base + path, {
      method,
      headers: { 'Content-Type': 'application/json', 'X-ReportShift': '1', ...(cookie ? { Cookie: cookie } : {}), ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const set = r.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0].endsWith('=') ? '' : set.split(';')[0];
    if (raw) return r;
    const type = r.headers.get('content-type') || '';
    const data = type.includes('json') ? await r.json() : Buffer.from(await r.arrayBuffer());
    if (!r.ok) throw Object.assign(new Error(`${method} ${path} → ${r.status}: ${data.error || data}`), { status: r.status, data });
    return type.includes('json') ? data : { body: data, headers: r.headers };
  }
  return {
    base, port, dataDir: dir, api,
    output: () => output,
    stop: async () => {
      if (image) spawnSync('docker', ['stop', '-t', '5', container]);
      if (proc.exitCode == null) { proc.kill(); await new Promise(r => { proc.once('exit', r); setTimeout(r, 3000); }); }
      if (!dataDir) try { rmSync(dir, { recursive: true, force: true }); } catch { /* a file still held by the process that has just ended */ }
    },
  };
}
