'use strict';
const $ = (id) => document.getElementById(id);
const brl = (n) => 'R$ ' + Number(n).toFixed(2).replace('.', ',');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
let stores = [], bairros = {}, cat = 'Todos', current = null, menuItems = [];
let cart = JSON.parse(localStorage.getItem('cf_cart') || '{"storeId":null,"items":{}}');
let payment = 'pix';
const saved = JSON.parse(localStorage.getItem('cf_customer') || '{}');

function toast(msg) { const t = $('toast'); t.textContent = msg; t.style.display = 'block'; setTimeout(() => t.style.display = 'none', 2600); }
async function api(path, opts) { const r = await fetch(path, opts); const d = await r.json().catch(() => ({})); if (!r.ok) throw new Error(d.error || 'erro'); return d; }

const CAT_EMOJI = { Todos: '🍽️', Japonesa: '🍣', Sushi: '🍣', Pizza: '🍕', Lanches: '🍔', 'Açaí': '🍧', Padaria: '🍞', Doces: '🍮', Bebidas: '🥤', Comida: '🍛', Brasileira: '🍛', Marmita: '🍱' };
const CAT_FOTO = { Japonesa: '/images/senshi/combo02.jpg', Sushi: '/images/senshi/combo02.jpg' };
async function load() {
  [stores, bairros] = await Promise.all([api('/api/stores'), api('/api/bairros')]);
  const cats = ['Todos', ...new Set(stores.map((s) => s.category))];
  $('chips').innerHTML = cats.map((c) => `<button class="cat ${c === cat ? 'on' : ''}" onclick="setCat('${esc(c)}')">
    <span class="circulo">${CAT_FOTO[c] ? `<img src="${CAT_FOTO[c]}" alt="">` : esc(CAT_EMOJI[c] || '🍽️')}</span>${esc(c)}</button>`).join('');
  const addr = saved.address ? `📍 ${saved.address}${saved.bairro ? ', ' + saved.bairro : ''}` : '📍 Entregar em Coruripe / Pindorama, AL';
  if ($('topoAddr')) $('topoAddr').textContent = addr;
  renderStores(); renderCartbar();
}
function setCat(c) { cat = c; load(); }
/* Texto do horário no card/cardápio: fora do horário mostra quando abre. */
function horarioTexto(s) {
  if (s.pendingOwner) return '';
  if (s.opensAt && s.closesAt)
    return (!s.open && s.manualOverride !== false && s.scheduleOpen === false) ? `🕐 Abre às ${s.opensAt}` : `🕐 ${s.opensAt}–${s.closesAt}`;
  return s.hours ? `🕐 ${s.hours}` : '';
}
function renderStores() {
  const q = ($('q').value || '').toLowerCase();
  const list = stores.filter((s) => (cat === 'Todos' || s.category === cat)
    && (s.name + s.category + s.description).toLowerCase().includes(q));
  $('stores').innerHTML = list.length ? list.map((s) => `
    <div class="loja-card ${s.open && !s.pendingOwner ? '' : 'closed'}" onclick="openStore('${s.id}')">
      <div class="loja-foto">${s.image ? `<img src="${esc(s.image)}" alt="">` : esc(s.emoji || '🍽️')}
        ${s.pendingOwner ? '<span class="selo breve">EM BREVE</span>' : s.isExample ? '<span class="selo breve">EXEMPLO</span>' : s.open ? '<span class="selo">Aberta agora</span>' : '<span class="selo fechada">Fechada agora</span>'}
      </div>
      <div class="loja-info">
        <h3>${esc(s.name)}</h3>
        <p>${esc(s.description || s.category)}</p>
        <div class="loja-meta">
          ${s.rating ? `<span class="nota">★ ${s.rating}</span>` : ''}
          <span class="tempo">🛵 ${esc(s.deliveryTime)}</span>
          ${horarioTexto(s) ? `<span class="tempo">${esc(horarioTexto(s))}</span>` : ''}
          <span class="taxa">${s.pendingOwner ? 'Pedidos em breve' : 'Entrega a partir de ' + brl(Math.min(...Object.values(bairros).concat(0)))}</span>
        </div>
      </div>
    </div>`).join('') : '<div class="empty">Nenhuma loja encontrada.</div>';
}
async function openStore(id) {
  const d = await api('/api/stores/' + id + '/menu');
  current = d.store; menuItems = d.items;
  $('home').style.display = 'none'; $('menu').style.display = 'block'; window.scrollTo(0, 0);
  renderMenu();
}
function back() { $('menu').style.display = 'none'; $('home').style.display = 'block'; current = null; load(); }
function cartQty(id) { return cart.items[id]?.qty || 0; }
function renderMenu() {
  const cats = [...new Set(menuItems.map((i) => i.category))];
  $('menu').innerHTML = `<button class="back" onclick="back()">← Lojas</button>
    <header><div class="logo" style="font-size:26px">${esc(current.emoji || '')} ${esc(current.name)}${current.pendingOwner ? '<span class="badge">EM BREVE</span>' : current.isExample ? '<span class="badge">EXEMPLO</span>' : ''}</div>
    <div class="sub">${esc(current.description)}${current.pendingOwner ? '<br><b>Loja em implantação — pedidos em breve.</b>' : current.open ? (horarioTexto(current) ? ' • ' + esc(horarioTexto(current)) : '') : ' • <b>Fechada agora</b>' + (current.opensAt && current.manualOverride !== false && current.scheduleOpen === false ? ' — abre às ' + esc(current.opensAt) : '')}</div></header>
    ${cats.map((c) => `<h2>${esc(c)}</h2>` + menuItems.filter((i) => i.category === c).map((i) => `
      <div class="item ${i.available ? '' : 'closed'}">
        ${i.image ? `<img src="${esc(i.image)}" alt="">` : ''}
        <div><h4>${esc(i.name)}</h4><p>${esc(i.description)}</p><div class="price">${i.price > 0 ? brl(i.price) : 'Preço a confirmar'}</div></div>
        ${current.pendingOwner || !current.open ? '' : !i.available ? `<span class="muted">${i.price > 0 ? 'Esgotado' : 'A confirmar'}</span>` : cartQty(i.id)
          ? `<div class="qty"><button onclick="changeQty('${i.id}',-1)">−</button><b>${cartQty(i.id)}</b><button onclick="changeQty('${i.id}',1)">+</button></div>`
          : `<button class="add" onclick="changeQty('${i.id}',1)">Adicionar</button>`}
      </div>`).join('')).join('')}`;
  renderCartbar();
}
function changeQty(id, delta) {
  if (cart.storeId && cart.storeId !== current.id && Object.keys(cart.items).length) {
    if (!confirm('O carrinho é de outra loja. Esvaziar e começar nesta?')) return;
    cart = { storeId: current.id, items: {} };
  }
  cart.storeId = current.id;
  const item = menuItems.find((i) => i.id === id);
  const q = cartQty(id) + delta;
  if (q <= 0) delete cart.items[id]; else cart.items[id] = { id, name: item.name, price: item.price, qty: q };
  localStorage.setItem('cf_cart', JSON.stringify(cart));
  renderMenu();
}
function cartTotals() {
  const lines = Object.values(cart.items);
  return { lines, count: lines.reduce((a, l) => a + l.qty, 0),
    subtotal: lines.reduce((a, l) => a + l.price * l.qty, 0) };
}
function renderCartbar() {
  const { count, subtotal } = cartTotals();
  const bar = $('cartbar');
  bar.style.display = count ? 'block' : 'none';
  bar.textContent = `Ver carrinho (${count}) • ${brl(subtotal)}`;
  const tc = $('topoCart');
  if (tc) tc.innerHTML = '🛒' + (count ? `<span class="bolha">${count}</span>` : '');
}
function setPayment(p) { payment = p; openCheckout(true); }
function openCheckout(keep) {
  const { lines, subtotal } = cartTotals();
  if (!lines.length) return;
  const store = stores.find((s) => s.id === cart.storeId) || current;
  if (!store || store.pendingOwner || !store.open) return toast(store && store.opensAt && store.manualOverride !== false && store.scheduleOpen === false
    ? `Essa loja está fechada agora — abre às ${store.opensAt}.` : 'Essa loja ainda não está recebendo pedidos.');
  const bairro = keep ? $('bairro')?.value : (saved.bairro || 'Pindorama');
  const fee = bairros[bairro] ?? 0;
  $('sheetbox').innerHTML = `<h2 style="margin:0 0 10px">Seu pedido — ${esc(store.name)}</h2>
    ${lines.map((l) => `<div class="line"><span>${l.qty}× ${esc(l.name)}</span><span>${brl(l.price * l.qty)}</span></div>`).join('')}
    <div class="line"><span>Subtotal</span><span>${brl(subtotal)}</span></div>
    <div class="line"><span>Entrega (${esc(bairro)})</span><span>${brl(fee)}</span></div>
    <div class="line total"><span>Total</span><span>${brl(subtotal + fee)}</span></div>
    <label>Seu nome</label><input id="cname" value="${esc(keep ? $('cname').value : saved.name || '')}">
    <label>Seu WhatsApp</label><input id="cwhats" inputmode="tel" value="${esc(keep ? $('cwhats').value : saved.whatsapp || '')}" placeholder="(82) 99999-9999">
    <label>Bairro</label><select id="bairro" onchange="openCheckout(true)">
      ${Object.entries(bairros).map(([b, f]) => `<option ${b === bairro ? 'selected' : ''} value="${esc(b)}">${esc(b)} — entrega ${brl(f)}</option>`).join('')}</select>
    <label>Endereço (rua, número)</label><input id="caddr" value="${esc(keep ? $('caddr').value : saved.address || '')}">
    <label>Ponto de referência (opcional)</label><input id="cref" value="${esc(keep ? $('cref').value : '')}">
    <label>Pagamento na entrega</label>
    <div class="pay">${[['pix','Pix'],['dinheiro','Dinheiro'],['cartao','Cartão']].map(([p, l]) =>
      `<button class="${payment === p ? 'on' : ''}" onclick="setPayment('${p}')">${l}</button>`).join('')}</div>
    ${payment === 'pix' && store.mpConnected ? `<label>Seu e-mail (pra pagar o Pix no app)</label>
      <input id="cemail" type="email" value="${esc(keep ? ($('cemail')?.value || '') : saved.email || '')}" placeholder="voce@email.com">
      <p class="muted">Você paga o Pix aqui no app e a loja recebe na hora.</p>`
      : payment === 'pix' && store.pixKey ? `<p class="muted">Chave Pix da loja: <b>${esc(store.pixKey)}</b></p>` : ''}
    ${payment === 'dinheiro' ? `<label>Troco pra quanto? (opcional)</label><input id="ctroco" inputmode="decimal" placeholder="Ex.: 100">` : ''}
    <button class="btn" onclick="submitOrder()">Enviar pedido</button>
    <button class="btn ghost" onclick="closeSheet()">Voltar</button>`;
  $('sheet').classList.add('open');
}
function closeSheet() { $('sheet').classList.remove('open'); }
async function submitOrder() {
  const body = { storeId: cart.storeId, customerName: $('cname').value.trim(),
    whatsapp: $('cwhats').value.trim(), bairro: $('bairro').value, address: $('caddr').value.trim(),
    reference: $('cref').value.trim(), payment, email: $('cemail')?.value.trim() || '',
    changeFor: payment === 'dinheiro' ? parseFloat(($('ctroco')?.value || '').replace(',', '.')) || null : null,
    items: Object.values(cart.items).map((l) => ({ id: l.id, qty: l.qty })) };
  if (!body.customerName || !body.whatsapp || !body.address) return toast('Preenche nome, WhatsApp e endereço.');
  try {
    const d = await api('/api/orders', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    localStorage.setItem('cf_customer', JSON.stringify({ name: body.customerName, whatsapp: body.whatsapp, address: body.address, bairro: body.bairro, email: body.email }));
    cart = { storeId: null, items: {} }; localStorage.removeItem('cf_cart'); renderCartbar();
    const o = d.order;
    const txt = encodeURIComponent(`Olá, ${o.storeName}! Fiz o pedido #${o.number} no Coruripe Food.\n`
      + o.items.map((l) => `${l.qty}× ${l.name}`).join('\n')
      + `\nTotal: ${brl(o.total)} (${o.payment})\n${o.customerName} — ${o.address}, ${o.bairro}`);
    if (d.pix && d.pix.qrCode) showPix(o, d, txt);
    else {
      $('sheetbox').innerHTML = `<div style="text-align:center;padding:20px 0">
        <div style="font-size:54px">✅</div><h2 style="margin:10px 0">Pedido #${o.number} enviado!</h2>
        <p class="muted">${esc(o.storeName)} já recebeu no painel. Total ${brl(o.total)}.</p>
        ${d.storeWhatsapp ? `<a href="https://wa.me/${d.storeWhatsapp}?text=${txt}" target="_blank"><button class="btn green">Confirmar no WhatsApp da loja</button></a>` : ''}
        <button class="btn ghost" onclick="closeSheet();back()">Voltar pras lojas</button></div>`;
    }
    if (current) renderMenu();
  } catch (e) { toast(e.message); }
}
let pixTimer = null;
function showPix(o, d, txt) {
  $('sheetbox').innerHTML = `<div style="text-align:center;padding:10px 0">
    <h2 style="margin:10px 0">Pedido #${o.number} — paga o Pix</h2>
    <p class="muted">Total <b>${brl(o.total)}</b> pra ${esc(o.storeName)}. O código vale 30 minutos.</p>
    ${d.pix.qrCodeBase64 ? `<img alt="QR Code Pix" style="width:230px;max-width:80%;background:#fff;padding:8px;border-radius:12px" src="data:image/png;base64,${d.pix.qrCodeBase64}">` : ''}
    <label style="text-align:left">Pix copia e cola</label>
    <input id="pixcode" readonly value="${esc(d.pix.qrCode)}">
    <button class="btn" onclick="copyPix()">Copiar código Pix</button>
    <p class="muted" id="pixstatus">⏳ Aguardando o pagamento cair…</p>
    ${d.storeWhatsapp ? `<a href="https://wa.me/${d.storeWhatsapp}?text=${txt}" target="_blank"><button class="btn green">Confirmar no WhatsApp da loja</button></a>` : ''}
    <button class="btn ghost" onclick="stopPix();closeSheet();back()">Voltar pras lojas</button></div>`;
  stopPix();
  let tries = 0;
  pixTimer = setInterval(async () => {
    if (++tries > 120) return stopPix(); // ~10 min
    try {
      const s = await api('/api/orders/' + o.id + '/payment');
      if (s.paymentStatus === 'pago') {
        stopPix();
        $('pixstatus').innerHTML = '✅ <b>Pagamento confirmado!</b> A loja já pode preparar.';
        toast('Pix pago! ✅');
      } else if (s.paymentStatus === 'pagamento_recusado') {
        stopPix(); $('pixstatus').textContent = '❌ Pagamento recusado/expirado. Fala com a loja no WhatsApp.';
      }
    } catch (e) { /* tenta de novo */ }
  }, 5000);
}
function stopPix() { if (pixTimer) { clearInterval(pixTimer); pixTimer = null; } }
async function copyPix() {
  try { await navigator.clipboard.writeText($('pixcode').value); toast('Código Pix copiado!'); }
  catch (e) { $('pixcode').select(); document.execCommand('copy'); toast('Código Pix copiado!'); }
}
load().catch((e) => toast(e.message));

// ---------- instalar na tela inicial ----------
(function instalarApp() {
  if (window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone) return;
  if (localStorage.getItem('cf_instalar_nao')) return;
  let promptNativo = null;
  window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); promptNativo = e; mostrar(); });
  const ios = /iphone|ipad|ipod/i.test(navigator.userAgent);
  function mostrar() {
    if (document.getElementById('cf-instalar')) return;
    const bar = document.createElement('div');
    bar.id = 'cf-instalar';
    bar.style.cssText = 'position:fixed;left:12px;right:12px;top:12px;z-index:9999;background:#191919;color:#fff;border:1px solid #e4002b;border-radius:16px;padding:14px;display:flex;gap:12px;align-items:center;box-shadow:0 8px 30px rgba(0,0,0,.5);font-family:inherit';
    bar.innerHTML = '<img src="/images/icone-coruripe-180.png" alt="" style="width:48px;height:48px;border-radius:12px">'
      + '<div style="flex:1"><b>Coruripe Food</b><br><small style="opacity:.85">'
      + (ios ? 'Toca em Compartilhar e depois em Adicionar à Tela de Início' : 'Adiciona na tua tela inicial pra pedir rapidinho')
      + '</small></div>'
      + (ios ? '' : '<button id="cf-instalar-sim" style="background:#e4002b;color:#fff;border:0;border-radius:999px;padding:10px 16px;font-weight:700">Instalar</button>')
      + '<button id="cf-instalar-nao" aria-label="Fechar" style="background:none;border:0;color:#fff;font-size:20px;padding:4px">✕</button>';
    document.body.appendChild(bar);
    const sim = document.getElementById('cf-instalar-sim');
    if (sim) sim.onclick = async () => { if (promptNativo) { promptNativo.prompt(); await promptNativo.userChoice; } bar.remove(); };
    document.getElementById('cf-instalar-nao').onclick = () => { localStorage.setItem('cf_instalar_nao', '1'); bar.remove(); };
  }
  if (ios) setTimeout(mostrar, 1500);
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
})();
