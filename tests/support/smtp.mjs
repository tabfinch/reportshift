// A small SMTP server for the tests: accepts every message (no TLS, no login), keeps it in memory and splits it
// into its MIME parts, so a test can read the subject, the text and the attachments that ReportShift sent.
import net from 'node:net';

function unfold(head) {
  const headers = {};
  for (const line of head.replace(/\r\n[ \t]+/g, ' ').split('\r\n')) {
    const i = line.indexOf(':');
    if (i > 0) headers[line.slice(0, i).trim().toLowerCase()] = line.slice(i + 1).trim();
  }
  return headers;
}

function quotedPrintable(text) {
  const bytes = [];
  const s = text.replace(/=\r?\n/g, '');
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '=' && /^[0-9A-F]{2}$/i.test(s.slice(i + 1, i + 3))) { bytes.push(parseInt(s.slice(i + 1, i + 3), 16)); i += 2; }
    else bytes.push(...Buffer.from(s[i], 'utf8'));
  }
  return Buffer.from(bytes);
}

// "=?UTF-8?Q?…?=" and "=?UTF-8?B?…?=" words in headers such as the subject.
export function decodeWords(value) {
  return String(value || '').replace(/\?=\s+=\?/g, '?==?').replace(/=\?([^?]+)\?([BQ])\?([^?]*)\?=/gi, (m, charset, enc, data) => (
    enc.toUpperCase() === 'B' ? Buffer.from(data, 'base64') : quotedPrintable(data.replace(/_/g, ' '))
  ).toString('utf8'));
}

function decodeBody(body, encoding = '') {
  const e = encoding.toLowerCase();
  if (e === 'base64') return Buffer.from(body.replace(/\s+/g, ''), 'base64');
  if (e === 'quoted-printable') return quotedPrintable(body);
  return Buffer.from(body, 'utf8');
}

function parsePart(raw) {
  const split = raw.indexOf('\r\n\r\n');
  const headers = unfold(split < 0 ? raw : raw.slice(0, split));
  const body = split < 0 ? '' : raw.slice(split + 4);
  const type = headers['content-type'] || 'text/plain';
  const boundary = /boundary="?([^";]+)"?/i.exec(type)?.[1];
  if (/^multipart\//i.test(type) && boundary) {
    const parts = body.split(`--${boundary}`).slice(1).filter(p => !p.startsWith('--')).map(p => parsePart(p.replace(/^\r\n/, '').replace(/\r\n$/, '')));
    return { headers, type, parts };
  }
  return { headers, type, content: decodeBody(body, headers['content-transfer-encoding']) };
}

function leaves(part) {
  return part.parts ? part.parts.flatMap(leaves) : [part];
}

export function parseMessage(raw) {
  const root = parsePart(raw);
  const all = leaves(root);
  const filename = p => {
    const d = `${p.headers['content-disposition'] || ''}; ${p.type}`;
    const star = /filename\*=(?:utf-8|UTF-8)''([^;]+)/.exec(d);
    if (star) return decodeURIComponent(star[1]);
    const plainName = /(?:file)?name="?([^";]+)"?/i.exec(d);
    return plainName ? decodeWords(plainName[1]) : null;
  };
  const attachments = all.filter(p => /attachment/i.test(p.headers['content-disposition'] || '')).map(p => ({ filename: filename(p), type: p.type.split(';')[0], content: p.content }));
  const text = all.find(p => /^text\/plain/i.test(p.type) && !/attachment/i.test(p.headers['content-disposition'] || ''));
  const html = all.find(p => /^text\/html/i.test(p.type));
  return {
    subject: decodeWords(root.headers.subject),
    headers: root.headers,
    text: text ? text.content.toString('utf8') : '',
    html: html ? html.content.toString('utf8') : '',
    attachments,
  };
}

export async function startSmtpSink() {
  const messages = [];
  let waiters = [];
  const server = net.createServer(sock => {
    sock.setEncoding('utf8');
    let buf = '';
    let inData = false;
    let envelope = { from: null, to: [] };
    const reply = s => sock.write(`${s}\r\n`);
    reply('220 sink.test ESMTP');
    sock.on('error', () => {});
    sock.on('data', chunk => {
      buf += chunk;
      for (;;) {
        if (inData) {
          const end = buf.indexOf('\r\n.\r\n');
          if (end < 0) return;
          const raw = buf.slice(0, end).replace(/\r\n\.\./g, '\r\n.');
          buf = buf.slice(end + 5);
          inData = false;
          messages.push({ ...envelope, receivedAt: Date.now(), raw, ...parseMessage(raw) });
          envelope = { from: null, to: [] };
          reply('250 OK');
          const ready = waiters;
          waiters = [];
          for (const w of ready) w();
          continue;
        }
        const i = buf.indexOf('\r\n');
        if (i < 0) return;
        const line = buf.slice(0, i);
        buf = buf.slice(i + 2);
        const cmd = line.slice(0, 4).toUpperCase();
        if (cmd === 'EHLO') reply('250-sink.test\r\n250-8BITMIME\r\n250-SMTPUTF8\r\n250 SIZE 104857600');
        else if (cmd === 'HELO') reply('250 sink.test');
        else if (cmd === 'MAIL') { envelope.from = /<([^>]*)>/.exec(line)?.[1] ?? null; reply('250 OK'); }
        else if (cmd === 'RCPT') { envelope.to.push(/<([^>]*)>/.exec(line)?.[1]); reply('250 OK'); }
        else if (cmd === 'DATA') { inData = true; reply('354 End data with <CR><LF>.<CR><LF>'); }
        else if (cmd === 'RSET') { envelope = { from: null, to: [] }; reply('250 OK'); }
        else if (cmd === 'NOOP') reply('250 OK');
        else if (cmd === 'QUIT') { reply('221 Bye'); sock.end(); }
        else reply('502 Command not implemented');
      }
    });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return {
    port: server.address().port,
    messages,
    // Resolves with the messages that match once there are `count` of them, or fails after `ms`.
    async waitFor(match, count = 1, ms = 120000) {
      const end = Date.now() + ms;
      for (;;) {
        const found = messages.filter(match);
        if (found.length >= count) return found;
        const left = end - Date.now();
        if (left <= 0) throw new Error(`Expected ${count} message(s), got ${found.length} within ${Math.round(ms / 1000)} s`);
        await new Promise(r => { const t = setTimeout(r, Math.min(left, 1000)); waiters.push(() => { clearTimeout(t); r(); }); });
      }
    },
    close: () => new Promise(r => server.close(r)),
  };
}
