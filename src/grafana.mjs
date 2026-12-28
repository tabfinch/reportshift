// Grafana's HTTP API with the service account token: checking the connection and listing dashboards.
// Everything a report shows comes from the dashboard page itself (render.mjs).
import https from 'node:https';

export class GrafanaError extends Error {}

// Node's fetch has no switch for a certificate that no public authority signed, so a Grafana whose certificate the
// person chose to accept is asked through node:https.
function getAccepting(url, { headers, signal }) {
  return new Promise((resolve, reject) => {
    https.get(url, { headers, signal, rejectUnauthorized: false }, res => {
      const parts = [];
      res.on('data', c => parts.push(c));
      res.on('error', reject);
      res.on('end', () => resolve(new Response(parts.length ? Buffer.concat(parts) : null, {
        status: res.statusCode, headers: Object.entries(res.headers).map(([k, v]) => [k, String(v)]),
      })));
    }).on('error', reject);
  });
}

// Why Grafana did not answer, and what to change. The code of the network error stays in the message for a search.
function unreachable(base, code) {
  if (/CERT|UNABLE_TO|SELF_SIGNED/.test(code)) {
    return `The certificate of ${base} is not trusted (${code}). If this is your own Grafana, with a certificate no public authority signed, tick “Accept a self-signed certificate” in Settings → Grafana and test again.`;
  }
  if (/WRONG_VERSION_NUMBER|EPROTO|SSL/.test(code)) return `${base} does not answer over HTTPS (${code}). Try the address with http:// in front.`;
  const { hostname } = new URL(base);
  if (process.env.REPORTSHIFT_CONTAINER && /^(localhost|127(\.\d+){3}|\[::1\])$/i.test(hostname)) {
    return `Cannot reach Grafana at ${base} (${code}): inside a container, ${hostname} is the container itself. Grafana in the same Compose project: use its service name, such as http://grafana:3000. Grafana on this machine: use the machine's own address, or ${base.replace(hostname, 'host.docker.internal')} if the container was started with --add-host=host.docker.internal:host-gateway.`;
  }
  if (/ENOTFOUND|EAI_AGAIN/.test(code)) return `Cannot find ${hostname} (${code}). The name must be one that ReportShift's container can look up: a service of the same Docker network, or a name from your DNS.`;
  if (base.startsWith('http:') && /UND_ERR_SOCKET|ECONNRESET/.test(code)) return `Grafana at ${base} closed the connection (${code}). If it is served over HTTPS, use the address with https:// in front.`;
  return `Cannot reach Grafana at ${base} (${code}). From inside the container, use the address the container can see, such as http://grafana:3000.`;
}

export function grafanaClient({ url, token, allowInvalidCert = false }) {
  const base = String(url || '').trim().replace(/\/+$/, '');
  if (!/^https?:\/\/[^\s/]+/i.test(base)) throw new GrafanaError('Enter Grafana\'s address, for example http://grafana:3000.');
  if (!token) throw new GrafanaError('Paste a service account token.');
  const get = allowInvalidCert && /^https:/i.test(base) ? getAccepting : fetch;
  async function api(path) {
    let r;
    try {
      r = await get(base + path, { headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' }, redirect: 'manual', signal: AbortSignal.timeout(15000) });
    } catch (e) {
      throw new GrafanaError(unreachable(base, e.cause?.code || e.code || e.name));
    }
    if (r.status === 401) throw new GrafanaError('Grafana did not accept the token. Create a new service account token and paste it again.');
    if (r.status >= 300 && r.status < 400) throw new GrafanaError(`Grafana redirected the request to ${r.headers.get('location') || 'another page'}. Check the address, including any sub-path Grafana is served from.`);
    if (r.status === 403) throw Object.assign(new GrafanaError('The token has no access to this.'), { forbidden: true });
    // What Go's web server, Grafana's own, says to plain HTTP on its HTTPS port.
    if (r.status === 400 && base.startsWith('http:') && /HTTPS server/.test(await r.text())) throw new GrafanaError(`${base} expects HTTPS. Use the address with https:// in front.`);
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
