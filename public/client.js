'use strict';
const $ = (id) => document.getElementById(id);
const brl = (n) => 'R$ ' + Number(n).toFixed(2).replace('.', ',');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

/* Tela de abertura: aparece uma vez por abertura (só existe no HTML
   inicial e é removida do DOM, nunca recriada ao voltar pra home).
   A home carrega por baixo em paralelo; aos 2s ela some, tocar pula,
   e há uma remoção de segurança pra nunca travar o app. O CSS também
   esconde sozinho caso este JS não rode. */
let aberturaFechada = false;
function fecharAbertura() {
  if (aberturaFechada) return;
  aberturaFechada = true;
  const el = $('abertura');
  if (!el) return;
  el.classList.add('abertura-fechando');
  setTimeout(() => el.remove(), 350);
}
(function aberturaUmaVez() {
  const el = $('abertura');
  if (!el) return;
  el.addEventListener('click', fecharAbertura);
  setTimeout(fecharAbertura, 2000);
  setTimeout(() => { const e = $('abertura'); if (e) e.remove(); }, 2800);
})();
let stores = [], bairros = {}, cat = 'Todos', current = null, menuItems = [];
let cidade = 'Coruripe';
/* Região oculta: sem botão. Detecta pela localização/mapa e muda o nome
   (Coruripe/Penedo/Arapiraca Food). Sem permissão, fica Coruripe. */
const CIDADE_COORDS={Coruripe:[-10.125,-36.175],Penedo:[-10.29,-36.585],Arapiraca:[-9.75,-36.66]};
function detectarCidade(){
  if(!navigator.geolocation)return;
  navigator.geolocation.getCurrentPosition((pos)=>{
    const {latitude:la,longitude:lo}=pos.coords;let best='Coruripe',bd=1e9;
    for(const [c,[cla,clo]] of Object.entries(CIDADE_COORDS)){
      const d=(la-cla)**2+(lo-clo)**2; if(d<bd){bd=d;best=c;}
    }
    if(best!==cidade){cidade=best;renderCidade();renderStores();}
  },()=>{},{timeout:6000,maximumAge:600000});
}
const CIDADES=['Coruripe','Penedo','Arapiraca'];
function setCidade(c){cidade=c;localStorage.setItem('cf_cidade',c);renderCidade();renderStores();}
function renderCidade(){
  if($('topoNome'))$('topoNome').innerHTML=esc(cidade)+' <span>Food</span>';
  document.title=cidade+' Food — delivery em '+cidade;
  if($('topoAddr')&&!saved.address)$('topoAddr').textContent='📍 Entregar em '+cidade+', AL';
  if($('lojasTitulo'))$('lojasTitulo').textContent='Lojas em '+cidade;
  if($('cidades'))$('cidades').style.display='none'; if(false)$('cidades').innerHTML=CIDADES.map(c=>`<button onclick="setCidade('${c}')" style="flex:1;padding:12px;border-radius:999px;border:1px solid #33291b;font-weight:800;cursor:pointer;background:${c===cidade?'#3ecf7a':'#1a1611'};color:${c===cidade?'#04150a':'#f5efe4'}">📍 ${c}</button>`).join('');
}
let cart = JSON.parse(localStorage.getItem('cf_cart') || '{"storeId":null,"items":{}}');
let payment = 'pix';
const saved = JSON.parse(localStorage.getItem('cf_customer') || '{}');
/* Checkout: Pix, cartão de crédito no app ou dinheiro na entrega (com troco).
   cartao (na entrega) só rotula pedido antigo. */
const PAY_LABEL = { pix: 'Pix', dinheiro: 'Dinheiro', cartao: 'Cartão na entrega', cartao_credito: 'Cartão de crédito no app' };
/* Loja sem Mercado Pago conectado aparece, mas não recebe pedido.
   paymentEnabled vem do servidor novo; mpConnected cobre o intervalo do deploy. */
const paymentEnabled = (store) => !!(store && (store.paymentEnabled ?? store.mpConnected));
let cardBrick = null, mpSdkPromise = null;
let appliedCoupon = null; // {code, discount, storeId} validado no servidor
let trackTimer = null, rateStars = 0;
/* Nota REAL da loja (média das avaliações); sem avaliação, sem nota. */
const ratingTexto = (s) => s.ratingCount > 0
  ? `★ ${String(s.rating).replace('.', ',')} (${s.ratingCount})` : 'Novo no app';

function toast(msg) { const t = $('toast'); t.textContent = msg; t.style.display = 'block'; setTimeout(() => t.style.display = 'none', 2600); }
async function api(path, opts = {}) {
  /* Timeout: sem ele, uma API travada deixava a home vazia pra sempre
     (só o card estático "Anuncie aqui", 2026-12-29). */
  const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), 12000) : null;
  try {
    const r = await fetch(path, { ...opts, signal: ctrl ? ctrl.signal : opts.signal });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(d.error || 'erro');
    return d;
  } finally { if (timer) clearTimeout(timer); }
}

const CAT_EMOJI = { Todos: '🍽️', Japonesa: '🍣', Sushi: '🍣', Pizza: '🍕', Lanches: '🍔', 'Açaí': '🍧', Padaria: '🍞', Doces: '🍮', Bebidas: '🥤', Comida: '🍛', Brasileira: '🍛', Marmita: '🍱', Massas: '🍝', Italiana: '🍝' };
const CAT_FOTO = { Japonesa: '/images/senshi/combo02.jpg', Sushi: '/images/senshi/combo02.jpg' };
/* Anúncios do Wesley (espaço vendido pras lojas): carrossel de arrastar
   abaixo das categorias. O "Anuncie aqui" é o último slide do carrossel
   (passa pro lado e aparece); sem anúncio ativo, ele fica sozinho. */
let anuncios = [];
function renderAnuncios() {
  const box = $('anuncios');
  if (!box) return;
  const anuncie = box.querySelector('.banner-anuncie');
  box.querySelectorAll('.anuncio').forEach((el) => el.remove());
  /* Com anúncio ativo são 2+ slides: cada um mostra um pedaço do próximo. */
  const cls = 'anuncio' + (anuncios.length ? ' multi' : '');
  const html = anuncios.map((a) => {
    const inner = `${a.image ? `<img src="${esc(a.image)}" alt="">` : ''}
      <span class="anuncio-selo">Anúncio</span>
      <span class="anuncio-txt"><b>${esc(a.title)}</b>${a.text ? `<small>${esc(a.text)}</small>` : ''}</span>`;
    if (a.storeId) return `<button class="${cls}" onclick="openStore('${esc(a.storeId)}')">${inner}</button>`;
    const externo = /^https?:\/\//i.test(a.link || '');
    return `<a class="${cls}" href="${esc(a.link)}"${externo ? ' target="_blank" rel="noopener"' : ''}>${inner}</a>`;
  }).join('');
  if (anuncie) {
    anuncie.classList.toggle('multi', anuncios.length > 0);
    anuncie.insertAdjacentHTML('beforebegin', html);
  } else box.innerHTML = html;
}
/* Card "Anuncie aqui" (2026-12-30): sem valor visível na home — só o
   botão "Quero anunciar" pro WhatsApp do Wesley. Valores, tempos e
   condições (1h R$ 5 / 1 dia R$ 30, carrossel da home, Pix, arte/logo
   e link da loja) vão só na mensagem pronta do link no HTML. */
async function load(tentativa = 0) {
  try {
    [stores, bairros, anuncios] = await Promise.all([api('/api/stores'), api('/api/bairros'),
      api('/api/ads').catch(() => [])]);
  } catch (e) {
    /* Servidor ocupado/travado: tenta de novo sozinho 2x; se não der,
       mostra botão em vez de home vazia sem explicação. */
    if (tentativa < 2) { await new Promise((r) => setTimeout(r, 1500)); return load(tentativa + 1); }
    $('stores').innerHTML = `<div class="empty">Não consegui carregar as lojas agora.<br><br><button class="add" onclick="load()">Tentar de novo</button></div>`;
    return;
  }
  renderAnuncios();
  const cats = ['Todos', ...new Set(stores.map((s) => s.category))];
  $('chips').innerHTML = cats.map((c) => `<button class="cat ${c === cat ? 'on' : ''}" onclick="setCat('${esc(c)}')">
    <span class="circulo">${CAT_FOTO[c] ? `<img src="${CAT_FOTO[c]}" alt="">` : esc(CAT_EMOJI[c] || '🍽️')}</span>${esc(c)}</button>`).join('');
  const addr = saved.address ? `📍 ${saved.address}${saved.bairro ? ', ' + saved.bairro : ''}` : '📍 Entregar em Coruripe / Pindorama, AL';
  if ($('topoAddr')) $('topoAddr').textContent = addr;
  renderCidade(); renderStores(); renderCartbar(); detectarCidade();
}
function setCat(c) { cat = c; load(); }
/* Sem barra de pesquisa fixa no topo: a lupinha de baixo abre a busca
   (e volta pra home se estiver num cardápio); fechar limpa o filtro. */
function abrirBusca() {
  if ($('menu').style.display === 'block') back();
  $('buscaBox').hidden = false;
  window.scrollTo(0, 0);
  $('q').focus();
}
function fecharBusca() {
  $('q').value = '';
  $('buscaBox').hidden = true;
  renderStores();
}
/* Texto do horário no card/cardápio: fora do horário mostra quando abre. */
function horarioTexto(s) {
  if (s.pendingOwner) return '';
  if (s.opensAt && s.closesAt)
    return (!s.open && s.manualOverride !== false && s.scheduleOpen === false) ? `🕐 Abre às ${s.opensAt}` : `🕐 ${s.opensAt}–${s.closesAt}`;
  return s.hours ? `🕐 ${s.hours}` : '';
}
function renderStores() {
  const q = ($('q').value || '').toLowerCase();
  const list = stores.filter((s) => (s.city||'Coruripe')===cidade && (cat === 'Todos' || s.category === cat)
    && (s.name + s.category + s.description).toLowerCase().includes(q));
  $('stores').innerHTML = list.length ? list.map((s) => `
    <div class="loja-card ${s.open && !s.pendingOwner ? '' : 'closed'}" onclick="openStore('${s.id}')">
      <div class="loja-foto">${s.image ? `<img src="${esc(s.image)}" alt="">` : esc(s.emoji || '🍽️')}
        ${s.pendingOwner ? '<span class="selo breve">EM BREVE</span>' : s.isExample ? '<span class="selo breve">EXEMPLO</span>' : !paymentEnabled(s) ? '<span class="selo breve">PAGAMENTO EM BREVE</span>' : s.open ? '<span class="selo">Aberta agora</span>' : '<span class="selo fechada">Fechada agora</span>'}
        ${s.topRated ? '<span class="selo" style="left:auto;right:12px;background:#f5a623">⭐ Mais bem avaliada</span>' : ''}
      </div>
      <div class="loja-info">
        <h3>${esc(s.name)}</h3>
        <p>${esc(s.description || s.category)}</p>
        <div class="loja-meta">
          <span class="nota">${esc(ratingTexto(s))}</span>
          ${s.deliveryTime ? `<span class="tempo">🛵 ${esc(s.deliveryTime)}</span>` : ''}
          ${horarioTexto(s) ? `<span class="tempo">${esc(horarioTexto(s))}</span>` : ''}
          <span class="taxa">${s.pendingOwner || !paymentEnabled(s) ? 'Pedidos em breve' : 'Entrega a partir de ' + brl(Math.min(...Object.values(bairros).concat(0)))}</span>
        </div>
      </div>
    </div>`).join('') : `<div class="empty">Ainda não tem loja em ${esc(cidade)} no app.<br><br><a href="/cadastrar"><b>Tem loja em ${esc(cidade)}? Cadastre grátis</b></a></div>`;
}
async function openStore(id) {
  const d = await api('/api/stores/' + id + '/menu');
  current = d.store; menuItems = d.items;
  $('home').style.display = 'none'; $('menu').style.display = 'block'; window.scrollTo(0, 0);
  renderMenu();
}
function back() { $('menu').style.display = 'none'; $('home').style.display = 'block'; current = null; load(); }
function backToMenu() { closeSheet();
  if (current) { $('home').style.display = 'none'; $('menu').style.display = 'block'; window.scrollTo(0, 0); renderMenu(); }
  else if (cart.storeId) openStore(cart.storeId).catch((e) => toast(e.message)); }
function cartQty(id) { return cart.items[id]?.qty || 0; }
function renderMenu() {
  const cats = [...new Set(menuItems.map((i) => i.category))];
  $('menu').innerHTML = `<button class="back" onclick="back()" aria-label="Voltar para as lojas">← Lojas</button>
    <header><div class="logo" style="font-size:26px">${esc(current.emoji || '')} ${esc(current.name)}${current.pendingOwner ? '<span class="badge">EM BREVE</span>' : current.isExample ? '<span class="badge">EXEMPLO</span>' : ''}</div>
    <div class="sub">${esc(current.description)} • ${esc(ratingTexto(current))}${current.topRated ? ' • ⭐ Mais bem avaliada' : ''}${current.pendingOwner ? '<br><b>Loja em implantação — pedidos em breve.</b>' : !paymentEnabled(current) ? '<br><b>Essa loja ainda não liberou pagamento no app — pedidos em breve.</b>' : current.open ? (horarioTexto(current) ? ' • ' + esc(horarioTexto(current)) : '') : ' • <b>Fechada agora</b>' + (current.opensAt && current.manualOverride !== false && current.scheduleOpen === false ? ' — abre às ' + esc(current.opensAt) : '')}</div></header>
    ${cats.map((c) => `<h2>${esc(c)}</h2>` + menuItems.filter((i) => i.category === c).map((i) => `
      <div class="item ${i.available ? '' : 'closed'}">
        ${i.image ? `<img src="${esc(i.image)}" alt="">` : ''}
        <div><h4>${esc(i.name)}</h4><p>${esc(i.description)}</p><div class="price">${i.price > 0 ? brl(i.price) : 'Preço a confirmar'}</div></div>
        ${current.pendingOwner || !current.open || !paymentEnabled(current) ? '' : !i.available ? `<span class="muted">${i.price > 0 ? 'Esgotado' : 'A confirmar'}</span>` : cartQty(i.id)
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
  appliedCoupon = null;
  renderMenu();
}
function cartTotals() {
  const lines = Object.values(cart.items);
  return { lines, count: lines.reduce((a, l) => a + l.qty, 0),
    subtotal: lines.reduce((a, l) => a + l.price * l.qty, 0) };
}
/* Excluir carrinho inteiro (pedido do Wesley, 2026-12-25): limpa itens,
   cupom e o salvo no celular, fecha o checkout e volta pro cardápio. */
function clearCart() {
  if (!Object.keys(cart.items).length) return;
  if (!confirm('Excluir o carrinho inteiro?')) return;
  cart = { storeId: null, items: {} };
  localStorage.removeItem('cf_cart');
  appliedCoupon = null;
  closeSheet();
  renderCartbar();
  if (current) renderMenu();
  toast('Carrinho excluído.');
}
function renderCartbar() {
  const { count, subtotal } = cartTotals();
  const bar = $('cartbar');
  bar.style.display = count ? 'block' : 'none';
  bar.textContent = `Ver carrinho (${count}) • ${brl(subtotal)}`;
  const tc = $('topoCart');
  if (tc) tc.innerHTML = '🛒' + (count ? `<span class="bolha">${count}</span>` : '');
}
function setPayment(p) { unmountCardBrick(); payment = p; openCheckout(true); }
function cardEnabled(store) { return !!(store && store.mpConnected && store.mpCardEnabled && store.mpCardPublicKey); }
function unmountCardBrick() { if (cardBrick) { try { cardBrick.unmount(); } catch (e) {} cardBrick = null; } }
function loadMpSdk() {
  if (window.MercadoPago) return Promise.resolve();
  if (!mpSdkPromise) mpSdkPromise = new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = 'https://sdk.mercadopago.com/js/v2'; s.async = true;
    s.onload = resolve; s.onerror = () => { mpSdkPromise = null; reject(new Error('sdk')); };
    document.head.appendChild(s);
  });
  return mpSdkPromise;
}
/* Card Payment Brick: campos seguros do Mercado Pago tokenizam o cartão
   no navegador (1x, só crédito). Número/CVV nunca passam pelo nosso site. */
async function mountCardBrick(store, total) {
  const box = $('cardbrick'), status = $('cardbrick-status');
  if (!box || !cardEnabled(store)) return;
  try {
    await loadMpSdk();
    if (!$('cardbrick')) return; // checkout fechou/trocou enquanto carregava
    const mp = new window.MercadoPago(store.mpCardPublicKey, { locale: 'pt-BR' });
    cardBrick = await mp.bricks().create('cardPayment', 'cardbrick', {
      initialization: { amount: Math.round(total * 100) / 100,
        ...(saved.email ? { payer: { email: saved.email } } : {}) },
      customization: { paymentMethods: { minInstallments: 1, maxInstallments: 1,
          types: { included: ['credit_card'] } },
        visual: { hideFormTitle: true } },
      callbacks: {
        onReady: () => { if (status) status.textContent = 'Pagamento seguro pelo Mercado Pago, em 1x.'; },
        onSubmit: (cardData) => submitOrder(cardData),
        onError: () => { if (status) status.textContent = 'Não consegui abrir o pagamento com cartão. Tenta Pix.'; },
      },
    });
  } catch (e) {
    if (status) status.textContent = 'Não consegui abrir o pagamento com cartão. Tenta Pix.';
  }
}
function checkoutTotal(subtotal, fee) {
  const discount = appliedCoupon && appliedCoupon.storeId === cart.storeId
    ? Math.min(appliedCoupon.discount, subtotal) : 0;
  return { discount, total: subtotal - discount + fee };
}
let deliveryQuote=null;
async function updateDeliveryQuote(){
  const bairro=$('bairro')?.value, address=$('caddr')?.value.trim()||'';
  if(!bairro||!cart.storeId)return;
  if($('feeline'))$('feeline').innerHTML='<span>Entrega (calculando no mapa…)</span><span>…</span>';
  try{deliveryQuote=await api('/api/delivery/quote?storeId='+encodeURIComponent(cart.storeId)
    +'&bairro='+encodeURIComponent(bairro)+'&address='+encodeURIComponent(address));}
  catch(e){deliveryQuote=null;}
  refreshCheckoutTotals();}
function currentFee(bairro){return deliveryQuote?deliveryQuote.fee:(bairros[bairro]??0);}
function refreshCheckoutTotals() {
  const { subtotal } = cartTotals();
  const bairro = $('bairro')?.value, fee = currentFee(bairro);
  const { discount, total } = checkoutTotal(subtotal, fee);
  if ($('feeline')) $('feeline').innerHTML = `<span>Entrega (${deliveryQuote&&deliveryQuote.km!=null?String(deliveryQuote.km).replace('.',',')+' km • R$ 1,50/km':esc(bairro)})</span><span>${brl(fee)}</span>`;
  if ($('discountline')) $('discountline').innerHTML = discount > 0
    ? `<span>🎟️ Cupom ${esc(appliedCoupon.code)}</span><span style="color:#1a9e54">−${brl(discount)}</span>` : '';
  if ($('totalline')) $('totalline').innerHTML = `<span>Total</span><span>${brl(total)}</span>`;
  if (cardBrick && cardBrick.update) cardBrick.update({ amount: Math.round(total * 100) / 100 });
  return total;
}
function changeBairro() { deliveryQuote=null; refreshCheckoutTotals(); updateDeliveryQuote(); }
/* Cupom no checkout: valida no servidor (subtotal pelos itens reais) e
   mostra o desconto no total antes de pagar. Inválido não trava nada. */
async function applyCoupon() {
  const code = ($('couponcode')?.value || '').trim();
  const msg = $('couponmsg');
  if (!code) { if (msg) msg.textContent = 'Digita o código do cupom.'; return; }
  try {
    const d = await api('/api/coupons/validate', { method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ storeId: cart.storeId, code,
        items: Object.values(cart.items).map((l) => ({ id: l.id, qty: l.qty })) }) });
    appliedCoupon = { code: d.code, discount: d.discount, storeId: cart.storeId };
    if (msg) msg.innerHTML = `✅ Cupom <b>${esc(d.code)}</b> aplicado: −${brl(d.discount)} `
      + `<a href="#" onclick="removeCoupon();return false">tirar</a>`;
    refreshCheckoutTotals();
  } catch (e) {
    appliedCoupon = null;
    if (msg) msg.textContent = '❌ ' + e.message;
    refreshCheckoutTotals();
  }
}
function removeCoupon() {
  appliedCoupon = null;
  if ($('couponcode')) $('couponcode').value = '';
  if ($('couponmsg')) $('couponmsg').textContent = '';
  refreshCheckoutTotals();
}
function openCheckout(keep) {
  const { lines, subtotal } = cartTotals();
  if (!lines.length) return;
  const store = stores.find((s) => s.id === cart.storeId) || current;
  if (!store || store.pendingOwner) return toast('Essa loja ainda não está recebendo pedidos.');
  if (!paymentEnabled(store)) return toast('Essa loja ainda não liberou pagamento no app — pedidos em breve.');
  if (!store.open) return toast(store.opensAt && store.manualOverride !== false && store.scheduleOpen === false
    ? `Essa loja está fechada agora — abre às ${store.opensAt}.` : 'Essa loja está fechada agora.');
  const bairro = keep ? $('bairro')?.value : (saved.bairro || 'Pindorama');
  const fee = bairros[bairro] ?? 0;
  const canCard = cardEnabled(store);
  if (payment === 'cartao_credito' && !canCard) payment = 'pix';
  unmountCardBrick();
  $('sheetbox').innerHTML = `<button class="back" onclick="backToMenu()" aria-label="Voltar para o cardápio">← Cardápio</button>
    <h2 style="margin:0 0 10px">Seu pedido — ${esc(store.name)}</h2>
    ${lines.map((l) => `<div class="line"><span>${l.qty}× ${esc(l.name)}</span><span>${brl(l.price * l.qty)}</span></div>`).join('')}
    <button class="btn ghost" style="color:#d92d20" onclick="clearCart()">🗑️ Excluir carrinho</button>
    <div class="line"><span>Subtotal</span><span>${brl(subtotal)}</span></div>
    <div class="line" id="discountline"></div>
    <div class="line" id="feeline"><span>Entrega (${esc(bairro)})</span><span>${brl(fee)}</span></div>
    <div class="line total" id="totalline"><span>Total</span><span>${brl(checkoutTotal(subtotal, fee).total)}</span></div>
    <label>Cupom de desconto (opcional)</label>
    <div style="display:flex;gap:8px">
      <input id="couponcode" placeholder="Ex.: BEMVINDO5" autocapitalize="characters"
        value="${esc(appliedCoupon && appliedCoupon.storeId === cart.storeId ? appliedCoupon.code : '')}" style="flex:1">
      <button class="btn ghost" style="width:auto;margin:0" onclick="applyCoupon()">Aplicar</button>
    </div>
    <p class="muted" id="couponmsg">${appliedCoupon && appliedCoupon.storeId === cart.storeId
      ? `✅ Cupom <b>${esc(appliedCoupon.code)}</b> aplicado: −${brl(appliedCoupon.discount)}` : ''}</p>
    <label>Seu nome</label><input id="cname" value="${esc(keep ? $('cname').value : saved.name || '')}">
    <label>Seu WhatsApp</label><input id="cwhats" inputmode="tel" value="${esc(keep ? $('cwhats').value : saved.whatsapp || '')}" placeholder="(82) 99999-9999">
    <label>Bairro</label><select id="bairro" onchange="changeBairro()">
      ${Object.keys(bairros).map((b) => `<option ${b === bairro ? 'selected' : ''} value="${esc(b)}">${esc(b)}</option>`).join('')}</select>
    <label>Endereço (rua, número) — entrega R$ 1,50 por km</label><input id="caddr" onchange="updateDeliveryQuote()" onblur="updateDeliveryQuote()" value="${esc(keep ? $('caddr').value : saved.address || '')}">
    <label>Ponto de referência (opcional)</label><input id="cref" value="${esc(keep ? $('cref').value : '')}">
    <label>Pagamento</label>
    <div class="pay">${[['pix','Pix'],['cartao_credito','💳 Cartão'],['dinheiro','💵 Dinheiro']].map(([p, l]) =>
      `<button class="${payment === p ? 'on' : ''}" ${p === 'cartao_credito' && !canCard ? 'disabled' : ''} onclick="setPayment('${p}')">${l}</button>`).join('')}</div>
    ${!canCard ? '<p class="muted">Cartão de crédito no app ainda não está liberado nesta loja — paga no Pix ou em dinheiro.</p>' : ''}
    ${payment === 'pix' ? `<label>Seu e-mail (pra pagar o Pix no app)</label>
      <input id="cemail" type="email" value="${esc(keep ? ($('cemail')?.value || '') : saved.email || '')}" placeholder="voce@email.com">
      <p class="muted">Você paga o Pix aqui no app e a loja recebe na hora.</p>` : ''}
    ${payment === 'dinheiro' ? `<label>Troco pra quanto? (opcional)</label>
      <input id="cchange" inputmode="decimal" value="${esc(keep ? ($('cchange')?.value || '') : '')}" placeholder="Ex.: 50">
      <p class="muted">Você paga <b>${brl(checkoutTotal(subtotal, fee).total)}</b> em dinheiro na entrega.</p>` : ''}
    ${payment === 'cartao_credito' && canCard ? `<p class="muted" id="cardbrick-status">Abrindo pagamento seguro…</p><div id="cardbrick"></div>` : ''}
    ${payment === 'cartao_credito' && canCard ? '' : '<button class="btn" onclick="submitOrder()">Enviar pedido</button>'}
    <button class="btn ghost" onclick="backToMenu()">← Voltar pro cardápio</button>`;
  $('sheet').classList.add('open');
  refreshCheckoutTotals(); updateDeliveryQuote();
  if (payment === 'cartao_credito' && canCard) mountCardBrick(store, checkoutTotal(subtotal, fee).total);
  /* Cupom já aplicado de antes: revalida com o carrinho atual. */
  if (appliedCoupon && appliedCoupon.storeId === cart.storeId) applyCoupon();
}
function closeSheet() { unmountCardBrick(); stopPix(); if (typeof stopTracking === 'function') stopTracking(); $('sheet').classList.remove('open'); }
async function submitOrder(cardData) {
  const body = { storeId: cart.storeId, customerName: $('cname').value.trim(),
    whatsapp: $('cwhats').value.trim(), bairro: $('bairro').value, address: $('caddr').value.trim(),
    reference: $('cref').value.trim(), payment,
    changeFor: payment === 'dinheiro' ? ($('cchange')?.value.trim() || '') : '',
    couponCode: appliedCoupon && appliedCoupon.storeId === cart.storeId ? appliedCoupon.code : '',
    email: (cardData && cardData.payer && cardData.payer.email) || $('cemail')?.value.trim() || '',
    items: Object.values(cart.items).map((l) => ({ id: l.id, qty: l.qty })) };
  if (payment === 'cartao_credito') {
    if (!cardData || !cardData.token) { toast('Preenche os dados do cartão.'); throw new Error('cartão incompleto'); }
    body.card = { token: cardData.token, payment_method_id: cardData.payment_method_id,
      issuer_id: cardData.issuer_id, installments: 1, payer: cardData.payer };
  }
  if (payment === 'dinheiro' && body.changeFor) {
    const { lines, subtotal } = cartTotals();
    const total = checkoutTotal(subtotal, currentFee(body.bairro)).total;
    const change = Number(String(body.changeFor).replace(',', '.'));
    if (!Number.isFinite(change) || change < total)
      return toast(`Troco tem que ser maior ou igual ao total (${brl(total)}).`);
  }
  if (!body.customerName || !body.whatsapp || !body.address) {
    toast('Preenche nome, WhatsApp e endereço.');
    if (payment === 'cartao_credito') throw new Error('dados incompletos');
    return;
  }
  try {
    const d = await api('/api/orders', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    localStorage.setItem('cf_customer', JSON.stringify({ name: body.customerName, whatsapp: body.whatsapp, address: body.address, bairro: body.bairro, email: body.email }));
    cart = { storeId: null, items: {} }; localStorage.removeItem('cf_cart'); renderCartbar();
    appliedCoupon = null;
    localStorage.setItem('cf_last_order', JSON.stringify({ id: d.order.id, number: d.order.number, storeName: d.order.storeName }));
    const o = d.order;
    const txt = encodeURIComponent(`Olá, ${o.storeName}! Fiz o pedido #${o.number} no Coruripe Food.\n`
      + o.items.map((l) => `${l.qty}× ${l.name}`).join('\n')
      + `\nTotal: ${brl(o.total)} (${PAY_LABEL[o.payment] || o.payment}${o.paymentStatus === 'pago' ? ' — pago no app' : o.payment === 'dinheiro' ? ' na entrega' + (o.changeFor ? `, troco pra ${brl(o.changeFor)}` : ', sem troco') : ''})\n${o.customerName} — ${o.address}, ${o.bairro}`);
    unmountCardBrick();
    if (d.pix && d.pix.qrCode) showPix(o, d, txt);
    else if (d.card && o.paymentStatus === 'aguardando_cartao') showCardPending(o, d, txt);
    else {
      const cardOk = d.card && o.paymentStatus === 'pago';
      const cashOk = o.payment === 'dinheiro';
      $('sheetbox').innerHTML = `<button class="back" onclick="closeSheet();back()" aria-label="Voltar para as lojas">← Lojas</button>
      <div style="text-align:center;padding:20px 0">
        <div style="font-size:54px">${cardOk ? '💳' : cashOk ? '💵' : '✅'}</div><h2 style="margin:10px 0">${cardOk ? 'Cartão aprovado!' : `Pedido #${o.number} enviado!`}</h2>
        <p class="muted">${cardOk ? `Pedido #${o.number} pago no cartão (1x). ` : ''}${esc(o.storeName)} já recebeu no painel. Total ${brl(o.total)}.${cashOk ? ` Paga em <b>dinheiro na entrega</b>${o.changeFor ? `, troco pra ${brl(o.changeFor)} (volta ${brl(o.changeFor - o.total)})` : ''}.` : ''}</p>
        ${d.storeWhatsapp ? `<a href="https://wa.me/${d.storeWhatsapp}?text=${txt}" target="_blank"><button class="btn green">Confirmar no WhatsApp da loja</button></a>` : ''}
        <button class="btn" onclick="openTracking('${o.id}')">Acompanhar pedido</button>
        <button class="btn ghost" onclick="closeSheet();back()">Voltar pras lojas</button></div>`;
    }
    if (current) renderMenu();
  } catch (e) {
    toast(e.message);
    if (/cupom/i.test(e.message)) { appliedCoupon = null; refreshCheckoutTotals();
      if ($('couponmsg')) $('couponmsg').textContent = '❌ ' + e.message + ' — tira o cupom ou tenta outro.'; }
    if (payment === 'cartao_credito') throw e;
  }
}
let pixTimer = null;
function showPix(o, d, txt) {
  $('sheetbox').innerHTML = `<button class="back" onclick="closeSheet();back()" aria-label="Voltar para as lojas">← Lojas</button>
  <div style="text-align:center;padding:10px 0">
    <h2 style="margin:10px 0">Pedido #${o.number} — paga o Pix</h2>
    <p class="muted">Total <b>${brl(o.total)}</b> pra ${esc(o.storeName)}. O código vale 30 minutos.</p>
    ${d.pix.qrCodeBase64 ? `<img alt="QR Code Pix" style="width:230px;max-width:80%;background:#fff;padding:8px;border-radius:12px" src="data:image/png;base64,${d.pix.qrCodeBase64}">` : ''}
    <label style="text-align:left">Pix copia e cola</label>
    <input id="pixcode" readonly value="${esc(d.pix.qrCode)}">
    <button class="btn" onclick="copyPix()">Copiar código Pix</button>
    <p class="muted" id="pixstatus">⏳ Aguardando o pagamento cair…</p>
    ${d.storeWhatsapp ? `<a href="https://wa.me/${d.storeWhatsapp}?text=${txt}" target="_blank"><button class="btn green">Confirmar no WhatsApp da loja</button></a>` : ''}
    <button class="btn" onclick="openTracking('${o.id}')">Acompanhar pedido</button>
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
function showCardPending(o, d, txt) {
  $('sheetbox').innerHTML = `<button class="back" onclick="closeSheet();back()" aria-label="Voltar para as lojas">← Lojas</button>
  <div style="text-align:center;padding:20px 0">
    <div style="font-size:54px">💳</div><h2 style="margin:10px 0">Pedido #${o.number} — conferindo o cartão</h2>
    <p class="muted">Total <b>${brl(o.total)}</b> em 1x pra ${esc(o.storeName)}.</p>
    <p class="muted" id="cardstatus">⏳ Aguardando a confirmação do banco… A loja só prepara depois que aprovar.</p>
    ${d.storeWhatsapp ? `<a href="https://wa.me/${d.storeWhatsapp}?text=${txt}" target="_blank"><button class="btn green">Falar com a loja no WhatsApp</button></a>` : ''}
    <button class="btn ghost" onclick="stopPix();closeSheet();back()">Voltar pras lojas</button></div>`;
  stopPix();
  let tries = 0;
  pixTimer = setInterval(async () => {
    if (++tries > 120) return stopPix(); // ~10 min
    try {
      const s = await api('/api/orders/' + o.id + '/payment');
      if (s.paymentStatus === 'pago') {
        stopPix();
        $('cardstatus').innerHTML = '✅ <b>Cartão aprovado!</b> A loja já pode preparar.';
        toast('Cartão aprovado! 💳');
      } else if (s.paymentStatus === 'pagamento_recusado') {
        stopPix(); $('cardstatus').textContent = '❌ Cartão recusado. O pedido não foi pago — fala com a loja ou pede de novo pagando no Pix.';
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

// ---------- acompanhar pedido + avaliar a loja ----------
const ORDER_LABEL = { recebido: 'Pedido recebido', aceito: 'Loja aceitou',
  preparando: 'Preparação', pronto: 'Pedido pronto', saiu: 'Saiu pra entrega', entregue: 'Entregue', recusado: 'Recusado' };
function stopTracking() { if (trackTimer) { clearInterval(trackTimer); trackTimer = null; } }
async function openTracking(orderId) {
  stopPix(); stopTracking(); rateStars = 0;
  const last = JSON.parse(localStorage.getItem('cf_last_order') || 'null');
  const id = orderId || (last && last.id);
  if (!id) return toast('Nenhum pedido pra acompanhar ainda.');
  $('sheet').classList.add('open');
  const render = async () => {
    let o;
    try { o = await api('/api/orders/' + id); }
    catch (e) { $('sheetbox').innerHTML = '<button class="back" onclick="closeSheet();back()" aria-label="Voltar para as lojas">← Lojas</button><p class="muted">Não consegui carregar o pedido.</p>'
      + '<button class="btn ghost" onclick="closeSheet()">Fechar</button>'; stopTracking(); return; }
    const steps = ['recebido', 'aceito', 'preparando', 'pronto', 'saiu', 'entregue'];
    const idx = steps.indexOf(o.status);
    $('sheetbox').innerHTML = `<button class="back" onclick="closeSheet();back()" aria-label="Voltar para as lojas">← Lojas</button>
      <h2 style="margin:0 0 6px">Pedido #${o.number} — ${esc(o.storeName)}</h2>
      <p class="muted">Total ${brl(o.total)} • ${PAY_LABEL[o.payment] || o.payment || ''}${o.payment === 'dinheiro' ? ' na entrega' + (o.changeFor ? ` • troco pra ${brl(o.changeFor)}` : '') : o.paymentStatus === 'pago' ? ' — pago' : ''}${o.discount ? ` • 🎟️ cupom ${esc(o.couponCode)} −${brl(o.discount)}` : ''}</p>
      ${o.status === 'recusado' ? '<p><b>❌ Pedido recusado pela loja.</b></p>'
        : steps.map((st, i) => `<div class="line"><span>${i <= idx ? '✅' : '⬜'} ${ORDER_LABEL[st]}</span></div>`).join('')}
      <div id="ratebox">${o.canRate ? rateHtml(o) : o.rated
        ? '<p class="muted">⭐ Você já avaliou esse pedido. Obrigado!</p>' : ''}</div>
      <button class="btn ghost" onclick="stopTracking();closeSheet();back()">Voltar pras lojas</button>`;
    if (['entregue', 'recusado'].includes(o.status)) stopTracking();
  };
  await render();
  trackTimer = setInterval(render, 10000);
}
function rateHtml(o) {
  return `<div style="text-align:center;padding:14px 0">
    <h3 style="margin:0 0 4px">Como foi o pedido?</h3>
    <p class="muted">Avalia a ${esc(o.storeName)} de 1 a 5 estrelas</p>
    <div id="stars" style="font-size:40px;letter-spacing:6px;cursor:pointer">
      ${[1, 2, 3, 4, 5].map((n) => `<span onclick="setStars(${n})" data-star="${n}">☆</span>`).join('')}
    </div>
    <input id="ratecomment" placeholder="Comentário (opcional)" maxlength="200" style="margin-top:10px">
    <button class="btn" onclick="submitRating('${o.id}')">Enviar avaliação</button></div>`;
}
function setStars(n) {
  rateStars = n;
  document.querySelectorAll('#stars [data-star]').forEach((el) => {
    el.textContent = Number(el.dataset.star) <= n ? '★' : '☆';
    el.style.color = Number(el.dataset.star) <= n ? '#f5a623' : '';
  });
}
async function submitRating(orderId) {
  if (!rateStars) return toast('Toca nas estrelas pra avaliar.');
  try {
    const d = await api('/api/orders/' + orderId + '/rating', { method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ stars: rateStars, comment: $('ratecomment')?.value || '' }) });
    $('ratebox').innerHTML = `<p style="text-align:center">⭐ <b>Obrigado pela avaliação!</b><br>`
      + `<span class="muted">Nota da loja agora: ★ ${String(d.storeRating).replace('.', ',')} (${d.ratingCount})</span></p>`;
    load();
  } catch (e) { toast(e.message); }
}
/* Banner na home: pedido entregue esperando avaliação / acompanhar. */
async function checkLastOrder() {
  const last = JSON.parse(localStorage.getItem('cf_last_order') || 'null');
  if (!last || document.getElementById('cf-last-order')) return;
  try {
    const o = await api('/api/orders/' + last.id);
    if (o.rated || o.status === 'recusado') return;
    const bar = document.createElement('button');
    bar.id = 'cf-last-order';
    bar.className = 'banner-loja';
    bar.style.cssText = 'width:calc(100% - 36px);border:0;cursor:pointer;text-align:left;font:inherit';
    bar.innerHTML = `<span class="emoji">${o.canRate ? '⭐' : '🛵'}</span><span><b>${o.canRate
      ? 'Avalia teu pedido #' + o.number : 'Pedido #' + o.number + ' — ' + (ORDER_LABEL[o.status] || o.status)}</b>`
      + `<small>${esc(o.storeName)} • toca pra ${o.canRate ? 'avaliar' : 'acompanhar'}</small></span><span class="seta">›</span>`;
    bar.onclick = () => openTracking(o.id);
    const storesEl = $('stores');
    if (storesEl) storesEl.parentNode.insertBefore(bar, storesEl);
  } catch (e) { /* sem banner */ }
}
checkLastOrder();

// ---------- instalar na tela inicial ----------
(function instalarApp() {
  if (window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone) return;
  if (localStorage.getItem('cf_instalar_nao')) return;
  let promptNativo = null;
  window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); promptNativo = e; mostrar(); });
  const ios = /iphone|ipad|ipod/i.test(navigator.userAgent);
  function mostrar() {
    if (document.getElementById('abertura')) { setTimeout(mostrar, 1200); return; }
    if (document.getElementById('cf-instalar')) return;
    const bar = document.createElement('div');
    bar.id = 'cf-instalar';
    bar.style.cssText = 'position:fixed;left:12px;right:12px;top:12px;z-index:9999;background:#191919;color:#fff;border:1px solid #e4002b;border-radius:16px;padding:14px;display:flex;gap:12px;align-items:center;box-shadow:0 8px 30px rgba(0,0,0,.5);font-family:inherit';
    bar.innerHTML = '<img src="/images/icone-coruripe-180.png?v=4" alt="" style="width:48px;height:48px;border-radius:12px">'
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
  if (ios) setTimeout(mostrar, 2700);
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
})();
