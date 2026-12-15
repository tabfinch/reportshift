// Mail goes out through the customer's own SMTP server.
import nodemailer from 'nodemailer';
import { strings, fill } from './i18n.mjs';
import { PRODUCT } from './product.mjs';

export function smtpProblem(smtp) {
  if (!smtp.host) return 'Enter the SMTP server.';
  if (!(Number(smtp.port) > 0 && Number(smtp.port) < 65536)) return 'Enter the SMTP port, usually 587, 465 or 25.';
  if (!/^[^\s@]+@[^\s@]+$/.test(smtp.fromAddress || '')) return 'Enter the address reports are sent from.';
  return null;
}

function transport(smtp) {
  return nodemailer.createTransport({
    host: smtp.host,
    port: Number(smtp.port),
    secure: smtp.security === 'tls',
    requireTLS: smtp.security === 'starttls',
    ignoreTLS: smtp.security === 'none',
    auth: smtp.user ? { user: smtp.user, pass: smtp.password } : undefined,
    tls: { rejectUnauthorized: !smtp.allowInvalidCert },
    connectionTimeout: 20000,
    greetingTimeout: 15000,
    socketTimeout: 60000,
  });
}

export function parseAddresses(text) {
  return [...new Set(String(text || '').split(/[\s,;]+/).map(s => s.trim()).filter(Boolean))];
}

export function badAddresses(list) {
  return list.filter(a => !/^[^\s@<>()"]+@[^\s@<>()"]+\.[^\s@<>()"]+$/.test(a));
}

const esc = s => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

// The message around the attachments: the schedule's own text, or a short default in the report's language.
export function composeMessage({ lang, report, period, value, dashboard, subject, message, files, accent, madeWith }) {
  const t = strings(lang);
  const values = { report, period, value: value ?? '', dashboard };
  const subj = fill(subject || (value ? '{report} · {value} · {period}' : '{report} · {period}'), values).replace(/\s+·\s+·/g, ' ·').trim();
  const body = message ? fill(message, values) : `${t.greeting}\n\n${fill(t.attached, values)}`;
  const list = files.map(f => `${f.filename} (${Math.max(1, Math.round(f.content.length / 1024))} KB)`);
  const text = `${body}\n\n${t.files}:\n${list.map(l => `- ${l}`).join('\n')}\n\n-- \n${t.signature}${madeWith ? `\n${t.madeWith}: ${PRODUCT.site}` : ''}\n`;
  const html = `<!doctype html><html><body style="margin:0;padding:24px;background:#ffffff;font-family:-apple-system,'Segoe UI',Helvetica,Arial,sans-serif;font-size:14px;line-height:1.55;color:#1A1F26">
<div style="max-width:560px">
<div style="height:3px;width:40px;background:${/^#[0-9a-f]{6}$/i.test(accent || '') ? accent : '#2B4C6F'};margin-bottom:20px"></div>
${body.split(/\n{2,}/).map(p => `<p style="margin:0 0 14px">${esc(p).replace(/\n/g, '<br>')}</p>`).join('\n')}
<p style="margin:20px 0 6px;color:#5B6470;font-size:13px">${esc(t.files)}</p>
<ul style="margin:0;padding-left:18px;color:#1A1F26;font-size:13px">${list.map(l => `<li>${esc(l)}</li>`).join('')}</ul>
<p style="margin:28px 0 0;color:#8A919B;font-size:12px">${esc(t.signature)}${madeWith ? ` ${esc(t.madeWith)}: <a href="${PRODUCT.site}" style="color:#8A919B">${PRODUCT.site.replace(/^https:\/\//, '')}</a>` : ''}</p>
</div></body></html>`;
  return { subject: subj, text, html };
}

export async function sendMail(smtp, { to, cc, subject, text, html, attachments = [] }) {
  const from = smtp.fromName ? { name: smtp.fromName, address: smtp.fromAddress } : smtp.fromAddress;
  const info = await transport(smtp).sendMail({ from, to, cc: cc && cc.length ? cc : undefined, subject, text, html, attachments });
  return { messageId: info.messageId, accepted: info.accepted, rejected: info.rejected };
}

export async function verifySmtp(smtp) {
  await transport(smtp).verify();
}
