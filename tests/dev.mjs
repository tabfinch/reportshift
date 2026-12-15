// For working on the window: Grafana with the fixture dashboard, a local SMTP server and ReportShift, set up and
// left running until Ctrl+C. Mail that ReportShift sends is listed here as it arrives.
//
//   node tests/dev.mjs [version] [--fresh] [--free] [--sample]
//     --fresh   nothing set up: the window starts at "choose a password"
//     --free    no licence: the free plan
//     --sample  two realistic reports already saved
//
// The window is at http://localhost:8686 (PORT to change), password "reportshift-dev".
import { startGrafana } from './support/grafana.mjs';
import { startSmtpSink } from './support/smtp.mjs';
import { startReportShift } from './support/reportshift.mjs';

const args = process.argv.slice(2);
const version = args.find(a => !a.startsWith('--')) || '12.4.17';
const fresh = args.includes('--fresh');
const PASSWORD = 'reportshift-dev';

const grafana = await startGrafana(version, { port: Number(process.env.GRAFANA_PORT || 3041) });
const sink = await startSmtpSink();
const now = Date.now();
const rs = await startReportShift({
  env: { PORT: process.env.PORT || '8686' },
  seed: args.includes('--free') ? null : { license: { key: 'DEV-LICENCE-KEY-7F3A', activationId: null, status: 'granted', checkedAt: now, okAt: now, expiresAt: null } },
});
if (!fresh) {
  const { api } = rs;
  await api('POST', '/api/setup', { password: PASSWORD });
  await api('POST', '/api/grafana/test', { url: grafana.url, token: grafana.token, save: true });
  await api('PUT', '/api/settings/mail', { host: '127.0.0.1', port: sink.port, security: 'none', fromName: 'Northpeak reports', fromAddress: 'reports@northpeak.example' });
  await api('PUT', '/api/settings/branding', { company: 'Northpeak Managed IT', accent: '#1E5A7A' });
  await api('PUT', '/api/settings/defaults', { tz: 'Europe/Warsaw', lang: 'en-GB', alertsTo: 'ops@northpeak.example' });
  if (args.includes('--sample')) {
    const dashboard = { uid: 'client-service', title: 'Client service overview', folder: 'Client reporting', time: { from: 'now-7d', to: 'now' } };
    await api('POST', '/api/schedules', {
      name: 'Monthly service report', dashboard, range: { preset: 'prevmonth' }, vars: { region: ['$__all'] },
      split: { variable: 'client', fallback: 'skip', entries: [
        { value: 'Halden & Moss', to: 'anna.kowalczyk@halden-moss.example' },
        { value: 'Oakline Dental', to: 'it@oakline-dental.example, practice.manager@oakline-dental.example' },
        { value: 'Brightwater Logistics', to: 'ops@brightwater.example' },
        { value: 'Kestrel Foods', to: '' },
      ] },
      attach: { pdf: true, data: 'xlsx' }, when: { freq: 'monthly', monthDay: 1, at: '07:00', tz: 'Europe/Warsaw' },
    });
    await api('POST', '/api/schedules', {
      name: 'Weekly board summary', dashboard, range: { preset: 'prevweek' }, vars: { client: ['Halden & Moss'], region: ['$__all'] },
      to: 'board@northpeak.example', cc: 'finance@northpeak.example', attach: { pdf: true, data: 'none' },
      when: { freq: 'weekly', days: [1], at: '08:00', tz: 'Europe/Warsaw' },
    });
  }
}
let seen = 0;
setInterval(() => {
  for (; seen < sink.messages.length; seen++) {
    const m = sink.messages[seen];
    console.log(`mail to ${m.to.join(', ')}: "${m.subject}" ${m.attachments.map(a => `${a.filename} (${Math.round(a.content.length / 1024)} KB)`).join(', ')}`);
  }
}, 1000);
// With --fresh these are what the window's settings need: Grafana's address and a Viewer token, then the mail server.
console.log(`Grafana ${version}: ${grafana.url}`);
console.log(`  Viewer service account token: ${grafana.token}`);
console.log(`Mail server: host 127.0.0.1, port ${sink.port}, security none, no user name or password`);
console.log(`ReportShift: ${rs.base}${fresh ? ' (not set up)' : `  password: ${PASSWORD}`}`);
const stop = async () => { await rs.stop(); await sink.close(); await grafana.stop(); process.exit(0); };
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
