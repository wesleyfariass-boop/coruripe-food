'use strict';
/**
 * Mercado Pago — Split de Pagamentos 1:1 (marketplace).
 * Doc: developers.mercadopago.com.br > Split Payments 1:1.
 * - Cada loja autoriza o app do dono via OAuth (auth.mercadopago.com.br/
 *   authorization) e o código é trocado em POST /oauth/token pelo
 *   access_token do vendedor (válido por 180 dias; renova com refresh_token).
 * - Pagamento Pix/cartão (Checkout Transparente/API): POST /v1/payments
 *   com o access_token DA LOJA no Authorization e `application_fee` =
 *   comissão do marketplace. O Mercado Pago divide sozinho: a taxa dele
 *   sai primeiro da parte da loja e a comissão sai do restante.
 * - Cartão: o Card Payment Brick (SDK JS oficial) tokeniza no navegador
 *   com a public key DA APLICAÇÃO do marketplace (doc oficial do split
 *   1:1: public_key do integrador no frontend, access_token do vendedor
 *   no backend). Número/CVV nunca passam pelo nosso servidor.
 * - Webhook tópico `payment`: validar x-signature (HMAC SHA256 com o secret
 *   da aplicação) e confirmar o status com GET /v1/payments/{id}.
 *
 * Credenciais do app do dono SÓ por variável de ambiente:
 *   MP_CLIENT_ID, MP_CLIENT_SECRET, MP_WEBHOOK_SECRET (recomendado)
 *   MP_PUBLIC_KEY       Public Key de PRODUÇÃO da aplicação (só pro Brick
 *                       tokenizar no navegador; sem ela, cartão no app
 *                       fica desativado e o Pix continua normal)
 *   MP_REDIRECT_URI     (padrão: https://coruripe-food.vercel.app/api/mp/callback)
 *   MP_NOTIFICATION_URL (padrão: https://coruripe-food.vercel.app/api/mp/webhook)
 *   MP_API_BASE         (padrão: https://api.mercadopago.com; teste usa mock)
 */
const crypto = require('crypto');

const cfg = () => ({
  clientId: process.env.MP_CLIENT_ID || '',
  clientSecret: process.env.MP_CLIENT_SECRET || '',
  publicKey: process.env.MP_PUBLIC_KEY || '',
  webhookSecret: process.env.MP_WEBHOOK_SECRET || '',
  redirectUri: process.env.MP_REDIRECT_URI || 'https://coruripe-food.vercel.app/api/mp/callback',
  notificationUrl: process.env.MP_NOTIFICATION_URL || 'https://coruripe-food.vercel.app/api/mp/webhook',
  apiBase: (process.env.MP_API_BASE || 'https://api.mercadopago.com').replace(/\/$/, ''),
  authBase: (process.env.MP_AUTH_BASE || 'https://auth.mercadopago.com.br').replace(/\/$/, ''),
});
const configured = () => { const c = cfg(); return !!(c.clientId && c.clientSecret); };
/* Cartão no app só com a public key da aplicação (Brick no navegador). */
const publicKey = () => cfg().publicKey;
const cardConfigured = () => configured() && !!publicKey();

function authUrl(state) {
  const c = cfg();
  const q = new URLSearchParams({ client_id: c.clientId, response_type: 'code',
    platform_id: 'mp', redirect_uri: c.redirectUri, state });
  return c.authBase + '/authorization?' + q.toString();
}

async function oauthToken(params) {
  const c = cfg();
  const body = new URLSearchParams({ client_id: c.clientId, client_secret: c.clientSecret, ...params });
  const r = await fetch(c.apiBase + '/oauth/token', { method: 'POST',
    headers: { accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' },
    body: body.toString(), signal: AbortSignal.timeout(8000) });
  const d = await r.json().catch(() => ({}));
  if (!r.ok || !d.access_token) throw new Error('Mercado Pago recusou a autorização (' + r.status + ')');
  return d; // { access_token, refresh_token, public_key, user_id, expires_in, scope }
}
const exchangeCode = (code) => oauthToken({ grant_type: 'authorization_code', code, redirect_uri: cfg().redirectUri });
const refreshToken = (refresh_token) => oauthToken({ grant_type: 'refresh_token', refresh_token });

/* Pix expira em 30 min; MP pede data_of_expiration com fuso (ex.: -03:00). */
function expiration(minutes = 30) {
  const t = new Date(Date.now() + minutes * 60000 - 3 * 3600000);
  return t.toISOString().replace('Z', '-03:00');
}

async function createPixPayment({ sellerToken, amount, applicationFee, description, externalReference, payerEmail }) {
  const c = cfg();
  const body = {
    transaction_amount: Math.round(amount * 100) / 100,
    description,
    payment_method_id: 'pix',
    external_reference: externalReference,
    notification_url: c.notificationUrl,
    date_of_expiration: expiration(30),
    payer: { email: payerEmail },
  };
  // Comissão 0 (SENSHI): não manda application_fee.
  if (applicationFee > 0) body.application_fee = Math.round(applicationFee * 100) / 100;
  const r = await fetch(c.apiBase + '/v1/payments', { method: 'POST',
    headers: { accept: 'application/json', 'content-type': 'application/json',
      Authorization: 'Bearer ' + sellerToken, 'X-Idempotency-Key': externalReference },
    body: JSON.stringify(body), signal: AbortSignal.timeout(8000) });
  const d = await r.json().catch(() => ({}));
  if (!r.ok || !d.id) throw new Error('Mercado Pago não gerou o Pix (' + r.status + ')');
  const td = (d.point_of_interaction && d.point_of_interaction.transaction_data) || {};
  return { paymentId: String(d.id), status: d.status || 'pending',
    qrCode: td.qr_code || '', qrCodeBase64: td.qr_code_base64 || '', ticketUrl: td.ticket_url || '' };
}

/* Cartão de crédito 1x: token gerado pelo Brick no navegador do cliente.
   Só o token chega aqui — nunca número/CVV. application_fee igual ao Pix;
   comissão 0 (SENSHI) não manda o campo. */
async function createCardPayment({ sellerToken, amount, applicationFee, description,
  externalReference, payerEmail, cardToken, paymentMethodId, issuerId, identification }) {
  const c = cfg();
  const body = {
    transaction_amount: Math.round(amount * 100) / 100,
    token: cardToken,
    description,
    installments: 1,
    payment_method_id: paymentMethodId,
    external_reference: externalReference,
    notification_url: c.notificationUrl,
    capture: true,
    binary_mode: false,
    payer: { email: payerEmail },
  };
  if (issuerId) body.issuer_id = issuerId;
  if (identification && identification.type && identification.number)
    body.payer.identification = { type: identification.type, number: identification.number };
  if (applicationFee > 0) body.application_fee = Math.round(applicationFee * 100) / 100;
  const r = await fetch(c.apiBase + '/v1/payments', { method: 'POST',
    headers: { accept: 'application/json', 'content-type': 'application/json',
      Authorization: 'Bearer ' + sellerToken, 'X-Idempotency-Key': externalReference },
    body: JSON.stringify(body), signal: AbortSignal.timeout(8000) });
  const d = await r.json().catch(() => ({}));
  if (!r.ok || !d.id) throw new Error('Mercado Pago não processou o cartão (' + r.status + ')');
  return { paymentId: String(d.id), status: d.status || 'pending',
    statusDetail: d.status_detail || '' };
}

async function getPayment({ sellerToken, paymentId }) {
  const c = cfg();
  const r = await fetch(c.apiBase + '/v1/payments/' + encodeURIComponent(paymentId),
    { headers: { accept: 'application/json', Authorization: 'Bearer ' + sellerToken }, signal: AbortSignal.timeout(8000) });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error('Mercado Pago não respondeu o pagamento (' + r.status + ')');
  return d;
}

/* Assinatura do webhook: x-signature "ts=...,v1=..." e x-request-id.
   Manifest: id:{data.id};request-id:{x-request-id};ts:{ts}; (HMAC SHA256).
   Sem MP_WEBHOOK_SECRET configurado não dá pra validar: retorna true e a
   confirmação continua sendo o GET do pagamento na API (nunca o corpo). */
function validWebhookSignature({ signature, requestId, dataId }) {
  const secret = cfg().webhookSecret;
  if (!secret) return true;
  if (!signature || !dataId) return false;
  const parts = Object.fromEntries(String(signature).split(',').map((p) => p.trim().split('=')));
  if (!parts.ts || !parts.v1) return false;
  const id = /^[a-zA-Z0-9]+$/.test(String(dataId)) ? String(dataId).toLowerCase() : String(dataId);
  const manifest = `id:${id};request-id:${requestId || ''};ts:${parts.ts};`;
  const expected = crypto.createHmac('sha256', secret).update(manifest).digest('hex');
  const a = Buffer.from(expected), b = Buffer.from(parts.v1);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

module.exports = { cfg, configured, publicKey, cardConfigured, authUrl, exchangeCode, refreshToken,
  createPixPayment, createCardPayment, getPayment, validWebhookSignature };
