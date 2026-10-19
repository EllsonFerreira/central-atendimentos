// Envio de e-mails pela API do Brevo (plano grátis: 300 e-mails/dia).
// Usado para avisar as equipes de Qualidade e Desenvolvimento quando um ticket é encaminhado a elas.
const db = require('./db');

const API = 'https://api.brevo.com/v3';
const fail = (status, message) => Object.assign(new Error(message), { status });

async function config() {
  const fromEnv = !!process.env.BREVO_API_KEY;
  return {
    key: process.env.BREVO_API_KEY || (await db.getSetting('mail_api_key')) || '',
    senderEmail: process.env.MAIL_SENDER_EMAIL || (await db.getSetting('mail_sender_email')) || '',
    senderName: process.env.MAIL_SENDER_NAME || (await db.getSetting('mail_sender_name')) || 'Central de Atendimentos',
    fromEnv,
  };
}

async function isConfigured() {
  const c = await config();
  return !!(c.key && c.senderEmail);
}

async function call(path, key, init = {}) {
  const res = await fetch(API + path, {
    ...init,
    headers: { 'api-key': key, accept: 'application/json', 'content-type': 'application/json', ...(init.headers || {}) },
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    const msg = body.message || `HTTP ${res.status}`;
    throw fail(res.status === 401 ? 400 : 502, res.status === 401 ? 'Chave da API do Brevo inválida.' : `Brevo: ${msg}`);
  }
  return res.status === 204 ? {} : res.json().catch(() => ({}));
}

// Salva a configuração e confere a chave na conta do Brevo.
async function save({ key, senderEmail, senderName }) {
  const current = await config();
  const k = String(key || '').trim() || current.key;
  const email = String(senderEmail || '').trim().toLowerCase();
  if (!k) throw fail(400, 'Informe a chave da API do Brevo.');
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw fail(400, 'Informe um e-mail remetente válido (o mesmo confirmado no Brevo).');
  const account = await call('/account', k, { method: 'GET' });
  if (!current.fromEnv && String(key || '').trim()) await db.setSetting('mail_api_key', k);
  await db.setSetting('mail_sender_email', email);
  await db.setSetting('mail_sender_name', String(senderName || '').trim().slice(0, 80) || 'Central de Atendimentos');
  return { account: account.email || account.companyName || 'conta Brevo' };
}

// to: [{ email, name }]
async function send({ to, subject, html, text }) {
  const c = await config();
  if (!c.key || !c.senderEmail) throw fail(400, 'Envio de e-mails não configurado (Configurações → E-mails).');
  const recipients = to.filter((r) => r && r.email).map((r) => ({ email: r.email, name: r.name || undefined }));
  if (!recipients.length) return { sent: 0 };
  await call('/smtp/email', c.key, {
    method: 'POST',
    body: JSON.stringify({ sender: { email: c.senderEmail, name: c.senderName }, to: recipients, subject, htmlContent: html, textContent: text }),
  });
  return { sent: recipients.length };
}

module.exports = { config, isConfigured, save, send };
