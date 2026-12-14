// Minimaler SMTP-Client ohne Abhängigkeiten: implizites TLS (Port 465) oder STARTTLS, AUTH PLAIN/LOGIN.
// Zugangsdaten kommen ausschließlich aus Umgebungsvariablen und werden nie gespeichert oder protokolliert.
import net from 'node:net';
import tls from 'node:tls';
import { randomBytes } from 'node:crypto';

const LOCAL = new Set(['localhost', '127.0.0.1', '::1']);

/** SMTP-Konfiguration aus der Umgebung; null, wenn kein Versand eingerichtet ist. */
export function smtpConfig(env = process.env) {
  if (!env.SMTP_HOST || !env.SMTP_FROM) return null;
  const port = Number(env.SMTP_PORT ?? 587), secure = env.SMTP_SECURE ? env.SMTP_SECURE === '1' : port === 465;
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('SMTP_PORT muss zwischen 1 und 65535 liegen.');
  if (!/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(env.SMTP_FROM)) throw new Error('SMTP_FROM muss eine E-Mail-Adresse sein.');
  return { host: env.SMTP_HOST, port, secure, user: env.SMTP_USER ?? '', pass: env.SMTP_PASS ?? '', from: env.SMTP_FROM, name: env.SMTP_FROM_NAME ?? '',
    // Unverschlüsselt nur gegen einen lokalen Relay (z. B. Testserver). Für entfernte Server ist TLS Pflicht.
    allowPlain: LOCAL.has(env.SMTP_HOST) && env.SMTP_ALLOW_PLAIN === '1' };
}

const header = value => String(value).replace(/[\r\n]+/g, ' ').trim();
const encodeWord = value => /^[\x20-\x7e]*$/.test(value) ? value : `=?UTF-8?B?${Buffer.from(value, 'utf8').toString('base64')}?=`;
const base64 = data => Buffer.from(data).toString('base64').replace(/.{1,76}/g, '$&\r\n');
const quote = value => `"${value.replace(/["\\]/g, '\\$&')}"`;

/** RFC-5322-Nachricht mit Text und Anhängen (multipart/mixed). */
export function buildMessage({ from, fromName = '', to, subject, text, attachments = [], date = new Date(), domain = 'localhost' }) {
  const boundary = `kontor-${randomBytes(12).toString('hex')}`;
  const sender = fromName ? `${encodeWord(header(fromName)) === header(fromName) ? quote(header(fromName)) : encodeWord(header(fromName))} <${header(from)}>` : header(from);
  const lines = [
    `From: ${sender}`, `To: ${header(to)}`, `Subject: ${encodeWord(header(subject))}`, `Date: ${date.toUTCString().replace('GMT', '+0000')}`,
    `Message-ID: <${randomBytes(16).toString('hex')}@${domain}>`, 'MIME-Version: 1.0', `Content-Type: multipart/mixed; boundary="${boundary}"`, '',
    `--${boundary}`, 'Content-Type: text/plain; charset=utf-8', 'Content-Transfer-Encoding: base64', '', base64(String(text).replace(/\r?\n/g, '\r\n')),
  ];
  for (const file of attachments) {
    const name = header(file.name).replace(/["\\]/g, '_');
    lines.push(`--${boundary}`, `Content-Type: ${file.type}; name="${name}"`, 'Content-Transfer-Encoding: base64', `Content-Disposition: attachment; filename="${name}"`, '', base64(file.data));
  }
  lines.push(`--${boundary}--`, '');
  return lines.join('\r\n');
}

/** Liest SMTP-Antworten (auch mehrzeilige) von einem Socket. */
function reader(socket) {
  let buffer = '', waiting = null, failure = null; const queue = [];
  const flush = () => {
    while (waiting) {
      const lines = buffer.split('\r\n'), end = lines.findIndex(line => /^\d{3} /.test(line) || /^\d{3}$/.test(line));
      if (end === -1) return;
      const reply = lines.slice(0, end + 1); buffer = lines.slice(end + 1).join('\r\n');
      const resolve = waiting; waiting = null; resolve({ code: Number(reply.at(-1).slice(0, 3)), lines: reply });
      if (queue.length) waiting = queue.shift();
    }
  };
  const onData = chunk => { buffer += chunk.toString('utf8'); if (buffer.length > 65536) socket.destroy(new Error('SMTP-Antwort zu lang.')); flush(); };
  socket.on('data', onData);
  socket.on('error', error => { failure = error; });
  return {
    next: () => new Promise((resolve, reject) => {
      if (failure) return reject(failure);
      const settle = reply => { socket.off('close', onClose); resolve(reply); };
      const onClose = () => reject(failure ?? new Error('SMTP-Verbindung wurde geschlossen.'));
      socket.once('close', onClose);
      if (waiting) queue.push(settle); else { waiting = settle; flush(); }
    }),
    detach: () => socket.off('data', onData),
  };
}

/** Sendet eine Nachricht. Wirft bei jedem Fehler; Protokolldetails enthalten nie das Passwort. */
export async function sendMail(config, { to, subject, text, attachments = [] }, { timeout = 20000 } = {}) {
  const connect = options => new Promise((resolve, reject) => {
    const socket = config.secure ? tls.connect({ host: config.host, port: config.port, servername: config.host, ...options }) : net.connect({ host: config.host, port: config.port });
    socket.setTimeout(timeout, () => socket.destroy(new Error('Zeitüberschreitung beim Mailserver.')));
    socket.once(config.secure ? 'secureConnect' : 'connect', () => resolve(socket)); socket.once('error', reject);
  });
  let socket = await connect(), replies = reader(socket);
  const write = line => socket.write(`${line}\r\n`);
  const expect = async (codes, step) => { const reply = await replies.next(); if (!codes.includes(reply.code)) throw new Error(`Mailserver lehnt ${step} ab (${reply.code}).`); return reply; };
  const command = async (line, codes, step) => { write(line); return expect(codes, step); };
  try {
    await expect([220], 'die Verbindung');
    let hello = await command(`EHLO ${config.domain ?? 'localhost'}`, [250], 'EHLO');
    let encrypted = config.secure;
    if (!encrypted && hello.lines.some(l => /^250[ -]STARTTLS/i.test(l))) {
      await command('STARTTLS', [220], 'STARTTLS');
      replies.detach();
      socket = await new Promise((resolve, reject) => { const upgraded = tls.connect({ socket, servername: config.host }, () => resolve(upgraded)); upgraded.once('error', reject); });
      socket.setTimeout(timeout, () => socket.destroy(new Error('Zeitüberschreitung beim Mailserver.')));
      replies = reader(socket); encrypted = true;
      hello = await command(`EHLO ${config.domain ?? 'localhost'}`, [250], 'EHLO');
    }
    if (!encrypted && !config.allowPlain) throw new Error('Der Mailserver bietet keine Verschlüsselung an. Versand abgebrochen.');
    if (config.user) {
      const auth = hello.lines.find(l => /^250[ -]AUTH/i.test(l)) ?? '';
      if (/\bPLAIN\b/i.test(auth)) await command(`AUTH PLAIN ${Buffer.from(`\0${config.user}\0${config.pass}`).toString('base64')}`, [235], 'die Anmeldung');
      else if (/\bLOGIN\b/i.test(auth)) { await command('AUTH LOGIN', [334], 'die Anmeldung'); await command(Buffer.from(config.user).toString('base64'), [334], 'die Anmeldung'); await command(Buffer.from(config.pass).toString('base64'), [235], 'die Anmeldung'); }
      else throw new Error('Der Mailserver bietet kein unterstütztes Anmeldeverfahren an.');
    }
    await command(`MAIL FROM:<${header(config.from)}>`, [250], 'den Absender');
    await command(`RCPT TO:<${header(to)}>`, [250, 251], 'den Empfänger');
    await command('DATA', [354], 'DATA');
    const message = buildMessage({ from: config.from, fromName: config.name, to, subject, text, attachments, domain: config.from.split('@')[1] });
    socket.write(message.replace(/^\./gm, '..') + '\r\n.\r\n');
    await expect([250], 'die Nachricht');
    await command('QUIT', [221], 'QUIT').catch(() => {});
  } finally { socket.end(); }
}
