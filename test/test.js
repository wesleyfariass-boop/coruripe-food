'use strict';
/* Teste local sem banco (memória): sobe o app numa porta livre e exercita
   o fluxo inteiro. Rode: npm test */
process.env.ADMIN_PASSWORD = 'teste123';
process.env.MP_CLIENT_ID = 'app-teste';
process.env.MP_CLIENT_SECRET = 'segredo-teste';
process.env.MP_WEBHOOK_SECRET = 'webhook-teste';
const assert = require('assert');
const crypto = require('crypto');
const http = require('http');
const app = require('../app');

/* Mock da API do Mercado Pago (sem rede real): OAuth, criar Pix, consultar. */
const mpCalls = [];
let mpPaymentStatus = 'pending';
const mpMock = http.createServer((req, res) => {
  let raw = ''; req.on('data', (c) => raw += c); req.on('end', () => {
    const json = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
    mpCalls.push({ method: req.method, url: req.url, auth: req.headers.authorization,
      idem: req.headers['x-idempotency-key'], body: raw });
    if (req.url === '/oauth/token') {
      const form = new URLSearchParams(raw);
      assert.strictEqual(form.get('client_id'), 'app-teste');
      if (form.get('grant_type') === 'authorization_code') assert.strictEqual(form.get('code'), 'codigo-teste');
      return json(200, { access_token: 'token-da-loja', refresh_token: 'refresh-da-loja',
        public_key: 'pub-teste', user_id: 123456, expires_in: 15552000,
        scope: 'offline_access payments write' });
    }
    if (req.method === 'POST' && req.url === '/v1/payments') {
      return json(201, { id: 999001, status: 'pending', point_of_interaction: { transaction_data: {
        qr_code: '000201pix-copia-e-cola-teste', qr_code_base64: 'aGVsbG8=', ticket_url: 'https://mp.exemplo/ticket' } } });
    }
    if (req.method === 'GET' && req.url === '/v1/payments/999001')
      return json(200, { id: 999001, status: mpPaymentStatus });
    json(404, {});
  });
});

(async () => {
  await new Promise((ok) => mpMock.listen(0, '127.0.0.1', ok));
  process.env.MP_API_BASE = 'http://127.0.0.1:' + mpMock.address().port;
  await app.initDb();
  const server = app.listen(0);
  const base = 'http://127.0.0.1:' + server.address().port;
  const call = async (path, opts = {}) => {
    const r = await fetch(base + path, { ...opts, headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) } });
    return { status: r.status, body: await r.json().catch(() => ({})) };
  };
  try {
    // migração do banco antigo: exemplos saem, SENSHI/pedidos ficam, sem duplicar
    const senshiSentinel = { id: 'senshi', name: 'SENSHI', commissionPct: 0, mp: { accessToken: 'nao-mexer' } };
    const oldState = { settings: {}, orders: [{ id: 'ped_antigo' }],
      stores: [senshiSentinel,
        { id: 'pizzaria-da-praca' }, { id: 'lanche-do-ze' }, { id: 'acai-pontal' }],
      items: [{ id: 'x', storeId: 'pizzaria-da-praca' }, { id: 'y', storeId: 'senshi' }] };
    assert.strictEqual(app.migrateShowcaseStores(oldState), true);
    assert.strictEqual(oldState.stores[0], senshiSentinel, 'SENSHI intocado na migração');
    assert.deepStrictEqual(oldState.orders, [{ id: 'ped_antigo' }]);
    assert.deepStrictEqual(oldState.stores.map((x) => x.id),
      ['senshi', 'garota-do-atlantico', 'daruma', 'panificacao-doce-mel', 'jo-burgerr']);
    assert.ok(!oldState.items.some((i) => i.storeId === 'pizzaria-da-praca'));
    assert.strictEqual(app.migrateShowcaseStores(oldState), false, 'migração roda uma vez só');
    assert.strictEqual(oldState.stores.length, 5);

    let r = await call('/api/health'); assert.strictEqual(r.body.ok, true);
    r = await call('/api/stores');
    assert.strictEqual(r.body[0].id, 'senshi', 'SENSHI no topo');
    assert.strictEqual(r.body[0].commissionPct, 0);
    assert.strictEqual(r.body.filter((s) => s.isExample).length, 0, 'sem lojas de exemplo');
    const vitrine = r.body.filter((s) => s.pendingOwner);
    assert.deepStrictEqual(vitrine.map((s) => s.id),
      ['garota-do-atlantico', 'daruma', 'panificacao-doce-mel', 'jo-burgerr'], '4 lojas reais em vitrine');
    assert.ok(vitrine.every((s) => !s.open && s.commissionPct === 10 && !s.pixKey && !s.mpConnected),
      'vitrine fechada, comissão 10%, sem Pix inventado e sem MP');
    assert.ok(!JSON.stringify(r.body).includes('passwordHash'), 'hash de senha não vaza');
    r = await call('/api/stores/senshi/menu');
    assert.strictEqual(r.body.items.length, 27, 'cardápio SENSHI 27 itens');
    const combo = r.body.items.find((i) => i.name === 'Combo 01');
    assert.strictEqual(combo.price, 62); assert.match(combo.description, /21 peças/);
    assert.strictEqual(r.body.items.find((i) => i.name === 'Temaki Salmão Hot Frito').price, 37);

    // pedido SENSHI: Combo 01 em Pindorama (taxa 3) = 65, comissão 0
    r = await call('/api/orders', { method: 'POST', body: JSON.stringify({
      storeId: 'senshi', customerName: 'Teste', whatsapp: '82999999999', address: 'Rua A, 1',
      bairro: 'Pindorama', payment: 'pix', items: [{ id: combo.id, qty: 1 }] }) });
    assert.strictEqual(r.status, 201, JSON.stringify(r.body));
    assert.strictEqual(r.body.order.total, 65);
    assert.strictEqual(r.body.order.commissionAmount, 0);
    assert.strictEqual(r.body.storeWhatsapp, '5582991116249');
    const senshiOrder = r.body.order.id;

    // bairro inválido / item de outra loja são recusados
    r = await call('/api/orders', { method: 'POST', body: JSON.stringify({
      storeId: 'senshi', customerName: 'T', whatsapp: '1', address: 'x', bairro: 'Centro',
      payment: 'pix', items: [{ id: combo.id, qty: 1 }] }) });
    assert.strictEqual(r.status, 400);

    // vitrine não recebe pedido antes de o dono aceitar/ativar
    r = await call('/api/stores/daruma/menu');
    const comboDaruma = r.body.items[0];
    assert.strictEqual(comboDaruma.price, 38.90);
    r = await call('/api/stores/garota-do-atlantico/menu');
    assert.ok(r.body.items.every((i) => i.price === 0 && !i.available), 'Garota sem preço inventado');
    r = await call('/api/orders', { method: 'POST', body: JSON.stringify({
      storeId: 'daruma', customerName: 'Teste', whatsapp: '82999999999',
      address: 'Rua B, 2', bairro: 'Santa Terezinha', payment: 'dinheiro', changeFor: 100,
      items: [{ id: comboDaruma.id, qty: 2 }] }) });
    assert.strictEqual(r.status, 400); assert.match(r.body.error, /implantação/);

    // ADM ativa a loja (dono aceitou): comissão 10% sobre subtotal, taxa 8
    r = await call('/api/admin/login', { method: 'POST', body: JSON.stringify({ password: 'teste123' }) });
    const adminH = { Authorization: 'Bearer ' + r.body.token };
    r = await call('/api/admin/stores/daruma', { method: 'PATCH', headers: adminH,
      body: JSON.stringify({ pendingOwner: false, open: true }) });
    assert.strictEqual(r.body.pendingOwner, false); assert.strictEqual(r.body.open, true);
    r = await call('/api/orders', { method: 'POST', body: JSON.stringify({
      storeId: 'daruma', customerName: 'Teste', whatsapp: '82999999999',
      address: 'Rua B, 2', bairro: 'Santa Terezinha', payment: 'dinheiro', changeFor: 100,
      items: [{ id: comboDaruma.id, qty: 2 }] }) });
    assert.strictEqual(r.status, 201, JSON.stringify(r.body));
    assert.strictEqual(r.body.order.subtotal, 77.80);
    assert.strictEqual(r.body.order.total, 85.80);
    assert.strictEqual(r.body.order.commissionAmount, 7.78);
    const pizzaOrder = r.body.order.id;

    // painel da loja: login, vê só os pedidos dela, aceita e avança etapa
    r = await call('/api/store/login', { method: 'POST', body: JSON.stringify({ storeId: 'senshi', password: 'senshi123' }) });
    assert.strictEqual(r.status, 200);
    const storeH = { Authorization: 'Bearer ' + r.body.token };
    r = await call('/api/panel/orders', { headers: storeH });
    assert.ok(r.body.every((o) => o.storeId === 'senshi') && r.body.length === 1);
    r = await call('/api/panel/orders/' + pizzaOrder + '/status', { method: 'PATCH', headers: storeH, body: JSON.stringify({ status: 'aceito' }) });
    assert.strictEqual(r.status, 403, 'loja não mexe em pedido de outra');
    for (const st of ['aceito', 'preparando', 'saiu', 'entregue']) {
      r = await call('/api/panel/orders/' + senshiOrder + '/status', { method: 'PATCH', headers: storeH, body: JSON.stringify({ status: st }) });
      assert.strictEqual(r.body.status, st);
    }

    // ADM: login, cadastra loja+item, comissão do mês
    r = await call('/api/admin/login', { method: 'POST', body: JSON.stringify({ password: 'errada' }) });
    assert.strictEqual(r.status, 401);
    r = await call('/api/admin/stores', { method: 'POST', headers: adminH, body: JSON.stringify({
      name: 'Pastelaria Teste', category: 'Pastel', whatsapp: '82988887777', commissionPct: 12, password: 'pastel123' }) });
    assert.strictEqual(r.status, 201); assert.strictEqual(r.body.id, 'pastelaria-teste');
    r = await call('/api/admin/stores/pastelaria-teste/items', { method: 'POST', headers: adminH,
      body: JSON.stringify({ name: 'Pastel de Carne', price: 12, category: 'Pastéis' }) });
    assert.strictEqual(r.status, 201);
    r = await call('/api/admin/commission', { headers: adminH });
    const pizz = r.body.rows.find((x) => x.storeId === 'daruma');
    assert.strictEqual(pizz.commissionDue, 7.78); assert.strictEqual(pizz.sales, 77.80);
    assert.strictEqual(r.body.rows.find((x) => x.storeId === 'senshi').commissionDue, 0);
    assert.strictEqual(r.body.rows.find((x) => x.storeId === 'garota-do-atlantico').pendingOwner, true);
    assert.strictEqual(r.body.totalDue, 7.78);
    // SENSHI não pode ser apagado; loja teste pode
    r = await call('/api/admin/stores/senshi', { method: 'DELETE', headers: adminH });
    assert.strictEqual(r.status, 400);
    r = await call('/api/admin/stores/pastelaria-teste', { method: 'DELETE', headers: adminH });
    assert.strictEqual(r.status, 200);

    // ---------- Mercado Pago split 1:1 (mock, sem rede real) ----------
    // loja nova 10% + item R$50, login dela, conectar via OAuth
    r = await call('/api/admin/stores', { method: 'POST', headers: adminH, body: JSON.stringify({
      name: 'Loja MP Teste', category: 'Teste', whatsapp: '82977776666', commissionPct: 10, password: 'mp123456' }) });
    assert.strictEqual(r.status, 201); assert.strictEqual(r.body.mpConnected, false);
    r = await call('/api/admin/stores/loja-mp-teste/items', { method: 'POST', headers: adminH,
      body: JSON.stringify({ name: 'Item MP', price: 50, category: 'Teste' }) });
    const mpItem = r.body.id;
    r = await call('/api/store/login', { method: 'POST', body: JSON.stringify({ storeId: 'loja-mp-teste', password: 'mp123456' }) });
    const mpStoreH = { Authorization: 'Bearer ' + r.body.token };
    r = await call('/api/panel/mp/status', { headers: mpStoreH });
    assert.deepStrictEqual([r.body.configured, r.body.connected], [true, false]);
    r = await call('/api/panel/mp/connect', { headers: mpStoreH });
    const authUrl = new URL(r.body.url);
    assert.strictEqual(authUrl.origin + authUrl.pathname, 'https://auth.mercadopago.com.br/authorization');
    assert.strictEqual(authUrl.searchParams.get('client_id'), 'app-teste');
    assert.strictEqual(authUrl.searchParams.get('redirect_uri'),
      'https://coruripe-food.vercel.app/api/mp/callback');
    // callback com state adulterado não conecta
    let cb = await fetch(base + '/api/mp/callback?code=codigo-teste&state=lixo', { redirect: 'manual' });
    assert.match(cb.headers.get('location'), /mp=erro/);
    cb = await fetch(base + '/api/mp/callback?code=codigo-teste&state='
      + encodeURIComponent(authUrl.searchParams.get('state')), { redirect: 'manual' });
    assert.match(cb.headers.get('location'), /mp=ok/);
    r = await call('/api/panel/mp/status', { headers: mpStoreH });
    assert.strictEqual(r.body.connected, true);
    // token nunca vaza nas APIs
    r = await call('/api/stores');
    assert.strictEqual(r.body.find((x) => x.id === 'loja-mp-teste').mpConnected, true);
    assert.ok(!JSON.stringify(r.body).includes('token-da-loja'), 'token vazou no público');
    r = await call('/api/admin/stores', { headers: adminH });
    assert.ok(!JSON.stringify(r.body).includes('token-da-loja'), 'token vazou no ADM');

    // Pix sem e-mail é recusado antes de criar pedido
    r = await call('/api/orders', { method: 'POST', body: JSON.stringify({
      storeId: 'loja-mp-teste', customerName: 'Teste', whatsapp: '82999999999', address: 'Rua C, 3',
      bairro: 'Pindorama', payment: 'pix', items: [{ id: mpItem, qty: 1 }] }) });
    assert.strictEqual(r.status, 400); assert.match(r.body.error, /e-mail/);

    // pedido Pix conectado: total 53 (50 + taxa 3), application_fee 5 (10% dos itens)
    r = await call('/api/orders', { method: 'POST', body: JSON.stringify({
      storeId: 'loja-mp-teste', customerName: 'Teste', whatsapp: '82999999999', address: 'Rua C, 3',
      bairro: 'Pindorama', payment: 'pix', email: 'cliente@exemplo.com', items: [{ id: mpItem, qty: 1 }] }) });
    assert.strictEqual(r.status, 201, JSON.stringify(r.body));
    assert.strictEqual(r.body.order.total, 53);
    assert.strictEqual(r.body.order.paymentStatus, 'aguardando_pix');
    assert.strictEqual(r.body.pix.qrCode, '000201pix-copia-e-cola-teste');
    assert.ok(!JSON.stringify(r.body.order).includes('copia-e-cola'), 'QR dentro do pedido do painel');
    const mpOrder = r.body.order.id;
    const create = mpCalls.find((c) => c.method === 'POST' && c.url === '/v1/payments');
    const sent = JSON.parse(create.body);
    assert.strictEqual(create.auth, 'Bearer token-da-loja', 'pagamento com token da loja');
    assert.ok(create.idem, 'X-Idempotency-Key presente');
    assert.strictEqual(sent.payment_method_id, 'pix');
    assert.strictEqual(sent.transaction_amount, 53);
    assert.strictEqual(sent.application_fee, 5, 'comissão separada certa');
    assert.strictEqual(sent.external_reference, mpOrder);
    assert.strictEqual(sent.payer.email, 'cliente@exemplo.com');
    assert.match(sent.notification_url, /\/api\/mp\/webhook$/);

    // polling enquanto pendente não marca pago
    r = await call('/api/orders/' + mpOrder + '/payment');
    assert.strictEqual(r.body.paymentStatus, 'aguardando_pix');
    assert.strictEqual(r.body.pix.qrCode, '000201pix-copia-e-cola-teste');

    // webhook com assinatura errada é recusado; com a certa + aprovado, marca pago
    const hook = (sig) => call('/api/mp/webhook?data.id=999001&type=payment', { method: 'POST',
      headers: { 'x-signature': sig, 'x-request-id': 'req-1' },
      body: JSON.stringify({ type: 'payment', data: { id: '999001' } }) });
    mpPaymentStatus = 'approved';
    r = await hook('ts=1700000000,v1=' + '0'.repeat(64));
    assert.strictEqual(r.status, 401);
    const manifest = 'id:999001;request-id:req-1;ts:1700000000;';
    const v1 = crypto.createHmac('sha256', 'webhook-teste').update(manifest).digest('hex');
    r = await hook('ts=1700000000,v1=' + v1);
    assert.strictEqual(r.status, 200); assert.strictEqual(r.body.paymentStatus, 'pago');
    r = await call('/api/orders/' + mpOrder + '/payment');
    assert.strictEqual(r.body.paymentStatus, 'pago');
    // comissão dessa loja já caiu (não entra no "te deve")
    r = await call('/api/admin/commission', { headers: adminH });
    const mpRow = r.body.rows.find((x) => x.storeId === 'loja-mp-teste');
    assert.strictEqual(mpRow.commissionReceived, 5);
    assert.strictEqual(mpRow.commissionDue, 0);
    assert.strictEqual(mpRow.mpConnected, true);
    // painel da loja vê pago, sem QR
    r = await call('/api/panel/orders', { headers: mpStoreH });
    assert.strictEqual(r.body[0].paymentStatus, 'pago');
    assert.ok(!JSON.stringify(r.body).includes('copia-e-cola'));

    // loja NÃO conectada: Pix manual antigo, sem chamar o Mercado Pago
    const paymentsBefore = mpCalls.filter((c) => c.url === '/v1/payments').length;
    r = await call('/api/orders', { method: 'POST', body: JSON.stringify({
      storeId: 'daruma', customerName: 'Teste', whatsapp: '82999999999', address: 'Rua D, 4',
      bairro: 'Pindorama', payment: 'pix', items: [{ id: comboDaruma.id, qty: 1 }] }) });
    assert.strictEqual(r.status, 201);
    assert.strictEqual(r.body.order.paymentStatus, 'na_entrega');
    assert.strictEqual(r.body.pix, null);
    assert.strictEqual(mpCalls.filter((c) => c.url === '/v1/payments').length, paymentsBefore);

    console.log('OK — todos os testes passaram (pedido, taxa, comissão, painel, ADM, Mercado Pago split).');
  } finally { server.close(); mpMock.close(); }
})().catch((e) => { console.error('FALHOU:', e.message); process.exit(1); });
