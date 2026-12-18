// Grafana's HTTP API with the service account token: checking the connection and listing dashboards.
// Everything a report shows comes from the dashboard page itself (render.mjs).
export class GrafanaError extends Error {}

export function grafanaClient({ url, token }) {
  const base = String(url || '').trim().replace(/\/+$/, '');
  if (!/^https?:\/\/[^\s/]+/i.test(base)) throw new GrafanaError('Enter Grafana\'s address, for example http://grafana:3000.');
  if (!token) throw new GrafanaError('Paste a service account token.');
  async function api(path) {
    let r;
    try {
      r = await fetch(base + path, { headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' }, redirect: 'manual', signal: AbortSignal.timeout(15000) });
    } catch (e) {
      throw new GrafanaError(`Cannot reach Grafana at ${base} (${e.cause?.code || e.name}). From inside the container, use the address the container can see, such as http://grafana:3000.`);
    }
    if (r.status === 401) throw new GrafanaError('Grafana did not accept the token. Create a new service account token and paste it again.');
    if (r.status >= 300 && r.status < 400) throw new GrafanaError(`Grafana redirected the request to ${r.headers.get('location') || 'another page'}. Check the address, including any sub-path Grafana is served from.`);
    if (r.status === 403) throw Object.assign(new GrafanaError('The token has no access to this.'), { forbidden: true });
    if (!r.ok) throw new GrafanaError(`Grafana answered ${r.status} to ${path}.`);
    const type = r.headers.get('content-type') || '';
    if (!type.includes('json')) throw new GrafanaError(`${base} answered with a web page, not Grafana's API. Check the address.`);
    return r.json();
  }
  return {
    base,
    async check() {
      const settings = await api('/api/frontend/settings');
      const org = await api('/api/org');
      const dashboards = await api('/api/search?type=dash-db&limit=5000');
      let admin = false;
      try { await api('/api/org/users?perpage=1'); admin = true; } catch (e) { if (!e.forbidden) throw e; }
      const version = settings.buildInfo?.version || null;
      const major = Number(String(version).split('.')[0]);
      const minor = Number(String(version).split('.')[1]);
      return {
        version, edition: settings.buildInfo?.edition || null, orgId: org.id, orgName: org.name, dashboards: dashboards.length,
        admin, supported: !(major < 11 || (major === 11 && minor < 3)),
      };
    },
    async search(query = '') {
      const list = await api(`/api/search?type=dash-db&limit=300&query=${encodeURIComponent(query)}`);
      return list.map(d => ({ uid: d.uid, title: d.title, folder: d.folderTitle || '', tags: d.tags || [] }));
    },
    async find(uid) {
      const list = await api(`/api/search?dashboardUIDs=${encodeURIComponent(uid)}`);
      const d = list.find(x => x.uid === uid);
      return d ? { uid: d.uid, title: d.title, folder: d.folderTitle || '' } : null;
    },
    // For a dashboard whose page was refused. Grafana 11 remembers for a minute what a token may open, so one made within
    // that minute opens a little later. Any other answer than a refusal is left to the page.
    async waitUntilAllowed(uid, { patience = 65000, every = 2000 } = {}) {
      for (const end = Date.now() + patience; ; await new Promise(r => setTimeout(r, every))) {
        const refused = await api(`/api/dashboards/uid/${encodeURIComponent(uid)}`).then(() => false, e => !!e.forbidden);
        if (!refused) return;
        if (Date.now() >= end) throw new GrafanaError('Grafana does not let the token open this dashboard. Give its service account the Viewer role, or permission to view the dashboard\'s folder.');
      }
    },
  };
}
