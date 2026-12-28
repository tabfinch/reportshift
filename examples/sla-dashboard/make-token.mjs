// Runs once, before ReportShift starts: asks the Grafana of this example for a token that can only view dashboards, and
// leaves it in the file that GRAFANA_TOKEN_FILE names. For your own Grafana, create the service account in its window.
import { existsSync, writeFileSync } from 'node:fs';

const FILE = process.env.GRAFANA_TOKEN_FILE;
const GRAFANA = process.env.GRAFANA_URL;
const headers = { Authorization: `Basic ${btoa('admin:admin')}`, 'Content-Type': 'application/json' };

async function api(path, body) {
  const r = await fetch(GRAFANA + path, { headers, method: body ? 'POST' : 'GET', body: body && JSON.stringify(body) });
  if (!r.ok) throw new Error(`Grafana answered ${r.status} to ${path}: ${await r.text()}`);
  return r.json();
}

if (!existsSync(FILE)) {
  for (let tries = 0; !(await fetch(`${GRAFANA}/api/health`).then(r => r.ok, () => false)); tries++) {
    if (tries === 90) throw new Error(`Grafana did not start at ${GRAFANA} within three minutes.`);
    await new Promise(resolve => setTimeout(resolve, 2000));
  }
  const { serviceAccounts } = await api('/api/serviceaccounts/search?query=reportshift');
  const account = serviceAccounts[0] || await api('/api/serviceaccounts', { name: 'reportshift', role: 'Viewer' });
  const { key } = await api(`/api/serviceaccounts/${account.id}/tokens`, { name: `reportshift-${Date.now()}` });
  writeFileSync(FILE, key, { mode: 0o600 });
}
