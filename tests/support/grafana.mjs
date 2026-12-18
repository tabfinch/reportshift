// Starts a real Grafana OSS release from its official archive for the tests: no Docker needed. The archive is
// downloaded once into a cache folder (GRAFANA_CACHE, default <temp>/reportshift-grafana) and checked against
// the SHA-256 that grafana.com publishes. Each start gets a fresh data folder, the TestData data source, the
// fixture dashboards and a Viewer service account token, as a customer would set it up.
import { spawn, execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { createWriteStream, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { pipeline } from 'node:stream/promises';
import { Readable } from 'node:stream';

const HERE = dirname(fileURLToPath(import.meta.url));
const FIXTURES = join(HERE, '..', 'fixtures');
export const CACHE = process.env.GRAFANA_CACHE || join(tmpdir(), 'reportshift-grafana');
const ARCH = process.arch === 'arm64' ? 'arm64' : 'amd64';

function platform() {
  if (process.platform === 'win32') return { os: 'win', exe: 'grafana.exe' };
  if (process.platform === 'linux') return { os: 'linux', exe: 'grafana' };
  if (process.platform === 'darwin') return { os: 'darwin', exe: 'grafana' };
  throw new Error('No Grafana build for ' + process.platform);
}

async function download(version) {
  const { os } = platform();
  const res = await fetch(`https://grafana.com/api/grafana/versions/${version}/packages`);
  if (!res.ok) throw new Error(`grafana.com has no packages for ${version} (${res.status})`);
  const pkg = (await res.json()).items.find(p => p.os === os && p.arch === ARCH && p.url.endsWith('.tar.gz'));
  if (!pkg) throw new Error(`No ${os} ${ARCH} archive for Grafana ${version}`);
  mkdirSync(CACHE, { recursive: true });
  const file = join(CACHE, `grafana_${version}_${os}_${ARCH}.tar.gz`);
  if (!existsSync(file)) {
    console.log(`  downloading Grafana ${version} (${pkg.url})`);
    const r = await fetch(pkg.url);
    if (!r.ok) throw new Error(`Download failed: ${r.status}`);
    await pipeline(Readable.fromWeb(r.body), createWriteStream(file + '.part'));
    execFileSync(process.platform === 'win32' ? 'cmd' : 'mv', process.platform === 'win32' ? ['/c', 'move', '/y', file + '.part', file] : [file + '.part', file]);
  }
  const sha = createHash('sha256').update(readFileSync(file)).digest('hex');
  if (sha !== pkg.sha256) { rmSync(file); throw new Error(`Checksum mismatch for Grafana ${version}`); }
  return file;
}

export async function grafanaHome(version) {
  const dir = join(CACHE, version);
  const find = () => existsSync(dir) && readdirSync(dir).map(d => join(dir, d)).find(d => existsSync(join(d, 'bin', platform().exe)));
  let home = find();
  if (!home) {
    const archive = await download(version);
    mkdirSync(dir, { recursive: true });
    // Windows has its own tar; another one first in the PATH (Git's) takes the drive letter for a host name.
    const tar = process.platform === 'win32' ? join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe') : 'tar';
    execFileSync(tar, ['-xzf', archive, '-C', dir]);
    home = find();
  }
  if (!home) throw new Error(`Grafana ${version} did not unpack into ${dir}`);
  return home;
}

async function waitFor(fn, ms, what) {
  const end = Date.now() + ms;
  let last;
  while (Date.now() < end) {
    try { const v = await fn(); if (v) return v; } catch (e) { if (e.fatal) throw e; last = e; }
    await new Promise(r => setTimeout(r, 500));
  }
  throw new Error(`Timed out waiting for ${what}${last ? ': ' + last.message : ''}`);
}

// subPath: served from there, with a public address this machine cannot reach, as behind a company's reverse proxy.
export async function startGrafana(version, { port, subPath = '' }) {
  const home = await grafanaHome(version);
  const work = mkdtempSync(join(tmpdir(), `rs-grafana-${version}-`));
  const prov = join(work, 'provisioning');
  for (const d of ['datasources', 'dashboards', 'plugins', 'alerting', 'notifiers', 'access-control']) mkdirSync(join(prov, d), { recursive: true });
  for (const d of ['data', 'logs', 'plugins']) mkdirSync(join(work, d), { recursive: true });
  writeFileSync(join(prov, 'datasources', 'testdata.yaml'), [
    'apiVersion: 1', 'datasources:', '  - name: TestData', '    type: grafana-testdata-datasource', '    uid: testdata', '    access: proxy', '    isDefault: true', '',
  ].join('\n'));
  writeFileSync(join(prov, 'dashboards', 'fixtures.yaml'), [
    'apiVersion: 1', 'providers:', '  - name: fixtures', '    folder: Client reporting', '    type: file', '    disableDeletion: true',
    '    options:', `      path: ${JSON.stringify(join(FIXTURES, 'dashboards'))}`, '',
  ].join('\n'));
  const password = randomBytes(9).toString('base64url');
  writeFileSync(join(work, 'custom.ini'), [
    '[server]', 'http_addr = 127.0.0.1', `http_port = ${port}`,
    ...(subPath ? [`root_url = https://grafana.example.invalid${subPath}/`, 'serve_from_sub_path = true'] : []),
    '[paths]', `data = ${join(work, 'data')}`, `logs = ${join(work, 'logs')}`, `plugins = ${join(work, 'plugins')}`, `provisioning = ${prov}`,
    '[security]', 'admin_user = admin', `admin_password = ${password}`,
    '[analytics]', 'reporting_enabled = false', 'check_for_updates = false', 'check_for_plugin_updates = false', 'feedback_links_enabled = false',
    '[news]', 'news_feed_enabled = false',
    '[plugins]', 'preinstall_disabled = true',
    '[users]', 'default_theme = light',
    '[log]', 'mode = file', 'level = warn',
  ].join('\n'));
  const bin = join(home, 'bin', platform().exe);
  const proc = spawn(bin, ['server', '--homepath', home, '--config', join(work, 'custom.ini')], { cwd: home, stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '';
  proc.stdout.on('data', d => { output += d; });
  proc.stderr.on('data', d => { output += d; });
  const url = `http://127.0.0.1:${port}${subPath}`;
  const basic = 'Basic ' + Buffer.from(`admin:${password}`).toString('base64');
  const stop = async () => {
    if (proc.exitCode == null) {
      // On Windows killing grafana.exe leaves its plugin processes (gpx_*) running: end the whole tree.
      if (process.platform === 'win32') { try { execFileSync('taskkill', ['/pid', String(proc.pid), '/T', '/F'], { stdio: 'ignore' }); } catch { /* already gone */ } }
      else proc.kill();
      await new Promise(r => { proc.once('exit', r); setTimeout(r, 5000); });
    }
    try { rmSync(work, { recursive: true, force: true }); } catch { /* Windows may hold the log file a moment longer */ }
  };
  try {
    await waitFor(async () => {
      if (proc.exitCode != null) throw Object.assign(new Error(`Grafana ${version} exited with code ${proc.exitCode}`), { fatal: true });
      return (await fetch(url + '/api/health')).ok;
    }, 180000, `Grafana ${version} to start`);
    await waitFor(async () => {
      const r = await fetch(url + '/api/search?type=dash-db', { headers: { Authorization: basic } });
      return r.ok && (await r.json()).length > 0;
    }, 60000, 'the fixture dashboards');
    const api = async (path, body) => {
      const r = await fetch(url + path, { method: 'POST', headers: { Authorization: basic, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      if (!r.ok) throw new Error(`${path}: ${r.status} ${await r.text()}`);
      return r.json();
    };
    const sa = await api('/api/serviceaccounts', { name: 'reportshift', role: 'Viewer' });
    const { key } = await api(`/api/serviceaccounts/${sa.id}/tokens`, { name: 'reportshift' });
    return { version, url, token: key, basic, stop, output: () => output };
  } catch (e) {
    await stop();
    throw new Error(`${e.message}\n${output.slice(-2000)}`);
  }
}
