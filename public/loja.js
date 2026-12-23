'use strict';
const $ = (id) => document.getElementById(id);
const brl = (n) => 'R$ ' + Number(n).toFixed(2).replace('.', ',');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
let token = localStorage.getItem('cf_store_token') || '';
let myStore = JSON.parse(localStorage.getItem('cf_store') || 'null');
const NEXT = { recebido: [['aceito','✅ Aceitar'],['recusado','Recusar']], aceito: [['preparando','👨‍🍳 Preparando']],
  preparando: [['saiu','🛵 Saiu pra entrega']], saiu: [['entregue','✅ Entregue']], entregue: [], recusado: [] };
const LABEL = { recebido:'Novo', aceito:'Aceito', preparando:'Preparando', saiu:'Saiu pra entrega', entregue:'Entregue', recusado:'Recusado' };
function toast(m){const t=$('toast');t.textContent=m;t.style.display='block';setTimeout(()=>t.style.display='none',2600);}

/* ---------- Alerta sonoro de pedido novo ----------
   Toca repetido (sino gerado no navegador, sem arquivo) + vibra até o dono
   aceitar ou silenciar. Só alerta pedido PAGO (Pix/cartão aprovado) ou
   antigo na entrega — pedido aguardando pagamento alerta quando aprovar.
   O navegador só libera áudio depois de um toque: botão "Ativar alerta
   sonoro" destrava e testa; a escolha fica salva no aparelho. */
let lastOrders=[], alertOrder=null, alertTimer=null, audioCtx=null;
const alertOn=()=>localStorage.getItem('cf_alert_on')==='1';
const silencedIds=()=>{try{return JSON.parse(localStorage.getItem('cf_alert_silenced')||'[]');}catch(e){return[];}};
function silenceId(id){const s=silencedIds();if(!s.includes(id))s.push(id);
  localStorage.setItem('cf_alert_silenced',JSON.stringify(s.slice(-100)));}
function renderAlertBox(){
  $('alertbox').innerHTML=alertOn()
    ? `<div class="card alert-on"><h3>🔔 Alerta sonoro ativado</h3>
       <p class="muted">Pedido novo toca o sino aqui no painel até você aceitar. Deixa esta tela aberta e o volume do celular ligado.</p>
       <div class="row"><button class="btn small ghost" onclick="enableAlert(true)">Testar som</button>
       <button class="btn small ghost" onclick="disableAlert()">Desativar</button></div></div>`
    : `<div class="card alert-off"><h3>🔕 Alerta sonoro desligado!</h3>
       <p class="muted">Sem ativar, pedido novo <b>não toca</b> aqui — você só vê se olhar a tela. Ativa uma vez neste aparelho:</p>
       <button class="btn" onclick="enableAlert()">🔔 Ativar alerta sonoro</button></div>`;
}
function ensureAudio(){
  if(!audioCtx){const AC=window.AudioContext||window.webkitAudioContext;if(AC)audioCtx=new AC();}
  if(audioCtx&&audioCtx.state==='suspended')audioCtx.resume();
  return audioCtx;
}
function bell(){
  const ctx=ensureAudio();if(!ctx)return;
  // sino de cozinha: duas notas curtas com decaimento, sem arquivo externo
  [[1318.5,0],[1046.5,.22],[1318.5,.44]].forEach(([freq,delay])=>{
    const t=ctx.currentTime+delay,osc=ctx.createOscillator(),gain=ctx.createGain();
    osc.type='sine';osc.frequency.value=freq;
    gain.gain.setValueAtTime(.0001,t);
    gain.gain.exponentialRampToValueAtTime(.5,t+.02);
    gain.gain.exponentialRampToValueAtTime(.0001,t+.5);
    osc.connect(gain).connect(ctx.destination);osc.start(t);osc.stop(t+.55);
  });
  if(navigator.vibrate)navigator.vibrate([250,120,250,120,400]);
}
function enableAlert(testOnly){
  localStorage.setItem('cf_alert_on','1');ensureAudio();bell();renderAlertBox();
  toast('🔔 Alerta sonoro ativado!');
  if(alertOrder&&!alertTimer)startAlertSound();
}
function disableAlert(){localStorage.setItem('cf_alert_on','0');stopAlertSound();renderAlertBox();}
function startAlertSound(){
  if(!alertOn()||alertTimer)return;
  bell();alertTimer=setInterval(bell,2600);
}
function stopAlertSound(){if(alertTimer){clearInterval(alertTimer);alertTimer=null;}
  if(navigator.vibrate)navigator.vibrate(0);}
const alertable=(o)=>o.status==='recebido'&&!silencedIds().includes(o.id)
  &&(o.paymentStatus==='pago'||!o.paymentStatus||o.paymentStatus==='na_entrega');
function checkNewOrders(orders){
  const queue=orders.filter(alertable);
  if(!queue.length){alertOrder=null;stopAlertSound();
    $('neworder').classList.remove('open');document.title='Painel da loja — Coruripe Food';return;}
  alertOrder=queue[0];
  $('no_num').textContent='Pedido #'+alertOrder.number+(queue.length>1?`  (+${queue.length-1} esperando)`:'');
  $('no_items').innerHTML=alertOrder.items.map(l=>
    `<div class="line"><span>${l.qty}× ${esc(l.name)}</span><span>${brl(l.price*l.qty)}</span></div>`).join('')
    +`<p class="muted">👤 ${esc(alertOrder.customerName)} • ${esc(alertOrder.bairro||'')}</p>`;
  $('no_total').textContent='Total '+brl(alertOrder.total);
  $('no_pay').innerHTML=alertOrder.paymentStatus==='pago'
    ?(alertOrder.payment==='cartao_credito'?'💳 <b>Cartão pago no app</b>':'✅ <b>Pix pago no app</b>')
    :'Pagamento na entrega';
  $('neworder').classList.add('open');
  document.title='🔔 ('+queue.length+') Pedido novo! — Coruripe Food';
  startAlertSound();
}
async function acceptNewOrder(){if(!alertOrder)return;const id=alertOrder.id;
  silenceId(id);stopAlertSound();$('neworder').classList.remove('open');
  await setStatus(id,'aceito');}
function viewNewOrder(){if(alertOrder)silenceId(alertOrder.id);
  stopAlertSound();$('neworder').classList.remove('open');
  document.title='Painel da loja — Coruripe Food';
  $('orders').scrollIntoView({behavior:'smooth'});}
function silenceNewOrder(){lastOrders.filter(alertable).forEach(o=>silenceId(o.id));
  stopAlertSound();$('neworder').classList.remove('open');
  document.title='Painel da loja — Coruripe Food';toast('Alerta silenciado. O pedido continua na lista.');}
function printOrder(id){const o=lastOrders.find(x=>x.id===id);
  if(o)printComanda(o,myStore&&myStore.name);}
function printNewOrder(){if(alertOrder)printComanda(alertOrder,myStore&&myStore.name);}
async function api(p,opts={}){const r=await fetch(p,{...opts,headers:{'Content-Type':'application/json',Authorization:'Bearer '+token,...(opts.headers||{})}});
  const d=await r.json().catch(()=>({}));if(!r.ok)throw new Error(d.error||'erro');return d;}
async function init(){
  const stores=await (await fetch('/api/stores')).json();
  $('store').innerHTML=stores.map(s=>`<option value="${s.id}">${esc(s.name)}${s.pendingOwner?' (em implantação)':s.isExample?' (exemplo)':''}</option>`).join('');
  if(token&&myStore)show();
}
async function login(){
  try{const d=await api('/api/store/login',{method:'POST',body:JSON.stringify({storeId:$('store').value,password:$('pw').value})});
    token=d.token;myStore=d.store;localStorage.setItem('cf_store_token',token);localStorage.setItem('cf_store',JSON.stringify(myStore));show();
  }catch(e){toast(e.message);}
}
async function show(){$('login').style.display='none';$('app').style.display='block';
  try{const all=await (await fetch('/api/stores')).json();
    const mine=all.find(s=>s.id===myStore.id);
    if(mine){myStore=mine;localStorage.setItem('cf_store',JSON.stringify(myStore));}}catch(e){}
  $('storename').textContent=myStore.name;
  renderAlertBox();
  // áudio só destrava com toque: primeiro toque na tela retoma o sino
  document.addEventListener('pointerdown',()=>{if(alertOn())ensureAudio();},{once:true});
  renderHours();
  $('pendingbox').innerHTML=myStore.pendingOwner
    ? '<div class="card"><h3>⏳ Aguardando aprovação</h3><p class="muted">Sua loja já aparece no app como <b>EM BREVE</b>. Monta o cardápio aqui embaixo e <b>conecta seu Mercado Pago</b> — é isso que libera os pedidos (pagamento só Pix/cartão no app). Depois que o dono do app aprovar <b>e</b> o Mercado Pago estiver conectado, os pedidos liberam e a gente te chama no WhatsApp.</p></div>'
    : '';
  loadOrders();loadMp();loadItems();
  setInterval(loadOrders,10000);
  const mpq=new URLSearchParams(location.search).get('mp');
  if(mpq==='ok')toast('Mercado Pago conectado! ✅');
  if(mpq==='erro')toast('Não conectou. Tenta de novo.');}
async function loadMp(){
  try{const s=await api('/api/panel/mp/status');
  $('mpbox').innerHTML=!s.configured
    ? '<p class="muted">⚠️ O dono do app ainda não configurou o Mercado Pago. <b>Sem isso sua loja não recebe pedidos</b> — pagamento é só Pix/cartão dentro do app.</p>'
    : s.connected
    ? `<p class="muted">✅ <b>Conectado.</b> O cliente paga o Pix${s.cardConfigured ? ' ou cartão de crédito (1x)' : ''} no app, a comissão de ${s.commissionPct}% do Coruripe Food já sai separada e o resto cai na sua conta Mercado Pago na hora.</p>
       <button class="btn small ghost" onclick="disconnectMp()">Desconectar</button>`
    : `<p class="muted">⚠️ <b>Conectar o Mercado Pago é o que libera os pedidos da sua loja.</b> Sem conectar, sua loja aparece no app mas <b>não recebe pedido</b> — pagamento é só Pix e cartão de crédito dentro do app, com a comissão de ${s.commissionPct}% já separada. É rápido e só uma vez. Precisa ter chave Pix cadastrada na conta.</p>
       <button class="btn" onclick="connectMp()">Conectar Mercado Pago</button>`;
  }catch(e){$('mpbox').innerHTML='<p class="muted">Não consegui conferir agora.</p>';}
}
async function connectMp(){try{const d=await api('/api/panel/mp/connect');location.href=d.url;}catch(e){toast(e.message);}}
async function disconnectMp(){if(!confirm('Desconectar o Mercado Pago? Sua loja PARA de receber pedidos até conectar de novo.'))return;
  try{await api('/api/panel/mp/disconnect',{method:'POST',body:'{}'});loadMp();}catch(e){toast(e.message);}}
async function toggleOpen(){try{myStore=await api('/api/panel/store/open',{method:'PATCH',body:JSON.stringify({open:$('open').checked})});
  localStorage.setItem('cf_store',JSON.stringify(myStore));renderHours();
  toast(!myStore.open?'Loja fechada':(myStore.paymentEnabled??myStore.mpConnected)?'Loja aberta recebendo pedidos':'Loja aberta, mas sem Mercado Pago conectado ela não recebe pedidos');}
  catch(e){$('open').checked=myStore.open;toast(e.message);}}
function renderHours(){
  $('open').checked=!!myStore.open;
  $('open').disabled=!!myStore.pendingOwner;
  $('open_status').textContent=myStore.pendingOwner?'Agora: ⏳ EM BREVE, aguardando aprovação'
    :!(myStore.paymentEnabled??myStore.mpConnected)?'Agora: ⚠️ sem Mercado Pago conectado — não recebe pedidos'
    :myStore.open?'Agora: 🟢 aberta recebendo pedidos':'Agora: 🔴 fechada';
  $('h_open').value=myStore.opensAt||'';$('h_close').value=myStore.closesAt||'';
  const manual=myStore.manualOverride===true||myStore.manualOverride===false;
  $('hours_auto').style.display=(myStore.opensAt&&manual&&!myStore.pendingOwner)?'':'none';
  $('hours_status').textContent=!myStore.opensAt
    ?'Sem horário definido: vale só o botão abrir/fechar aí em cima.'
    :manual?`Horário todo dia: ${myStore.opensAt}–${myStore.closesAt}. Mas você ${myStore.manualOverride?'abriu':'fechou'} na mão, então fica assim até você mudar no botão ou voltar ao automático.`
    :`Automático todo dia: abre às ${myStore.opensAt} e fecha às ${myStore.closesAt}.${myStore.pendingOwner?' Vale quando sua loja for aprovada.':''}`;
}
async function saveHours(){
  const opensAt=$('h_open').value||null,closesAt=$('h_close').value||null;
  if(!!opensAt!==!!closesAt)return toast('Coloca os dois horários (abre e fecha) ou deixa os dois vazios.');
  if(opensAt&&opensAt===closesAt)return toast('O horário de abrir e de fechar não pode ser igual.');
  try{myStore=await api('/api/panel/store/hours',{method:'PATCH',body:JSON.stringify({opensAt,closesAt})});
    localStorage.setItem('cf_store',JSON.stringify(myStore));renderHours();
    toast(opensAt?'Horário salvo! A loja passa a seguir esse horário.':'Horário tirado: agora é só abrir/fechar na mão.');
  }catch(e){toast(e.message);}}
function clearHours(){$('h_open').value='';$('h_close').value='';saveHours();}
async function autoHours(){
  try{myStore=await api('/api/panel/store/open',{method:'PATCH',body:JSON.stringify({open:null})});
    localStorage.setItem('cf_store',JSON.stringify(myStore));renderHours();
    toast(myStore.open?'Voltou ao automático: loja aberta pelo horário.':'Voltou ao automático: abre às '+myStore.opensAt+'.');
  }catch(e){toast(e.message);}}
async function setStatus(id,status){try{await api('/api/panel/orders/'+id+'/status',{method:'PATCH',body:JSON.stringify({status})});loadOrders();}catch(e){toast(e.message);}}
async function loadOrders(){
  try{const orders=await api('/api/panel/orders');
  lastOrders=orders;checkNewOrders(orders);
  $('orders').innerHTML=orders.length?orders.map(o=>`<div class="card">
    <h3>Pedido #${o.number} <span class="status ${o.status}">${LABEL[o.status]}</span></h3>
    <p class="muted">${new Date(o.createdAt).toLocaleString('pt-BR')}</p>
    ${o.items.map(l=>`<div class="line"><span>${l.qty}× ${esc(l.name)}${l.note?`<br><span class="muted">Obs: ${esc(l.note)}</span>`:''}</span><span>${brl(l.price*l.qty)}</span></div>`).join('')}
    <div class="line"><span>Entrega (${esc(o.bairro)})</span><span>${brl(o.deliveryFee)}</span></div>
    <div class="line total"><span>Total</span><span>${brl(o.total)}</span></div>
    <p class="muted">👤 ${esc(o.customerName)} • ${esc(o.address)}, ${esc(o.bairro)}${o.reference?' • '+esc(o.reference):''}<br>
    💳 ${{pix:'Pix',dinheiro:'Dinheiro',cartao:'Cartão na entrega',cartao_credito:'Cartão de crédito no app'}[o.payment]||o.payment}${o.changeFor?' • troco pra '+brl(o.changeFor):''}
    ${o.paymentStatus==='pago'?(o.payment==='cartao_credito'?' • <b>💳 Cartão pago</b>':' • <b>✅ Pix pago no app</b>')
      :o.paymentStatus==='aguardando_cartao'?' • ⏳ aguardando cartão (só prepara quando aprovar)'
      :o.paymentStatus==='aguardando_pix'?' • ⏳ aguardando Pix':''
    }${o.paymentStatus==='pagamento_recusado'?(o.payment==='cartao_credito'?' • ❌ Cartão recusado':' • ❌ Pix recusado/expirado'):''}</p>
    <div class="row">${(NEXT[o.status]||[]).map(([s,l])=>`<button class="btn small ${s==='recusado'?'red':''}" onclick="setStatus('${o.id}','${s}')">${l}</button>`).join('')}
    <button class="btn small ghost" onclick="printOrder('${o.id}')">🖨️ Imprimir comanda</button>
    ${o.whatsapp?`<a href="https://wa.me/55${o.whatsapp}" target="_blank"><button class="btn small ghost">WhatsApp do cliente</button></a>`:''}</div>
  </div>`).join(''):'<div class="empty">Nenhum pedido ainda.</div>';
  }catch(e){if(/login/.test(e.message)){localStorage.removeItem('cf_store_token');location.reload();}}
}

async function loadItems(){
  try{const items=await api('/api/panel/items');
  $('items').innerHTML=items.length?items.map(i=>`<div style="border-top:1px solid var(--line);padding:10px 0">
    <b>${esc(i.name)}</b> — R$ ${Number(i.price).toFixed(2).replace('.',',')}
    <p class="muted">${esc(i.category)} • ${esc(i.description||'')} • ${i.available?'disponível':'esgotado'}</p>
    <div class="row"><button class="btn small ghost" onclick="editPrice('${i.id}')">Editar preço</button>
    <button class="btn small ghost" onclick="toggleItem('${i.id}',${!i.available})">${i.available?'Marcar esgotado':'Voltar'}</button>
    <button class="btn small red" onclick="deleteItem('${i.id}')">Apagar</button></div>
    <div id="item-${i.id}"></div></div>`).join('')
    : '<p class="muted">Cardápio vazio ainda — adiciona o primeiro item aí em cima. 👆</p>';
  }catch(e){$('items').innerHTML='<p class="muted">Não consegui carregar o cardápio agora.</p>';}
}
async function createItem(){
  const b={name:$('i_name').value.trim(),description:$('i_desc').value.trim(),
    price:parseFloat($('i_price').value.replace(',','.')),category:$('i_cat').value.trim()||'Cardápio',
    image:$('i_img').value.trim()};
  if(!b.name||!(b.price>0))return toast('Nome e preço do item.');
  try{await api('/api/panel/items',{method:'POST',body:JSON.stringify(b)});
    $('i_name').value=$('i_desc').value=$('i_price').value=$('i_img').value='';
    toast('Item adicionado!');loadItems();}catch(e){toast(e.message);}
}
function editPrice(id){$('item-'+id).innerHTML=`<label>Novo preço R$</label>
  <input id="p-${id}" inputmode="decimal"><button class="btn small" onclick="savePrice('${id}')">Salvar preço</button>`;}
async function savePrice(id){const price=parseFloat($('p-'+id).value.replace(',','.'));
  if(!(price>0))return toast('Preço inválido.');
  try{await api('/api/panel/items/'+id,{method:'PATCH',body:JSON.stringify({price})});loadItems();}catch(e){toast(e.message);}}
async function toggleItem(id,available){try{await api('/api/panel/items/'+id,{method:'PATCH',body:JSON.stringify({available})});loadItems();}catch(e){toast(e.message);}}
async function deleteItem(id){if(!confirm('Apagar este item?'))return;
  try{await api('/api/panel/items/'+id,{method:'DELETE'});loadItems();}catch(e){toast(e.message);}}
init();
