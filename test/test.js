'use strict';
/* Teste local sem banco (memória): sobe o app numa porta livre e exercita
   o fluxo inteiro. Rode: npm test */
process.env.ADMIN_PASSWORD = 'teste123';
const assert = require('assert');
const app = require('../app');

(async () => {
  await app.initDb();
  const server = app.listen(0);
  const base = 'http://127.0.0.1:' + server.address().port;
  const call = async (path, opts = {}) => {
    const r = await fetch(base + path, { ...opts, headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) } });
    return { status: r.status, body: await r.json().catch(() => ({})) };
  };
  try {
    let r = await call('/api/health'); assert.strictEqual(r.body.ok, true);
    r = await call('/api/stores');
    assert.strictEqual(r.body[0].id, 'senshi', 'SENSHI no topo');
    assert.strictEqual(r.body[0].commissionPct, 0);
    assert.ok(r.body.filter((s) => s.isExample).length >= 3, 'lojas de exemplo marcadas');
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

    // loja de exemplo: comissão 10% sobre subtotal, taxa Santa Terezinha 8
    r = await call('/api/stores/pizzaria-da-praca/menu');
    const pizza = r.body.items[0];
    r = await call('/api/orders', { method: 'POST', body: JSON.stringify({
      storeId: 'pizzaria-da-praca', customerName: 'Teste', whatsapp: '82999999999',
      address: 'Rua B, 2', bairro: 'Santa Terezinha', payment: 'dinheiro', changeFor: 100,
      items: [{ id: pizza.id, qty: 2 }] }) });
    assert.strictEqual(r.status, 201);
    assert.strictEqual(r.body.order.subtotal, 90);
    assert.strictEqual(r.body.order.total, 98);
    assert.strictEqual(r.body.order.commissionAmount, 9);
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
    r = await call('/api/admin/login', { method: 'POST', body: JSON.stringify({ password: 'teste123' }) });
    const adminH = { Authorization: 'Bearer ' + r.body.token };
    r = await call('/api/admin/stores', { method: 'POST', headers: adminH, body: JSON.stringify({
      name: 'Pastelaria Teste', category: 'Pastel', whatsapp: '82988887777', commissionPct: 12, password: 'pastel123' }) });
    assert.strictEqual(r.status, 201); assert.strictEqual(r.body.id, 'pastelaria-teste');
    r = await call('/api/admin/stores/pastelaria-teste/items', { method: 'POST', headers: adminH,
      body: JSON.stringify({ name: 'Pastel de Carne', price: 12, category: 'Pastéis' }) });
    assert.strictEqual(r.status, 201);
    r = await call('/api/admin/commission', { headers: adminH });
    const pizz = r.body.rows.find((x) => x.storeId === 'pizzaria-da-praca');
    assert.strictEqual(pizz.commissionDue, 9); assert.strictEqual(pizz.sales, 90);
    assert.strictEqual(r.body.rows.find((x) => x.storeId === 'senshi').commissionDue, 0);
    assert.strictEqual(r.body.totalDue, 9);
    // SENSHI não pode ser apagado; loja teste pode
    r = await call('/api/admin/stores/senshi', { method: 'DELETE', headers: adminH });
    assert.strictEqual(r.status, 400);
    r = await call('/api/admin/stores/pastelaria-teste', { method: 'DELETE', headers: adminH });
    assert.strictEqual(r.status, 200);

    console.log('OK — todos os testes passaram (pedido, taxa, comissão, painel, ADM).');
  } finally { server.close(); }
})().catch((e) => { console.error('FALHOU:', e.message); process.exit(1); });
