'use strict';
const $ = (id) => document.getElementById(id);
const brl = (n) => 'R$ ' + Number(n).toFixed(2).replace('.', ',');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
let token = localStorage.getItem('cf_admin_token') || '';
let stores = [], currentTab = 'pedidos', adminOrders = [], pedidosData = new Date().toLocaleDateString('en-CA',{timeZone:'America/Maceio'});
function printOrder(id){const o=adminOrders.find(x=>x.id===id);if(o)printComanda(o,o.storeName);}
const LABEL = { recebido:'Recebido', aceito:'Aceito', preparando:'Preparação', pronto:'Pedido pronto', saiu:'Saiu pra entrega', entregue:'Entregue', recusado:'Recusado' };
function toast(m){const t=$('toast');t.textContent=m;t.style.display='block';setTimeout(()=>t.style.display='none',2800);}
function toastError(e){const m=String((e&&e.message)||'');
  const tecnica=/maximum call stack|failed to fetch|network|load failed|unexpected|syntaxerror|typeerror|rangeerror|referenceerror|json/i.test(m);
  toast(!m||tecnica?'Deu um erro aqui. Tenta de novo.':m);}
window.addEventListener('unhandledrejection',e=>toastError(e.reason));
async function api(p,opts={}){let r;const ctl=typeof AbortController!=='undefined'?new AbortController():null;const timer=ctl?setTimeout(()=>ctl.abort(),15000):null;
  try{r=await fetch(p,{...opts,signal:ctl?ctl.signal:undefined,headers:{'Content-Type':'application/json',Authorization:'Bearer '+token,...(opts.headers||{})}});
  const d=await r.json().catch(()=>({}));clearTimeout(timer);if(!r.ok)throw new Error(d.error||'Deu um erro aqui. Tenta de novo.');return d;}catch(e){clearTimeout(timer);if((!opts.method||opts.method==='GET')&&!opts._retry){await new Promise(x=>setTimeout(x,800));return api(p,{...opts,method:'GET',_retry:1});}throw e;}}
async function login(){try{const d=await api('/api/admin/login',{method:'POST',body:JSON.stringify({password:$('pw').value})});
  token=d.token;localStorage.setItem('cf_admin_token',token);show();}catch(e){toastError(e);}}
async function show(){$('login').style.display='none';$('app').style.display='block';
  stores=await api('/api/admin/stores');renderOpenToggle();tab(currentTab);pollOrders();document.addEventListener('pointerdown',()=>{if(alertOn()){ensureAudio();if(alertOrder&&!alertTimer)startAlertSound();}});}
const backBtn=()=>`<button class="back" onclick="tab('pedidos')" aria-label="Voltar para Pedidos">← Pedidos</button>`;
function tab(t){currentTab=t;document.querySelectorAll('.chip').forEach(c=>c.classList.toggle('on',c.dataset.tab===t));
  return ({lojas:viewLojas,pedidos:viewPedidos,caixa:viewCaixa,comissao:viewComissao,cupons:viewCupons,anuncios:viewAnuncios,entregadores:viewEntregadores,config:viewConfig}[t])().catch(e=>toastError(e));}

let showCreate=false;
const adminEditable=s=>!!(s.adminEditable??(s.id==='senshi'||!!s.mustChangePassword));
async function lojasHtml(){
  stores=await api('/api/admin/stores');
  const pending=stores.filter(s=>s.pendingOwner);
  const active=stores.filter(s=>!s.pendingOwner);
  const card=(s,sec='')=>`<div class="card"${s.id==='senshi'?' onclick="tab(\'pedidos\')" style="cursor:pointer"':''}>
      <h3>${esc(s.emoji||'🍽️')} ${esc(s.name)}${s.id==='senshi'?' <span class="badge">TOCA PRA ABRIR PEDIDOS</span>':''}${s.pendingOwner?'<span class="badge">AGUARDANDO APROVAÇÃO</span>':s.isExample?'<span class="badge">EXEMPLO</span>':''}${!(s.paymentEnabled??s.mpConnected)?'<span class="badge">⚠️ SEM MERCADO PAGO — NÃO RECEBE PEDIDO</span>':''}</h3>
      <p class="muted">${esc(s.category)} • ${s.ratingCount>0?'★ '+String(s.rating).replace('.',',')+' ('+s.ratingCount+' avaliações)':'sem avaliações ainda'}${s.topRated?' • ⭐ mais bem avaliada':''} • comissão ${s.commissionPct}% • ${s.pendingOwner?'🟡 EM BREVE — falta você aprovar':s.open?'🟢 aberta':'🔴 fechada'+(s.opensAt&&s.manualOverride!==false&&s.scheduleOpen===false?' — abre às '+esc(s.opensAt):'')}<br>
      ${s.ownerName?'👤 Dono: '+esc(s.ownerName)+'<br>':''}
      ${s.claimPassword?'🔑 <b>Senha temporária pro dono: '+esc(s.claimPassword)+'</b> — manda pra ele entrar em /loja, escolher a loja e trocar a senha no primeiro acesso.<br>':s.mustChangePassword?'🔑 Dono ainda não trocou a senha temporária.<br>':''}
      ${s.address?esc(s.address)+'<br>':''}${s.instagram?esc(s.instagram)+' • ':''}${s.opensAt?'🕐 '+esc(s.opensAt)+'–'+esc(s.closesAt)+(s.manualOverride===true?' (aberta na mão)':s.manualOverride===false?' (fechada na mão)':' (automático)')+'<br>':s.hours?'🕐 '+esc(s.hours)+'<br>':''}
      WhatsApp: ${esc(s.whatsapp||'—')}<br>
      Mercado Pago: ${s.mpConnected?'✅ conectado (Pix/cartão/dinheiro, comissão separada ou acumulada)':'⚠️ não conectado — loja aparece, mas NÃO recebe pedido até conectar'}<br>
      ${s.commissionBalance&&s.commissionBalance.accumulated>0?'💵 <b>Comissão acumulada do dinheiro: '+brl(s.commissionBalance.accumulated)+'</b> — desconta no próximo Pix/cartão dela'+(s.commissionBalance.reserved>0?' ('+brl(s.commissionBalance.reserved)+' reservado aguardando pagamento)':'')+'<br>':''}
      ${s.id==='senshi'?'🏠 Sua loja: você edita tudo.':adminEditable(s)?'🛠️ Ainda não reivindicada: você monta o cardápio; quando o dono trocar a senha, só ele edita.':'🔒 Cardápio, dados, horário e senha só o dono edita, no painel dele.'}</p>
      ${s.id!=='senshi'?`<div class="row" style="align-items:center">
        <label style="margin:0">Comissão %</label>
        <input id="comm-${sec}${s.id}" inputmode="decimal" value="${s.commissionPct}" style="width:80px">
        <button class="btn small ghost" onclick="saveCommission('${s.id}','${sec}')">Salvar comissão</button>
      </div>`:''}
      <div class="row">
        ${s.pendingOwner?`<button class="btn small" onclick="activateStore('${s.id}')">✅ Aprovar e ativar</button>`:''}
        ${s.whatsapp?`<a href="https://wa.me/${esc(s.whatsapp)}" target="_blank" style="text-decoration:none"><button class="btn small ghost">WhatsApp do dono</button></a>`:''}
        ${adminEditable(s)?`<button class="btn small ghost" onclick="event.stopPropagation();editStore('${s.id}')">Editar</button>`:''}
        <button class="btn small ghost" onclick="event.stopPropagation();viewItems('${s.id}')">${adminEditable(s)?'Cardápio':'Ver cardápio'}</button>
        ${s.id==='senshi'&&!s.pendingOwner?`<button class="btn small ghost" onclick="event.stopPropagation();toggleStore('${s.id}',${!s.open})">${s.open?'Fechar':'Abrir'}</button>`:''}
        ${s.id!=='senshi'?`<button class="btn small red" onclick="deleteStore('${s.id}','${esc(s.name)}')">Apagar</button>`:''}
      </div><div id="edit-${sec}${s.id}"></div></div>`;
  return `
    <button class="btn" style="margin:4px 18px 12px;width:calc(100% - 36px);font-size:19px;padding:18px" onclick="showCreate=!showCreate;viewLojas()">➕ Cadastrar loja</button>
    ${showCreate?`<div class="card"><button class="back" onclick="showCreate=false;viewLojas()" aria-label="Voltar para a lista de lojas">← Voltar</button><h3>Cadastrar loja nova</h3>
    <label>Nome da loja</label><input id="n_name" placeholder="Ex.: Pizzaria do Centro">
    <label>Categoria</label><input id="n_cat" placeholder="Pizza, Lanches, Açaí...">
    <label>Nome do dono</label><input id="n_owner" placeholder="Quem é o dono">
    <label>WhatsApp da loja (com DDD, se souber)</label><input id="n_whats" inputmode="tel" placeholder="82999999999">
    <label>Comissão % que a loja te paga</label><input id="n_comm" inputmode="decimal" value="10">
    <label>Horário de funcionamento (opcional)</label>
    <div style="display:flex;gap:10px">
      <div style="flex:1"><label>Abre às</label><input id="n_open" type="time"></div>
      <div style="flex:1"><label>Fecha às</label><input id="n_close" type="time"></div>
    </div>
    <p class="muted">Nasce EM BREVE, aguardando o dono: você monta o cardápio e repassa a senha temporária que aparece no card da loja. Quando ele entrar em /loja e trocar a senha, só ele edita a loja dele.</p>
    <button class="btn" onclick="createStore()">Cadastrar e montar o cardápio →</button></div>`:''}
    ${pending.length?`<h2>⏳ Aguardando aprovação (${pending.length})</h2>`+pending.map(s=>card(s,'p-')).join(''):''}
    <h2>Lojas (${active.length})</h2>` + active.map(card).join('');
}
async function viewLojas(){$('view').innerHTML=await lojasHtml();}
async function createStore(){
  const b={name:$('n_name').value.trim(),category:$('n_cat').value.trim()||'Comida',
    ownerName:$('n_owner').value.trim(),whatsapp:$('n_whats').value,
    commissionPct:parseFloat($('n_comm').value.replace(',','.'))||0,
    opensAt:$('n_open').value||null,closesAt:$('n_close').value||null,
    pendingOwner:true};
  if(!b.name)return toast('Bota o nome da loja.');
  if(!!b.opensAt!==!!b.closesAt)return toast('Coloca os dois horários (abre e fecha) ou deixa os dois vazios.');
  if(b.opensAt&&b.opensAt===b.closesAt)return toast('O horário de abrir e de fechar não pode ser igual.');
  try{const s=await api('/api/admin/stores',{method:'POST',body:JSON.stringify(b)});
    showCreate=false;toast('Loja cadastrada! Monta o cardápio dela e repassa a senha temporária do card.');
    stores=await api('/api/admin/stores');viewItems(s.id);}catch(e){toastError(e);}
}
function editStore(id){
  const s=stores.find(x=>x.id===id);
  const box=$('edit-'+id)||$('edit-p-'+id);
  box.innerHTML=`<button class="back" onclick="this.parentElement.innerHTML=''" aria-label="Voltar sem editar">← Voltar</button><label>Nome</label><input id="e_name" value="${esc(s.name)}">
    <label>Categoria</label><input id="e_cat" value="${esc(s.category)}">
    <label>Descrição</label><input id="e_desc" value="${esc(s.description||'')}">
    <label>WhatsApp (com DDD)</label><input id="e_whats" value="${esc(s.whatsapp||'')}">
    <label>Tempo de entrega</label><input id="e_time" value="${esc(s.deliveryTime||'')}">
    <label>Endereço</label><input id="e_addr" value="${esc(s.address||'')}">
    <label>Instagram</label><input id="e_inst" value="${esc(s.instagram||'')}">
    <label>Horário de funcionamento (vazio = só abrir/fechar na mão)</label>
    <div style="display:flex;gap:10px">
      <div style="flex:1"><label>Abre às</label><input id="e_open" type="time" value="${esc(s.opensAt||'')}"></div>
      <div style="flex:1"><label>Fecha às</label><input id="e_close" type="time" value="${esc(s.closesAt||'')}"></div>
    </div>
    <button class="btn" onclick="saveStore('${id}')">Salvar</button>`;
}
async function saveStore(id){
  const b={name:$('e_name').value,category:$('e_cat').value,description:$('e_desc').value,
    whatsapp:$('e_whats').value,
    deliveryTime:$('e_time').value,address:$('e_addr').value,instagram:$('e_inst').value,
    opensAt:$('e_open').value||null,closesAt:$('e_close').value||null};
  if(!!b.opensAt!==!!b.closesAt)return toast('Coloca os dois horários (abre e fecha) ou deixa os dois vazios.');
  if(b.opensAt&&b.opensAt===b.closesAt)return toast('O horário de abrir e de fechar não pode ser igual.');
  try{await api('/api/admin/stores/'+id,{method:'PATCH',body:JSON.stringify(b)});toast('Salvo!');viewLojas();}catch(e){toastError(e);}
}
function renderOpenToggle(){const el=$('open_toggle');if(!el)return;const m=stores.find(x=>x.id==='senshi');
  if(!m||!token){el.innerHTML='';return;}
  el.innerHTML=`<button onclick="toggleStore('senshi',${!m.open})" aria-label="${m.open?'Fechar Loja':'Abrir Loja'}"
    style="border:0;cursor:pointer;display:flex;align-items:center;gap:8px;border-radius:999px;padding:8px 16px 8px 8px;font-weight:800;font-size:15px;color:#fff;background:${m.open?'#22b573':'#d92d20'}">
    <span style="width:26px;height:26px;border-radius:50%;background:#fff;display:inline-block;${m.open?'':'order:2'}"></span>${m.open?'ABERTA':'FECHADA'}</button>`;}
async function toggleStore(id,open){await api('/api/admin/stores/'+id,{method:'PATCH',body:JSON.stringify({open})});toast(open?'🟢 Loja ABERTA, caixa aberto junto!':'🔴 Loja FECHADA no app.');stores=await api('/api/admin/stores');renderOpenToggle();tab(currentTab);pollOrders();document.addEventListener('pointerdown',()=>{if(alertOn()){ensureAudio();if(alertOrder&&!alertTimer)startAlertSound();}});}
async function saveCommission(id,sec=''){
  const commissionPct=parseFloat($('comm-'+sec+id).value.replace(',','.'));
  if(!(commissionPct>=0&&commissionPct<=50))return toast('Comissão inválida (0 a 50%).');
  try{await api('/api/admin/stores/'+id,{method:'PATCH',body:JSON.stringify({commissionPct})});
    toast('Comissão salva! Vale pros próximos pedidos.');viewLojas();}catch(e){toastError(e);}}
async function activateStore(id){
  const s=stores.find(x=>x.id===id);
  const semMp=s&&!(s.paymentEnabled??s.mpConnected);
  if(s&&s.mustChangePassword)return toast('O dono ainda não entrou com a senha temporária e trocou a senha.');
  if(s&&!s.whatsapp)return toast('Falta o WhatsApp do dono — ele completa no painel da loja.');
  if(!confirm('Aprovar essa loja? Confere o cardápio e a comissão de '+(s?s.commissionPct:7)+'%.'+(semMp?' ATENÇÃO: ela ainda NÃO conectou o Mercado Pago — aprovar não libera pedido até ela conectar no painel.':' Ativar libera os pedidos.')))return;
  try{await api('/api/admin/stores/'+id,{method:'PATCH',body:JSON.stringify({pendingOwner:false,open:true})});
    toast('Loja ativada!');viewLojas();}catch(e){toastError(e);}}
async function deleteStore(id,name){if(!confirm('Apagar a loja '+name+' e o cardápio dela?'))return;
  await api('/api/admin/stores/'+id,{method:'DELETE'});viewLojas();}
async function viewItems(storeId){
  const s=stores.find(x=>x.id===storeId);
  const items=await api('/api/admin/stores/'+storeId+'/items');
  const editable=adminEditable(s);
  $('view').innerHTML=`${backBtn()}
    <h2>Cardápio — ${esc(s.name)}</h2>
    ${editable?`<div class="card"><h3>➕ Item novo</h3>
    <label>Nome</label><input id="i_name"><label>Descrição</label><input id="i_desc">
    <label>Preço R$</label><input id="i_price" inputmode="decimal">
    <label>Categoria</label><input id="i_cat" placeholder="Pizzas, Lanches...">
    <label>Foto (link da imagem, opcional)</label><input id="i_img" placeholder="https://...">
    <button class="btn" onclick="createItem('${storeId}')">Adicionar item</button></div>`
    :'<p class="muted" style="margin:0 18px 12px">🔒 Só leitura: cardápio do dono, só ele edita no painel da loja.</p>'}
    ${items.map(i=>`<div class="card"><h3>${esc(i.name)} — ${brl(i.price)}</h3>
      <p class="muted">${esc(i.category)} • ${esc(i.description||'')} • ${i.available?'disponível':'esgotado'}</p>
      ${editable?`<div class="row"><button class="btn small ghost" onclick="editItem('${storeId}','${i.id}')">Editar preço</button>
      <button class="btn small ghost" onclick="toggleItem('${storeId}','${i.id}',${!i.available})">${i.available?'Marcar esgotado':'Voltar'}</button>
      <button class="btn small red" onclick="deleteItem('${storeId}','${i.id}')">Apagar</button></div>
      <div id="item-${i.id}"></div>`:''}</div>`).join('')||'<div class="empty">Cardápio vazio.</div>'}`;
}
async function createItem(storeId){
  const b={name:$('i_name').value.trim(),description:$('i_desc').value.trim(),
    price:parseFloat($('i_price').value.replace(',','.')),category:$('i_cat').value.trim()||'Cardápio',image:$('i_img').value.trim()};
  if(!b.name||!(b.price>0))return toast('Nome e preço do item.');
  try{await api('/api/admin/stores/'+storeId+'/items',{method:'POST',body:JSON.stringify(b)});viewItems(storeId);}catch(e){toastError(e);}
}
function editItem(storeId,id){$('item-'+id).innerHTML=`<button class="back" onclick="this.parentElement.innerHTML=''" aria-label="Voltar sem editar">← Voltar</button><label>Novo preço R$</label>
  <input id="p-${id}" inputmode="decimal"><button class="btn small" onclick="saveItem('${storeId}','${id}')">Salvar preço</button>`;}
async function saveItem(storeId,id){const price=parseFloat($('p-'+id).value.replace(',','.'));
  if(!(price>0))return toast('Preço inválido.');
  await api('/api/admin/items/'+id,{method:'PATCH',body:JSON.stringify({price})});viewItems(storeId);}
async function toggleItem(storeId,id,available){await api('/api/admin/items/'+id,{method:'PATCH',body:JSON.stringify({available})});viewItems(storeId);}
async function deleteItem(storeId,id){if(!confirm('Apagar este item?'))return;
  await api('/api/admin/items/'+id,{method:'DELETE'});viewItems(storeId);}


/* Alerta de pedido novo no ADM: toca repetido até aceitar/recusar */
let alertOrder=null, alertTimer=null, audioCtx=null;
const alertOn=()=>localStorage.getItem('cf_alert_on')==='1';
const silencedIds=()=>{try{return JSON.parse(localStorage.getItem('cf_alert_silenced')||'[]');}catch(e){return[];}};
function silenceId(id){const x=silencedIds();if(!x.includes(id))x.push(id);
  localStorage.setItem('cf_alert_silenced',JSON.stringify(x.slice(-100)));}
function ensureAudio(){if(!audioCtx){const AC=window.AudioContext||window.webkitAudioContext;if(AC)audioCtx=new AC();}
  if(audioCtx&&audioCtx.state==='suspended')audioCtx.resume();return audioCtx;}
function bell(){const ctx=ensureAudio();if(!ctx)return;
  [[1318.5,0],[1046.5,.22],[1318.5,.44]].forEach(([freq,delay])=>{
    const t=ctx.currentTime+delay,osc=ctx.createOscillator(),gain=ctx.createGain();
    osc.type='sine';osc.frequency.value=freq;
    gain.gain.setValueAtTime(.0001,t);
    gain.gain.exponentialRampToValueAtTime(.5,t+.02);
    gain.gain.exponentialRampToValueAtTime(.0001,t+.5);
    osc.connect(gain).connect(ctx.destination);osc.start(t);osc.stop(t+.55);});
  if(navigator.vibrate)navigator.vibrate([250,120,250,120,400]);}
function enableAlert(){localStorage.setItem('cf_alert_on','1');ensureAudio();bell();
  toast('🔔 Alerta sonoro ativado!');if(currentTab==='config')tab('config').then(()=>toggleConfig('alerta'));
  if(alertOrder&&!alertTimer)startAlertSound();}
function disableAlert(){localStorage.setItem('cf_alert_on','0');stopAlertSound();if(currentTab==='config')tab('config').then(()=>toggleConfig('alerta'));}
function startAlertSound(){if(!alertOn()||alertTimer)return;bell();alertTimer=setInterval(bell,2600);}
function stopAlertSound(){if(alertTimer){clearInterval(alertTimer);alertTimer=null;}
  if(navigator.vibrate)navigator.vibrate(0);}
const alertable=(o)=>o.storeId==='senshi'&&o.status==='recebido'&&!silencedIds().includes(o.id)
  &&(o.paymentStatus==='pago'||!o.paymentStatus||o.paymentStatus==='na_entrega');
function checkNewOrders(orders){
  const queue=orders.filter(alertable);
  if(!queue.length){alertOrder=null;stopAlertSound();
    $('neworder').classList.remove('open');document.title='ADM — Coruripe Food';return;}
  alertOrder=queue[0];
  $('no_num').textContent='Pedido #'+alertOrder.number+(queue.length>1?`  (+${queue.length-1} esperando)`:'');
  $('no_items').innerHTML=alertOrder.items.map(l=>
    `<div class="line"><span>${l.qty}× ${esc(l.name)}</span><span>${brl(l.price*l.qty)}</span></div>`).join('')
    +`<p class="muted">👤 ${esc(alertOrder.customerName)} • ${esc(alertOrder.bairro||'')}</p>`;
  $('no_total').textContent='Total '+brl(alertOrder.total);
  $('no_pay').innerHTML=alertOrder.paymentStatus==='pago'
    ?(alertOrder.payment==='cartao_credito'?'💳 <b>Cartão pago no app</b>':'✅ <b>Pix pago no app</b>')
    :alertOrder.payment==='dinheiro'
      ?`💵 <b>Dinheiro na entrega</b>${alertOrder.changeFor?' • troco pra '+brl(alertOrder.changeFor):''}`
      :'Pagamento na entrega';
  $('neworder').classList.add('open');
  document.title='🔔 ('+queue.length+') Pedido novo! — Coruripe Food';
  startAlertSound();}
async function setOrderStatus(id,status){
  try{const o=await api('/api/panel/orders/'+id+'/status',{method:'PATCH',body:JSON.stringify({status})});
    toast(o.delivery&&o.delivery.status==='ofertada'?'🛵 Entregador acionado! Oferta enviada pros online.'
      :status==='aceito'?'✅ Pedido aceito!':status==='recusado'?'Pedido recusado.':'Etapa atualizada.');
    if(currentTab==='pedidos')tab('pedidos');else pollOrders();
  }catch(e){toastError(e);}}
async function acceptNewOrder(){if(!alertOrder)return;const id=alertOrder.id;
  silenceId(id);stopAlertSound();$('neworder').classList.remove('open');
  await setOrderStatus(id,'aceito');}
async function refuseNewOrder(){if(!alertOrder)return;
  if(!confirm('Recusar o pedido #'+alertOrder.number+'?'))return;
  const id=alertOrder.id;silenceId(id);stopAlertSound();$('neworder').classList.remove('open');
  await setOrderStatus(id,'recusado');}
function silenceNewOrder(){adminOrders.filter(alertable).forEach(o=>silenceId(o.id));
  stopAlertSound();$('neworder').classList.remove('open');
  document.title='ADM — Coruripe Food';toast('Alerta silenciado. O pedido continua na lista.');}
let pedidosSig='';
const pedidosSignature=(orders)=>JSON.stringify(orders.map(o=>[o.id,o.status,o.paymentStatus,o.delivery&&o.delivery.status,o.delivery&&o.delivery.courierName,o.delivery&&o.delivery.payoutStatus]));
async function pollOrders(){if(!token)return;
  try{const orders=await api('/api/panel/orders');
    adminOrders=orders.filter(o=>o.storeId==='senshi');checkNewOrders(adminOrders);
    // atualiza a tela sozinho: aceitou/saiu/chegou/entregou aparece sem recarregar
    if(currentTab==='pedidos'&&pedidosSignature(adminOrders)!==pedidosSig
      &&!(document.activeElement&&document.activeElement.id==='pedidos_date')){
      const y=window.scrollY;renderPedidos(orders);window.scrollTo(0,y);}
  }catch(e){/* rede falhou: tenta no próximo ciclo */}}
if(typeof setInterval!=='undefined')setInterval(pollOrders,5000);
if(typeof document!=='undefined'&&document.addEventListener){
  document.addEventListener('visibilitychange',()=>{if(!document.hidden)pollOrders();});
  if(typeof window!=='undefined'&&window.addEventListener)window.addEventListener('focus',pollOrders);}

async function viewCaixa(){
  const cash=await api('/api/panel/cash?storeId=senshi').catch(()=>null);
  if(!cash){$('view').innerHTML=backBtn()+'<h2>Caixa de hoje — SENSHI</h2><div class="empty">Não consegui carregar o caixa. Tenta de novo.</div>';return;}
  const t=cash.today,reg=cash.register||{open:false};
  $('view').innerHTML=backBtn()+`<h2>Caixa de hoje — SENSHI</h2><div class="card"><h3>Caixa do dia</h3>
      <div style="display:flex;gap:10px;margin:10px 0">
        <div style="flex:1;background:#241d12;border-radius:16px;padding:14px"><div class="muted">Vendido hoje</div><b style="font-size:26px">${brl(t.total)}</b></div>
        <div style="flex:1;background:#241d12;border-radius:16px;padding:14px"><div class="muted">Pedidos hoje</div><b style="font-size:26px">${t.orders}</b></div></div>`
      +(reg.open
        ?`<p><b>Caixa aberto</b> desde ${new Date(reg.openedAt).toLocaleTimeString('pt-BR',{hour:'2-digit',minute:'2-digit'})} • troco inicial ${brl(reg.openingAmount||0)}. A loja recebe pedidos.</p>
          <div class="line"><span>✅ Pix (${t.pix.count})</span><span>${brl(t.pix.total)}</span></div>
          <div class="line"><span>💳 Cartão (${t.card.count})</span><span>${brl(t.card.total)}</span></div>
          <div class="line"><span>💵 Dinheiro (${t.cash.count})</span><span>${brl(t.cash.total)}</span></div>
          <div class="line"><span>🛵 Taxas de entrega</span><span>${brl(t.deliveryFees)}</span></div>`
        :`<p><b>Caixa fechado.</b> Toca em Abrir Loja que o caixa abre junto, automático.</p>
          <label>Valor inicial em dinheiro (troco)</label>
          <input id="cash_opening" inputmode="decimal" placeholder="Ex.: 50,00">
          <button class="btn" style="background:#16a34a" onclick="openCashAdmin()">Abrir Loja</button>`)
      +`<h4>📊 Relatórios do SENSHI</h4>
        <div style="display:flex;gap:8px">
          <button class="btn small ghost" style="flex:1" onclick="loadReport('dia')">Dia</button>
          <button class="btn small ghost" style="flex:1" onclick="loadReport('semana')">Semana</button>
          <button class="btn small ghost" style="flex:1" onclick="loadReport('mes')">Mês</button>
          <button class="btn small ghost" style="flex:1" onclick="loadReport('ano')">Ano</button>
        </div><div id="reportbox"><p class="muted">Toca num período pra ver quanto vendeu.</p></div>`
      +`<h4>📅 Relatório de um dia</h4>
        <div style="display:flex;gap:8px"><input type="date" id="report_date" style="flex:1">
        <button class="btn small" style="flex:0 0 auto" onclick="loadDayReport()">Ver data</button></div>
        <div id="dayreportbox"></div>`
      +(cash.reports&&cash.reports.length?'<h4>Fechamentos anteriores</h4>'+cash.reports.map(r=>
        `<div class="line"><span>📅 ${r.date.split('-').reverse().join('/')} • ${r.orders} pedidos</span><span>${brl(r.total)}</span></div>`).join(''):'')
      +'</div>';
}
async function viewPedidos(){
  // nunca tela vazia: mostra carregando e, se falhar, erro com botão de tentar
  if(!$('view').innerHTML.trim())$('view').innerHTML='<h2>Pedidos do SENSHI</h2><div class="card"><p class="muted">Carregando pedidos…</p></div>';
  let orders;
  try{orders=await api('/api/panel/orders');}catch(e){
    $('view').innerHTML='<h2>Pedidos do SENSHI</h2><div class="card"><p>Não consegui carregar os pedidos.</p><button class="btn" onclick="viewPedidos()">Tentar de novo</button></div>';
    throw e;}
  renderPedidos(orders);
}
function deliveryBadge(o){
  const d=o.delivery;if(!d||!['aceita','coletada','chegou','entregue'].includes(d.status))return '';
  const nome=d.courierName?' — '+esc(d.courierName):'';
  const etapa=d.status==='entregue'?' • ✅ Entregador entregou'+nome
    :d.status==='chegou'?' • 📍 Chegou no cliente'
    :d.status==='coletada'?' • 🛵 Saiu pra entrega':' • vem retirar';
  return `<span class="btn small green" style="display:inline-block;cursor:default">✅ Entregador aceitou a corrida${nome}${etapa}</span>`;
}
function renderPedidos(allOrders){
  adminOrders=allOrders.filter(o=>o.storeId==='senshi');
  pedidosSig=pedidosSignature(adminOrders);
  const orders=pedidosData?adminOrders.filter(o=>new Date(o.createdAt).toLocaleDateString('en-CA',{timeZone:'America/Maceio'})===pedidosData):adminOrders;
  checkNewOrders(adminOrders);
  $('view').innerHTML=`<h2>Pedidos do SENSHI</h2>
  <div class="card"><h3>📅 Pedidos de um dia</h3>
  <div style="display:flex;gap:8px"><input type="date" id="pedidos_date" value="${pedidosData}" style="flex:1">
  <button class="btn small" onclick="filtrarPedidosData()">Ver data</button>
  <button class="btn small ghost" onclick="pedidosData=new Date().toLocaleDateString('en-CA',{timeZone:'America/Maceio'});viewPedidos()">Hoje</button></div>
  ${pedidosData?`<p class="muted">${pedidosData.split('-').reverse().join('/')} • ${orders.length} pedido(s) • total ${brl(orders.filter(o=>o.status!=='recusado').reduce((a,o)=>a+o.total,0))}</p>`:''}</div>`+(orders.length?orders.map(o=>`<div class="card">
    <h3>#${o.number} ${esc(o.storeName)} <span class="status ${o.status}">${LABEL[o.status]}</span>
    ${o.paymentStatus==='pago'?(o.payment==='cartao_credito'?'<span class="badge">💳 CARTÃO PAGO</span>':'<span class="badge">PIX PAGO</span>')
      :o.paymentStatus==='aguardando_cartao'?'<span class="badge">⏳ AGUARDANDO CARTÃO</span>'
      :o.paymentStatus==='aguardando_pix'?'<span class="badge">AGUARDANDO PIX</span>'
      :o.paymentStatus==='pagamento_recusado'?'<span class="badge">❌ PAGAMENTO RECUSADO</span>'
      :o.payment==='dinheiro'?'<span class="badge">💵 DINHEIRO NA ENTREGA</span>':''}</h3>
    <p class="muted">${new Date(o.createdAt).toLocaleString('pt-BR')} • ${esc(o.customerName)} • ${esc(o.bairro)}</p>
    ${o.items.map(l=>`<div class="line"><span>${l.qty}× ${esc(l.name)}</span><span>${brl(l.price*l.qty)}</span></div>`).join('')}
    ${o.discount?`<div class="line"><span>🎟️ Cupom ${esc(o.couponCode)}</span><span>−${brl(o.discount)}</span></div>`:''}
    ${o.delivery&&o.delivery.status!=='cancelada'?`<p class="muted">${({ofertada:'⏳ Oferta enviada pros entregadores online — quem aceitar primeiro fica',aceita:'🛵 Entregador aceitou a corrida, vem retirar',coletada:'🛵 Saiu com o entregador',chegou:'📍 Entregador chegou no cliente',entregue:'✅ Entregador entregou'}[o.delivery.status]||esc(o.delivery.status))}${o.delivery.courierName?' • <b>'+esc(o.delivery.courierName)+'</b>':''} • entregador recebe ${brl(o.courierAmount)}${o.delivery.status==='entregue'?(o.delivery.payoutStatus==='pago'?' • cliente pagou o entregador '+(o.delivery.payoutMethod==='dinheiro'?'em dinheiro':'no Pix'):' • pagamento do entregador pendente'):''}</p>`:''}
    ${o.payment==='dinheiro'?`<p class="muted">💵 Dinheiro na entrega${o.changeFor?' • troco pra '+brl(o.changeFor)+' (volta '+brl(o.changeFor-o.total)+')':' • sem troco'}${o.status!=='recusado'?' • comissão de '+brl((o.commissionAmount||0)+(o.deliveryCommissionAmount||0))+' <b>acumulada</b> pra descontar no próximo Pix/cartão':''}</p>`:''}
    ${o.accumulatedCommission&&o.accumulatedCommission.status==='descontada'?`<p class="muted">✅ Também descontou <b>${brl(o.accumulatedCommission.amount)}</b> de comissão acumulada do dinheiro neste pagamento.</p>`:''}
    ${o.accumulatedCommission&&o.accumulatedCommission.status==='reservada'?`<p class="muted">⏳ Aguardando pagamento: se aprovar, desconta também <b>${brl(o.accumulatedCommission.amount)}</b> de comissão acumulada do dinheiro.</p>`:''}
    <div class="line total"><span>Total ${brl(o.total)}</span><span class="muted">comissão ${brl(o.commissionAmount)}</span></div>
    <div class="row">${o.usePlatformCourier!==false&&(o.paymentStatus==='pago'||o.payment==='dinheiro')&&['pronto','saiu'].includes(o.status)&&(!o.delivery||o.delivery.status==='cancelada')
      ?`<button class="btn small" onclick="callCourier('${o.id}')">🛵 Chamar entregador</button>`:''}
    ${((o.status==='pronto'&&o.usePlatformCourier===false)?[['saiu','🛵 Saiu pra entrega (entrega própria)']]:({recebido:[['aceito','✅ Aceitar'],['recusado','Recusar']],aceito:[['preparando','👨‍🍳 Preparação']],preparando:[['pronto','✅ Pedido pronto']],pronto:[],saiu:[['entregue','✅ Entregue']]}[o.status]||[])).map(([st,lb])=>`<button class="btn small ${st==='recusado'?'red':''}" onclick="setOrderStatus('${o.id}','${st}')">${lb}</button>`).join('')}
    ${o.delivery&&o.delivery.status==='ofertada'
      ?`<button class="btn small ghost" onclick="cancelCourier('${o.id}')">Cancelar oferta</button>`
      :deliveryBadge(o)}
    <button class="btn small ghost" onclick="printOrder('${o.id}')">🖨️ Imprimir comanda</button></div>
  </div>`).join(''):'<div class="empty">Nenhum pedido ainda.</div>');
}
async function callCourier(id){try{const d=await api('/api/panel/orders/'+id+'/call-courier',{method:'POST',body:'{}'});
  toast(d.couriersOnline?'🛵 Oferta enviada pra '+d.couriersOnline+' entregador(es) online!':'Oferta criada, mas nenhum entregador online agora.');
  viewPedidos();}catch(e){toastError(e);}}
async function cancelCourier(id){try{await api('/api/panel/orders/'+id+'/cancel-courier',{method:'POST',body:'{}'});viewPedidos();}catch(e){toastError(e);}}
/* Quem paga o entregador é o cliente, no fim da corrida (Pix pelo
   QR na tela dele ou dinheiro) — loja/ADM não têm bloco de pagar. */
async function openCashAdmin(){
  try{await api('/api/panel/cash/open',{method:'POST',
    body:JSON.stringify({storeId:'senshi',openingAmount:($('cash_opening')||{}).value||'0'})});
    toast('🟢 Caixa aberto! SENSHI recebendo pedidos.');viewCaixa();
  }catch(e){toastError(e);}}
async function closeCashAdmin(){
  if(!confirm('Fechar o caixa de hoje? Salva o relatório e fecha o SENSHI no app.'))return;
  try{await api('/api/panel/cash/close',{method:'POST',body:JSON.stringify({storeId:'senshi'})});
    toast('🧾 Caixa fechado e relatório salvo.');viewCaixa();
  }catch(e){toastError(e);}}
async function loadReport(period){
  try{const d=await api('/api/admin/commission?period='+period);
    const r=(d.rows||[]).find(x=>x.storeId==='senshi')||{orders:0,sales:0};
    $('reportbox').innerHTML=`<div class="line"><span>${esc(d.label||period)}</span><span><b>${brl(r.sales||0)}</b> • ${r.orders||0} pedidos</span></div>`;
  }catch(e){toastError(e);}}
let commissionPeriod='mes';
async function viewComissao(period=commissionPeriod){
  commissionPeriod=period;
  const d=await api('/api/admin/commission?period='+period);
  const btn=(p,lb)=>`<button class="chip${p===period?' on':''}" style="flex:1" onclick="viewComissao('${p}')">${lb}</button>`;
  const itens=d.totalItemCommission??d.rows.reduce((a,r)=>a+(r.commissionReceived||0)+(r.commissionAccumulated||0)+(r.commissionDue||0),0);
  const entrega=d.totalDeliveryCommission??d.rows.reduce((a,r)=>a+(r.deliveryCommissionReceived||0)+(r.deliveryCommissionAccumulated||0)+(r.deliveryCommissionDue||0),0);
  $('view').innerHTML=`${backBtn()}<h2>💰 Comissão — ${esc(d.label||d.month||'')}</h2>
    <div class="chips">${btn('dia','📅 Dia')}${btn('semana','🗓️ Semana')}${btn('mes','📆 Mês')}${btn('ano','🎯 Ano')}</div>
    <p class="muted" style="margin:0 18px 12px">💰 Itens <b>${brl(itens)}</b> • 🛵 Entrega <b>${brl(entrega)}</b></p>
    <table><tr><th>Loja</th><th>Pedidos</th><th>Vendeu</th><th>Já caiu</th><th>Acumulada</th><th>Te deve</th></tr>
    ${d.rows.map(r=>`<tr><td>${esc(r.storeName)}${r.pendingOwner?' (aguardando dono)':r.isExample?' (ex.)':''}<br><span class="muted">${r.commissionPct}%${r.mpConnected?' • MP ✅':''}</span></td>
      <td>${r.orders}</td><td>${brl(r.sales)}${r.discounts?`<br><span class="muted">cupons −${brl(r.discounts)}</span>`:''}</td>
      <td>${brl(r.commissionReceived||0)}<br><span class="muted">entrega ${brl(r.deliveryCommissionReceived||0)}</span></td>
      <td><b>${brl(r.accumulatedTotal||0)}</b><br><span class="muted">itens ${brl(r.commissionAccumulated||0)} • entrega ${brl(r.deliveryCommissionAccumulated||0)}${r.accumulatedReserved?' • '+brl(r.accumulatedReserved)+' reservado':''}</span></td>
      <td><b>${brl(r.commissionDue)}</b><br><span class="muted">entrega ${brl(r.deliveryCommissionDue||0)}</span></td></tr>`).join('')}
    <tr><td colspan="3"><b>Total</b></td><td><b>${brl(d.totalReceived||0)}</b></td><td><b>${brl(d.totalAccumulated||0)}</b></td><td><b>${brl(d.totalDue)}</b></td></tr></table>
    <p class="muted" style="margin:14px 18px">Já caiu = split Pix/cartão. Acumulada = dinheiro do período, desconta no próximo Pix/cartão. Te deve = aguardando pagamento.</p>`;
}
async function viewCupons(){
  const [coupons, allStores]=await Promise.all([api('/api/admin/coupons'),api('/api/admin/stores')]);
  stores=allStores;
  const desc=c=>c.type==='percent'?c.value+'% off':brl(c.value)+' off';
  const validade=c=>c.expiresAt?'vale até '+new Date(c.expiresAt).toLocaleDateString('pt-BR'):'sem validade';
  $('view').innerHTML=`${backBtn()}<h2>🎟️ Cupons</h2>
    <p class="muted" style="margin:0 18px 12px">Cupom pra trazer pedido extra (ex.: R$5 off acima de R$50). O desconto sai dos itens (entrega fora) e tua comissão é calculada sobre o valor <b>com</b> desconto. Uso conta em pedido pago ou em dinheiro (se a loja recusar, devolve).</p>
    <div class="card"><h3>Liberar cupom novo</h3>
    <label>Código</label><input id="cp_code" placeholder="Ex.: BEMVINDO5" autocapitalize="characters">
    <label>Desconto</label>
    <div style="display:flex;gap:10px">
      <select id="cp_type" style="flex:1"><option value="valor">R$ fixo</option><option value="percent">% (porcentagem)</option></select>
      <input id="cp_value" inputmode="decimal" placeholder="5" style="flex:1">
    </div>
    <label>Pedido mínimo R$ (sem a entrega, 0 = sem mínimo)</label><input id="cp_min" inputmode="decimal" value="50">
    <label>Loja</label><select id="cp_store"><option value="">Todas as lojas</option>
      ${allStores.map(s=>`<option value="${s.id}">${esc(s.name)}</option>`).join('')}</select>
    <label>Validade (opcional)</label><input id="cp_exp" type="date">
    <label>Limite de usos (opcional, vazio = sem limite)</label><input id="cp_max" inputmode="numeric" placeholder="Ex.: 100">
    <button class="btn" onclick="createCoupon()">Liberar cupom</button></div>
    ${coupons.length?coupons.map(c=>`<div class="card">
      <h3>🎟️ ${esc(c.code)} — ${desc(c)}${c.active?'':'<span class="badge">DESATIVADO</span>'}</h3>
      <p class="muted">${c.minOrder>0?'pedido a partir de '+brl(c.minOrder)+' • ':''}${c.storeId?'só '+esc(c.storeName):'todas as lojas'} • ${validade(c)}<br>
      Usos: <b>${c.uses||0}</b>${c.maxUses?' de '+c.maxUses:''} (pedido pago ou em dinheiro conta)</p>
      <div class="row">
        <button class="btn small ghost" onclick="toggleCoupon('${c.id}',${!c.active})">${c.active?'Desativar':'Ativar'}</button>
        <button class="btn small red" onclick="deleteCoupon('${c.id}','${esc(c.code)}')">Apagar</button>
      </div></div>`).join(''):'<div class="empty">Nenhum cupom liberado ainda.</div>'}`;
}
async function createCoupon(){
  const b={code:$('cp_code').value.trim(),type:$('cp_type').value,
    value:parseFloat($('cp_value').value.replace(',','.')),
    minOrder:parseFloat(($('cp_min').value||'0').replace(',','.'))||0,
    storeId:$('cp_store').value||null,expiresAt:$('cp_exp').value||null,
    maxUses:$('cp_max').value?parseInt($('cp_max').value,10):null};
  if(!b.code)return toast('Bota o código do cupom.');
  if(!(b.value>0))return toast('Valor do desconto.');
  try{await api('/api/admin/coupons',{method:'POST',body:JSON.stringify(b)});
    toast('Cupom liberado! 🎟️');viewCupons();}catch(e){toastError(e);}
}
async function toggleCoupon(id,active){try{await api('/api/admin/coupons/'+id,{method:'PATCH',body:JSON.stringify({active})});viewCupons();}catch(e){toastError(e);}}
async function deleteCoupon(id,code){if(!confirm('Apagar o cupom '+code+'?'))return;
  try{await api('/api/admin/coupons/'+id,{method:'DELETE'});viewCupons();}catch(e){toastError(e);}}
let ads=[], editingAd=null;
const fmtDataHora=(iso)=>new Date(iso).toLocaleString('pt-BR',{timeZone:'America/Maceio',day:'2-digit',month:'2-digit',hour:'2-digit',minute:'2-digit'});
async function viewAnuncios(){
  const [list, allStores, cfg]=await Promise.all([api('/api/admin/ads'),api('/api/admin/stores'),
    api('/api/admin/settings').catch(()=>({adPriceHour:5,adPriceDay:30}))]);
  ads=list; stores=allStores;
  // id de edição que não está mais na lista (anúncio apagado ou lista
  // recarregada sem ele): volta a ser "anúncio novo", senão o Publicar
  // mandava PATCH num id morto e dava "anúncio não encontrado".
  if(editingAd&&!ads.some(a=>a.id===editingAd))editingAd=null;
  const e=editingAd?ads.find(a=>a.id===editingAd):null;
  const destino=a=>a.storeId?'🏪 abre a loja '+esc(a.storeName):'🔗 '+esc(a.link);
  $('view').innerHTML=`${backBtn()}<h2>📣 Anúncios</h2>
    <p class="muted" style="margin:0 18px 12px">Banner na home do app, abaixo das categorias — espaço pra tu vender pras lojas. Toca no anúncio e abre a loja ou o link. Sem anúncio ativo, nada aparece na home.</p>
    <div class="card"><h3>💰 Preço do anúncio</h3>
    <p class="muted">Só pra tua referência: a home não mostra valor, só o botão "Quero anunciar" pro teu WhatsApp — valores, tempos e condições vão na mensagem pronta que a pessoa te manda.</p>
    <div style="display:flex;gap:10px">
      <div style="flex:1"><label>1 hora (R$)</label><input id="ad_price_hour" inputmode="decimal" value="${cfg.adPriceHour??5}"></div>
      <div style="flex:1"><label>1 dia (R$)</label><input id="ad_price_day" inputmode="decimal" value="${cfg.adPriceDay??30}"></div>
    </div>
    <button class="btn" onclick="saveAdPrices()">Salvar preços</button></div>
    <div class="card"><h3>${e?'Editar anúncio':'Anúncio novo'}</h3>
    <label>Título</label><input id="ad_title" placeholder="Ex.: Pizza em dobro hoje!" value="${e?esc(e.title):''}">
    <label>Texto curto (opcional)</label><input id="ad_text" placeholder="Ex.: Só hoje, pede pelo app" value="${e?esc(e.text||''):''}">
    <label>Foto (link da imagem)</label><input id="ad_image" placeholder="https://..." value="${e?esc(e.image||''):''}" oninput="previewAd()">
    <div id="ad_preview">${e&&e.image?`<img src="${esc(e.image)}" alt="" style="width:100%;height:130px;object-fit:cover;border-radius:14px;margin-top:8px">`:''}</div>
    <label>Destino: loja do app</label><select id="ad_store"><option value="">— nenhuma, usar o link abaixo —</option>
      ${allStores.map(s=>`<option value="${s.id}"${e&&e.storeId===s.id?' selected':''}>${esc(s.name)}</option>`).join('')}</select>
    <label>Ou link de destino (WhatsApp ou site)</label><input id="ad_link" placeholder="wa.me/5582999999999 ou https://..." value="${e?esc(e.link||''):''}">
    <div style="display:flex;gap:10px">
      <div style="flex:1"><label>Duração (quantidade)</label><input id="ad_duration_value" inputmode="decimal" placeholder="Sem prazo" value="${e&&e.durationValue!==null&&e.durationValue!==undefined?e.durationValue:''}"></div>
      <div style="flex:1"><label>Duração em</label><select id="ad_duration_unit">
        <option value=""${!e||!e.durationUnit?' selected':''}>Sem prazo</option>
        <option value="horas"${e&&e.durationUnit==='horas'?' selected':''}>Horas</option>
        <option value="dias"${e&&e.durationUnit==='dias'?' selected':''}>Dias</option></select></div>
    </div>
    <p class="muted">Com duração, o anúncio sai do ar sozinho quando vencer.${e&&e.expiresAt?(e.expired?' <b>Esse já venceu</b> — muda a duração pra voltar pro ar.':' No ar até '+fmtDataHora(e.expiresAt)+'. Editar sem mudar a duração não renova.'):''}</p>
    <div style="display:flex;gap:10px;align-items:end">
      <div style="flex:1"><label>Ordem (menor primeiro)</label><input id="ad_sort" inputmode="numeric" placeholder="Automática" value="${e&&e.sort!==null&&e.sort!==undefined?e.sort:''}"></div>
      <label style="flex:1;display:flex;gap:8px;align-items:center;margin:0 0 14px"><input id="ad_active" type="checkbox" style="width:auto;margin:0" ${!e||e.active?'checked':''}> Ativo na home</label>
    </div>
    <button class="btn" onclick="submitAd()">${e?'Salvar anúncio':'Publicar anúncio'}</button>
    ${e?`<button class="btn ghost" onclick="editingAd=null;viewAnuncios()">Cancelar edição</button>`:''}</div>
    ${ads.length?ads.map(a=>`<div class="card">
      ${a.image?`<img src="${esc(a.image)}" alt="" style="width:100%;height:130px;object-fit:cover;border-radius:14px">`:''}
      <h3>📣 ${esc(a.title)}${a.active?'':'<span class="badge">INATIVO</span>'}${a.expired?'<span class="badge">⏰ VENCIDO</span>':''}</h3>
      <p class="muted">${a.text?esc(a.text)+'<br>':''}${destino(a)}<br>Ordem: <b>${a.sort??'—'}</b>${a.expiresAt?'<br>'+(a.expired?'⏰ Venceu em ':'⏰ No ar até ')+fmtDataHora(a.expiresAt)+(a.durationValue?' ('+a.durationValue+' '+a.durationUnit+')':''):''}</p>
      <div class="row">
        <button class="btn small ghost" onclick="editAd('${a.id}')">Editar</button>
        <button class="btn small ghost" onclick="toggleAd('${a.id}',${!a.active})">${a.active?'Desativar':'Ativar'}</button>
        <button class="btn small red" onclick="deleteAd('${a.id}','${esc(a.title)}')">Apagar</button>
      </div></div>`).join(''):'<div class="empty">Nenhum anúncio ainda. Cria o primeiro aí em cima.</div>'}`;
}
async function saveAdPrices(){
  const adPriceHour=parseFloat($('ad_price_hour').value.replace(',','.'));
  const adPriceDay=parseFloat($('ad_price_day').value.replace(',','.'));
  if(!(adPriceHour>=0)||!(adPriceDay>=0))return toast('Preço inválido (hora e dia, maior ou igual a zero).');
  try{await api('/api/admin/settings',{method:'PATCH',body:JSON.stringify({adPriceHour,adPriceDay})});
    toast('Preços do anúncio salvos! 💰');viewAnuncios();}catch(e){toastError(e);}}
function previewAd(){const v=$('ad_image').value.trim();
  $('ad_preview').innerHTML=v?`<img src="${esc(v)}" alt="" style="width:100%;height:130px;object-fit:cover;border-radius:14px;margin-top:8px">`:'';}
function editAd(id){editingAd=id;viewAnuncios().then(()=>window.scrollTo(0,0));}
async function submitAd(){
  const b={title:$('ad_title').value.trim(),text:$('ad_text').value.trim(),
    image:$('ad_image').value.trim(),storeId:$('ad_store').value||null,
    link:$('ad_link').value.trim(),sort:$('ad_sort').value?parseInt($('ad_sort').value,10):null,
    durationValue:$('ad_duration_value').value?parseFloat($('ad_duration_value').value.replace(',','.')):null,
    durationUnit:$('ad_duration_unit').value,
    active:$('ad_active').checked};
  if(!b.title)return toast('Bota o título do anúncio.');
  if(!b.storeId&&!b.link)return toast('Escolhe a loja ou cola o link de destino.');
  if(b.durationUnit&&!(b.durationValue>0))return toast('Bota a quantidade da duração (horas ou dias).');
  if(!b.durationUnit)b.durationValue=null;
  // Só edita (PATCH) se o anúncio ainda existe na lista; id velho cria
  // um novo (POST). Se sumir entre abrir e publicar, o 404 vira criação.
  const editing=(editingAd&&ads.some(a=>a.id===editingAd))?editingAd:null;
  try{if(editing)await api('/api/admin/ads/'+editing,{method:'PATCH',body:JSON.stringify(b)});
    else await api('/api/admin/ads',{method:'POST',body:JSON.stringify(b)});
    editingAd=null;toast('Anúncio salvo! 📣');viewAnuncios();}
  catch(e){if(editing&&/anúncio não encontrado/.test(String(e&&e.message||''))){
      try{await api('/api/admin/ads',{method:'POST',body:JSON.stringify(b)});
        editingAd=null;toast('Anúncio salvo! 📣');viewAnuncios();return;}catch(e2){toastError(e2);return;}}
    toastError(e);}
}
async function toggleAd(id,active){try{await api('/api/admin/ads/'+id,{method:'PATCH',body:JSON.stringify({active})});viewAnuncios();}
  catch(e){if(/anúncio não encontrado/.test(String(e&&e.message||'')))viewAnuncios();else toastError(e);}}
async function deleteAd(id,title){if(!confirm('Apagar o anúncio '+title+'?'))return;
  try{await api('/api/admin/ads/'+id,{method:'DELETE'});if(editingAd===id)editingAd=null;viewAnuncios();}catch(e){toastError(e);}}
async function viewEntregadores(){
  const d=await api('/api/admin/couriers');
  $('view').innerHTML=`${backBtn()}<h2>🛵 Entrega Coruripe Food</h2>
    <p class="muted" style="margin:0 18px 12px"><b>${d.onlineNow} online agora</b> • tua comissão da entrega: <b>${d.deliveryCommissionPct}%</b> da taxa (muda no ⚙️ Config), o resto é do entregador, e quem paga ele é o cliente no fim da corrida (Pix pelo QR na tela dele ou dinheiro).</p>
    ${d.couriers.length?d.couriers.map(c=>`<div class="card">
      <h3>${c.photo?`<img src="${esc(c.photo)}" alt="" style="width:40px;height:40px;border-radius:50%;object-fit:cover;vertical-align:-12px"> `:'🛵 '}${esc(c.name)}${c.online?'<span class="badge">🟢 ONLINE</span>':'<span class="badge">offline</span>'}${c.active?'':'<span class="badge">DESATIVADO</span>'}</h3>
      <p class="muted">WhatsApp: ${esc(c.whatsapp)} • Pix: ${esc(c.pixKey||'—')}<br>
      Corridas entregues: <b>${c.earnings.deliveries}</b> • Ganhos: <b>${brl(c.earnings.total)}</b> (hoje ${brl(c.earnings.today)})<br>
      A receber: <b>${brl(c.earnings.pending)}</b> • Já recebido: ${brl(c.earnings.received)}</p>
      <div class="row">
        <a href="https://wa.me/${esc(c.whatsapp)}" target="_blank" style="text-decoration:none"><button class="btn small ghost">WhatsApp</button></a>
        ${c.earnings.pending>0?`<button class="btn small" onclick="courierPayoutAll('${c.id}','${esc(c.name)}',${c.earnings.pending})">💸 Baixar pendentes antigos (${brl(c.earnings.pending)})</button>`:''}
        <button class="btn small ${c.active?'red':'ghost'}" onclick="toggleCourier('${c.id}',${!c.active})">${c.active?'Desativar':'Ativar'}</button>
      </div></div>`).join(''):'<div class="empty">Nenhum cadastro na Entrega Coruripe Food ainda. Manda o link /entregador pra eles se cadastrarem.</div>'}`;
}
async function courierPayoutAll(id,name,pending){
  if(!confirm('Marcar '+brl(pending)+' de repasse do '+name+' como pago? (confere se o Pix já foi feito)'))return;
  try{const d=await api('/api/admin/couriers/'+id+'/payout',{method:'POST',body:'{}'});
    toast('Repasse marcado: '+brl(d.paid)+' em '+d.deliveries+' corrida(s).');viewEntregadores();}catch(e){toastError(e);}
}
async function toggleCourier(id,active){try{await api('/api/admin/couriers/'+id,{method:'PATCH',body:JSON.stringify({active})});viewEntregadores();}catch(e){toastError(e);}}
async function toggleConfig(id){
  const el=$('cfg-'+id);const abrir=el.style.display==='none';
  for(const t of ['suporte','lojas','pessoas','senha','entrega','alerta','links'])if($('cfg-'+t))$('cfg-'+t).style.display='none';
  if(!abrir)return;
  el.style.display='block';
  if(id==='suporte'){el.innerHTML='<p class="muted">Carregando suporte…</p>';
    try{const ms=await api('/api/admin/support');
      const byStore={};ms.forEach(m=>{(byStore[m.storeId]=byStore[m.storeId]||{name:m.storeName,msgs:[]}).msgs.push(m);});
      const ids=Object.keys(byStore);
      el.innerHTML=ids.length?ids.map(id2=>{const g=byStore[id2];const thread=[...g.msgs].reverse();
        return `<div class="card"><h3>🆘 ${esc(g.name)}</h3>`+thread.map(m=>`<div style="margin:8px 0;padding:10px 12px;border-radius:14px;background:${m.from==='suporte'?'#123a22':'#221c15'}"><b>${m.from==='suporte'?'Suporte':'Loja'}</b> <span class="muted">${new Date(m.at).toLocaleString('pt-BR')}</span><br>${esc(m.text)}</div>`).join('')
        +`<textarea id="sup-${id2}" rows="2" placeholder="Responder pra loja..."></textarea><button class="btn green" onclick="replySupport('${id2}')">Responder</button></div>`;}).join('')
        :'<div class="card"><p class="muted">Nenhuma loja chamou o suporte ainda.</p></div>';
    }catch(e){el.innerHTML='<div class="card"><p class="muted">Não consegui carregar. Tenta de novo.</p></div>';}}
  if(id==='lojas'&&!el.dataset.loaded){el.innerHTML='<p class="muted">Carregando lojas…</p>';
    el.innerHTML=await lojasHtml();el.dataset.loaded='1';}
  if(id==='pessoas'){el.innerHTML='<p class="muted">Carregando pessoas…</p>';
    try{const ps=await api('/api/admin/customers');
      el.innerHTML=ps.length?ps.map(p=>`<div class="card"><b>${esc(p.name)}</b>
        <p class="muted">📱 ${esc(p.whatsapp)}${p.bairro?' • '+esc(p.bairro):''}<br>
        ${p.orders} pedido(s) • gastou ${brl(p.spent)} • último ${new Date(p.lastAt).toLocaleDateString('pt-BR')}</p>
        ${p.whatsapp?`<a href="https://wa.me/55${esc(String(p.whatsapp).replace(/\D/g,''))}" target="_blank"><button class="btn small green">Chamar no WhatsApp</button></a>`:''}</div>`).join('')
        :'<div class="card"><p class="muted">Ninguém pediu ainda. Quem fizer pedido no app aparece aqui.</p></div>';
    }catch(e){el.innerHTML='<div class="card"><p class="muted">Não consegui carregar. Tenta de novo.</p></div>';}}
}
async function viewConfig(){
  const cfg=await api('/api/admin/settings').catch(()=>({deliveryCommissionPct:20}));
  const opcao=(id,nome)=>`<button class="btn ghost" style="margin:4px 18px 10px;width:calc(100% - 36px);font-size:19px;padding:18px;text-align:left" onclick="toggleConfig('${id}')">${nome}</button><div id="cfg-${id}" style="display:none">`;
  $('view').innerHTML=`${backBtn()}<h2>⚙️ Config</h2>`
  +opcao('suporte','🆘 Suporte das lojas')+'</div>'
  +opcao('lojas','🏪 Lojas')+'</div>'
  +opcao('pessoas','👥 Pessoas cadastradas')+'</div>'
  +opcao('senha','🔑 Trocar senha do ADM')+`<div class="card">
    <label>Senha atual</label><input id="c_cur" type="password">
    <label>Nova senha</label><input id="c_new" type="password">
    <button class="btn" onclick="changePw()">Trocar</button></div></div>`
  +opcao('entrega','🛵 Comissão da entrega')+`<div class="card">
    <p class="muted">Porcentagem da taxa de entrega que é tua. Ex.: taxa de R$7 com 20% = R$1,40 pra você e R$5,60 pro entregador.</p>
    <label>Tua % da taxa de entrega</label><input id="c_deliv" inputmode="decimal" value="${cfg.deliveryCommissionPct}">
    <button class="btn" onclick="saveDeliveryPct()">Salvar</button></div></div>`
  +opcao('alerta','🔔 Alerta sonoro')+(alertOn()
    ? `<div class="card"><h3>🔔 Alerta sonoro ativado</h3><p class="muted">Pedido novo toca aqui até tu aceitar ou recusar. Deixa o ADM aberto e o volume ligado.</p><div class="row"><button class="btn small ghost" onclick="enableAlert()">Testar som</button><button class="btn small ghost" onclick="disableAlert()">Desativar</button></div></div></div>`
    : `<div class="card"><h3>🔕 Alerta sonoro desligado!</h3><p class="muted">Sem ativar, pedido novo <b>não toca</b> aqui. Ativa uma vez neste aparelho:</p><button class="btn" onclick="enableAlert()">🔔 Ativar alerta sonoro</button></div></div>`)
  +opcao('links','🔗 Links')+`<div class="card"><p class="muted">
    Cliente: <a href="/">/</a><br>Painel da loja: <a href="/loja">/loja</a><br>Entrega Coruripe Food: <a href="/entregador">/entregador</a><br>
    Entrega: R$ 1,50 por km no mapa, mínimo R$ 5</p></div></div>`;
}
async function saveDeliveryPct(){
  const deliveryCommissionPct=parseFloat($('c_deliv').value.replace(',','.'));
  if(!(deliveryCommissionPct>=0&&deliveryCommissionPct<=90))return toast('Porcentagem inválida (0 a 90%).');
  try{await api('/api/admin/settings',{method:'PATCH',body:JSON.stringify({deliveryCommissionPct})});
    toast('Comissão da entrega salva! Vale pros próximos pedidos.');}catch(e){toastError(e);}
}
async function changePw(){try{await api('/api/admin/password',{method:'POST',
  body:JSON.stringify({current:$('c_cur').value,next:$('c_new').value})});toast('Senha trocada!');}catch(e){toastError(e);}}
if(token)show().catch(()=>{localStorage.removeItem('cf_admin_token');});

async function replySupport(storeId){
  const text=$('sup-'+storeId).value.trim(); if(text.length<2)return toast('Escreve a resposta.');
  try{await api('/api/admin/support/'+storeId,{method:'POST',body:JSON.stringify({text})});
    toast('Resposta enviada pra loja! ✅');toggleConfig('suporte');toggleConfig('suporte');
  }catch(e){toastError(e);}
}

async function loadDayReport(){
  const date=$('report_date').value; if(!date)return toast('Escolhe a data.');
  try{const d=await api('/api/panel/cash?storeId=senshi&date='+date);const t=d.day;
    $('dayreportbox').innerHTML=`<div class="line"><span>📅 ${date.split('-').reverse().join('/')} • ${t.orders} pedidos</span><span><b>${brl(t.total)}</b></span></div>
    <div class="line"><span>✅ Pix (${t.pix.count})</span><span>${brl(t.pix.total)}</span></div>
    <div class="line"><span>💳 Cartão (${t.card.count})</span><span>${brl(t.card.total)}</span></div>
    <div class="line"><span>💵 Dinheiro (${t.cash.count})</span><span>${brl(t.cash.total)}</span></div>
    <div class="line"><span>🛵 Taxas de entrega</span><span>${brl(t.deliveryFees)}</span></div>`;
  }catch(e){toastError(e);}
}

function filtrarPedidosData(){pedidosData=$('pedidos_date').value;viewPedidos();}
