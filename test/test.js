'use strict';
/* Teste local sem banco (memória): sobe o app numa porta livre e exercita
   o fluxo inteiro. Rode: npm test */
process.env.ADMIN_PASSWORD = 'teste123';
process.env.MP_CLIENT_ID = 'app-teste';
process.env.MP_CLIENT_SECRET = 'segredo-teste';
process.env.MP_WEBHOOK_SECRET = 'webhook-teste';
process.env.MP_PUBLIC_KEY = 'APP_USR-publica-teste';
const assert = require('assert');
const crypto = require('crypto');
const http = require('http');
const app = require('../app');

/* Mock da API do Mercado Pago (sem rede real): OAuth, criar Pix, consultar. */
const mpCalls = [];
let mpPaymentStatus = 'pending';
const mpPixStatusById = {}; let mpPixSeq = 999000;
const mpCardStatusById = {}; let mpCardSeq = 999100;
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
      const sentBody = JSON.parse(raw || '{}');
      if (sentBody.payment_method_id !== 'pix') { // cartão: token decide o status
        const id = ++mpCardSeq;
        const status = sentBody.token === 'token-aprovado' ? 'approved'
          : sentBody.token === 'token-recusado' ? 'rejected' : 'in_process';
        mpCardStatusById[id] = status;
        return json(201, { id, status, status_detail: status === 'rejected' ? 'cc_rejected_other_reason' : 'accredited' });
      }
      const pixId = ++mpPixSeq; mpPixStatusById[pixId] = 'pending';
      return json(201, { id: pixId, status: 'pending', point_of_interaction: { transaction_data: {
        qr_code: '000201pix-copia-e-cola-teste', qr_code_base64: 'aGVsbG8=', ticket_url: 'https://mp.exemplo/ticket' } } });
    }
    const pixGet = req.method === 'GET' && req.url.match(/^\/v1\/payments\/(9990\d\d)$/);
    if (pixGet) return json(200, { id: Number(pixGet[1]),
      status: mpPixStatusById[pixGet[1]] || mpPaymentStatus });
    const cardGet = req.method === 'GET' && req.url.match(/^\/v1\/payments\/(9991\d\d)$/);
    if (cardGet) return json(200, { id: Number(cardGet[1]), status: mpCardStatusById[cardGet[1]] || 'in_process' });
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
    // migração v2: exemplos e 4 vitrines intactas saem, SENSHI/pedidos ficam
    const senshiSentinel = { id: 'senshi', name: 'SENSHI', commissionPct: 0, mp: { accessToken: 'nao-mexer' } };
    const vitrineStore = (id) => ({ id, pendingOwner: true, open: false, pixKey: '' });
    const oldState = { settings: { showcaseStoresVersion: 1 }, orders: [{ id: 'ped_antigo', storeId: 'senshi' }],
      stores: [senshiSentinel, vitrineStore('garota-do-atlantico'), vitrineStore('daruma'),
        vitrineStore('panificacao-doce-mel'), vitrineStore('jo-burgerr')],
      items: [{ id: 'x', storeId: 'daruma' }, { id: 'y', storeId: 'senshi' }] };
    assert.strictEqual(app.migrateShowcaseStores(oldState), true);
    assert.strictEqual(oldState.stores[0], senshiSentinel, 'SENSHI intocado na migração');
    assert.deepStrictEqual(oldState.orders, [{ id: 'ped_antigo', storeId: 'senshi' }]);
    assert.deepStrictEqual(oldState.stores.map((x) => x.id), ['senshi'], 'só SENSHI depois da v2');
    assert.deepStrictEqual(oldState.items.map((i) => i.id), ['y'], 'itens das vitrines saem');
    assert.strictEqual(oldState.settings.showcaseStoresVersion, 2);
    assert.strictEqual(app.migrateShowcaseStores(oldState), false, 'migração roda uma vez só');
    // banco pré-v1 (só exemplos): exemplos saem e vitrine NÃO volta
    const preV1 = { settings: {}, orders: [],
      stores: [{ id: 'senshi' }, { id: 'pizzaria-da-praca' }, { id: 'lanche-do-ze' }, { id: 'acai-pontal' }],
      items: [{ id: 'x', storeId: 'pizzaria-da-praca' }] };
    assert.strictEqual(app.migrateShowcaseStores(preV1), true);
    assert.deepStrictEqual(preV1.stores.map((x) => x.id), ['senshi']);
    assert.strictEqual(preV1.items.length, 0);
    // vitrine ativada/conectada/com Pix virou loja real: NÃO apaga
    const activated = { settings: { showcaseStoresVersion: 1 }, orders: [],
      stores: [{ id: 'senshi' },
        { id: 'daruma', pendingOwner: false, open: true },
        { id: 'jo-burgerr', pendingOwner: true, mp: { accessToken: 'tok' } },
        { id: 'panificacao-doce-mel', pendingOwner: true, pixKey: 'chave' },
        vitrineStore('garota-do-atlantico')],
      items: [{ id: 'a', storeId: 'daruma' }, { id: 'b', storeId: 'garota-do-atlantico' }] };
    assert.strictEqual(app.migrateShowcaseStores(activated), true);
    assert.deepStrictEqual(activated.stores.map((x) => x.id),
      ['senshi', 'daruma', 'jo-burgerr', 'panificacao-doce-mel'], 'ativada/conectada/com Pix fica');
    assert.deepStrictEqual(activated.items.map((i) => i.id), ['a']);

    // migração ITALIANBOX: entra uma vez aguardando dono, sem duplicar,
    // sem ressuscitar depois de apagada e sem mexer no resto
    const preItalian = { settings: { showcaseStoresVersion: 2 },
      orders: [{ id: 'ped_antigo', storeId: 'senshi' }],
      stores: [senshiSentinel], items: [{ id: 'y', storeId: 'senshi' }] };
    assert.strictEqual(app.migrateItalianBox(preItalian), true);
    assert.strictEqual(preItalian.stores[0], senshiSentinel, 'SENSHI intocado');
    assert.deepStrictEqual(preItalian.orders, [{ id: 'ped_antigo', storeId: 'senshi' }]);
    const migratedItalian = preItalian.stores.find((x) => x.id === 'italianbox');
    assert.ok(migratedItalian && migratedItalian.pendingOwner && migratedItalian.mustChangePassword);
    assert.ok(migratedItalian.claimPassword && migratedItalian.claimPassword.length >= 8);
    assert.deepStrictEqual([migratedItalian.whatsapp, migratedItalian.pixKey, migratedItalian.commissionPct,
      migratedItalian.opensAt, migratedItalian.closesAt, migratedItalian.open],
      ['', '', 10, '11:00', '22:00', false], 'sem WhatsApp/Pix inventados, 10%, 11–22, fechada');
    assert.strictEqual(preItalian.items.filter((i) => i.storeId === 'italianbox').length, 9);
    assert.deepStrictEqual(preItalian.items.filter((i) => i.storeId === 'italianbox')
      .sort((a, b) => a.sort - b.sort).map((i) => i.image),
      ['https://images.brendi.com.br/optimized/59aeae05e7a166e090a7287395dd9c47',
        'https://images.brendi.com.br/optimized/6cf8f53fa738002e4964e223d7ab63d6',
        'https://images.brendi.com.br/optimized/6ab4a8098f137620957f510524cbe1f2',
        'https://images.brendi.com.br/optimized/4d8ac6953c0b9ff9e43e696e2fe39316',
        'https://images.brendi.com.br/optimized/d5abf6a216e5e854e95a1285100ba27c',
        'https://images.brendi.com.br/optimized/f9f47145f4b5b4d4bf42f68fabca8cf8',
        'https://images.brendi.com.br/optimized/bd4f82231d3ac86e446815abcd6f5437',
        'https://images.brendi.com.br/optimized/5a62e507886c00b993881132e9841a1a',
        'https://images.brendi.com.br/optimized/728d8716780ea223e4b1617221bf51f9'],
      'fotos do cardápio público ligadas aos 9 itens');
    assert.strictEqual(app.migrateItalianBox(preItalian), false, 'migração roda uma vez só');
    assert.strictEqual(preItalian.stores.filter((x) => x.id === 'italianbox').length, 1, 'não duplica');
    preItalian.stores = preItalian.stores.filter((x) => x.id !== 'italianbox');
    assert.strictEqual(app.migrateItalianBox(preItalian), false, 'apagada não ressuscita');
    const jaTemItalian = { settings: {}, orders: [], items: [],
      stores: [{ id: 'italianbox', name: 'ITALIANBOX', pendingOwner: false }] };
    assert.strictEqual(app.migrateItalianBox(jaTemItalian), true);
    assert.strictEqual(jaTemItalian.stores.length, 1, 'já existente não duplica nem sobrescreve');
    assert.strictEqual(jaTemItalian.stores[0].pendingOwner, false);
    // migração v2 (fotos): banco no ar na v1 ganha as fotos só onde falta;
    // foto que o dono já trocou fica, item apagado não volta
    const bancoV1 = { settings: { italianBoxVersion: 1 }, orders: [],
      stores: [{ id: 'italianbox', name: 'ITALIANBOX', pendingOwner: true }],
      items: [
        { id: 'italianbox_1', storeId: 'italianbox', name: 'Monte seu Macarrão Box 500ml', image: '' },
        { id: 'italianbox_2', storeId: 'italianbox', name: 'Penne Segredo da Nonna com Almôndegas Box 500ml', image: 'https://exemplo.com/foto-do-dono.jpg' },
        { id: 'item-recriado', storeId: 'italianbox', name: 'Coca-Cola 1L', image: '' },
        { id: 'y', storeId: 'senshi', name: 'Combo 01', image: '' }] };
    assert.strictEqual(app.migrateItalianBox(bancoV1), true);
    assert.strictEqual(bancoV1.settings.italianBoxVersion, 2);
    assert.strictEqual(bancoV1.items[0].image, 'https://images.brendi.com.br/optimized/59aeae05e7a166e090a7287395dd9c47', 'sem foto: entra a do cardápio');
    assert.strictEqual(bancoV1.items[1].image, 'https://exemplo.com/foto-do-dono.jpg', 'foto do dono não sobrescreve');
    assert.strictEqual(bancoV1.items[2].image, 'https://images.brendi.com.br/optimized/f9f47145f4b5b4d4bf42f68fabca8cf8', 'casa pelo nome também');
    assert.strictEqual(bancoV1.items[3].image, '', 'item de outra loja intocado');
    assert.strictEqual(bancoV1.items.length, 4, 'item apagado não volta');
    assert.strictEqual(app.migrateItalianBox(bancoV1), false, 'v2 roda uma vez só');
    // loja apagada na v1: v2 não ressuscita
    const apagadaV1 = { settings: { italianBoxVersion: 1 }, orders: [], stores: [], items: [] };
    assert.strictEqual(app.migrateItalianBox(apagadaV1), true);
    assert.strictEqual(apagadaV1.stores.length, 0, 'apagada não ressuscita na v2');
    assert.strictEqual(app.migrateItalianBox(apagadaV1), false);

    // ---------- horário de funcionamento (unidade, fuso America/Maceio = UTC-3) ----------
    const lojaHorario = { opensAt: '11:00', closesAt: '22:00', open: false, manualOverride: null };
    assert.strictEqual(app.inOpeningHours(lojaHorario, new Date('2026-12-23T13:59:00Z')), false, '10:59 em Maceio: fechada');
    assert.strictEqual(app.inOpeningHours(lojaHorario, new Date('2026-12-23T14:00:00Z')), true, '11:00: abre');
    assert.strictEqual(app.inOpeningHours(lojaHorario, new Date('2026-12-24T00:59:00Z')), true, '21:59: aberta');
    assert.strictEqual(app.inOpeningHours(lojaHorario, new Date('2026-12-24T01:00:00Z')), false, '22:00: fecha');
    const lojaMadrugada = { opensAt: '18:00', closesAt: '02:00', open: false, manualOverride: null };
    assert.strictEqual(app.inOpeningHours(lojaMadrugada, new Date('2026-12-23T20:59:00Z')), false, '17:59: fechada');
    assert.strictEqual(app.inOpeningHours(lojaMadrugada, new Date('2026-12-23T21:00:00Z')), true, '18:00: abre');
    assert.strictEqual(app.inOpeningHours(lojaMadrugada, new Date('2026-12-24T04:59:00Z')), true, '01:59: ainda aberta');
    assert.strictEqual(app.inOpeningHours(lojaMadrugada, new Date('2026-12-24T05:00:00Z')), false, '02:00: fecha');
    assert.strictEqual(app.inOpeningHours(lojaMadrugada, new Date('2026-12-23T15:00:00Z')), false, '12:00: fechada');
    // botão manual manda mais que o horário
    const dentro = new Date('2026-12-23T18:00:00Z'); // 15:00 em Maceio
    const fora = new Date('2026-12-23T12:00:00Z'); // 09:00 em Maceio
    assert.strictEqual(app.storeOpenNow({ ...lojaHorario, manualOverride: false }, dentro), false, 'fechou na mão dentro do horário: fechada');
    assert.strictEqual(app.storeOpenNow({ ...lojaHorario, manualOverride: true }, fora), true, 'abriu na mão fora do horário: aberta');
    assert.strictEqual(app.storeOpenNow({ ...lojaHorario, manualOverride: true, pendingOwner: true }, dentro), false, 'pendente nunca abre');
    // sem horário: comportamento antigo, só o botão manual
    assert.strictEqual(app.inOpeningHours({ open: true }, dentro), null);
    assert.strictEqual(app.storeOpenNow({ open: true }, fora), true);
    assert.strictEqual(app.storeOpenNow({ open: false }, dentro), false);

    let r = await call('/api/health'); assert.strictEqual(r.body.ok, true);
    r = await call('/api/stores');
    assert.strictEqual(r.body[0].id, 'senshi', 'SENSHI no topo');
    assert.strictEqual(r.body[0].commissionPct, 0);
    assert.strictEqual(r.body[0].opensAt, null, 'SENSHI sem horário: comportamento não muda');
    assert.strictEqual(r.body[0].open, true, 'SENSHI aberta pelo botão manual, como sempre');
    assert.strictEqual(r.body.filter((s) => s.isExample).length, 0, 'sem lojas de exemplo');
    assert.deepStrictEqual(r.body.map((s) => s.id), ['senshi', 'italianbox'],
      'SENSHI no topo + ITALIANBOX aguardando dono');
    assert.ok(!JSON.stringify(r.body).includes('passwordHash'), 'hash de senha não vaza');
    assert.ok(!JSON.stringify(r.body).includes('claimPassword'), 'senha temporária não vaza no público');
    // ITALIANBOX: EM BREVE, sem contato inventado, cardápio público fiel
    const italianPub = r.body.find((s) => s.id === 'italianbox');
    assert.deepStrictEqual([italianPub.pendingOwner, italianPub.open, italianPub.commissionPct,
      italianPub.whatsapp, italianPub.pixKey, italianPub.mpConnected, italianPub.paymentEnabled,
      italianPub.opensAt, italianPub.closesAt, italianPub.image, italianPub.mustChangePassword],
      [true, false, 10, '', '', false, false, '11:00', '22:00', '', true]);
    assert.match(italianPub.description, /Lagoa do Pau/);
    r = await call('/api/stores/italianbox/menu');
    assert.strictEqual(r.body.items.length, 9, 'cardápio ITALIANBOX 9 itens');
    assert.deepStrictEqual(Object.fromEntries(r.body.items.map((i) => [i.name, i.image])), {
      'Monte seu Macarrão Box 500ml': 'https://images.brendi.com.br/optimized/59aeae05e7a166e090a7287395dd9c47',
      'Penne Segredo da Nonna com Almôndegas Box 500ml': 'https://images.brendi.com.br/optimized/6cf8f53fa738002e4964e223d7ab63d6',
      'Espaguete à Bolonhesa Box 500ml': 'https://images.brendi.com.br/optimized/6ab4a8098f137620957f510524cbe1f2',
      'Penne 4 Queijos com Filé-Mignon Box 500ml': 'https://images.brendi.com.br/optimized/4d8ac6953c0b9ff9e43e696e2fe39316',
      'Penne à Parisiense Box 500ml': 'https://images.brendi.com.br/optimized/d5abf6a216e5e854e95a1285100ba27c',
      'Coca-Cola 1L': 'https://images.brendi.com.br/optimized/f9f47145f4b5b4d4bf42f68fabca8cf8',
      'Pepsi 1L': 'https://images.brendi.com.br/optimized/bd4f82231d3ac86e446815abcd6f5437',
      'Guaraná Antarctica 1L': 'https://images.brendi.com.br/optimized/5a62e507886c00b993881132e9841a1a',
      'Coca-Cola Lata 350ml': 'https://images.brendi.com.br/optimized/728d8716780ea223e4b1617221bf51f9' }, 'foto de cada prato exatamente como no link');
    const italianPrices = Object.fromEntries(r.body.items.map((i) => [i.name, i.price]));
    assert.deepStrictEqual(italianPrices, {
      'Monte seu Macarrão Box 500ml': 34.90,
      'Penne Segredo da Nonna com Almôndegas Box 500ml': 39.90,
      'Espaguete à Bolonhesa Box 500ml': 29.90,
      'Penne 4 Queijos com Filé-Mignon Box 500ml': 57.00,
      'Penne à Parisiense Box 500ml': 29.90,
      'Coca-Cola 1L': 12.99, 'Pepsi 1L': 11.99,
      'Guaraná Antarctica 1L': 11.99, 'Coca-Cola Lata 350ml': 7.00 });
    assert.match(r.body.items[0].description, /4 queijos \+R\$ 15,00/);
    const italianItem = r.body.items[0].id;
    // aguardando dono: pedido bloqueado, sem criar pedido
    const ordersBeforeItalian = app.stateForTest().orders.length;
    r = await call('/api/orders', { method: 'POST', body: JSON.stringify({
      storeId: 'italianbox', customerName: 'Teste', whatsapp: '82999999999', address: 'Rua A, 1',
      bairro: 'Pindorama', payment: 'pix', email: 'cliente@exemplo.com',
      items: [{ id: italianItem, qty: 1 }] }) });
    assert.strictEqual(r.status, 400); assert.match(r.body.error, /implantação/);
    assert.strictEqual(app.stateForTest().orders.length, ordersBeforeItalian);
    // dono não se cadastra de novo com o mesmo nome: tem que reivindicar
    r = await call('/api/stores/signup', { method: 'POST', body: JSON.stringify({
      name: 'ITALIANBOX', ownerName: 'Dono', whatsapp: '82999998888', password: 'dono1234' }) });
    assert.strictEqual(r.status, 409, 'nome já existe: reivindica, não duplica');
    r = await call('/api/stores/senshi/menu');
    assert.strictEqual(r.body.items.length, 27, 'cardápio SENSHI 27 itens');
    const combo = r.body.items.find((i) => i.name === 'Combo 01');
    assert.strictEqual(combo.price, 62); assert.match(combo.description, /21 peças/);
    assert.strictEqual(r.body.items.find((i) => i.name === 'Temaki Salmão Hot Frito').price, 37);

    // Pix, cartão no app ou dinheiro: SENSHI ainda sem MP neste teste não
    // recebe pedido em método nenhum (nem dinheiro — precisa do split
    // pra descontar a comissão acumulada); cartão na entrega segue fora
    assert.strictEqual(r.body.store.paymentEnabled, false, 'sem MP: pagamento não liberado');
    const ordersBeforeBlocked = app.stateForTest().orders.length;
    for (const payment of ['pix', 'dinheiro', 'cartao', 'boleto']) {
      r = await call('/api/orders', { method: 'POST', body: JSON.stringify({
        storeId: 'senshi', customerName: 'Teste', whatsapp: '82999999999', address: 'Rua A, 1',
        bairro: 'Pindorama', payment, email: 'cliente@exemplo.com', changeFor: 100,
        items: [{ id: combo.id, qty: 1 }] }) });
      assert.strictEqual(r.status, 400, payment + ' recusado sem MP/na entrega');
      assert.match(r.body.error, ['pix', 'dinheiro'].includes(payment)
        ? /ainda não liberou pagamento no app/ : /cartão na entrega não é aceito/);
    }
    assert.strictEqual(app.stateForTest().orders.length, ordersBeforeBlocked,
      'pagamento recusado não cria pedido');
    // SENSHI conecta o Mercado Pago (como já está no ar) e aí recebe no Pix
    r = await call('/api/store/login', { method: 'POST', body: JSON.stringify({ storeId: 'senshi', password: 'senshi123' }) });
    assert.strictEqual(r.status, 200);
    const senshiH = { Authorization: 'Bearer ' + r.body.token };
    r = await call('/api/panel/mp/connect', { headers: senshiH });
    let cbSenshi = await fetch(base + '/api/mp/callback?code=codigo-teste&state='
      + encodeURIComponent(new URL(r.body.url).searchParams.get('state')), { redirect: 'manual' });
    assert.match(cbSenshi.headers.get('location'), /mp=ok/);
    r = await call('/api/stores');
    assert.strictEqual(r.body[0].paymentEnabled, true, 'SENSHI conectado: pagamento liberado');
    // cartão na entrega continua recusado mesmo conectado (dinheiro
    // conectado passa — testado na seção do dinheiro acumulado)
    r = await call('/api/orders', { method: 'POST', body: JSON.stringify({
      storeId: 'senshi', customerName: 'Teste', whatsapp: '82999999999', address: 'Rua A, 1',
      bairro: 'Pindorama', payment: 'cartao', changeFor: 100, items: [{ id: combo.id, qty: 1 }] }) });
    assert.strictEqual(r.status, 400); assert.match(r.body.error, /cartão na entrega não é aceito/);
    // pedido SENSHI no Pix: Combo 01 em Pindorama (taxa 3) = 65, comissão 0
    r = await call('/api/orders', { method: 'POST', body: JSON.stringify({
      storeId: 'senshi', customerName: 'Teste', whatsapp: '82999999999', address: 'Rua A, 1',
      bairro: 'Pindorama', payment: 'pix', email: 'cliente@exemplo.com', items: [{ id: combo.id, qty: 1 }] }) });
    assert.strictEqual(r.status, 201, JSON.stringify(r.body));
    assert.strictEqual(r.body.order.total, 65);
    assert.strictEqual(r.body.order.commissionAmount, 0);
    assert.strictEqual(r.body.order.paymentStatus, 'aguardando_pix');
    assert.ok(r.body.pix.qrCode, 'Pix gerado no app');
    assert.strictEqual(r.body.storeWhatsapp, '5582991116249');
    const senshiOrder = r.body.order.id;

    // bairro inválido / item de outra loja são recusados
    r = await call('/api/orders', { method: 'POST', body: JSON.stringify({
      storeId: 'senshi', customerName: 'T', whatsapp: '1', address: 'x', bairro: 'Centro',
      payment: 'pix', items: [{ id: combo.id, qty: 1 }] }) });
    assert.strictEqual(r.status, 400);

    // vitrine (pendingOwner) não recebe pedido antes de o dono aceitar/ativar
    r = await call('/api/admin/login', { method: 'POST', body: JSON.stringify({ password: 'teste123' }) });
    const adminH = { Authorization: 'Bearer ' + r.body.token };

    // ITALIANBOX: senha temporária só no ADM; Wesley não ativa antes de o
    // dono reivindicar (trocar a senha e completar o WhatsApp)
    r = await call('/api/admin/stores', { headers: adminH });
    const italianAdmin = r.body.find((s) => s.id === 'italianbox');
    assert.ok(italianAdmin.claimPassword, 'ADM vê a senha temporária pra repassar');
    const italianTempPassword = italianAdmin.claimPassword;
    r = await call('/api/admin/stores/italianbox', { method: 'PATCH', headers: adminH,
      body: JSON.stringify({ pendingOwner: false, open: true }) });
    assert.strictEqual(r.status, 400); assert.match(r.body.error, /senha temporária/);
    // dono entra com a temporária; MP só depois de trocar a senha
    r = await call('/api/store/login', { method: 'POST',
      body: JSON.stringify({ storeId: 'italianbox', password: italianTempPassword }) });
    assert.strictEqual(r.status, 200, 'dono entra com a senha temporária');
    assert.strictEqual(r.body.store.mustChangePassword, true);
    const italianH = { Authorization: 'Bearer ' + r.body.token };
    r = await call('/api/panel/store', { headers: italianH });
    assert.deepStrictEqual([r.body.whatsapp, r.body.ownerName, r.body.mustChangePassword], ['', '', true]);
    assert.ok(!('claimPassword' in r.body), 'temporária não volta pro painel');
    r = await call('/api/panel/mp/connect', { headers: italianH });
    assert.strictEqual(r.status, 403); assert.match(r.body.error, /troca a senha temporária/);
    r = await call('/api/panel/store/password', { method: 'POST', headers: italianH,
      body: JSON.stringify({ current: 'errada', next: 'italian123' }) });
    assert.strictEqual(r.status, 401);
    r = await call('/api/panel/store/password', { method: 'POST', headers: italianH,
      body: JSON.stringify({ current: italianTempPassword, next: '123' }) });
    assert.strictEqual(r.status, 400, 'senha nova curta recusada');
    r = await call('/api/panel/store/password', { method: 'POST', headers: italianH,
      body: JSON.stringify({ current: italianTempPassword, next: italianTempPassword }) });
    assert.strictEqual(r.status, 400, 'nova igual à temporária recusada');
    r = await call('/api/panel/store/password', { method: 'POST', headers: italianH,
      body: JSON.stringify({ current: italianTempPassword, next: 'italian123' }) });
    assert.strictEqual(r.status, 200); assert.strictEqual(r.body.store.mustChangePassword, false);
    r = await call('/api/store/login', { method: 'POST',
      body: JSON.stringify({ storeId: 'italianbox', password: italianTempPassword }) });
    assert.strictEqual(r.status, 401, 'temporária morre depois da troca');
    r = await call('/api/store/login', { method: 'POST',
      body: JSON.stringify({ storeId: 'italianbox', password: 'italian123' }) });
    assert.strictEqual(r.status, 200, 'senha nova do dono funciona');
    r = await call('/api/admin/stores', { headers: adminH });
    assert.strictEqual(r.body.find((s) => s.id === 'italianbox').claimPassword, '',
      'temporária some do ADM depois da troca');
    // completa os dados; WhatsApp inválido recusado, válido normalizado
    r = await call('/api/panel/store', { method: 'PATCH', headers: italianH,
      body: JSON.stringify({ ownerName: 'Dono Italian', whatsapp: '123' }) });
    assert.strictEqual(r.status, 400);
    r = await call('/api/panel/store', { method: 'PATCH', headers: italianH,
      body: JSON.stringify({ ownerName: 'Dono Italian', whatsapp: '82 99999-8888',
        address: 'Lagoa do Pau, Coruripe - AL' }) });
    assert.strictEqual(r.status, 200);
    assert.deepStrictEqual([r.body.ownerName, r.body.whatsapp], ['Dono Italian', '5582999998888']);
    // ainda pendente e sem MP: continua sem receber pedido
    r = await call('/api/orders', { method: 'POST', body: JSON.stringify({
      storeId: 'italianbox', customerName: 'Teste', whatsapp: '82999999999', address: 'Rua A, 1',
      bairro: 'Pindorama', payment: 'pix', email: 'cliente@exemplo.com',
      items: [{ id: italianItem, qty: 1 }] }) });
    assert.strictEqual(r.status, 400); assert.match(r.body.error, /implantação/);
    r = await call('/api/admin/stores', { method: 'POST', headers: adminH, body: JSON.stringify({
      name: 'Vitrine Teste', category: 'Teste', whatsapp: '82966665555', commissionPct: 10,
      pendingOwner: true, password: 'vitrine123' }) });
    assert.strictEqual(r.status, 201); assert.strictEqual(r.body.pendingOwner, true);
    assert.strictEqual(r.body.open, false, 'vitrine nasce fechada');
    assert.deepStrictEqual([r.body.mustChangePassword, r.body.claimPassword, r.body.adminEditable],
      [true, 'vitrine123', true], 'loja montada no ADM nasce pra reivindicar, editável até o dono trocar a senha');
    r = await call('/api/admin/stores/vitrine-teste/items', { method: 'POST', headers: adminH,
      body: JSON.stringify({ name: 'Item Vitrine', price: 38.90, category: 'Combos' }) });
    assert.strictEqual(r.status, 201);
    const comboVitrine = r.body;
    r = await call('/api/orders', { method: 'POST', body: JSON.stringify({
      storeId: 'vitrine-teste', customerName: 'Teste', whatsapp: '82999999999',
      address: 'Rua B, 2', bairro: 'Santa Terezinha', payment: 'dinheiro', changeFor: 100,
      items: [{ id: comboVitrine.id, qty: 2 }] }) });
    assert.strictEqual(r.status, 400); assert.match(r.body.error, /implantação/);

    // dono reivindica (troca a temporária) e aí o ADM ativa a loja; sem
    // Mercado Pago ela NÃO recebe pedido novo em método nenhum
    r = await call('/api/store/login', { method: 'POST',
      body: JSON.stringify({ storeId: 'vitrine-teste', password: 'vitrine123' }) });
    assert.strictEqual(r.status, 200);
    r = await call('/api/panel/store/password', { method: 'POST',
      headers: { Authorization: 'Bearer ' + r.body.token },
      body: JSON.stringify({ current: 'vitrine123', next: 'vitrine456' }) });
    assert.strictEqual(r.status, 200, 'dono reivindicou a vitrine');
    r = await call('/api/admin/stores/vitrine-teste', { method: 'PATCH', headers: adminH,
      body: JSON.stringify({ pendingOwner: false, open: true }) });
    assert.strictEqual(r.body.pendingOwner, false); assert.strictEqual(r.body.open, true);
    assert.strictEqual(r.body.paymentEnabled, false, 'aprovada sem MP: sem pagamento no app');
    const ordersBeforeVitrine = app.stateForTest().orders.length;
    for (const payment of ['pix', 'dinheiro', 'cartao']) {
      r = await call('/api/orders', { method: 'POST', body: JSON.stringify({
        storeId: 'vitrine-teste', customerName: 'Teste', whatsapp: '82999999999',
        address: 'Rua B, 2', bairro: 'Santa Terezinha', payment, changeFor: 100,
        email: 'cliente@exemplo.com', items: [{ id: comboVitrine.id, qty: 2 }] }) });
      assert.strictEqual(r.status, 400, payment + ' recusado em loja sem MP');
    }
    assert.strictEqual(app.stateForTest().orders.length, ordersBeforeVitrine);
    // pedido ANTIGO em dinheiro continua no histórico: lista no painel
    // da loja e a comissão dele (10% de 77,80) entra como ACUMULADA a
    // descontar no próximo Pix/cartão, não como recebida nem "te deve"
    const oldCashOrder = { id: 'ped_antigo_dinheiro', number: 900, storeId: 'vitrine-teste',
      storeName: 'Vitrine Teste', customerName: 'Cliente Antigo', whatsapp: '82999999999',
      address: 'Rua B, 2', bairro: 'Santa Terezinha', reference: '', payment: 'dinheiro',
      changeFor: 100, items: [{ id: comboVitrine.id, name: 'Item Vitrine', price: 38.90, qty: 2, note: '' }],
      subtotal: 77.80, deliveryFee: 8, total: 85.80, commissionPct: 10, commissionAmount: 7.78,
      status: 'entregue', paymentStatus: 'na_entrega', createdAt: new Date().toISOString() };
    app.stateForTest().orders.push(oldCashOrder);
    const pizzaOrder = oldCashOrder.id;
    r = await call('/api/store/login', { method: 'POST', body: JSON.stringify({ storeId: 'vitrine-teste', password: 'vitrine456' }) });
    assert.strictEqual(r.status, 200);
    r = await call('/api/panel/orders', { headers: { Authorization: 'Bearer ' + r.body.token } });
    const listedOld = r.body.find((o) => o.id === pizzaOrder);
    assert.ok(listedOld, 'pedido antigo em dinheiro lista no painel');
    assert.deepStrictEqual([listedOld.payment, listedOld.changeFor, listedOld.paymentStatus, listedOld.total],
      ['dinheiro', 100, 'na_entrega', 85.80]);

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
    const pizz = r.body.rows.find((x) => x.storeId === 'vitrine-teste');
    assert.deepStrictEqual([pizz.commissionDue, pizz.commissionAccumulated, pizz.accumulatedTotal],
      [0, 7.78, 7.78], 'dinheiro antigo = acumulada a descontar');
    assert.strictEqual(pizz.sales, 77.80);
    assert.strictEqual(r.body.rows.find((x) => x.storeId === 'senshi').commissionDue, 0);
    assert.strictEqual(r.body.rows.find((x) => x.storeId === 'vitrine-teste').pendingOwner, false);
    assert.strictEqual(r.body.totalAccumulated, 7.78);
    assert.strictEqual(r.body.totalDue, 8.38, '7,78 acumulada + 0,60 comissão de entrega do SENSHI aguardando Pix');
    // SENSHI não pode ser apagado; loja teste pode
    r = await call('/api/admin/stores/senshi', { method: 'DELETE', headers: adminH });
    assert.strictEqual(r.status, 400);
    r = await call('/api/admin/stores/pastelaria-teste', { method: 'DELETE', headers: adminH });
    assert.strictEqual(r.status, 200);

    // ---------- cadastro público de loja (dono cadastra sozinho) ----------
    const signup = (body) => call('/api/stores/signup', { method: 'POST', body: JSON.stringify(body) });
    r = await signup({ name: 'Lanchonete Nova', ownerName: 'Maria', whatsapp: '123', password: 'maria123' });
    assert.strictEqual(r.status, 400, 'WhatsApp inválido recusado');
    r = await signup({ name: 'Lanchonete Nova', ownerName: 'Maria', whatsapp: '82988887777', password: '123' });
    assert.strictEqual(r.status, 400, 'senha curta recusada');
    r = await signup({ name: 'SENSHI', ownerName: 'Maria', whatsapp: '82988887777', password: 'maria123' });
    assert.strictEqual(r.status, 409, 'nome repetido recusado');
    r = await signup({ name: 'Lanchonete Nova', category: 'Lanches', ownerName: 'Maria Dona',
      whatsapp: '82 98888-7777', password: 'maria123' });
    assert.strictEqual(r.status, 201, JSON.stringify(r.body));
    assert.strictEqual(r.body.store.pendingOwner, true, 'nasce pendente/EM BREVE');
    assert.strictEqual(r.body.store.open, false);
    assert.strictEqual(r.body.store.commissionPct, 10, 'comissão padrão 10%');
    assert.strictEqual(r.body.store.whatsapp, '5582988887777', 'WhatsApp normalizado com 55');
    assert.ok(r.body.token, 'dono já entra logado no painel');
    assert.ok(!JSON.stringify(r.body).includes('Maria Dona'), 'nome do dono não vaza no público');
    const ownerH = { Authorization: 'Bearer ' + r.body.token };
    // aparece no cliente como EM BREVE, sem nome do dono; no ADM, com dono
    r = await call('/api/stores');
    const pub = r.body.find((x) => x.id === 'lanchonete-nova');
    assert.ok(pub && pub.pendingOwner && !('ownerName' in pub), 'cliente vê EM BREVE sem dono');
    r = await call('/api/admin/stores', { headers: adminH });
    assert.strictEqual(r.body.find((x) => x.id === 'lanchonete-nova').ownerName, 'Maria Dona',
      'ADM vê nome do dono pra aprovar/chamar');
    // dono monta cardápio aguardando aprovação; não mexe em item de outra loja
    r = await call('/api/panel/items', { method: 'POST', headers: ownerH, body: JSON.stringify({
      name: 'X-Burguer', price: 25, category: 'Lanches' }) });
    assert.strictEqual(r.status, 201); const xburguer = r.body.id;
    r = await call('/api/panel/items/' + combo.id, { method: 'PATCH', headers: ownerH,
      body: JSON.stringify({ price: 1 }) });
    assert.strictEqual(r.status, 403, 'dono não mexe em item do SENSHI');
    // login com a senha que ele criou funciona
    r = await call('/api/store/login', { method: 'POST',
      body: JSON.stringify({ storeId: 'lanchonete-nova', password: 'maria123' }) });
    assert.strictEqual(r.status, 200);
    // pendente NÃO recebe pedido nem abre sozinha
    r = await call('/api/orders', { method: 'POST', body: JSON.stringify({
      storeId: 'lanchonete-nova', customerName: 'Teste', whatsapp: '82999999999',
      address: 'Rua E, 5', bairro: 'Pindorama', payment: 'dinheiro',
      items: [{ id: xburguer, qty: 2 }] }) });
    assert.strictEqual(r.status, 400); assert.match(r.body.error, /implantação/);
    r = await call('/api/panel/store/open', { method: 'PATCH', headers: ownerH,
      body: JSON.stringify({ open: true }) });
    assert.strictEqual(r.status, 403, 'dono não se ativa sozinho');
    // Wesley aprova no ADM, mas sem conectar o MP ainda NÃO recebe pedido
    r = await call('/api/admin/stores/lanchonete-nova', { method: 'PATCH', headers: adminH,
      body: JSON.stringify({ pendingOwner: false, open: true }) });
    assert.strictEqual(r.body.pendingOwner, false); assert.strictEqual(r.body.open, true);
    assert.strictEqual(r.body.paymentEnabled, false);
    r = await call('/api/orders', { method: 'POST', body: JSON.stringify({
      storeId: 'lanchonete-nova', customerName: 'Teste', whatsapp: '82999999999',
      address: 'Rua E, 5', bairro: 'Pindorama', payment: 'pix', email: 'cliente@exemplo.com',
      items: [{ id: xburguer, qty: 2 }] }) });
    assert.strictEqual(r.status, 400); assert.match(r.body.error, /ainda não liberou pagamento no app/);
    // dono conecta o Mercado Pago no painel -> libera Pix/cartão no app
    r = await call('/api/panel/mp/connect', { headers: ownerH });
    let cbOwner = await fetch(base + '/api/mp/callback?code=codigo-teste&state='
      + encodeURIComponent(new URL(r.body.url).searchParams.get('state')), { redirect: 'manual' });
    assert.match(cbOwner.headers.get('location'), /mp=ok/);
    r = await call('/api/orders', { method: 'POST', body: JSON.stringify({
      storeId: 'lanchonete-nova', customerName: 'Teste', whatsapp: '82999999999',
      address: 'Rua E, 5', bairro: 'Pindorama', payment: 'pix', email: 'cliente@exemplo.com',
      items: [{ id: xburguer, qty: 2 }] }) });
    assert.strictEqual(r.status, 201, JSON.stringify(r.body));
    assert.strictEqual(r.body.order.subtotal, 50);
    assert.strictEqual(r.body.order.total, 53);
    assert.strictEqual(r.body.order.commissionAmount, 5, 'comissão 10% do cadastro público');
    assert.strictEqual(r.body.order.paymentStatus, 'aguardando_pix');

    // ---------- horário de funcionamento (fluxo completo) ----------
    const maceioNow = (() => { const p = new Intl.DateTimeFormat('en-GB',
      { timeZone: 'America/Maceio', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
      .formatToParts(new Date()); const g = (t) => Number(p.find((x) => x.type === t).value);
      return (g('hour') % 24) * 60 + g('minute'); })();
    const fmtHora = (min) => { min = ((min % 1440) + 1440) % 1440;
      return String(Math.floor(min / 60)).padStart(2, '0') + ':' + String(min % 60).padStart(2, '0'); };
    const foraAbre = fmtHora(maceioNow + 120), foraFecha = fmtHora(maceioNow + 180); // janela daqui a 2h
    const dentroAbre = fmtHora(maceioNow - 60), dentroFecha = fmtHora(maceioNow + 60); // janela de agora
    r = await signup({ name: 'Horario Teste', ownerName: 'Hora', whatsapp: '82977776666',
      password: 'hora1234', opensAt: '18:00' });
    assert.strictEqual(r.status, 400, 'só um horário é recusado');
    r = await signup({ name: 'Horario Teste', ownerName: 'Hora', whatsapp: '82977776666',
      password: 'hora1234', opensAt: '18:00', closesAt: '18:00' });
    assert.strictEqual(r.status, 400, 'abrir = fechar é recusado');
    r = await signup({ name: 'Horario Teste', category: 'Lanches', ownerName: 'Hora Dona',
      whatsapp: '82977776666', password: 'hora1234', opensAt: '18:00', closesAt: '02:00' });
    assert.strictEqual(r.status, 201, JSON.stringify(r.body));
    assert.deepStrictEqual([r.body.store.opensAt, r.body.store.closesAt], ['18:00', '02:00'],
      'horário do cadastro público salvo (vira a madrugada)');
    assert.strictEqual(r.body.store.manualOverride, null);
    const horaH = { Authorization: 'Bearer ' + r.body.token };
    r = await call('/api/panel/items', { method: 'POST', headers: horaH,
      body: JSON.stringify({ name: 'Item Horario', price: 20, category: 'Lanches' }) });
    const itemHorario = r.body.id;
    // conecta o MP aguardando aprovação (senão nenhum pedido entra)
    r = await call('/api/panel/mp/connect', { headers: horaH });
    let cbHora = await fetch(base + '/api/mp/callback?code=codigo-teste&state='
      + encodeURIComponent(new URL(r.body.url).searchParams.get('state')), { redirect: 'manual' });
    assert.match(cbHora.headers.get('location'), /mp=ok/);
    const pedidoHorario = () => call('/api/orders', { method: 'POST', body: JSON.stringify({
      storeId: 'horario-teste', customerName: 'Teste', whatsapp: '82999999999',
      address: 'Rua H, 8', bairro: 'Pindorama', payment: 'pix', email: 'cliente@exemplo.com',
      items: [{ id: itemHorario, qty: 1 }] }) });
    // dono ajusta o horário aguardando aprovação; inválido é recusado
    r = await call('/api/panel/store/hours', { method: 'PATCH', headers: horaH,
      body: JSON.stringify({ opensAt: '25:00', closesAt: '22:00' }) });
    assert.strictEqual(r.status, 400, 'hora inválida recusada');
    r = await call('/api/panel/store/hours', { method: 'PATCH', headers: horaH,
      body: JSON.stringify({ opensAt: foraAbre, closesAt: foraFecha }) });
    assert.strictEqual(r.status, 200); assert.strictEqual(r.body.scheduleOpen, false);
    // Wesley aprova: ativação NÃO vira abertura manual — segue o horário (fechada agora)
    r = await call('/api/admin/stores/horario-teste', { method: 'PATCH', headers: adminH,
      body: JSON.stringify({ pendingOwner: false, open: true }) });
    assert.strictEqual(r.body.manualOverride, null, 'ativação volta pro automático');
    assert.strictEqual(r.body.open, false, 'fora do horário: fechada mesmo aprovada');
    r = await pedidoHorario();
    assert.strictEqual(r.status, 400); assert.match(r.body.error, new RegExp('abre às ' + foraAbre));
    // abriu na mão fora do horário: recebe pedido
    r = await call('/api/panel/store/open', { method: 'PATCH', headers: horaH,
      body: JSON.stringify({ open: true }) });
    assert.deepStrictEqual([r.body.open, r.body.manualOverride], [true, true]);
    r = await pedidoHorario(); assert.strictEqual(r.status, 201, 'manual aberto fora do horário recebe');
    // fechou na mão: bloqueia; voltar ao automático: bloqueia pelo horário
    r = await call('/api/panel/store/open', { method: 'PATCH', headers: horaH,
      body: JSON.stringify({ open: false }) });
    assert.deepStrictEqual([r.body.open, r.body.manualOverride], [false, false]);
    r = await pedidoHorario(); assert.strictEqual(r.status, 400);
    r = await call('/api/panel/store/open', { method: 'PATCH', headers: horaH,
      body: JSON.stringify({ open: null }) });
    assert.deepStrictEqual([r.body.open, r.body.manualOverride], [false, null], 'automático fora do horário');
    r = await pedidoHorario(); assert.strictEqual(r.status, 400); assert.match(r.body.error, /abre às/);
    // horário novo que inclui agora: salvar volta ao automático e abre sozinha
    r = await call('/api/panel/store/hours', { method: 'PATCH', headers: horaH,
      body: JSON.stringify({ opensAt: dentroAbre, closesAt: dentroFecha }) });
    assert.deepStrictEqual([r.body.open, r.body.scheduleOpen, r.body.manualOverride], [true, true, null]);
    r = await pedidoHorario(); assert.strictEqual(r.status, 201, 'dentro do horário recebe');
    // fechou na mão dentro do horário: fica fechada, sem prometer "abre às"
    r = await call('/api/panel/store/open', { method: 'PATCH', headers: horaH,
      body: JSON.stringify({ open: false }) });
    assert.deepStrictEqual([r.body.open, r.body.scheduleOpen], [false, true]);
    r = await pedidoHorario();
    assert.strictEqual(r.status, 400); assert.doesNotMatch(r.body.error, /abre às/);
    // ADM mexe só na comissão: não desfaz o fechamento manual nem o horário
    r = await call('/api/admin/stores/horario-teste', { method: 'PATCH', headers: adminH,
      body: JSON.stringify({ commissionPct: 10 }) });
    assert.strictEqual(r.body.manualOverride, false, 'comissão no ADM mantém o manual');
    assert.deepStrictEqual([r.body.opensAt, r.body.closesAt], [dentroAbre, dentroFecha]);
    // horário de loja do dono o ADM não edita mais
    r = await call('/api/admin/stores/horario-teste', { method: 'PATCH', headers: adminH,
      body: JSON.stringify({ opensAt: '08:00', closesAt: '20:00' }) });
    assert.strictEqual(r.status, 403, 'ADM não edita horário de loja dos outros');
    // tirar o horário: volta a valer só o botão manual (estava fechada na mão)
    r = await call('/api/panel/store/hours', { method: 'PATCH', headers: horaH,
      body: JSON.stringify({ opensAt: null, closesAt: null }) });
    assert.deepStrictEqual([r.body.opensAt, r.body.scheduleOpen, r.body.open], [null, null, false]);
    r = await call('/api/panel/store/open', { method: 'PATCH', headers: horaH,
      body: JSON.stringify({ open: true }) });
    assert.strictEqual(r.body.open, true);
    r = await pedidoHorario(); assert.strictEqual(r.status, 201, 'sem horário, manual aberto recebe');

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
    r = await call('/api/panel/store/password', { method: 'POST', headers: mpStoreH,
      body: JSON.stringify({ current: 'mp123456', next: 'mp654321' }) });
    assert.strictEqual(r.status, 200, 'dono reivindicou antes de conectar o MP');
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
    const mpPixPaymentId = r.body.order.mp.paymentId;
    const create = mpCalls.find((c) => c.method === 'POST' && c.url === '/v1/payments'
      && JSON.parse(c.body).external_reference === mpOrder);
    const sent = JSON.parse(create.body);
    assert.strictEqual(create.auth, 'Bearer token-da-loja', 'pagamento com token da loja');
    assert.ok(create.idem, 'X-Idempotency-Key presente');
    assert.strictEqual(sent.payment_method_id, 'pix');
    assert.strictEqual(sent.transaction_amount, 53);
    assert.strictEqual(sent.application_fee, 5.6, 'comissão itens 5 + entrega 0,60 (20% de R$3)');
    assert.strictEqual(sent.external_reference, mpOrder);
    assert.strictEqual(sent.payer.email, 'cliente@exemplo.com');
    assert.match(sent.notification_url, /\/api\/mp\/webhook$/);

    // polling enquanto pendente não marca pago
    r = await call('/api/orders/' + mpOrder + '/payment');
    assert.strictEqual(r.body.paymentStatus, 'aguardando_pix');
    assert.strictEqual(r.body.pix.qrCode, '000201pix-copia-e-cola-teste');

    // webhook com assinatura errada é recusado; com a certa + aprovado, marca pago
    const hook = (sig) => call('/api/mp/webhook?data.id=' + mpPixPaymentId + '&type=payment', { method: 'POST',
      headers: { 'x-signature': sig, 'x-request-id': 'req-1' },
      body: JSON.stringify({ type: 'payment', data: { id: mpPixPaymentId } }) });
    mpPixStatusById[mpPixPaymentId] = 'approved';
    r = await hook('ts=1700000000,v1=' + '0'.repeat(64));
    assert.strictEqual(r.status, 401);
    const manifest = 'id:' + mpPixPaymentId + ';request-id:req-1;ts:1700000000;';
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

    // loja NÃO conectada não recebe pedido em método nenhum, sem chamar o MP
    const paymentsBefore = mpCalls.filter((c) => c.url === '/v1/payments').length;
    const ordersBeforeSemMp = app.stateForTest().orders.length;
    for (const payment of ['pix', 'dinheiro', 'cartao']) {
      r = await call('/api/orders', { method: 'POST', body: JSON.stringify({
        storeId: 'vitrine-teste', customerName: 'Teste', whatsapp: '82999999999', address: 'Rua D, 4',
        bairro: 'Pindorama', payment, email: 'cliente@exemplo.com', changeFor: 100,
        items: [{ id: comboVitrine.id, qty: 1 }] }) });
      assert.strictEqual(r.status, 400, payment + ' recusado sem MP');
      assert.match(r.body.error, ['pix', 'dinheiro'].includes(payment)
        ? /ainda não liberou pagamento no app/ : /cartão na entrega não é aceito/);
    }
    assert.strictEqual(app.stateForTest().orders.length, ordersBeforeSemMp, 'sem MP não cria pedido');
    assert.strictEqual(mpCalls.filter((c) => c.url === '/v1/payments').length, paymentsBefore);
    // e o pedido antigo em dinheiro segue como acumulada a descontar
    r = await call('/api/admin/commission', { headers: adminH });
    const vitrineRow = r.body.rows.find((x) => x.storeId === 'vitrine-teste');
    assert.deepStrictEqual([vitrineRow.orders, vitrineRow.sales, vitrineRow.commissionReceived,
      vitrineRow.commissionDue, vitrineRow.accumulatedTotal],
      [1, 77.80, 0, 0, 7.78], 'histórico antigo em dinheiro intacto na comissão');

    // ---------- cartão de crédito no app (Brick + split) ----------
    const cardBody = (storeId, itemId, token) => ({ storeId, customerName: 'Teste',
      whatsapp: '82999999999', address: 'Rua F, 6', bairro: 'Pindorama',
      payment: 'cartao_credito', items: [{ id: itemId, qty: 1 }],
      card: { token, payment_method_id: 'visa', issuer_id: '310', installments: 12,
        payer: { email: 'cliente@exemplo.com', identification: { type: 'CPF', number: '12345678909' } } } });
    // loja conectada expõe cartão + public key da aplicação (nunca o token)
    r = await call('/api/stores');
    const mpPub = r.body.find((x) => x.id === 'loja-mp-teste');
    assert.deepStrictEqual([mpPub.mpCardEnabled, mpPub.mpCardPublicKey], [true, 'APP_USR-publica-teste']);
    assert.strictEqual(r.body.find((x) => x.id === 'vitrine-teste').mpCardEnabled, false, 'sem MP: sem cartão no app');
    assert.strictEqual(r.body.find((x) => x.id === 'senshi').mpCardEnabled, true, 'SENSHI conectado: cartão liberado');
    assert.strictEqual(r.body.find((x) => x.id === 'vitrine-teste').paymentEnabled, false);
    r = await call('/api/panel/mp/status', { headers: mpStoreH });
    assert.strictEqual(r.body.cardConfigured, true);
    // loja NÃO conectada: cartão no app recusado, sem chamar o MP, sem pedido
    let cardPaymentsBefore = mpCalls.filter((c) => c.method === 'POST' && c.url === '/v1/payments').length;
    r = await call('/api/orders', { method: 'POST', body: JSON.stringify(cardBody('vitrine-teste', comboVitrine.id, 'token-aprovado')) });
    assert.strictEqual(r.status, 400); assert.match(r.body.error, /ainda não liberou pagamento no app/);
    assert.strictEqual(mpCalls.filter((c) => c.method === 'POST' && c.url === '/v1/payments').length, cardPaymentsBefore);
    // sem token do Brick: recusado antes de criar pedido
    const semToken = cardBody('loja-mp-teste', mpItem, '');
    r = await call('/api/orders', { method: 'POST', body: JSON.stringify(semToken) });
    assert.strictEqual(r.status, 400); assert.match(r.body.error, /cartão incompletos/);
    // aprovado: 1x forçado, fee 5, token da loja, CPF só pro MP (não salva)
    r = await call('/api/orders', { method: 'POST', body: JSON.stringify(cardBody('loja-mp-teste', mpItem, 'token-aprovado')) });
    assert.strictEqual(r.status, 201, JSON.stringify(r.body));
    assert.strictEqual(r.body.order.payment, 'cartao_credito');
    assert.strictEqual(r.body.order.paymentStatus, 'pago');
    assert.deepStrictEqual([r.body.card.status, r.body.card.installments], ['approved', 1]);
    assert.strictEqual(r.body.pix, null);
    assert.ok(!JSON.stringify(r.body).includes('12345678909'), 'CPF não volta nem fica no pedido');
    assert.ok(!JSON.stringify(r.body).includes('token-aprovado'), 'token do cartão não fica no pedido');
    const cardCreate = mpCalls.filter((c) => c.method === 'POST' && c.url === '/v1/payments').pop();
    const cardSent = JSON.parse(cardCreate.body);
    assert.strictEqual(cardCreate.auth, 'Bearer token-da-loja');
    assert.deepStrictEqual([cardSent.transaction_amount, cardSent.application_fee,
      cardSent.installments, cardSent.payment_method_id, cardSent.issuer_id, cardSent.token],
      [53, 5.6, 1, 'visa', '310', 'token-aprovado'], 'split do cartão igual ao Pix (itens+entrega), 1x');
    assert.strictEqual(cardSent.payer.identification.number, '12345678909');
    assert.match(cardSent.notification_url, /\/api\/mp\/webhook$/);
    // comissão do cartão já caiu junto com a do Pix (5 + 5)
    r = await call('/api/admin/commission', { headers: adminH });
    const cardRow = r.body.rows.find((x) => x.storeId === 'loja-mp-teste');
    assert.deepStrictEqual([cardRow.commissionReceived, cardRow.commissionDue], [10, 0]);
    // recusado na hora: 402, não vira pedido pra loja nem comissão
    r = await call('/api/panel/orders', { headers: mpStoreH });
    const ordersBeforeReject = r.body.length;
    r = await call('/api/orders', { method: 'POST', body: JSON.stringify(cardBody('loja-mp-teste', mpItem, 'token-recusado')) });
    assert.strictEqual(r.status, 402); assert.match(r.body.error, /Cartão recusado/);
    assert.strictEqual(r.body.paymentStatus, 'pagamento_recusado');
    r = await call('/api/panel/orders', { headers: mpStoreH });
    assert.strictEqual(r.body.length, ordersBeforeReject, 'recusado não cai no painel');
    r = await call('/api/admin/commission', { headers: adminH });
    assert.strictEqual(r.body.rows.find((x) => x.storeId === 'loja-mp-teste').commissionReceived, 10);
    // pendente: pedido aguardando cartão, polling, webhook recusando depois
    r = await call('/api/orders', { method: 'POST', body: JSON.stringify(cardBody('loja-mp-teste', mpItem, 'token-pendente')) });
    assert.strictEqual(r.status, 201, JSON.stringify(r.body));
    assert.strictEqual(r.body.order.paymentStatus, 'aguardando_cartao');
    const pendingCardOrder = r.body.order.id;
    const pendingCardPaymentId = r.body.order.mp.paymentId;
    r = await call('/api/orders/' + pendingCardOrder + '/payment');
    assert.deepStrictEqual([r.body.paymentStatus, r.body.card.status], ['aguardando_cartao', 'in_process']);
    mpCardStatusById[pendingCardPaymentId] = 'rejected';
    const hookCard = (sig) => call('/api/mp/webhook?data.id=' + pendingCardPaymentId + '&type=payment',
      { method: 'POST', headers: { 'x-signature': sig, 'x-request-id': 'req-2' },
        body: JSON.stringify({ type: 'payment', data: { id: pendingCardPaymentId } }) });
    const manifestCard = 'id:' + pendingCardPaymentId + ';request-id:req-2;ts:1700000001;';
    const v1Card = crypto.createHmac('sha256', 'webhook-teste').update(manifestCard).digest('hex');
    r = await hookCard('ts=1700000001,v1=' + v1Card);
    assert.strictEqual(r.status, 200); assert.strictEqual(r.body.paymentStatus, 'pagamento_recusado');
    r = await call('/api/admin/commission', { headers: adminH });
    const afterRejectRow = r.body.rows.find((x) => x.storeId === 'loja-mp-teste');
    assert.deepStrictEqual([afterRejectRow.commissionReceived, afterRejectRow.commissionDue], [10, 0],
      'cartão recusado não vira comissão a cobrar');
    // sem MP_PUBLIC_KEY: cartão some/desativa, Pix continua
    delete process.env.MP_PUBLIC_KEY;
    r = await call('/api/stores');
    assert.deepStrictEqual([r.body.find((x) => x.id === 'loja-mp-teste').mpCardEnabled,
      r.body.find((x) => x.id === 'loja-mp-teste').mpCardPublicKey], [false, '']);
    cardPaymentsBefore = mpCalls.filter((c) => c.method === 'POST' && c.url === '/v1/payments').length;
    r = await call('/api/orders', { method: 'POST', body: JSON.stringify(cardBody('loja-mp-teste', mpItem, 'token-aprovado')) });
    assert.strictEqual(r.status, 400); assert.match(r.body.error, /ainda não está liberado/);
    assert.strictEqual(mpCalls.filter((c) => c.method === 'POST' && c.url === '/v1/payments').length, cardPaymentsBefore);
    process.env.MP_PUBLIC_KEY = 'APP_USR-publica-teste';
    // SENSHI conectado: itens 0%, mas comissão da entrega (20% de R$3) sai no split
    r = await call('/api/panel/mp/connect', { headers: storeH });
    const senshiAuth = new URL(r.body.url);
    cb = await fetch(base + '/api/mp/callback?code=codigo-teste&state='
      + encodeURIComponent(senshiAuth.searchParams.get('state')), { redirect: 'manual' });
    assert.match(cb.headers.get('location'), /mp=ok/);
    r = await call('/api/orders', { method: 'POST', body: JSON.stringify(cardBody('senshi', combo.id, 'token-aprovado')) });
    assert.strictEqual(r.status, 201, JSON.stringify(r.body));
    assert.deepStrictEqual([r.body.order.total, r.body.order.commissionAmount, r.body.order.paymentStatus], [65, 0, 'pago']);
    const senshiCardSent = JSON.parse(mpCalls.filter((c) => c.method === 'POST' && c.url === '/v1/payments').pop().body);
    assert.strictEqual(senshiCardSent.application_fee, 0.6, 'SENSHI: só a comissão da entrega');
    assert.strictEqual(senshiCardSent.transaction_amount, 65);

    // ITALIANBOX liberada de verdade: dono conecta o MP dele, Wesley aprova
    // no ADM e aí o pedido entra no Pix com comissão de 10% separada
    r = await call('/api/panel/mp/connect', { headers: italianH });
    assert.strictEqual(r.status, 200, 'depois da troca de senha, MP libera conectar');
    let cbItalian = await fetch(base + '/api/mp/callback?code=codigo-teste&state='
      + encodeURIComponent(new URL(r.body.url).searchParams.get('state')), { redirect: 'manual' });
    assert.match(cbItalian.headers.get('location'), /mp=ok/);
    r = await call('/api/orders', { method: 'POST', body: JSON.stringify({
      storeId: 'italianbox', customerName: 'Teste', whatsapp: '82999999999', address: 'Rua A, 1',
      bairro: 'Pindorama', payment: 'pix', email: 'cliente@exemplo.com',
      items: [{ id: italianItem, qty: 1 }] }) });
    assert.strictEqual(r.status, 400, 'conectada mas ainda pendente: sem pedido');
    r = await call('/api/admin/stores/italianbox', { method: 'PATCH', headers: adminH,
      body: JSON.stringify({ pendingOwner: false, open: true }) });
    assert.strictEqual(r.status, 200, JSON.stringify(r.body));
    assert.deepStrictEqual([r.body.pendingOwner, r.body.paymentEnabled], [false, true]);
    // abre na mão pra não depender do horário real do teste
    r = await call('/api/panel/store/open', { method: 'PATCH', headers: italianH,
      body: JSON.stringify({ open: true }) });
    assert.strictEqual(r.body.open, true);
    r = await call('/api/orders', { method: 'POST', body: JSON.stringify({
      storeId: 'italianbox', customerName: 'Teste', whatsapp: '82999999999', address: 'Rua A, 1',
      bairro: 'Pindorama', payment: 'pix', email: 'cliente@exemplo.com',
      items: [{ id: italianItem, qty: 1 }] }) });
    assert.strictEqual(r.status, 201, JSON.stringify(r.body));
    assert.deepStrictEqual([r.body.order.subtotal, r.body.order.total, r.body.order.commissionAmount],
      [34.90, 37.90, 3.49], 'Monte seu Macarrão + taxa 3, comissão 10%');

    // ---------- ADM não edita loja dos outros (só o dono, no painel dele) ----------
    // ITALIANBOX já reivindicada/ativada: conteúdo travado pro ADM...
    for (const body of [{ name: 'ITALIANBOX 2' }, { whatsapp: '82911112222' },
      { description: 'mexido' }, { opensAt: '08:00', closesAt: '20:00' },
      { open: false }, { password: 'nova1234' }, { commissionPct: 12, name: 'X' }]) {
      r = await call('/api/admin/stores/italianbox', { method: 'PATCH', headers: adminH,
        body: JSON.stringify(body) });
      assert.strictEqual(r.status, 403, 'ADM bloqueado: ' + JSON.stringify(body));
    }
    r = await call('/api/admin/stores', { headers: adminH });
    const italianLocked = r.body.find((s) => s.id === 'italianbox');
    assert.deepStrictEqual([italianLocked.name, italianLocked.whatsapp, italianLocked.commissionPct,
      italianLocked.opensAt, italianLocked.adminEditable],
      ['ITALIANBOX', '5582999998888', 10, '11:00', false], 'nada mudou na loja do dono');
    assert.strictEqual(r.body.find((s) => s.id === 'senshi').adminEditable, true, 'SENSHI editável');
    // ...mas comissão % continua no ADM (geral do app), SENSHI 0% intocado
    r = await call('/api/admin/stores/italianbox', { method: 'PATCH', headers: adminH,
      body: JSON.stringify({ commissionPct: 12 }) });
    assert.strictEqual(r.status, 200); assert.strictEqual(r.body.commissionPct, 12);
    r = await call('/api/admin/stores/italianbox', { method: 'PATCH', headers: adminH,
      body: JSON.stringify({ commissionPct: 10 }) });
    assert.strictEqual(r.body.commissionPct, 10, 'comissão restaurada');
    r = await call('/api/admin/stores/senshi', { method: 'PATCH', headers: adminH,
      body: JSON.stringify({ commissionPct: 5 }) });
    assert.strictEqual(r.status, 400); assert.match(r.body.error, /SENSHI é 0%/);
    r = await call('/api/admin/stores/senshi', { method: 'PATCH', headers: adminH,
      body: JSON.stringify({ deliveryTime: '40-60 min' }) });
    assert.strictEqual(r.status, 200, 'SENSHI continua editável no ADM');
    // cardápio no ADM: leitura sim, editar não
    r = await call('/api/admin/stores/italianbox/items', { headers: adminH });
    assert.strictEqual(r.status, 200); assert.strictEqual(r.body.length, 9, 'ADM lê o cardápio');
    r = await call('/api/admin/stores/italianbox/items', { method: 'POST', headers: adminH,
      body: JSON.stringify({ name: 'Item do ADM', price: 10 }) });
    assert.strictEqual(r.status, 403, 'ADM não adiciona item na loja dos outros');
    r = await call('/api/admin/items/' + italianItem, { method: 'PATCH', headers: adminH,
      body: JSON.stringify({ price: 1 }) });
    assert.strictEqual(r.status, 403, 'ADM não muda preço do dono');
    r = await call('/api/admin/items/' + italianItem, { method: 'DELETE', headers: adminH });
    assert.strictEqual(r.status, 403, 'ADM não apaga item do dono');
    r = await call('/api/stores/italianbox/menu');
    assert.strictEqual(r.body.items.find((i) => i.id === italianItem).price, 34.90, 'preço intacto');
    // token de ADM não é atalho pelas rotas do painel
    for (const [path, opts] of [
      ['/api/panel/store?storeId=italianbox', { method: 'PATCH', body: JSON.stringify({ description: 'x' }) }],
      ['/api/panel/store/hours', { method: 'PATCH', body: JSON.stringify({ storeId: 'italianbox', opensAt: '08:00', closesAt: '20:00' }) }],
      ['/api/panel/store/open', { method: 'PATCH', body: JSON.stringify({ storeId: 'italianbox', open: false }) }],
      ['/api/panel/items?storeId=italianbox', { method: 'POST', body: JSON.stringify({ name: 'X', price: 10 }) }],
      ['/api/panel/items/' + italianItem, { method: 'PATCH', body: JSON.stringify({ price: 1 }) }],
      ['/api/panel/items/' + italianItem, { method: 'DELETE' }],
      ['/api/panel/store/password?storeId=italianbox', { method: 'POST', body: JSON.stringify({ current: 'italian123', next: 'roubada1' }) }],
      ['/api/panel/mp/disconnect', { method: 'POST', body: JSON.stringify({ storeId: 'italianbox' }) }],
    ]) {
      r = await call(path, { ...opts, headers: adminH });
      assert.strictEqual(r.status, 403, 'painel com token ADM bloqueado: ' + path);
    }
    r = await call('/api/panel/mp/connect?storeId=italianbox', { headers: adminH });
    assert.strictEqual(r.status, 403, 'ADM não conecta MP na conta do dono');
    // pedidos no ADM: leitura sim, mudar etapa não
    r = await call('/api/panel/orders', { headers: adminH });
    assert.strictEqual(r.status, 200, 'ADM lê pedidos de todas');
    const italianOrder = r.body.find((o) => o.storeId === 'italianbox');
    r = await call('/api/panel/orders/' + italianOrder.id + '/status',
      { method: 'PATCH', headers: adminH, body: JSON.stringify({ status: 'aceito' }) });
    assert.strictEqual(r.status, 403, 'etapa do pedido só o dono muda');
    // dono segue editando tudo no painel dele
    r = await call('/api/panel/store', { method: 'PATCH', headers: italianH,
      body: JSON.stringify({ deliveryTime: '50-60 min' }) });
    assert.strictEqual(r.status, 200, 'dono edita dados');
    r = await call('/api/panel/items', { method: 'POST', headers: italianH,
      body: JSON.stringify({ name: 'Item do Dono', price: 15, category: 'Massas' }) });
    assert.strictEqual(r.status, 201, 'dono adiciona item');
    r = await call('/api/panel/items/' + r.body.id, { method: 'DELETE', headers: italianH });
    assert.strictEqual(r.status, 200, 'dono apaga o item dele');
    // loja ainda NÃO reivindicada: Wesley monta; reivindicou, trava
    r = await call('/api/admin/stores', { method: 'POST', headers: adminH, body: JSON.stringify({
      name: 'Montando Teste', category: 'Lanches', commissionPct: 10, pendingOwner: true }) });
    assert.strictEqual(r.status, 201);
    assert.deepStrictEqual([r.body.mustChangePassword, r.body.adminEditable], [true, true]);
    assert.ok(r.body.claimPassword, 'temporária gerada pra repassar');
    const montandoTemp = r.body.claimPassword;
    r = await call('/api/admin/stores/montando-teste/items', { method: 'POST', headers: adminH,
      body: JSON.stringify({ name: 'Item Montado', price: 20, category: 'Lanches' }) });
    assert.strictEqual(r.status, 201, 'montando cardápio antes de reivindicar');
    r = await call('/api/admin/stores/montando-teste', { method: 'PATCH', headers: adminH,
      body: JSON.stringify({ description: 'Lanches da praça', opensAt: '18:00', closesAt: '23:00' }) });
    assert.strictEqual(r.status, 200, 'corrigindo dados antes de reivindicar');
    r = await call('/api/store/login', { method: 'POST',
      body: JSON.stringify({ storeId: 'montando-teste', password: montandoTemp }) });
    r = await call('/api/panel/store/password', { method: 'POST',
      headers: { Authorization: 'Bearer ' + r.body.token },
      body: JSON.stringify({ current: montandoTemp, next: 'montando123' }) });
    assert.strictEqual(r.status, 200, 'dono reivindicou');
    r = await call('/api/admin/stores/montando-teste/items', { method: 'POST', headers: adminH,
      body: JSON.stringify({ name: 'Item Tardio', price: 10 }) });
    assert.strictEqual(r.status, 403, 'reivindicou: cardápio travou pro ADM');
    r = await call('/api/admin/stores/montando-teste', { method: 'PATCH', headers: adminH,
      body: JSON.stringify({ description: 'mexido depois' }) });
    assert.strictEqual(r.status, 403, 'reivindicou: dados travaram pro ADM');
    r = await call('/api/admin/stores/montando-teste', { method: 'PATCH', headers: adminH,
      body: JSON.stringify({ commissionPct: 8 }) });
    assert.strictEqual(r.status, 200, 'comissão continua no ADM');
    r = await call('/api/admin/stores/montando-teste', { method: 'DELETE', headers: adminH });
    assert.strictEqual(r.status, 200, 'apagar loja continua no ADM');


    // ---------- cupons liberados no ADM ----------
    r = await call('/api/admin/coupons', { method: 'POST', body: JSON.stringify({
      code: 'SEMLOGIN', type: 'valor', value: 5 }) });
    assert.strictEqual(r.status, 401, 'cupom só o ADM libera');
    for (const bad of [{ code: 'x', type: 'valor', value: 5 },
      { code: 'OK123', type: 'brinde', value: 5 },
      { code: 'OK123', type: 'percent', value: 150 },
      { code: 'OK123', type: 'valor', value: 0 },
      { code: 'OK123', type: 'valor', value: 5, storeId: 'nao-existe' },
      { code: 'OK123', type: 'valor', value: 5, expiresAt: 'ontem' }]) {
      r = await call('/api/admin/coupons', { method: 'POST', headers: adminH, body: JSON.stringify(bad) });
      assert.strictEqual(r.status, 400, 'cupom inválido recusado: ' + JSON.stringify(bad));
    }
    r = await call('/api/admin/coupons', { method: 'POST', headers: adminH, body: JSON.stringify({
      code: 'bemvindo5', type: 'valor', value: 5, minOrder: 50 }) });
    assert.strictEqual(r.status, 201, JSON.stringify(r.body));
    assert.deepStrictEqual([r.body.code, r.body.uses, r.body.active, r.body.storeId],
      ['BEMVINDO5', 0, true, null], 'código normalizado, todas as lojas');
    const bemvindoId = r.body.id;
    r = await call('/api/admin/coupons', { method: 'POST', headers: adminH, body: JSON.stringify({
      code: 'BEMVINDO5', type: 'valor', value: 5 }) });
    assert.strictEqual(r.status, 409, 'código repetido recusado');
    r = await call('/api/admin/coupons', { method: 'POST', headers: adminH, body: JSON.stringify({
      code: 'SOITALIAN', type: 'valor', value: 5, minOrder: 0, storeId: 'italianbox' }) });
    assert.strictEqual(r.status, 201); assert.strictEqual(r.body.storeName, 'ITALIANBOX');
    const ontem = new Date(Date.now() - 3 * 864e5).toISOString().slice(0, 10); // vencido em qualquer fuso
    r = await call('/api/admin/coupons', { method: 'POST', headers: adminH, body: JSON.stringify({
      code: 'VENCEU', type: 'valor', value: 5, expiresAt: ontem }) });
    assert.strictEqual(r.status, 201);
    // preview no checkout: subtotal pelos itens reais
    const validate = (storeId, code, itemId, qty = 1) => call('/api/coupons/validate',
      { method: 'POST', body: JSON.stringify({ storeId, code, items: [{ id: itemId, qty }] }) });
    r = await validate('loja-mp-teste', 'bemvindo5', mpItem);
    assert.deepStrictEqual([r.status, r.body.code, r.body.discount, r.body.itemsTotal],
      [200, 'BEMVINDO5', 5, 45], 'R$5 off acima de R$50');
    r = await validate('italianbox', 'BEMVINDO5', italianItem);
    assert.strictEqual(r.status, 400); assert.match(r.body.error, /a partir de R\$ 50,00/, 'sem mínimo não vale');
    r = await validate('loja-mp-teste', 'NAOEXISTE', mpItem);
    assert.strictEqual(r.status, 400); assert.match(r.body.error, /cupom inválido/);
    r = await validate('loja-mp-teste', 'SOITALIAN', mpItem);
    assert.strictEqual(r.status, 400); assert.match(r.body.error, /não vale pra essa loja/);
    r = await validate('italianbox', 'SOITALIAN', italianItem);
    assert.strictEqual(r.status, 200); assert.strictEqual(r.body.discount, 5);
    r = await validate('loja-mp-teste', 'VENCEU', mpItem);
    assert.strictEqual(r.status, 400); assert.match(r.body.error, /já venceu/);
    // pedido Pix com cupom: total 48 (45 + entrega 3), comissão 10% de 45
    r = await call('/api/orders', { method: 'POST', body: JSON.stringify({
      storeId: 'loja-mp-teste', customerName: 'Teste', whatsapp: '82999999999', address: 'Rua C, 3',
      bairro: 'Pindorama', payment: 'pix', email: 'cliente@exemplo.com', couponCode: 'bemvindo5',
      items: [{ id: mpItem, qty: 1 }] }) });
    assert.strictEqual(r.status, 201, JSON.stringify(r.body));
    assert.deepStrictEqual([r.body.order.subtotal, r.body.order.discount, r.body.order.couponCode,
      r.body.order.total, r.body.order.commissionAmount], [50, 5, 'BEMVINDO5', 48, 4.5],
      'desconto nos itens, comissão sobre o valor com desconto');
    const couponPixOrder = r.body.order.id;
    const couponSent = JSON.parse(mpCalls.find((c) => c.method === 'POST' && c.url === '/v1/payments'
      && JSON.parse(c.body).external_reference === couponPixOrder).body);
    assert.deepStrictEqual([couponSent.transaction_amount, couponSent.application_fee], [48, 5.1],
      'split ajustado pelo cupom');
    r = await call('/api/admin/coupons', { headers: adminH });
    assert.strictEqual(r.body.find((c) => c.code === 'BEMVINDO5').uses, 0,
      'Pix pendente ainda não conta uso');
    mpPixStatusById[r.body && app.stateForTest().orders.find((o) => o.id === couponPixOrder).mp.paymentId] = 'approved';
    r = await call('/api/orders/' + couponPixOrder + '/payment');
    assert.strictEqual(r.body.paymentStatus, 'pago');
    r = await call('/api/admin/coupons', { headers: adminH });
    assert.strictEqual(r.body.find((c) => c.code === 'BEMVINDO5').uses, 1, 'pagou: contou 1 uso');
    // % com limite de usos: cartão aprovado conta na hora, depois acaba
    r = await call('/api/admin/coupons', { method: 'POST', headers: adminH, body: JSON.stringify({
      code: 'DEZ10', type: 'percent', value: 10, minOrder: 0, maxUses: 1 }) });
    assert.strictEqual(r.status, 201);
    const cardCoupon = { ...cardBody('loja-mp-teste', mpItem, 'token-aprovado'), couponCode: 'DEZ10' };
    r = await call('/api/orders', { method: 'POST', body: JSON.stringify(cardCoupon) });
    assert.strictEqual(r.status, 201, JSON.stringify(r.body));
    assert.deepStrictEqual([r.body.order.discount, r.body.order.total, r.body.order.commissionAmount,
      r.body.order.paymentStatus], [5, 48, 4.5, 'pago'], '10% de R$50');
    const ordersBeforeLimit = app.stateForTest().orders.length;
    const paymentsBeforeLimit = mpCalls.filter((c) => c.method === 'POST' && c.url === '/v1/payments').length;
    r = await call('/api/orders', { method: 'POST', body: JSON.stringify(cardCoupon) });
    assert.strictEqual(r.status, 400); assert.match(r.body.error, /já acabou/);
    assert.strictEqual(app.stateForTest().orders.length, ordersBeforeLimit, 'limite: sem pedido');
    assert.strictEqual(mpCalls.filter((c) => c.method === 'POST' && c.url === '/v1/payments').length,
      paymentsBeforeLimit, 'limite: sem chamar o MP');
    // cartão recusado com cupom não conta uso
    r = await call('/api/orders', { method: 'POST', body: JSON.stringify(
      { ...cardBody('loja-mp-teste', mpItem, 'token-recusado'), couponCode: 'BEMVINDO5' }) });
    assert.strictEqual(r.status, 402);
    r = await call('/api/admin/coupons', { headers: adminH });
    assert.strictEqual(r.body.find((c) => c.code === 'BEMVINDO5').uses, 1, 'recusado não conta uso');
    assert.strictEqual(r.body.find((c) => c.code === 'DEZ10').uses, 1);
    // desativar/ativar
    r = await call('/api/admin/coupons/' + bemvindoId, { method: 'PATCH', headers: adminH,
      body: JSON.stringify({ active: false }) });
    assert.strictEqual(r.body.active, false);
    r = await validate('loja-mp-teste', 'BEMVINDO5', mpItem);
    assert.strictEqual(r.status, 400); assert.match(r.body.error, /desativado/);
    r = await call('/api/admin/coupons/' + bemvindoId, { method: 'PATCH', headers: adminH,
      body: JSON.stringify({ active: true }) });
    assert.strictEqual(r.body.active, true);
    // desconto limitado ao subtotal: SENSHI 0% segue 0, total nunca zero
    r = await call('/api/admin/coupons', { method: 'POST', headers: adminH, body: JSON.stringify({
      code: 'TUDO', type: 'valor', value: 999, minOrder: 0, storeId: 'senshi' }) });
    assert.strictEqual(r.status, 201);
    r = await call('/api/orders', { method: 'POST', body: JSON.stringify({
      storeId: 'senshi', customerName: 'Teste', whatsapp: '82999999999', address: 'Rua A, 1',
      bairro: 'Pindorama', payment: 'pix', email: 'cliente@exemplo.com', couponCode: 'TUDO',
      items: [{ id: combo.id, qty: 1 }] }) });
    assert.strictEqual(r.status, 201, JSON.stringify(r.body));
    assert.deepStrictEqual([r.body.order.discount, r.body.order.total, r.body.order.commissionAmount],
      [62, 3, 0], 'desconto até o subtotal, paga só a entrega, SENSHI 0%');
    const tudoSent = JSON.parse(mpCalls.filter((c) => c.method === 'POST' && c.url === '/v1/payments').pop().body);
    assert.strictEqual(tudoSent.transaction_amount, 3);
    assert.strictEqual(tudoSent.application_fee, 0.6, 'itens zerados pelo cupom, entrega segue dividida');
    // comissão do mês pelo valor real (com desconto)
    r = await call('/api/admin/commission', { headers: adminH });
    const couponRow = r.body.rows.find((x) => x.storeId === 'loja-mp-teste');
    assert.deepStrictEqual([couponRow.sales, couponRow.discounts, couponRow.commissionReceived, couponRow.commissionDue],
      [190, 10, 19, 0], 'vendas e comissão já com desconto de cupom');
    // apagar cupom
    r = await call('/api/admin/coupons', { headers: adminH });
    const venceuId = r.body.find((c) => c.code === 'VENCEU').id;
    r = await call('/api/admin/coupons/' + venceuId, { method: 'DELETE', headers: adminH });
    assert.strictEqual(r.status, 200);
    r = await validate('loja-mp-teste', 'VENCEU', mpItem);
    assert.strictEqual(r.status, 400);

    // ---------- anúncios do Wesley na home ----------
    r = await call('/api/ads');
    assert.deepStrictEqual(r.body, [], 'sem anúncio ativo, home sem banner');
    r = await call('/api/admin/ads', { method: 'POST', body: JSON.stringify({ title: 'Sem login', storeId: 'senshi' }) });
    assert.strictEqual(r.status, 401, 'anúncio só o ADM cria');
    for (const bad of [{ title: '', storeId: 'senshi' },
      { title: 'Sem destino' },
      { title: 'Loja errada', storeId: 'nao-existe' },
      { title: 'Link ruim', link: 'javascript:alert(1)' },
      { title: 'Foto ruim', storeId: 'senshi', image: 'data:text/html;base64,x' },
      { title: 'Ordem ruim', storeId: 'senshi', sort: -1 }]) {
      r = await call('/api/admin/ads', { method: 'POST', headers: adminH, body: JSON.stringify(bad) });
      assert.strictEqual(r.status, 400, 'anúncio inválido recusado: ' + JSON.stringify(bad));
    }
    // anúncio pra loja do app, ordem automática
    r = await call('/api/admin/ads', { method: 'POST', headers: adminH, body: JSON.stringify({
      title: 'Combo da semana', text: 'Só hoje no SENSHI',
      image: 'https://exemplo.com/foto.jpg', storeId: 'senshi' }) });
    assert.strictEqual(r.status, 201, JSON.stringify(r.body));
    assert.deepStrictEqual([r.body.storeId, r.body.storeName, r.body.link, r.body.active, r.body.sort],
      ['senshi', 'SENSHI', '', true, 1], 'destino loja, ordem automática');
    const adLojaId = r.body.id;
    // anúncio pro WhatsApp (número solto vira wa.me), ordem manual menor = primeiro
    r = await call('/api/admin/ads', { method: 'POST', headers: adminH, body: JSON.stringify({
      title: 'Chama no WhatsApp', link: '82999999999', sort: 0 }) });
    assert.strictEqual(r.status, 201, JSON.stringify(r.body));
    assert.strictEqual(r.body.link, 'https://wa.me/5582999999999', 'número vira link do WhatsApp');
    const adWhatsId = r.body.id;
    // anúncio inativo não sai na home
    r = await call('/api/admin/ads', { method: 'POST', headers: adminH, body: JSON.stringify({
      title: 'Escondido', link: 'www.exemplo.com.br', active: false }) });
    assert.strictEqual(r.status, 201);
    assert.strictEqual(r.body.link, 'https://www.exemplo.com.br', 'www. ganha https://');
    const adInativoId = r.body.id;
    r = await call('/api/ads');
    assert.deepStrictEqual(r.body.map((a) => a.title), ['Chama no WhatsApp', 'Combo da semana'],
      'home: só ativos, em ordem (menor primeiro)');
    // editar: trocar título/texto e o destino pra loja
    r = await call('/api/admin/ads/' + adWhatsId, { method: 'PATCH', headers: adminH,
      body: JSON.stringify({ title: 'Massa da casa', text: 'Pede aí', storeId: 'italianbox' }) });
    assert.strictEqual(r.status, 200, JSON.stringify(r.body));
    assert.deepStrictEqual([r.body.title, r.body.storeId, r.body.link],
      ['Massa da casa', 'italianbox', ''], 'editar troca destino pra loja e limpa o link');
    // desativar tira da home; reativar volta
    r = await call('/api/admin/ads/' + adLojaId, { method: 'PATCH', headers: adminH,
      body: JSON.stringify({ active: false }) });
    assert.strictEqual(r.status, 200);
    r = await call('/api/ads');
    assert.deepStrictEqual(r.body.map((a) => a.title), ['Massa da casa'], 'desativado some da home');
    r = await call('/api/admin/ads/' + adLojaId, { method: 'PATCH', headers: adminH,
      body: JSON.stringify({ active: true }) });
    assert.strictEqual(r.status, 200);
    // ADM lista todos (inclusive inativo), em ordem
    r = await call('/api/admin/ads', { headers: adminH });
    assert.deepStrictEqual(r.body.map((a) => a.title),
      ['Massa da casa', 'Combo da semana', 'Escondido'], 'ADM lista em ordem, com inativo');
    // apagar
    for (const id of [adLojaId, adWhatsId, adInativoId]) {
      r = await call('/api/admin/ads/' + id, { method: 'DELETE', headers: adminH });
      assert.strictEqual(r.status, 200);
    }
    r = await call('/api/ads');
    assert.deepStrictEqual(r.body, [], 'apagou tudo: home sem banner de novo');
    // bug 23/12 23:08: Publicar com id de edição velho dava
    // "anúncio não encontrado" (PATCH em id morto). PATCH morto é 404,
    // e o payload exato dele (foto + SENSHI + ativo) cria via POST.
    r = await call('/api/admin/ads/anuncio_inexistente', { method: 'PATCH', headers: adminH,
      body: JSON.stringify({ title: 'Combo 02', storeId: 'senshi' }) });
    assert.strictEqual(r.status, 404); assert.match(r.body.error, /anúncio não encontrado/);
    r = await call('/api/admin/ads', { method: 'POST', headers: adminH, body: JSON.stringify({
      title: 'Combo 02', text: '',
      image: 'https://senshi-production.up.railway.app/images/combo02.jpg',
      storeId: 'senshi', link: '', sort: null, active: true }) });
    assert.strictEqual(r.status, 201, JSON.stringify(r.body));
    const adComboId = r.body.id;
    r = await call('/api/ads');
    assert.deepStrictEqual(r.body.map((a) => a.title), ['Combo 02'], 'anúncio dele sai na home');
    r = await call('/api/admin/ads/' + adComboId, { method: 'DELETE', headers: adminH });
    assert.strictEqual(r.status, 200);
    // preço do anúncio: padrão R$5/hora e R$30/dia, Wesley muda no ADM
    r = await call('/api/ads/prices');
    assert.deepStrictEqual(r.body, { hour: 5, day: 30 }, 'preço padrão do anúncio');
    r = await call('/api/admin/settings', { method: 'PATCH',
      body: JSON.stringify({ adPriceHour: 99, adPriceDay: 99 }) });
    assert.strictEqual(r.status, 401, 'preço do anúncio só o ADM muda');
    r = await call('/api/admin/settings', { method: 'PATCH', headers: adminH,
      body: JSON.stringify({ adPriceHour: -1, adPriceDay: 30 }) });
    assert.strictEqual(r.status, 400, 'preço negativo recusado');
    r = await call('/api/admin/settings', { method: 'PATCH', headers: adminH,
      body: JSON.stringify({ adPriceHour: 7.5, adPriceDay: 40 }) });
    assert.strictEqual(r.status, 200, JSON.stringify(r.body));
    assert.deepStrictEqual([r.body.adPriceHour, r.body.adPriceDay], [7.5, 40],
      'ADM muda os preços sem mexer na % da entrega');
    r = await call('/api/ads/prices');
    assert.deepStrictEqual(r.body, { hour: 7.5, day: 40 }, 'home mostra o preço atual');
    r = await call('/api/admin/settings', { method: 'PATCH', headers: adminH,
      body: JSON.stringify({ adPriceHour: 5, adPriceDay: 30 }) });
    assert.strictEqual(r.status, 200);
    // duração: horas/dias vira vencimento e sai do ar sozinho ao vencer
    for (const bad of [{ title: 'Duração zero', storeId: 'senshi', durationValue: 0, durationUnit: 'horas' },
      { title: 'Duração negativa', storeId: 'senshi', durationValue: -2, durationUnit: 'dias' },
      { title: 'Unidade errada', storeId: 'senshi', durationValue: 1, durationUnit: 'semanas' },
      { title: 'Sem quantidade', storeId: 'senshi', durationUnit: 'horas' }]) {
      r = await call('/api/admin/ads', { method: 'POST', headers: adminH, body: JSON.stringify(bad) });
      assert.strictEqual(r.status, 400, 'duração inválida recusada: ' + JSON.stringify(bad));
    }
    const antes = Date.now();
    r = await call('/api/admin/ads', { method: 'POST', headers: adminH, body: JSON.stringify({
      title: 'Por 2 horas', storeId: 'senshi', durationValue: 2, durationUnit: 'horas' }) });
    assert.strictEqual(r.status, 201, JSON.stringify(r.body));
    assert.deepStrictEqual([r.body.durationValue, r.body.durationUnit, r.body.expired], [2, 'horas', false]);
    const venceEm = Date.parse(r.body.expiresAt);
    assert.ok(venceEm >= antes + 2 * 3600e3 - 5000 && venceEm <= Date.now() + 2 * 3600e3 + 5000,
      'vence 2 horas depois de criar');
    const adDuracaoId = r.body.id, venceOriginal = r.body.expiresAt;
    // editar sem mudar a duração não renova o vencimento
    r = await call('/api/admin/ads/' + adDuracaoId, { method: 'PATCH', headers: adminH,
      body: JSON.stringify({ title: 'Por 2 horas (editado)', storeId: 'senshi',
        durationValue: 2, durationUnit: 'horas' }) });
    assert.strictEqual(r.status, 200, JSON.stringify(r.body));
    assert.strictEqual(r.body.expiresAt, venceOriginal, 'editar não renova sem querer');
    // mudar a duração conta de agora (1 dia)
    r = await call('/api/admin/ads/' + adDuracaoId, { method: 'PATCH', headers: adminH,
      body: JSON.stringify({ title: 'Por 1 dia', storeId: 'senshi',
        durationValue: 1, durationUnit: 'dias' }) });
    assert.strictEqual(r.status, 200, JSON.stringify(r.body));
    assert.ok(Date.parse(r.body.expiresAt) > Date.parse(venceOriginal), 'nova duração estende o vencimento');
    // vencido não sai na home, mas o ADM vê com selo de vencido
    r = await call('/api/admin/ads', { method: 'POST', headers: adminH, body: JSON.stringify({
      title: 'Já venceu', storeId: 'senshi',
      expiresAt: new Date(Date.now() - 3600e3).toISOString() }) });
    assert.strictEqual(r.status, 201, JSON.stringify(r.body));
    assert.strictEqual(r.body.expired, true, 'anúncio vencido marcado');
    const adVencidoId = r.body.id;
    r = await call('/api/ads');
    assert.deepStrictEqual(r.body.map((a) => a.title), ['Por 1 dia'],
      'home: vencido sai do ar sozinho, válido fica');
    r = await call('/api/admin/ads', { headers: adminH });
    assert.strictEqual(r.body.find((a) => a.id === adVencidoId).expired, true,
      'ADM lista o vencido pra ele renovar ou apagar');
    // limpar a duração deixa sem prazo e volta pra home
    r = await call('/api/admin/ads/' + adVencidoId, { method: 'PATCH', headers: adminH,
      body: JSON.stringify({ title: 'Sem prazo agora', storeId: 'senshi',
        durationValue: null, durationUnit: '' }) });
    assert.strictEqual(r.status, 200, JSON.stringify(r.body));
    assert.deepStrictEqual([r.body.expiresAt, r.body.expired], [null, false], 'sem prazo não vence');
    r = await call('/api/ads');
    assert.deepStrictEqual(r.body.map((a) => a.title), ['Por 1 dia', 'Sem prazo agora'],
      'renovado volta pra home');
    for (const id of [adDuracaoId, adVencidoId]) {
      r = await call('/api/admin/ads/' + id, { method: 'DELETE', headers: adminH });
      assert.strictEqual(r.status, 200);
    }
    r = await call('/api/ads');
    assert.deepStrictEqual(r.body, [], 'limpou os anúncios de duração');

    // ---------- avaliação, pontuação e ranking ----------
    r = await call('/api/stores');
    const senshiPub = r.body.find((x) => x.id === 'senshi');
    assert.deepStrictEqual([senshiPub.rating, senshiPub.ratingCount], [null, 0],
      'SENSHI sem nota inventada (nada de 4.9 fixo)');
    // só pedido entregue avalia, 1 a 5, uma vez por pedido
    r = await call('/api/orders/' + couponPixOrder + '/rating', { method: 'POST',
      body: JSON.stringify({ stars: 5 }) });
    assert.strictEqual(r.status, 400); assert.match(r.body.error, /depois que o pedido for entregue/);
    r = await call('/api/orders/' + couponPixOrder + '/rating', { method: 'POST',
      body: JSON.stringify({ stars: 6 }) });
    assert.strictEqual(r.status, 400); assert.match(r.body.error, /1 a 5/);
    const deliverAndRate = async (storeId, itemId, headers, stars, comment) => {
      let rr = await call('/api/orders', { method: 'POST',
        body: JSON.stringify(cardBody(storeId, itemId, 'token-aprovado')) });
      assert.strictEqual(rr.status, 201, JSON.stringify(rr.body));
      const oid = rr.body.order.id;
      rr = await call('/api/panel/orders/' + oid + '/status', { method: 'PATCH', headers,
        body: JSON.stringify({ status: 'entregue' }) });
      assert.strictEqual(rr.status, 200);
      rr = await call('/api/orders/' + oid);
      assert.deepStrictEqual([rr.body.status, rr.body.canRate, rr.body.rated], ['entregue', true, false]);
      rr = await call('/api/orders/' + oid + '/rating', { method: 'POST',
        body: JSON.stringify({ stars, comment }) });
      assert.strictEqual(rr.status, 201, JSON.stringify(rr.body));
      return oid;
    };
    // entrega o pedido do cupom e avalia 5
    r = await call('/api/panel/orders/' + couponPixOrder + '/status', { method: 'PATCH', headers: mpStoreH,
      body: JSON.stringify({ status: 'entregue' }) });
    assert.strictEqual(r.status, 200);
    r = await call('/api/orders/' + couponPixOrder + '/rating', { method: 'POST',
      body: JSON.stringify({ stars: 5, comment: 'Chegou rapidinho' }) });
    assert.strictEqual(r.status, 201);
    assert.deepStrictEqual([r.body.storeRating, r.body.ratingCount], [5, 1]);
    r = await call('/api/orders/' + couponPixOrder + '/rating', { method: 'POST',
      body: JSON.stringify({ stars: 1 }) });
    assert.strictEqual(r.status, 409, 'uma avaliação por pedido');
    await deliverAndRate('loja-mp-teste', mpItem, mpStoreH, 4, '');
    await deliverAndRate('loja-mp-teste', mpItem, mpStoreH, 5, 'Top');
    await deliverAndRate('italianbox', italianItem, italianH, 5, 'Massa ótima');
    // ranking: SENSHI destaque no topo; depois melhor nota (mín. 3);
    // avaliada com poucas antes de sem avaliação
    r = await call('/api/stores');
    assert.strictEqual(r.body[0].id, 'senshi', 'SENSHI em destaque no topo');
    const ids = r.body.map((x) => x.id);
    assert.ok(ids.indexOf('loja-mp-teste') < ids.indexOf('italianbox'),
      'loja com 3 avaliações (4,7) antes da de 1 avaliação (5,0): ' + ids.join(','));
    assert.ok(ids.indexOf('italianbox') < ids.indexOf('vitrine-teste'),
      'avaliada antes de sem avaliação: ' + ids.join(','));
    const mpPubRated = r.body.find((x) => x.id === 'loja-mp-teste');
    assert.deepStrictEqual([mpPubRated.rating, mpPubRated.ratingCount, mpPubRated.topRated],
      [4.7, 3, true], 'média real + selo mais bem avaliada');
    const italianPubRated = r.body.find((x) => x.id === 'italianbox');
    assert.deepStrictEqual([italianPubRated.rating, italianPubRated.ratingCount, italianPubRated.topRated],
      [5, 1, false], 'poucas avaliações: nota real, sem selo');
    assert.strictEqual(r.body.find((x) => x.id === 'vitrine-teste').rating, null,
      'sem avaliação, sem nota');
    // painel da loja vê nota e recentes; ADM vê todas
    r = await call('/api/panel/ratings', { headers: mpStoreH });
    assert.deepStrictEqual([r.body.avg, r.body.count], [4.7, 3]);
    assert.strictEqual(r.body.ratings[0].comment, 'Top', 'recente primeiro');
    assert.ok(r.body.ratings.every((x) => x.storeId === 'loja-mp-teste'), 'dono só vê as dele');
    r = await call('/api/panel/ratings', { headers: adminH });
    assert.strictEqual(r.body.count, 4, 'ADM vê todas');
    assert.ok(r.body.ratings.some((x) => x.storeName === 'ITALIANBOX'));


    // ---------- comissão da entrega + app do entregador ----------
    r = await call('/api/admin/settings', { headers: adminH });
    assert.strictEqual(r.body.deliveryCommissionPct, 20, 'padrão 20% da entrega pro Wesley');
    r = await call('/api/admin/settings', { method: 'PATCH', headers: adminH,
      body: JSON.stringify({ deliveryCommissionPct: 95 }) });
    assert.strictEqual(r.status, 400, '% inválida recusada');
    // exemplo: taxa Botafogo R$7 -> R$1,40 Wesley / R$5,60 entregador
    const botafogoCard = { ...cardBody('loja-mp-teste', mpItem, 'token-aprovado'), bairro: 'Botafogo' };
    r = await call('/api/orders', { method: 'POST', body: JSON.stringify(botafogoCard) });
    assert.strictEqual(r.status, 201, JSON.stringify(r.body));
    assert.deepStrictEqual([r.body.order.deliveryFee, r.body.order.deliveryCommissionPct,
      r.body.order.deliveryCommissionAmount, r.body.order.courierAmount, r.body.order.total],
      [7, 20, 1.4, 5.6, 57], 'taxa R$7: 1,40 Wesley + 5,60 entregador');
    const deliveryOrder = r.body.order.id;
    const deliverySent = JSON.parse(mpCalls.filter((c) => c.method === 'POST' && c.url === '/v1/payments').pop().body);
    assert.strictEqual(deliverySent.application_fee, 6.4, 'split: itens 5 + entrega 1,40');
    // cadastro/login do entregador
    r = await call('/api/courier/signup', { method: 'POST', body: JSON.stringify({
      name: 'Entregador Um', whatsapp: '82 98888-1111', password: 'entrega123' }) });
    assert.strictEqual(r.status, 400); assert.match(r.body.error, /chave Pix/);
    r = await call('/api/courier/signup', { method: 'POST', body: JSON.stringify({
      name: 'Entregador Um', whatsapp: '82 98888-1111', pixKey: 'ent1@pix.com', password: 'entrega123' }) });
    assert.strictEqual(r.status, 201, JSON.stringify(r.body));
    const courier1H = { Authorization: 'Bearer ' + r.body.token };
    const courier1Id = r.body.courier.id;
    assert.deepStrictEqual([r.body.courier.online, r.body.courier.earnings.pending], [false, 0]);
    r = await call('/api/courier/signup', { method: 'POST', body: JSON.stringify({
      name: 'Outro', whatsapp: '82988881111', pixKey: 'x@pix.com', password: 'entrega123' }) });
    assert.strictEqual(r.status, 409, 'WhatsApp repetido recusado');
    r = await call('/api/courier/signup', { method: 'POST', body: JSON.stringify({
      name: 'Entregador Dois', whatsapp: '82 98888-2222', pixKey: 'ent2@pix.com', password: 'entrega123' }) });
    assert.strictEqual(r.status, 201);
    const courier2H = { Authorization: 'Bearer ' + r.body.token };
    const courier2Id = r.body.courier.id;
    r = await call('/api/courier/login', { method: 'POST', body: JSON.stringify({
      whatsapp: '82988881111', password: 'errada' }) });
    assert.strictEqual(r.status, 401);
    r = await call('/api/courier/login', { method: 'POST', body: JSON.stringify({
      whatsapp: '82 98888-1111', password: 'entrega123' }) });
    assert.strictEqual(r.status, 200, 'login do entregador');
    // chamar entregador: só pedido pago e aceito/preparando, só o dono
    r = await call('/api/panel/orders/' + deliveryOrder + '/call-courier',
      { method: 'POST', headers: mpStoreH, body: '{}' });
    assert.strictEqual(r.status, 400); assert.match(r.body.error, /aceita o pedido primeiro/);
    r = await call('/api/panel/orders/' + deliveryOrder + '/status', { method: 'PATCH', headers: mpStoreH,
      body: JSON.stringify({ status: 'preparando' }) });
    assert.strictEqual(r.status, 200);
    r = await call('/api/panel/orders/' + deliveryOrder + '/call-courier',
      { method: 'POST', headers: adminH, body: '{}' });
    assert.strictEqual(r.status, 403, 'ADM não chama entregador pela loja dos outros');
    r = await call('/api/panel/orders/' + deliveryOrder + '/call-courier',
      { method: 'POST', headers: mpStoreH, body: '{}' });
    assert.strictEqual(r.status, 200, JSON.stringify(r.body));
    assert.deepStrictEqual([r.body.order.delivery.status, r.body.couriersOnline], ['ofertada', 0],
      'oferta criada, ninguém online ainda');
    r = await call('/api/panel/orders/' + deliveryOrder + '/call-courier',
      { method: 'POST', headers: mpStoreH, body: '{}' });
    assert.strictEqual(r.status, 409, 'não chama duas vezes');
    // offline não vê oferta; online vê líquido, sem itens/valor do pedido
    r = await call('/api/courier/offers', { headers: courier1H });
    assert.deepStrictEqual([r.body.online, r.body.offers.length], [false, 0]);
    for (const h of [courier1H, courier2H]) {
      r = await call('/api/courier/online', { method: 'PATCH', headers: h, body: JSON.stringify({ online: true }) });
      assert.strictEqual(r.body.courier.online, true);
    }
    r = await call('/api/courier/offers', { headers: courier1H });
    assert.strictEqual(r.body.offers.length, 1);
    const offer = r.body.offers[0];
    assert.deepStrictEqual([offer.storeName, offer.bairro, offer.courierAmount],
      ['Loja MP Teste', 'Botafogo', 5.6], 'oferta mostra quanto ELE recebe');
    assert.ok(!('items' in offer) && !('total' in offer) && !('customerName' in offer),
      'oferta sem itens, sem valor do pedido, sem cliente');
    // quem aceitar primeiro fica
    r = await call('/api/courier/offers/' + deliveryOrder + '/accept',
      { method: 'POST', headers: courier1H, body: '{}' });
    assert.strictEqual(r.status, 200); assert.strictEqual(r.body.delivery.status, 'aceita');
    assert.strictEqual(r.body.delivery.customerName, 'Teste', 'depois de aceitar vê o cliente');
    r = await call('/api/courier/offers/' + deliveryOrder + '/accept',
      { method: 'POST', headers: courier2H, body: '{}' });
    assert.strictEqual(r.status, 409); assert.match(r.body.error, /já pegou/);
    r = await call('/api/courier/offers', { headers: courier2H });
    assert.strictEqual(r.body.offers.length, 0, 'oferta some pros outros');
    // etapas em ordem; pedido acompanha (saiu -> entregue, libera avaliação)
    r = await call('/api/courier/delivery/' + deliveryOrder + '/step',
      { method: 'POST', headers: courier1H, body: JSON.stringify({ step: 'chegou' }) });
    assert.strictEqual(r.status, 400, 'etapa fora de ordem recusada');
    r = await call('/api/courier/delivery/' + deliveryOrder + '/step',
      { method: 'POST', headers: courier2H, body: JSON.stringify({ step: 'coletada' }) });
    assert.strictEqual(r.status, 404, 'só o entregador da corrida mexe');
    for (const step of ['coletada', 'chegou', 'entregue']) {
      r = await call('/api/courier/delivery/' + deliveryOrder + '/step',
        { method: 'POST', headers: courier1H, body: JSON.stringify({ step }) });
      assert.strictEqual(r.status, 200, step);
    }
    assert.deepStrictEqual([r.body.earnings.deliveries, r.body.earnings.pending, r.body.earnings.total],
      [1, 5.6, 5.6], 'ganho líquido registrado a receber');
    r = await call('/api/orders/' + deliveryOrder);
    assert.deepStrictEqual([r.body.status, r.body.canRate, r.body.courierName],
      ['entregue', true, 'Entregador Um'], 'entregue pelo entregador libera avaliação');
    // ADM: lista, online agora, ganhos; loja marca o repasse feito
    r = await call('/api/admin/couriers', { headers: adminH });
    assert.strictEqual(r.body.onlineNow, 2, 'dois online agora');
    const admCourier1 = r.body.couriers.find((c) => c.id === courier1Id);
    assert.deepStrictEqual([admCourier1.earnings.deliveries, admCourier1.earnings.pending], [1, 5.6]);
    r = await call('/api/panel/orders/' + deliveryOrder + '/courier-payout',
      { method: 'POST', headers: mpStoreH, body: '{}' });
    assert.strictEqual(r.status, 200); assert.strictEqual(r.body.order.delivery.payoutStatus, 'pago');
    r = await call('/api/courier/me', { headers: courier1H });
    assert.deepStrictEqual([r.body.courier.earnings.pending, r.body.courier.earnings.received], [0, 5.6]);
    assert.strictEqual(r.body.history[0].payoutStatus, 'pago');
    // segunda corrida: repasse em lote pelo ADM
    r = await call('/api/orders', { method: 'POST', body: JSON.stringify(botafogoCard) });
    const deliveryOrder2 = r.body.order.id;
    await call('/api/panel/orders/' + deliveryOrder2 + '/status', { method: 'PATCH', headers: mpStoreH,
      body: JSON.stringify({ status: 'aceito' }) });
    await call('/api/panel/orders/' + deliveryOrder2 + '/call-courier',
      { method: 'POST', headers: mpStoreH, body: '{}' });
    await call('/api/courier/offers/' + deliveryOrder2 + '/accept',
      { method: 'POST', headers: courier1H, body: '{}' });
    for (const step of ['coletada', 'chegou', 'entregue'])
      await call('/api/courier/delivery/' + deliveryOrder2 + '/step',
        { method: 'POST', headers: courier1H, body: JSON.stringify({ step }) });
    r = await call('/api/admin/couriers/' + courier1Id + '/payout',
      { method: 'POST', headers: adminH, body: '{}' });
    assert.deepStrictEqual([r.body.paid, r.body.deliveries, r.body.courier.earnings.pending],
      [5.6, 1, 0], 'ADM marca repasse em lote');
    // comissão do mês: entrega separada
    r = await call('/api/admin/commission', { headers: adminH });
    const delivRow = r.body.rows.find((x) => x.storeId === 'loja-mp-teste');
    assert.ok(delivRow.deliveryCommissionReceived > 0, 'comissão de entrega separada no mês');
    assert.strictEqual(r.body.deliveryCommissionPct, 20);
    // desativar entregador bloqueia login
    r = await call('/api/admin/couriers/' + courier2Id, { method: 'PATCH', headers: adminH,
      body: JSON.stringify({ active: false }) });
    assert.deepStrictEqual([r.body.active, r.body.online], [false, false]);
    r = await call('/api/courier/login', { method: 'POST', body: JSON.stringify({
      whatsapp: '82988882222', password: 'entrega123' }) });
    assert.strictEqual(r.status, 403, 'desativado não entra');

    // ---------- dinheiro: comissão acumulada desconta no próximo Pix/cartão ----------
    // Ideia do Wesley: vendeu em dinheiro, a comissão (itens + entrega)
    // acumula; na próxima venda Pix/cartão o split desconta as duas.
    r = await call('/api/admin/stores', { method: 'POST', headers: adminH, body: JSON.stringify({
      name: 'Dinheiro Teste', category: 'Teste', whatsapp: '82966665555', commissionPct: 10,
      password: 'dinheiro123' }) });
    assert.strictEqual(r.status, 201, JSON.stringify(r.body));
    r = await call('/api/admin/stores/dinheiro-teste/items', { method: 'POST', headers: adminH,
      body: JSON.stringify({ name: 'Prato Dinheiro', price: 50, category: 'Teste' }) });
    const dinheiroItem = r.body.id;
    r = await call('/api/admin/stores/dinheiro-teste/items', { method: 'POST', headers: adminH,
      body: JSON.stringify({ name: 'Item Barato', price: 5, category: 'Teste' }) });
    const baratoItem = r.body.id;
    r = await call('/api/store/login', { method: 'POST',
      body: JSON.stringify({ storeId: 'dinheiro-teste', password: 'dinheiro123' }) });
    const dinheiroH = { Authorization: 'Bearer ' + r.body.token };
    r = await call('/api/panel/store/password', { method: 'POST', headers: dinheiroH,
      body: JSON.stringify({ current: 'dinheiro123', next: 'dinheiro456' }) });
    assert.strictEqual(r.status, 200);
    r = await call('/api/admin/stores/dinheiro-teste', { method: 'PATCH', headers: adminH,
      body: JSON.stringify({ pendingOwner: false, open: true }) });
    assert.strictEqual(r.body.paymentEnabled, false, 'sem MP: nem dinheiro recebe');
    r = await call('/api/orders', { method: 'POST', body: JSON.stringify({
      storeId: 'dinheiro-teste', customerName: 'Teste', whatsapp: '82999999999',
      address: 'Rua G, 7', bairro: 'Pindorama', payment: 'dinheiro', changeFor: 100,
      items: [{ id: dinheiroItem, qty: 1 }] }) });
    assert.strictEqual(r.status, 400); assert.match(r.body.error, /inclusive em dinheiro/);
    r = await call('/api/panel/mp/connect', { headers: dinheiroH });
    const cbDinheiro = await fetch(base + '/api/mp/callback?code=codigo-teste&state='
      + encodeURIComponent(new URL(r.body.url).searchParams.get('state')), { redirect: 'manual' });
    assert.match(cbDinheiro.headers.get('location'), /mp=ok/);
    await call('/api/panel/store/open', { method: 'PATCH', headers: dinheiroH,
      body: JSON.stringify({ open: true }) });
    r = await call('/api/admin/coupons', { method: 'POST', headers: adminH, body: JSON.stringify({
      code: 'DINHEIRO5', type: 'valor', value: 5, minOrder: 0, storeId: 'dinheiro-teste', maxUses: 2 }) });
    assert.strictEqual(r.status, 201);
    const cashBody = (itemId, extra = {}) => ({ storeId: 'dinheiro-teste', customerName: 'Teste',
      whatsapp: '82999999999', address: 'Rua G, 7', bairro: 'Pindorama', payment: 'dinheiro',
      changeFor: 100, items: [{ id: itemId, qty: 1 }], ...extra });
    const pixBody = (itemId) => ({ storeId: 'dinheiro-teste', customerName: 'Teste',
      whatsapp: '82999999999', address: 'Rua G, 7', bairro: 'Pindorama', payment: 'pix',
      email: 'cliente@exemplo.com', items: [{ id: itemId, qty: 1 }] });
    const balanceOf = async (h) => (await call('/api/panel/store', { headers: h })).body.commissionBalance;
    const commissionRow = async (storeId) => (await call('/api/admin/commission', { headers: adminH }))
      .body.rows.find((x) => x.storeId === storeId);
    const sentFee = (orderId) => JSON.parse(mpCalls.filter((c) => c.method === 'POST'
      && c.url === '/v1/payments' && JSON.parse(c.body).external_reference === orderId).pop().body);
    // 1) dinheiro com cupom acumula: itens 45 -> 4,50 + entrega 0,60 = 5,10
    r = await call('/api/orders', { method: 'POST',
      body: JSON.stringify(cashBody(dinheiroItem, { couponCode: 'DINHEIRO5' })) });
    assert.strictEqual(r.status, 201, JSON.stringify(r.body));
    assert.deepStrictEqual([r.body.order.payment, r.body.order.paymentStatus, r.body.order.total,
      r.body.order.changeFor, r.body.order.commissionAmount, r.body.order.deliveryCommissionAmount,
      r.body.order.cashCommissionAmount, r.body.cash.commissionAccumulated],
      ['dinheiro', 'na_entrega', 48, 100, 4.5, 0.6, 5.1, 5.1], 'dinheiro acumula itens+entrega');
    const cashOrder1 = r.body.order.id;
    let bal = await balanceOf(dinheiroH);
    assert.deepStrictEqual([bal.accumulated, bal.itemAmount, bal.deliveryAmount, bal.reserved, bal.available],
      [5.1, 4.5, 0.6, 0, 5.1], 'painel da loja mostra o acumulado');
    let dRow = await commissionRow('dinheiro-teste');
    assert.deepStrictEqual([dRow.commissionReceived, dRow.deliveryCommissionReceived,
      dRow.commissionAccumulated, dRow.deliveryCommissionAccumulated, dRow.accumulatedTotal, dRow.commissionDue],
      [0, 0, 4.5, 0.6, 5.1, 0], 'mês: acumulada a descontar, não recebida');
    r = await call('/api/orders/' + cashOrder1);
    assert.deepStrictEqual([r.body.payment, r.body.changeFor], ['dinheiro', 100],
      'acompanhamento mostra dinheiro e troco');
    r = await call('/api/admin/coupons', { headers: adminH });
    assert.strictEqual(r.body.find((c) => c.code === 'DINHEIRO5').uses, 1, 'dinheiro conta uso do cupom');
    // troco menor que o total: recusado, sem pedido, sem acumular
    const ordersBeforeChange = app.stateForTest().orders.length;
    r = await call('/api/orders', { method: 'POST',
      body: JSON.stringify(cashBody(dinheiroItem, { changeFor: 10 })) });
    assert.strictEqual(r.status, 400); assert.match(r.body.error, /troco inválido/);
    assert.strictEqual(app.stateForTest().orders.length, ordersBeforeChange);
    assert.strictEqual((await balanceOf(dinheiroH)).accumulated, 5.1);
    // dinheiro recusado pela loja sai do acumulado e devolve o cupom
    r = await call('/api/orders', { method: 'POST',
      body: JSON.stringify(cashBody(dinheiroItem, { couponCode: 'DINHEIRO5' })) });
    const cashRefused = r.body.order.id;
    assert.strictEqual((await balanceOf(dinheiroH)).accumulated, 10.2);
    r = await call('/api/panel/orders/' + cashRefused + '/status',
      { method: 'PATCH', headers: dinheiroH, body: JSON.stringify({ status: 'recusado' }) });
    assert.strictEqual(r.status, 200);
    assert.strictEqual((await balanceOf(dinheiroH)).accumulated, 5.1, 'recusado não acumula');
    r = await call('/api/admin/coupons', { headers: adminH });
    assert.strictEqual(r.body.find((c) => c.code === 'DINHEIRO5').uses, 1, 'recusado devolve o cupom');
    // entregador também pra pedido em dinheiro aceito
    await call('/api/panel/orders/' + cashOrder1 + '/status',
      { method: 'PATCH', headers: dinheiroH, body: JSON.stringify({ status: 'aceito' }) });
    r = await call('/api/panel/orders/' + cashOrder1 + '/call-courier',
      { method: 'POST', headers: dinheiroH, body: '{}' });
    assert.strictEqual(r.status, 200, JSON.stringify(r.body));
    assert.strictEqual(r.body.order.delivery.status, 'ofertada');
    await call('/api/panel/orders/' + cashOrder1 + '/cancel-courier',
      { method: 'POST', headers: dinheiroH, body: '{}' });
    // 2) Pix seguinte desconta as duas: própria 5,60 + acumulado 5,10 = 10,70
    r = await call('/api/orders', { method: 'POST', body: JSON.stringify(pixBody(dinheiroItem)) });
    assert.strictEqual(r.status, 201, JSON.stringify(r.body));
    const pixOrder1 = r.body.order.id;
    assert.deepStrictEqual([sentFee(pixOrder1).transaction_amount, sentFee(pixOrder1).application_fee],
      [53, 10.7], 'split desconta comissão do pedido + acumulado');
    assert.deepStrictEqual([r.body.order.accumulatedCommission.status,
      r.body.order.accumulatedCommission.amount, r.body.order.accumulatedCommission.itemAmount,
      r.body.order.accumulatedCommission.deliveryAmount], ['reservada', 5.1, 4.5, 0.6]);
    bal = await balanceOf(dinheiroH);
    assert.deepStrictEqual([bal.accumulated, bal.reserved, bal.available], [5.1, 5.1, 0],
      'pendente não baixa: fica reservado');
    // outro Pix enquanto o primeiro aguarda NÃO desconta o mesmo acumulado
    r = await call('/api/orders', { method: 'POST', body: JSON.stringify(pixBody(baratoItem)) });
    const pixOrder2 = r.body.order.id;
    assert.strictEqual(sentFee(pixOrder2).application_fee, 1.1, 'sem reserva dupla do acumulado');
    assert.strictEqual(r.body.order.accumulatedCommission, null);
    // Pix recusado não baixa o acumulado (segue reservado no primeiro)
    mpPixStatusById[app.stateForTest().orders.find((o) => o.id === pixOrder2).mp.paymentId] = 'rejected';
    r = await call('/api/orders/' + pixOrder2 + '/payment');
    assert.strictEqual(r.body.paymentStatus, 'pagamento_recusado');
    bal = await balanceOf(dinheiroH);
    assert.deepStrictEqual([bal.accumulated, bal.reserved], [5.1, 5.1], 'recusado não baixa');
    // aprovou o primeiro: baixa o acumulado e cai tudo como recebida
    mpPixStatusById[app.stateForTest().orders.find((o) => o.id === pixOrder1).mp.paymentId] = 'approved';
    r = await call('/api/orders/' + pixOrder1 + '/payment');
    assert.strictEqual(r.body.paymentStatus, 'pago');
    bal = await balanceOf(dinheiroH);
    assert.deepStrictEqual([bal.accumulated, bal.reserved, bal.available], [0, 0, 0], 'aprovou: baixou');
    r = await call('/api/panel/orders', { headers: dinheiroH });
    assert.strictEqual(r.body.find((o) => o.id === pixOrder1).accumulatedCommission.status, 'descontada');
    dRow = await commissionRow('dinheiro-teste');
    assert.deepStrictEqual([dRow.orders, dRow.sales, dRow.commissionReceived,
      dRow.deliveryCommissionReceived, dRow.accumulatedTotal], [2, 95, 9.5, 1.2, 0],
      'recebida = própria do Pix + acumulado descontado');
    // 3) cartão recusado não baixa (nem na hora, nem depois de pendente)
    r = await call('/api/orders', { method: 'POST', body: JSON.stringify(cashBody(dinheiroItem)) });
    assert.strictEqual(r.body.order.cashCommissionAmount, 5.6);
    assert.strictEqual((await balanceOf(dinheiroH)).accumulated, 5.6);
    r = await call('/api/orders', { method: 'POST',
      body: JSON.stringify(cardBody('dinheiro-teste', dinheiroItem, 'token-recusado')) });
    assert.strictEqual(r.status, 402, 'cartão recusado na hora');
    assert.strictEqual((await balanceOf(dinheiroH)).accumulated, 5.6, 'recusado na hora não baixa');
    r = await call('/api/orders', { method: 'POST',
      body: JSON.stringify(cardBody('dinheiro-teste', dinheiroItem, 'token-pendente')) });
    assert.strictEqual(r.status, 201, JSON.stringify(r.body));
    const pendingCashCard = r.body.order.id;
    assert.strictEqual(sentFee(pendingCashCard).application_fee, 11.2, 'cartão também desconta as duas');
    bal = await balanceOf(dinheiroH);
    assert.deepStrictEqual([bal.accumulated, bal.reserved], [5.6, 5.6]);
    mpCardStatusById[r.body.order.mp.paymentId] = 'rejected';
    r = await call('/api/orders/' + pendingCashCard + '/payment');
    assert.strictEqual(r.body.paymentStatus, 'pagamento_recusado');
    bal = await balanceOf(dinheiroH);
    assert.deepStrictEqual([bal.accumulated, bal.reserved, bal.available], [5.6, 0, 5.6],
      'cartão recusado libera a reserva');
    r = await call('/api/panel/orders', { headers: dinheiroH });
    assert.strictEqual(r.body.find((o) => o.id === pendingCashCard).accumulatedCommission.status, 'liberada');
    // 4) acumulado maior que o pedido: desconta o que der (limitado ao
    // total) e o resto continua acumulado
    r = await call('/api/orders', { method: 'POST', body: JSON.stringify(cashBody(dinheiroItem)) });
    assert.strictEqual((await balanceOf(dinheiroH)).accumulated, 11.2);
    r = await call('/api/orders', { method: 'POST', body: JSON.stringify(pixBody(baratoItem)) });
    const pixParcial = r.body.order.id;
    assert.deepStrictEqual([sentFee(pixParcial).transaction_amount, sentFee(pixParcial).application_fee],
      [8, 8], 'fee limitada ao total do pagamento');
    assert.strictEqual(r.body.order.accumulatedCommission.amount, 6.9, 'descontou parcial');
    bal = await balanceOf(dinheiroH);
    assert.deepStrictEqual([bal.accumulated, bal.reserved, bal.available], [11.2, 6.9, 4.3]);
    mpPixStatusById[app.stateForTest().orders.find((o) => o.id === pixParcial).mp.paymentId] = 'approved';
    r = await call('/api/orders/' + pixParcial + '/payment');
    assert.strictEqual(r.body.paymentStatus, 'pago');
    bal = await balanceOf(dinheiroH);
    assert.deepStrictEqual([bal.accumulated, bal.itemAmount, bal.deliveryAmount], [4.3, 3.84, 0.46],
      'resto continua acumulado');
    // 5) estorno devolve o acumulado descontado
    r = await call('/api/orders', { method: 'POST', body: JSON.stringify(pixBody(dinheiroItem)) });
    const pixEstorno = r.body.order.id;
    assert.strictEqual(sentFee(pixEstorno).application_fee, 9.9, '5,60 própria + 4,30 acumulado');
    mpPixStatusById[app.stateForTest().orders.find((o) => o.id === pixEstorno).mp.paymentId] = 'approved';
    await call('/api/orders/' + pixEstorno + '/payment');
    assert.strictEqual((await balanceOf(dinheiroH)).accumulated, 0);
    const estornoPaymentId = app.stateForTest().orders.find((o) => o.id === pixEstorno).mp.paymentId;
    mpPixStatusById[estornoPaymentId] = 'refunded';
    const manifestEstorno = 'id:' + estornoPaymentId + ';request-id:req-estorno;ts:1700000002;';
    const v1Estorno = crypto.createHmac('sha256', 'webhook-teste').update(manifestEstorno).digest('hex');
    r = await call('/api/mp/webhook?data.id=' + estornoPaymentId + '&type=payment',
      { method: 'POST', headers: { 'x-signature': 'ts=1700000002,v1=' + v1Estorno, 'x-request-id': 'req-estorno' },
        body: JSON.stringify({ type: 'payment', data: { id: estornoPaymentId } }) });
    assert.strictEqual(r.status, 200); assert.strictEqual(r.body.paymentStatus, 'estornado');
    bal = await balanceOf(dinheiroH);
    assert.strictEqual(bal.accumulated, 4.3, 'estorno devolve o acumulado');
    dRow = await commissionRow('dinheiro-teste');
    assert.deepStrictEqual([dRow.commissionReceived, dRow.deliveryCommissionReceived, dRow.accumulatedTotal],
      [16.16, 2.54, 4.3], 'estornado sai da recebida e volta pra acumulada');
    // próximo Pix desconta o devolvido e zera
    r = await call('/api/orders', { method: 'POST', body: JSON.stringify(pixBody(dinheiroItem)) });
    const pixFinal = r.body.order.id;
    assert.strictEqual(sentFee(pixFinal).application_fee, 9.9);
    mpPixStatusById[app.stateForTest().orders.find((o) => o.id === pixFinal).mp.paymentId] = 'approved';
    await call('/api/orders/' + pixFinal + '/payment');
    assert.strictEqual((await balanceOf(dinheiroH)).accumulated, 0);
    // 6) SENSHI 0% itens: dinheiro acumula só a parte da entrega
    r = await call('/api/orders', { method: 'POST', body: JSON.stringify({
      storeId: 'senshi', customerName: 'Teste', whatsapp: '82999999999', address: 'Rua A, 1',
      bairro: 'Pindorama', payment: 'dinheiro', changeFor: 100, items: [{ id: combo.id, qty: 1 }] }) });
    assert.strictEqual(r.status, 201, JSON.stringify(r.body));
    assert.deepStrictEqual([r.body.order.total, r.body.order.commissionAmount,
      r.body.order.cashCommissionAmount], [65, 0, 0.6], 'SENSHI dinheiro: só entrega acumula');
    bal = await balanceOf(storeH);
    assert.deepStrictEqual([bal.accumulated, bal.itemAmount, bal.deliveryAmount], [0.6, 0, 0.6]);
    r = await call('/api/orders', { method: 'POST', body: JSON.stringify({
      storeId: 'senshi', customerName: 'Teste', whatsapp: '82999999999', address: 'Rua A, 1',
      bairro: 'Pindorama', payment: 'pix', email: 'cliente@exemplo.com',
      items: [{ id: combo.id, qty: 1 }] }) });
    const senshiPixCash = r.body.order.id;
    assert.strictEqual(sentFee(senshiPixCash).application_fee, 1.2,
      'SENSHI Pix: entrega do pedido + entrega acumulada do dinheiro');
    mpPixStatusById[app.stateForTest().orders.find((o) => o.id === senshiPixCash).mp.paymentId] = 'approved';
    await call('/api/orders/' + senshiPixCash + '/payment');
    assert.strictEqual((await balanceOf(storeH)).accumulated, 0, 'SENSHI zerou o acumulado');
    assert.strictEqual((await commissionRow('senshi')).accumulatedTotal, 0);

    // ---------- relatório só das comissões: dia/semana/mês/ano ----------
    // Semana = segunda a domingo, período no horário de Coruripe.
    app.stateForTest().stores.push({ id: 'relatorio-teste', name: 'Relatório Teste',
      category: 'Teste', whatsapp: '82955554444', commissionPct: 10, items: [] });
    const localKey = (date) => {
      const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
        timeZone: 'America/Maceio', year: 'numeric', month: '2-digit', day: '2-digit' })
        .formatToParts(date).map((x) => [x.type, x.value]));
      return `${p.year}-${p.month}-${p.day}`;
    };
    const todayKey = localKey(new Date());
    const daysAgo = (n) => {
      const [y, m, d] = todayKey.split('-').map(Number);
      return new Date(Date.UTC(y, m - 1, d, 12) - n * 86400e3).toISOString().slice(0, 10);
    };
    const relOrder = (id, key, payment, commissionAmount, deliveryCommissionAmount) => ({
      id, number: 950, storeId: 'relatorio-teste', storeName: 'Relatório Teste',
      customerName: 'Teste', whatsapp: '82999999999', address: 'Rua C, 3',
      bairro: 'Pindorama', payment, items: [], subtotal: commissionAmount * 10,
      discount: 0, deliveryFee: 3, total: commissionAmount * 10 + 3,
      commissionPct: 10, commissionAmount, deliveryCommissionAmount,
      status: 'entregue', paymentStatus: payment === 'dinheiro' ? 'na_entrega' : 'pago',
      ...(payment === 'dinheiro' ? {} : { mp: { paymentId: id } }),
      createdAt: key + 'T15:00:00.000Z' });
    app.stateForTest().orders.push(
      relOrder('rel_dinheiro_hoje', todayKey, 'dinheiro', 1, 0.5),
      relOrder('rel_pix_hoje', todayKey, 'pix', 16, 3),
      relOrder('rel_dinheiro_8d', daysAgo(8), 'dinheiro', 2, 0.5),
      relOrder('rel_dinheiro_40d', daysAgo(40), 'dinheiro', 4, 0.5),
      relOrder('rel_dinheiro_400d', daysAgo(400), 'dinheiro', 8, 0.5));
    const relRow = async (period) => {
      const res = await call('/api/admin/commission?period=' + period, { headers: adminH });
      assert.strictEqual(res.status, 200, 'relatório ' + period);
      assert.strictEqual(res.body.period, period);
      return [res.body, res.body.rows.find((x) => x.storeId === 'relatorio-teste')];
    };
    let [relBody, rel] = await relRow('dia');
    assert.deepStrictEqual([relBody.from, relBody.to], [todayKey, todayKey], 'dia = hoje');
    assert.deepStrictEqual([rel.orders, rel.commissionReceived, rel.deliveryCommissionReceived,
      rel.commissionAccumulated, rel.deliveryCommissionAccumulated, rel.accumulatedTotal,
      rel.commissionDue], [2, 16, 3, 1, 0.5, 1.5, 0], 'dia: já caiu + acumulada do dinheiro');
    [relBody, rel] = await relRow('semana');
    assert.deepStrictEqual([rel.orders, rel.commissionAccumulated], [2, 1],
      'semana seg–dom: dinheiro de 8 dias atrás fica fora');
    const [ty, tm, td] = todayKey.split('-').map(Number);
    const mondayKey = new Date(Date.UTC(ty, tm - 1, td, 12)
      - ((new Date(Date.UTC(ty, tm - 1, td, 12)).getUTCDay() + 6) % 7) * 86400e3)
      .toISOString().slice(0, 10);
    assert.strictEqual(relBody.from, mondayKey, 'semana começa na segunda');
    assert.strictEqual(new Date(relBody.to + 'T12:00:00Z').getUTCDay(), 0,
      'semana termina no domingo');
    const sameMonth = (k) => k.slice(0, 7) === todayKey.slice(0, 7);
    const sameYear = (k) => k.slice(0, 4) === todayKey.slice(0, 4);
    [, rel] = await relRow('mes');
    assert.strictEqual(rel.commissionAccumulated,
      1 + (sameMonth(daysAgo(8)) ? 2 : 0) + (sameMonth(daysAgo(40)) ? 4 : 0), 'mês atual');
    [relBody, rel] = await relRow('ano');
    assert.deepStrictEqual([relBody.from, relBody.to],
      [todayKey.slice(0, 4) + '-01-01', todayKey.slice(0, 4) + '-12-31'], 'ano = jan–dez');
    assert.strictEqual(rel.commissionAccumulated,
      1 + (sameYear(daysAgo(8)) ? 2 : 0) + (sameYear(daysAgo(40)) ? 4 : 0),
      'ano: dinheiro de 400 dias atrás fica fora');
    assert.ok(relBody.totalItemCommission >= 17 && relBody.totalDeliveryCommission >= 3.5,
      'totais itens/entrega no relatório');
    r = await call('/api/admin/commission?period=banana', { headers: adminH });
    assert.strictEqual(r.body.period, 'mes', 'período inválido cai no mês');
    r = await call('/api/admin/commission?month=' + todayKey.slice(0, 7), { headers: adminH });
    assert.strictEqual(r.body.period, 'mes', '?month= antigo continua valendo');
    r = await call('/api/admin/commission?period=dia');
    assert.strictEqual(r.status, 401, 'relatório só com login do ADM');

    // alerta sonoro + comanda imprimível (frontend do painel/ADM)
    const pageText = async (p) => { const res = await fetch(base + p);
      assert.strictEqual(res.status, 200, p); return res.text(); };
    const lojaHtml = await pageText('/loja');
    assert.match(lojaHtml, /Pedido novo!/); assert.match(lojaHtml, /\/comanda\.js/);
    assert.match(lojaHtml, /alertbox/);
    assert.match(lojaHtml, /Dados da loja/); assert.match(lojaHtml, /Trocar senha do painel/);
    assert.match(lojaHtml, /claimbox/);
    const lojaJs = await pageText('/loja.js');
    assert.match(lojaJs, /Ativar alerta sonoro/);
    assert.match(lojaJs, /AudioContext/); assert.match(lojaJs, /navigator\.vibrate/);
    assert.match(lojaJs, /setInterval\(loadOrders,10000\)/);
    assert.match(lojaJs, /Imprimir comanda/);
    assert.match(lojaJs, /paymentStatus==='pago'/, 'alerta só em pedido pago');
    const comandaJs = await pageText('/comanda.js');
    assert.match(comandaJs, /printComanda/); assert.match(comandaJs, /PAGO/);
    assert.match(comandaJs, /RETIRADA NO LOCAL/);
    const adminHtml = await pageText('/admin');
    assert.match(adminHtml, /\/comanda\.js/);
    const adminJs = await pageText('/admin.js');
    assert.match(adminJs, /Imprimir comanda/);
    assert.match(adminJs, /Senha temporária pro dono/);
    assert.match(adminJs, /Salvar comissão/, 'comissão % editável no ADM');
    assert.match(adminJs, /só o dono edita/, 'ADM avisa que loja dos outros é só leitura');
    assert.match(adminJs, /Ver cardápio/);
    assert.doesNotMatch(adminJs, /Nova senha da loja/, 'ADM não troca senha de loja');
    assert.doesNotMatch(adminJs, /n_pw|e_pw/, 'sem campo de senha de loja no ADM');
    assert.doesNotMatch(adminJs, /toast\(e\.message\)/, 'ADM nunca mostra erro técnico cru');
    // regressão 2026-12-23: adminEditable chamava a si mesma e a aba Lojas
    // estourava "Maximum call stack size exceeded" ao renderizar os cards.
    const vm = require('vm');
    const elementos = { toast: { style: {}, textContent: '' }, view: { innerHTML: '' } };
    const lojasAdm = [
      { id: 'senshi', name: 'SENSHI', emoji: '🍣', category: 'Japonesa', commissionPct: 0,
        pendingOwner: false, open: false, whatsapp: '5582991116249', mpConnected: true,
        paymentEnabled: true, adminEditable: true, mustChangePassword: false },
      { id: 'italianbox', name: 'ITALIANBOX', emoji: '🍝', category: 'Massas', commissionPct: 10,
        pendingOwner: true, open: false, whatsapp: '', mpConnected: false, paymentEnabled: false,
        adminEditable: true, mustChangePassword: true, claimPassword: 'loja-teste',
        address: 'Lagoa do Pau, Coruripe - AL', opensAt: '11:00', closesAt: '22:00' },
      { id: 'outra', name: 'Outra Loja', category: 'Lanches', commissionPct: 10,
        pendingOwner: false, open: true, whatsapp: '5582999999999', mpConnected: true,
        paymentEnabled: true, adminEditable: false, mustChangePassword: false }];
    const contextoAdm = {
      document: { getElementById: (id) => elementos[id] || (elementos[id] = { style: {} }),
        querySelectorAll: () => [] },
      localStorage: { getItem: () => '', setItem: () => {}, removeItem: () => {} },
      window: { addEventListener: () => {} },
      fetch: async () => ({ ok: true, json: async () => lojasAdm }),
      setTimeout, console, printComanda: () => {} };
    vm.createContext(contextoAdm);
    vm.runInContext(adminJs + '\n;globalThis.__adm = { adminEditable, viewLojas, toastError };', contextoAdm);
    assert.strictEqual(contextoAdm.__adm.adminEditable(lojasAdm[0]), true, 'SENSHI editável sem recursão');
    assert.strictEqual(contextoAdm.__adm.adminEditable(lojasAdm[1]), true, 'ITALIANBOX não reivindicada editável');
    assert.strictEqual(contextoAdm.__adm.adminEditable(lojasAdm[2]), false, 'loja reivindicada só leitura no ADM');
    assert.strictEqual(contextoAdm.__adm.adminEditable({ id: 'senshi' }), true, 'fallback backend antigo: SENSHI');
    assert.strictEqual(contextoAdm.__adm.adminEditable({ id: 'x', mustChangePassword: true }), true, 'fallback: não reivindicada');
    assert.strictEqual(contextoAdm.__adm.adminEditable({ id: 'x', mustChangePassword: false }), false, 'fallback: reivindicada');
    await contextoAdm.__adm.viewLojas();
    assert.match(elementos.view.innerHTML, /ITALIANBOX/, 'aba Lojas renderiza a ITALIANBOX');
    // loja aguardando aprovação aparece uma vez só, na seção dela; a lista
    // Lojas mostra só aprovadas/ativas, com contador refletindo isso.
    assert.strictEqual((elementos.view.innerHTML.match(/🍝 ITALIANBOX/g) || []).length, 1,
      'loja pendente não duplica no ADM (um card só)');
    assert.match(elementos.view.innerHTML, /Aguardando aprovação \(1\)/, 'contador de pendentes');
    assert.match(elementos.view.innerHTML, /Lojas \(2\)/, 'contador só das aprovadas (SENSHI + outra)');
    assert.ok(elementos.view.innerHTML.indexOf('ITALIANBOX') < elementos.view.innerHTML.indexOf('Lojas (2)'),
      'pendente fica na seção Aguardando aprovação, antes da lista');
    assert.match(elementos.view.innerHTML, /SENSHI/, 'SENSHI continua na lista');
    assert.match(elementos.view.innerHTML, /Senha temporária pro dono/, 'senha temporária no card');
    assert.match(elementos.view.innerHTML, /Salvar comissão/, 'porcentagem editável renderiza');
    assert.match(elementos.view.innerHTML, /Ver cardápio/, 'loja do outro só leitura renderiza');
    contextoAdm.__adm.toastError(new RangeError('Maximum call stack size exceeded'));
    assert.strictEqual(elementos.toast.textContent, 'Deu um erro aqui. Tenta de novo.',
      'erro técnico vira português simples');
    contextoAdm.__adm.toastError(new Error('senha incorreta'));
    assert.strictEqual(elementos.toast.textContent, 'senha incorreta', 'erro do servidor em português continua');
    assert.match(lojaJs, /Primeiro acesso: troca sua senha/);
    assert.match(lojaJs, /\/api\/panel\/store\/password/);
    const clientJs = await pageText('/client.js');
    assert.match(clientJs, /couponcode/, 'campo de cupom no checkout');
    assert.match(clientJs, /applyCoupon/, 'aplicar cupom');
    assert.match(clientJs, /Novo no app/, 'sem avaliação, sem nota inventada');
    assert.match(clientJs, /Mais bem avaliada/, 'selo do ranking');
    assert.match(clientJs, /openTracking/, 'acompanhar pedido');
    assert.match(clientJs, /submitRating/, 'avaliar com estrelas');
    assert.match(adminHtml, /Cupons/, 'aba Cupons no ADM');
    assert.match(adminJs, /viewCupons/, 'tela de cupons no ADM');
    assert.match(adminJs, /Liberar cupom/, 'liberar cupom no ADM');
    assert.match(lojaHtml, /ratingsbox/, 'avaliações no painel da loja');
    assert.match(lojaJs, /loadRatings/, 'nota e avaliações recentes no painel');
    assert.match(comandaJs, /Cupom/, 'cupom na comanda');
    const entregadorHtml = await pageText('/entregador');
    assert.match(entregadorHtml, /<title>Entrega Coruripe Food<\/title>/, 'título do app de entregas');
    assert.match(entregadorHtml, /Entrega Coruripe <span>Food<\/span>/, 'cabeçalho do app de entregas');
    assert.match(entregadorHtml, /Entrar na Entrega Coruripe Food/, 'login do app de entregas');
    assert.match(entregadorHtml, /Cadastro na Entrega Coruripe Food/, 'cadastro do app de entregas');
    assert.doesNotMatch(entregadorHtml, /App do entregador|Cadastro de entregador/, 'nome antigo fora da tela do entregador');
    const entregadorJs = await pageText('/entregador.js');
    assert.match(entregadorJs, /Ativar alerta sonoro/, 'alerta de oferta no entregador');
    assert.match(entregadorJs, /Aceitar corrida/);
    assert.match(entregadorJs, /Retirar pedido na loja/);
    assert.match(adminHtml, /aria-label="Entrega Coruripe Food"><span class="ic">🛵<\/span><span class="lb">Entrega<\/span>/, 'aba curta Entrega no ADM, nome completo no aria-label');
    assert.match(adminJs, /<h2>🛵 Entrega Coruripe Food<\/h2>/, 'título da tela no ADM');
    assert.match(adminJs, /Entrega Coruripe Food: <a href="\/entregador">\/entregador<\/a>/, 'link do app no ADM mantém a rota');
    assert.match(adminJs, /viewEntregadores/, 'lista de entregadores no ADM');
    assert.match(adminJs, /Comissão da entrega/, '% da entrega configurável no ADM');
    assert.match(lojaJs, /Chamar entregador/, 'loja chama entregador no painel');
    // dinheiro na entrega (checkout, painel, ADM, comanda, cadastro)
    assert.match(clientJs, /'dinheiro','💵 Dinheiro'/, 'checkout com Dinheiro');
    assert.match(clientJs, /Troco pra quanto\?/, 'campo de troco no checkout');
    assert.match(clientJs, /dinheiro na entrega/, 'sucesso/acompanhamento em dinheiro');
    assert.match(lojaHtml, /balancebox/, 'card do acumulado no painel da loja');
    assert.match(lojaJs, /Comissão acumulada do dinheiro/, 'painel mostra o acumulado');
    assert.match(lojaJs, /desconta sozinha na próxima venda Pix\/cartão/, 'explica o desconto automático');
    assert.match(adminJs, /<th>Acumulada<\/th>/, 'coluna do acumulado no ADM');
    assert.match(adminJs, /Comissão acumulada do dinheiro/, 'acumulado por loja no ADM');
    // relatório só das comissões: botões curtos Dia/Semana/Mês/Ano
    for (const lb of ['📅 Dia', '🗓️ Semana', '📆 Mês', '🎯 Ano'])
      assert.ok(adminJs.includes(lb), 'botão ' + lb + ' no relatório de comissões');
    assert.match(adminJs, /\/api\/admin\/commission\?period=/, 'relatório busca por período');
    assert.match(adminJs, /💰 Itens/, 'total de itens no relatório');
    assert.match(adminJs, /🛵 Entrega/, 'total de entrega no relatório');
    assert.match(adminJs, /DINHEIRO NA ENTREGA/, 'selo de dinheiro nos pedidos do ADM');
    assert.match(comandaJs, /DINHEIRO NA ENTREGA/, 'selo de dinheiro na comanda');
    assert.match(comandaJs, /Troco pra/, 'troco na comanda');
    const css = await pageText('/styles.css');
    assert.match(css, /@media print/); assert.match(css, /80mm/);
    assert.match(css, /#comanda-print/);
    // setinha de voltar (←) visível e consistente em todas as telas
    assert.match(css, /\.back\{[^}]*border-radius:999px/, 'botão voltar em pílula');
    // abas do ADM em barra de ícones compacta: ícone + nome curtinho, sem rolar
    assert.match(css, /\.tabs\{display:flex;gap:4px/, 'barra de abas sem rolagem');
    assert.doesNotMatch(css, /\.tabs\{[^}]*overflow-x:auto/, 'abas do ADM não rolam mais');
    assert.match(css, /\.tabs \.chip\{flex:1 1 0/, 'abas dividem a largura da tela');
    assert.match(css, /\.tabs \.chip \.ic\{font-size:21px/, 'ícone da aba em tamanho confortável');
    for (const [ic, lb] of [['🏪','Lojas'],['🧾','Pedidos'],['💰','Comissão'],['🎟️','Cupons'],['📣','Anúncios'],['🛵','Entrega'],['⚙️','Config']])
      assert.ok(adminHtml.includes(`<span class="ic">${ic}</span><span class="lb">${lb}</span>`), `aba ${lb} com ícone`);
    assert.doesNotMatch(adminHtml, /data-tab="taxa"|data-tab="senha"/, 'sem abas Taxa e Senha');
    assert.doesNotMatch(adminHtml, />Comissão do mês<\/button>|>🛵 Entrega Coruripe Food<\/button>/, 'nomes grandes fora das abas');
    // comissão da entrega e trocar senha: dentro do Config, junto dos Links
    assert.doesNotMatch(adminJs, /viewTaxa|viewSenha/, 'sem telas próprias de Taxa e Senha');
    const viewConfigBody = adminJs.match(/async function viewConfig\(\)\{([\s\S]*?)\n\}/)[1];
    assert.match(viewConfigBody, /Trocar senha do ADM[\s\S]*?changePw/, 'Config com trocar senha');
    assert.match(viewConfigBody, /Comissão da entrega[\s\S]*?saveDeliveryPct/, 'Config com a % da entrega');
    assert.match(viewConfigBody, /Links/, 'Config mantém os Links');
    assert.match(adminHtml, /class="back" href="\/"[^>]*>← Voltar</, 'ADM: voltar pra home no topo');
    assert.match(lojaHtml, /class="back" href="\/"[^>]*>← Voltar</, 'painel da loja: voltar no topo');
    const cadastrarHtml = await pageText('/cadastrar');
    assert.match(cadastrarHtml, /class="back" href="\/"[^>]*>← Voltar</, 'cadastro: voltar no topo');
    assert.match(entregadorHtml, /class="back" href="\/"[^>]*>← Voltar</, 'entregador: voltar no topo');
    assert.match(entregadorHtml, /onclick="showLogin\(\)"[^>]*>← Voltar</, 'cadastro do entregador volta pro login');
    assert.ok((adminJs.match(/backBtn\(\)/g) || []).length >= 7,
      'ADM: cardápio e abas (pedidos/comissão/cupons/anúncios/entregadores/config) voltam pra Lojas');
    // anúncios: aba no ADM, carrossel na home, sem anúncio = sem espaço
    assert.match(adminJs, /viewAnuncios/, 'tela de anúncios no ADM');
    assert.match(adminJs, /Publicar anúncio/, 'criar anúncio no ADM');
    // id de edição fora da lista não pode virar PATCH em id morto
    assert.match(adminJs, /if\(editingAd&&!ads\.some\(a=>a\.id===editingAd\)\)editingAd=null/,
      'edição velha limpa ao recarregar a lista');
    assert.match(adminJs, /const editing=\(editingAd&&ads\.some\(a=>a\.id===editingAd\)\)\?editingAd:null/,
      'Publicar só faz PATCH se o anúncio ainda existe');
    assert.match(adminJs, /anúncio não encontrado[\s\S]*?method:'POST'/,
      '404 ao editar vira criação, sem erro na cara do Wesley');
    assert.match(clientJs, /renderAnuncios/, 'banner de anúncio na home');
    assert.match(clientJs, /\/api\/ads/, 'home busca os anúncios ativos');
    const homeHtml = await pageText('/');
    assert.ok(homeHtml.indexOf('id="chips"') < homeHtml.indexOf('id="anuncios"')
      && homeHtml.indexOf('id="anuncios"') < homeHtml.indexOf('Lojas em destaque'),
      'anúncio abaixo das categorias, antes das lojas');
    const clienteCss = await pageText('/cliente.css');
    assert.doesNotMatch(clienteCss, /\.anuncios:empty/, 'carrossel sempre tem o slide Anuncie aqui');
    // sem barra de pesquisa fixa no topo: a lupinha de baixo abre a busca
    assert.match(homeHtml, /class="busca" id="buscaBox" hidden/, 'busca escondida no topo');
    assert.match(homeHtml, /onclick="abrirBusca\(\)"[^>]*><span class="ico">🔍<\/span>Buscar/,
      'lupinha de baixo abre a busca');
    assert.doesNotMatch(homeHtml, /getElementById\('q'\)\.focus\(\)/, 'lupinha não foca barra fixa');
    assert.match(clientJs, /function abrirBusca\(\)[\s\S]*?buscaBox'\)\.hidden = false[\s\S]*?'q'\)\.focus\(\)/,
      'abrir busca mostra a barra e foca');
    assert.match(clientJs, /function fecharBusca\(\)[\s\S]*?'q'\)\.value = ''[\s\S]*?renderStores\(\)/,
      'fechar busca limpa o filtro');
    assert.match(clienteCss, /\.busca\[hidden\]\{display:none\}/, 'busca escondida não ocupa espaço');
    // topo com foto da Praia do Pontal (farol) limpa, sem véu + crédito;
    // nome/endereço legíveis pela sombra sobre a foto
    assert.match(clienteCss, /\.topo\{background:url\('\/images\/pontal-coruripe\.jpg'\) center 58%\/cover no-repeat,var\(--vermelho2\);/,
      'topo com foto do Pontal sem véu, descida pra mostrar mais praia/mar');
    assert.doesNotMatch(clienteCss, /\.topo\{background:linear-gradient/,
      'topo sem véu sobre a foto');
    assert.match(clienteCss, /\.topo-nome,\.topo-addr\{text-shadow:0 1px 2px rgba\(0,0,0,\.90\),0 2px 10px rgba\(0,0,0,\.70\)/,
      'nome/endereço com sombra forte sobre a foto');
    assert.match(homeHtml, /Foto do topo: Praia do Pontal de Coruripe — enviada pelo Wesley/,
      'crédito da foto do topo na home');
    const fotoTopo = await fetch(base + '/images/pontal-coruripe.jpg');
    assert.strictEqual(fotoTopo.status, 200, 'foto do Pontal servida');
    assert.match(fotoTopo.headers.get('content-type') || '', /image\/jpeg/, 'foto do Pontal é jpeg');
    // convite pra contratar anúncio: último slide do carrossel (passa pro
    // lado e aparece), com preço por hora/dia e botão por plano pro WhatsApp
    assert.match(homeHtml, /Anuncie aqui/, 'home chama pra anunciar');
    assert.match(homeHtml, /Quer anunciar sua loja\?/, 'convite curto pra contratar anúncio');
    assert.match(homeHtml, /1 hora <span id="precoAnuncioHora">R\$ 5<\/span> · 1 dia <span id="precoAnuncioDia">R\$ 30<\/span>/,
      'home mostra 1 hora R$ 5 e 1 dia R$ 30');
    assert.match(homeHtml, /id="anuncieHora" href="https:\/\/wa\.me\/5582991116249\?text=Quero%20anunciar%20no%20Coruripe%20Food%20por%201%20hora%20\(R%24%205\)"/,
      'plano hora abre o WhatsApp dizendo o plano');
    assert.match(homeHtml, /id="anuncieDia" href="https:\/\/wa\.me\/5582991116249\?text=Quero%20anunciar%20no%20Coruripe%20Food%20por%201%20dia%20\(R%24%2030\)"/,
      'plano dia abre o WhatsApp dizendo o plano');
    assert.match(clientJs, /\/api\/ads\/prices/, 'home busca o preço atual do anúncio');
    assert.match(clientJs, /renderPrecosAnuncio/, 'home atualiza preço e botões do convite');
    assert.match(adminJs, /saveAdPrices/, 'ADM muda o preço do anúncio na aba Anúncios');
    assert.match(adminJs, /ad_price_hour[\s\S]*?ad_price_day/, 'campos hora/dia no ADM');
    assert.match(adminJs, /ad_duration_value[\s\S]*?ad_duration_unit/, 'duração horas/dias no formulário');
    assert.match(adminJs, /VENCIDO/, 'ADM marca anúncio vencido');
    assert.ok(homeHtml.indexOf('id="anuncios"') < homeHtml.indexOf('banner-anuncie')
      && homeHtml.indexOf('banner-anuncie') < homeHtml.indexOf('banner-loja')
      && homeHtml.indexOf('banner-loja') < homeHtml.indexOf('Lojas em destaque'),
      'Anuncie aqui e Tem loja dentro do carrossel, sem card separado abaixo');
    assert.strictEqual((homeHtml.match(/banner-anuncie/g) || []).length, 1,
      'só um Anuncie aqui na home');
    // "Tem loja? Cadastre" também é slide do carrossel, depois do
    // Anuncie aqui, mantendo o link de cadastro
    assert.strictEqual((homeHtml.match(/banner-loja/g) || []).length, 1,
      'só um Tem loja na home');
    assert.match(homeHtml, /<a class="banner-loja" href="\/cadastrar">[\s\S]*?Tem loja\? Cadastre sua loja grátis/,
      'slide Tem loja mantém o link de cadastro');
    assert.match(clienteCss, /\.banner-loja\{[^}]*flex:0 0 86%;scroll-snap-align:start;height:150px/,
      'Tem loja é slide do carrossel, mesmo tamanho do anúncio');
    assert.doesNotMatch(clienteCss, /\.banner-loja\{[^}]*margin:/,
      'Tem loja sem margem de card separado');
    assert.match(clientJs, /insertAdjacentHTML\('beforebegin', html\)/,
      'anúncios ativos entram antes do slide Anuncie aqui');
    assert.match(clientJs, /anuncie\.classList\.toggle\('multi', anuncios\.length > 0\)/,
      'com anúncio ativo, Anuncie aqui vira slide que espreita do lado');
    assert.match(clienteCss, /\.banner-anuncie\{[^}]*flex:0 0 86%;scroll-snap-align:start;height:150px/,
      'Anuncie aqui é slide do carrossel, espreitando o Tem loja do lado');
    assert.match(clienteCss, /\.anuncio\.multi,\.banner-anuncie\.multi\{flex-basis:86%\}/,
      'slides mostram um pedaço do próximo');
    assert.match(clienteCss, /scroll-snap-type:x mandatory/, 'carrossel de arrastar');
    assert.match(clienteCss, /\.pay\{display:grid;grid-template-columns:1fr 1fr 1fr/, 'Pix/cartão/dinheiro lado a lado');
    assert.doesNotMatch(homeHtml, /⚡ Pix, cartão ou dinheiro<small>no app ou na entrega<\/small>/,
      'home sem texto de pagamento no card abaixo do topo');
    assert.doesNotMatch(homeHtml, /class="faixa"|🏪 Coruripe e Pindorama/,
      'sem card "Coruripe e Pindorama" abaixo do topo');
    assert.doesNotMatch(clienteCss, /\.faixa\{/, 'sem CSS do card removido');
    assert.match(cadastrarHtml, /dinheiro na entrega/, 'cadastro explica o dinheiro');
    assert.match(cadastrarHtml, /acumulada e desconta sozinha/, 'cadastro explica o acumulado');
    assert.match(adminJs, /onclick="tab\('lojas'\)"[^>]*>← Lojas</, 'ADM: setinha volta pra aba Lojas');
    assert.match(adminJs, /showCreate=false;viewLojas\(\)"[^>]*>← Voltar</, 'ADM: cadastrar loja volta pra lista');
    assert.match(clientJs, /onclick="back\(\)"[^>]*>← Lojas</, 'cliente: cardápio volta pra lista');
    assert.match(clientJs, /function backToMenu/, 'cliente: checkout volta pro cardápio');
    assert.match(clientJs, /onclick="backToMenu\(\)"[^>]*>← Cardápio</, 'cliente: setinha no topo do checkout');
    assert.match(lojaJs, /← Voltar</, 'painel da loja: editar preço com voltar');
    // ícone verde vivo (C em cima, Food embaixo): favicon, tela inicial e manifest
    for (const html of [homeHtml, adminHtml, lojaHtml, cadastrarHtml, entregadorHtml]) {
      assert.match(html, /rel="icon" href="\/favicon\.ico\?v=3"/, 'favicon em todas as telas');
      assert.match(html, /rel="apple-touch-icon" href="\/images\/icone-coruripe-180\.png\?v=3"/,
        'ícone da tela inicial novo em todas as telas');
    }
    const manifestJson = JSON.parse(await pageText('/manifest.json'));
    assert.strictEqual(manifestJson.theme_color, '#08cb49', 'manifest no verde vivo do ícone');
    assert.strictEqual(manifestJson.background_color, '#08cb49', 'fundo do manifest no verde vivo do ícone');
    assert.ok(manifestJson.icons.some((i) => i.sizes === '512x512' && i.purpose === 'any'),
      'manifest com ícone 512');
    assert.ok(manifestJson.icons.some((i) => i.purpose === 'maskable'),
      'manifest com ícone maskable (recorte redondo não corta o nome)');
    for (const p of ['/favicon.ico', '/images/icone-coruripe.png', '/images/icone-coruripe-192.png',
      '/images/icone-coruripe-180.png', '/images/icone-coruripe-maskable.png'])
      await pageText(p); // 200 em todos os tamanhos do ícone
    assert.match(clientJs, /icone-coruripe-180\.png\?v=3/, 'aviso de instalar usa o ícone novo');

    // SEO: aparecer no Google ao pesquisar "Coruripe Food"
    assert.match(homeHtml, /<title>Coruripe Food — delivery em Coruripe e Pindorama<\/title>/, 'title da home pro Google');
    assert.match(homeHtml, /<meta name="description" content="[^"]*Coruripe e Pindorama[^"]*">/, 'description da home');
    assert.match(homeHtml, /<link rel="canonical" href="https:\/\/coruripe-food\.vercel\.app\/">/, 'canonical da home');
    assert.match(homeHtml, /property="og:title" content="Coruripe Food/, 'Open Graph título');
    assert.match(homeHtml, /property="og:image" content="https:\/\/coruripe-food\.vercel\.app\/images\/icone-coruripe\.png/, 'Open Graph com o ícone');
    assert.match(homeHtml, /name="twitter:card" content="summary"/, 'Twitter card');
    assert.match(homeHtml, /"@type":"WebSite"/, 'dados estruturados WebSite');
    assert.match(homeHtml, /"@type":"Organization"/, 'dados estruturados Organization');
    const robotsTxt = await pageText('/robots.txt');
    assert.match(robotsTxt, /Allow: \//, 'robots libera a home');
    assert.match(robotsTxt, /Disallow: \/admin/, 'robots esconde o ADM');
    assert.match(robotsTxt, /Sitemap: https:\/\/coruripe-food\.vercel\.app\/sitemap\.xml/, 'robots aponta o sitemap');
    const sitemapXml = await pageText('/sitemap.xml');
    assert.match(sitemapXml, /<loc>https:\/\/coruripe-food\.vercel\.app\/<\/loc>/, 'sitemap com a home');
    assert.match(sitemapXml, /<loc>https:\/\/coruripe-food\.vercel\.app\/cadastrar<\/loc>/, 'sitemap com o cadastro de loja');

    console.log('OK — todos os testes passaram (Pix/cartão/dinheiro com comissão acumulada descontando no próximo split, loja sem MP bloqueada, histórico antigo, taxa, comissão, horário, painel do dono, ADM sem editar loja dos outros, split, alerta sonoro, comanda, ITALIANBOX aguardando dono, cupons, avaliação e ranking, comissão da entrega e entregador).');
  } finally { server.close(); mpMock.close(); }
})().catch((e) => { console.error('FALHOU:', e.message); process.exit(1); });
