'use strict';
const $ = (id) => document.getElementById(id);
function showTab(name){
  for(const t of ['pedidos','cardapio','config']){
    $('tab-'+t).style.display=t===name?'':'none';
    $('tabbtn-'+t).className='btn'+(t===name?'':' ghost');
  }
  window.scrollTo(0,0);
}
const brl = (n) => 'R$ ' + Number(n).toFixed(2).replace('.', ',');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
let token = localStorage.getItem('cf_store_token') || '';
let myStore = JSON.parse(localStorage.getItem('cf_store') || 'null');
const NEXT = { recebido: [['aceito','✅ Aceitar'],['recusado','Recusar']], aceito: [['preparando','👨‍🍳 Preparação']],
  preparando: [['pronto','✅ Pedido pronto']], pronto: [],
  saiu: [['entregue','✅ Entregue']], entregue: [], recusado: [] };
const LABEL = { recebido:'Recebido', aceito:'Aceito', preparando:'Preparação', pronto:'Pedido pronto', saiu:'Saiu pra entrega', entregue:'Entregue', recusado:'Recusado' };
function toast(m){const t=$('toast');t.textContent=m;t.style.display='block';setTimeout(()=>t.style.display='none',2600);}

/* ---------- Alerta sonoro de pedido novo ----------
   Toca repetido (sino gerado no navegador, sem arquivo) + vibra até o dono
   aceitar ou silenciar. Só alerta pedido PAGO (Pix/cartão aprovado) ou
   em dinheiro na entrega — aguardando pagamento alerta quando aprovar.
   O navegador só libera áudio depois de um toque: botão "Ativar alerta
   sonoro" destrava e testa; a escolha fica salva no aparelho. */
let lastOrders=[], alertOrder=null, alertTimer=null, audioCtx=null, pedidosData=new Date().toLocaleDateString('en-CA',{timeZone:'America/Maceio'});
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
    :alertOrder.payment==='dinheiro'
      ?`💵 <b>Dinheiro na entrega</b>${alertOrder.changeFor?' • troco pra '+brl(alertOrder.changeFor):''}`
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
function renderClaim(){
  $('claimbox').innerHTML=myStore.mustChangePassword
    ? '<div class="card alert-off"><h3>🔑 Primeiro acesso: troca sua senha</h3><p class="muted">Você entrou com a <b>senha temporária</b>. Troca ela aqui embaixo em <b>🔑 Trocar senha do painel</b> (senha atual = a temporária), completa <b>🏪 Dados da loja</b> com seu nome e WhatsApp, confere o cardápio e o horário, e conecta seu Mercado Pago. Só depois o dono do app aprova e os pedidos liberam.</p></div>'
    : '';
  $('p_owner').value=myStore.ownerName||'';
  $('p_whats').value=myStore.whatsapp||'';
  $('p_addr').value=myStore.address||'';
  $('p_desc').value=myStore.description||'';
}
async function saveProfile(){
  const b={ownerName:$('p_owner').value.trim(),whatsapp:$('p_whats').value,
    address:$('p_addr').value.trim(),description:$('p_desc').value.trim()};
  if(b.ownerName.length<2)return toast('Bota seu nome (dono da loja).');
  try{myStore=await api('/api/panel/store',{method:'PATCH',body:JSON.stringify(b)});
    localStorage.setItem('cf_store',JSON.stringify(myStore));renderClaim();
    toast('Dados salvos! ✅');}catch(e){toast(e.message);}}
async function changeStorePassword(){
  const current=$('pw_cur').value,next=$('pw_new').value;
  if(next.length<6)return toast('Nova senha com pelo menos 6 caracteres.');
  if(next!==$('pw_new2').value)return toast('A nova senha não confere — digita igual nas duas.');
  try{const d=await api('/api/panel/store/password',{method:'POST',
      body:JSON.stringify({current,next})});
    myStore=d.store;localStorage.setItem('cf_store',JSON.stringify(myStore));
    $('pw_cur').value=$('pw_new').value=$('pw_new2').value='';
    renderClaim();loadMp();toast('Senha trocada! ✅ Agora completa os dados e conecta o Mercado Pago.');
  }catch(e){toast(e.message);}}
/* Comissão acumulada do dinheiro: desconta sozinha no próximo
   Pix/cartão — o dono nunca paga depois na mão. */
function renderBalance(b){
  const box=$('balancebox');if(!box)return;
  if(!b||!(b.accumulated>0)){box.innerHTML='';return;}
  box.innerHTML=`<div class="card"><h3>💵 Comissão acumulada do dinheiro: ${brl(b.accumulated)}</h3>
    <p class="muted">Das vendas em dinheiro, a comissão do app ficou acumulada — ela <b>desconta sozinha na próxima venda Pix/cartão</b>, junto com a comissão daquela venda. Você não precisa pagar nada depois na mão.${b.reserved>0?`<br>⏳ ${brl(b.reserved)} já está reservado num Pix/cartão aguardando pagamento.` : ''}</p></div>`;
}
async function refreshBalance(){
  try{const s=await api('/api/panel/store');
    if(myStore)myStore.commissionBalance=s.commissionBalance;
    renderBalance(s.commissionBalance);}catch(e){/* mantém o que está na tela */}
}
/* Caixa do dia + relatórios salvos (fechar caixa fecha a loja). */
async function loadCash(){
  const cur=($('pedidos_date')||{}).value; if(cur)pedidosData=cur;
  try{const d=await api('/api/panel/cash');const t=d.today;const reg=d.register||{open:false};
  const line=(l,v)=>`<div class="line"><span>${l}</span><span>${v}</span></div>`;
  const cards=`<div style="display:flex;gap:10px;margin:10px 0">
      <div style="flex:1;background:#f3efe8;border-radius:16px;padding:14px"><div class="muted">Vendido hoje</div><b style="font-size:26px">${brl(t.total)}</b></div>
      <div style="flex:1;background:#f3efe8;border-radius:16px;padding:14px"><div class="muted">Pedidos hoje</div><b style="font-size:26px">${t.orders}</b></div></div>`;
  $('cashbox').innerHTML=cards+(reg.open
    ? `<p><b>Caixa aberto</b> desde ${new Date(reg.openedAt).toLocaleTimeString('pt-BR',{hour:'2-digit',minute:'2-digit'})} • troco inicial ${brl(reg.openingAmount||0)}. A loja recebe pedidos.</p>`
      +line('✅ Pix ('+t.pix.count+')',brl(t.pix.total))
      +line('💳 Cartão ('+t.card.count+')',brl(t.card.total))
      +line('💵 Dinheiro ('+t.cash.count+')',brl(t.cash.total))
      +line('🛵 Taxas de entrega',brl(t.deliveryFees))
      +(t.accumulatedCommission>0?line('Comissão acumulada do dinheiro',brl(t.accumulatedCommission)):'')
    : `<p><b>Caixa fechado.</b> Toca em Abrir Loja que o caixa abre junto, automático.</p>
      <label>Valor inicial em dinheiro (troco)</label>
      <input id="cash_opening" inputmode="decimal" placeholder="Ex.: 50,00">
      <button class="btn" style="background:#16a34a" onclick="openCash()">Abrir Loja</button>`)
    +`<h4>📅 Pedidos de um dia</h4>
      <div style="display:flex;gap:8px"><input type="date" id="pedidos_date" value="${pedidosData}" style="flex:1">
      <button class="btn small" onclick="filtrarPedidosData()">Ver data</button>
      <button class="btn small ghost" onclick="pedidosData=new Date().toLocaleDateString('en-CA',{timeZone:'America/Maceio'});loadCash();loadOrders()">Hoje</button></div>
      <div id="dayreportbox"></div>`
    +(d.reports.length?'<h4>Fechamentos anteriores</h4>'+d.reports.map(r=>
      line('📅 '+r.date.split('-').reverse().join('/')+' • '+r.orders+' pedidos',brl(r.total))).join(''):'');
  }catch(e){/* mantém o que está na tela */}
}
async function openCash(){
  try{const v=($('cash_opening')||{}).value||'0';
    const d=await api('/api/panel/cash/open',{method:'POST',body:JSON.stringify({openingAmount:v})});
    myStore=d.store;localStorage.setItem('cf_store',JSON.stringify(myStore));
    renderHours();loadCash();toast('🟢 Caixa aberto! Loja recebendo pedidos.');
  }catch(e){toast(e.message);}
}
async function closeCash(){
  if(!confirm('Fechar o caixa de hoje? Salva o relatório e fecha a loja no app.'))return;
  try{const d=await api('/api/panel/cash/close',{method:'POST',body:'{}'});
    myStore=d.store;localStorage.setItem('cf_store',JSON.stringify(myStore));
    renderHours();loadCash();
    toast('🧾 Caixa fechado! Hoje vendeu '+brl(d.report.total)+' em '+d.report.orders+' pedidos.');
  }catch(e){toast(e.message);}
}
async function show(){$('login').style.display='none';$('app').style.display='block';
  try{myStore=await api('/api/panel/store');
    localStorage.setItem('cf_store',JSON.stringify(myStore));}catch(e){
    try{const all=await (await fetch('/api/stores')).json();
      const mine=all.find(s=>s.id===myStore.id);
      if(mine){myStore=mine;localStorage.setItem('cf_store',JSON.stringify(myStore));}}catch(e2){}}
  $('storename').textContent=myStore.name;
  renderAlertBox();renderClaim();renderBalance(myStore.commissionBalance);
  // áudio só destrava com toque: primeiro toque na tela retoma o sino
  document.addEventListener('pointerdown',()=>{if(alertOn())ensureAudio();},{once:true});
  renderHours();
  $('pendingbox').innerHTML=myStore.pendingOwner
    ? '<div class="card"><h3>⏳ Aguardando aprovação</h3><p class="muted">Sua loja já aparece no app como <b>EM BREVE</b>, sem receber pedido ainda. Pra terminar o cadastro: <b>1)</b> troca a senha se entrou com a temporária; <b>2)</b> completa <b>🏪 Dados da loja</b> (seu nome e WhatsApp); <b>3)</b> confere cardápio e horário aqui embaixo; <b>4)</b> <b>conecta seu Mercado Pago</b> — é isso que libera os pedidos (Pix, cartão ou dinheiro — a comissão do dinheiro acumula e desconta no próximo Pix/cartão). Depois que o dono do app aprovar <b>e</b> o Mercado Pago estiver conectado, os pedidos liberam.</p></div>'
    : '';
  loadOrders();loadMp();loadItems();loadRatings();loadCash();loadSupport();
  setInterval(()=>{loadOrders();loadCash();},10000);
  const mpq=new URLSearchParams(location.search).get('mp');
  if(mpq==='ok')toast('Mercado Pago conectado! ✅');
  if(mpq==='erro')toast('Não conectou. Tenta de novo.');}
async function loadMp(){
  try{const s=await api('/api/panel/mp/status');
  $('mpbox').innerHTML=!s.configured
    ? '<p class="muted">⚠️ O dono do app ainda não configurou o Mercado Pago. <b>Sem isso sua loja não recebe pedidos</b> — nem em dinheiro, porque é o Mercado Pago que desconta a comissão acumulada.</p>'
    : s.connected
    ? `<p class="muted">✅ <b>Conectado.</b> O cliente paga o Pix${s.cardConfigured ? ', cartão de crédito (1x)' : ''} no app ou <b>dinheiro na entrega</b>. No Pix/cartão, a comissão de ${s.commissionPct}% do Coruripe Food já sai separada e o resto cai na sua conta Mercado Pago na hora. No dinheiro, a comissão fica <b>acumulada</b> e desconta sozinha na próxima venda Pix/cartão.</p>
       <button class="btn small ghost" onclick="disconnectMp()">Desconectar</button>`
    : `<p class="muted">⚠️ <b>Conectar o Mercado Pago é o que libera os pedidos da sua loja.</b> Sem conectar, sua loja aparece no app mas <b>não recebe pedido</b> — o cliente paga Pix, cartão ou dinheiro, com a comissão de ${s.commissionPct}% separada no Pix/cartão e acumulada no dinheiro pra descontar no próximo Pix/cartão. É rápido e só uma vez. Precisa ter chave Pix cadastrada na conta.</p>
       <button class="btn" onclick="connectMp()">Conectar Mercado Pago</button>`;
  renderBalance(s.commissionBalance);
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
async function setStatus(id,status){try{const o=await api('/api/panel/orders/'+id+'/status',{method:'PATCH',body:JSON.stringify({status})});
  if(o.delivery&&o.delivery.status==='ofertada')toast('🛵 Entregador acionado! Oferta enviada pros online.');
  loadOrders();}catch(e){toast(e.message);}}
async function loadOrders(){
  refreshBalance();
  try{let orders=await api('/api/panel/orders');
  lastOrders=orders;checkNewOrders(orders);
  if(pedidosData)orders=orders.filter(o=>new Date(o.createdAt).toLocaleDateString('en-CA',{timeZone:'America/Maceio'})===pedidosData);
  $('orders').innerHTML=orders.length?orders.map(o=>`<div class="card">
    <h3>Pedido #${o.number} <span class="status ${o.status}">${LABEL[o.status]}</span></h3>
    <p class="muted">${new Date(o.createdAt).toLocaleString('pt-BR')}</p>
    ${o.items.map(l=>`<div class="line"><span>${l.qty}× ${esc(l.name)}${l.note?`<br><span class="muted">Obs: ${esc(l.note)}</span>`:''}</span><span>${brl(l.price*l.qty)}</span></div>`).join('')}
    ${o.discount?`<div class="line"><span>🎟️ Cupom ${esc(o.couponCode)}</span><span>−${brl(o.discount)}</span></div>`:''}
    <div class="line"><span>Entrega (${esc(o.bairro)})</span><span>${brl(o.deliveryFee)}</span></div>
    <div class="line total"><span>Total</span><span>${brl(o.total)}</span></div>
    <p class="muted">👤 ${esc(o.customerName)} • ${esc(o.address)}, ${esc(o.bairro)}${o.reference?' • '+esc(o.reference):''}<br>
    ${o.payment==='dinheiro'?'💵 <b>Dinheiro na entrega</b>':'💳 '+({pix:'Pix',cartao:'Cartão na entrega',cartao_credito:'Cartão de crédito no app'}[o.payment]||o.payment)}${o.changeFor?' • troco pra '+brl(o.changeFor)+' (volta '+brl(o.changeFor-o.total)+')':o.payment==='dinheiro'?' • sem troco':''}
    ${o.paymentStatus==='pago'?(o.payment==='cartao_credito'?' • <b>💳 Cartão pago</b>':' • <b>✅ Pix pago no app</b>')
      :o.paymentStatus==='aguardando_cartao'?' • ⏳ aguardando cartão (só prepara quando aprovar)'
      :o.paymentStatus==='aguardando_pix'?' • ⏳ aguardando Pix':''
    }${o.paymentStatus==='pagamento_recusado'?(o.payment==='cartao_credito'?' • ❌ Cartão recusado':' • ❌ Pix recusado/expirado'):''}
    ${o.payment==='dinheiro'&&o.status!=='recusado'?`<br>💵 Comissão deste pedido (${brl((o.commissionAmount||0)+(o.deliveryCommissionAmount||0))}) ficou <b>acumulada</b> — desconta na próxima venda Pix/cartão.`:''}
    ${o.accumulatedCommission&&o.accumulatedCommission.status==='descontada'?`<br>✅ Neste pagamento também descontou <b>${brl(o.accumulatedCommission.amount)}</b> de comissão acumulada do dinheiro.`:''}
    ${o.accumulatedCommission&&o.accumulatedCommission.status==='reservada'?`<br>⏳ Se este pagamento aprovar, desconta também <b>${brl(o.accumulatedCommission.amount)}</b> de comissão acumulada do dinheiro.`:''}</p>
    ${deliveryHtml(o)}
    ${o.delivery&&o.delivery.status==='entregue'&&o.delivery.payoutStatus!=='pago'?courierPayHtml(o):''}
    <div class="row">${(o.paymentStatus==='pago'||o.payment==='dinheiro')&&['pronto','saiu'].includes(o.status)&&(!o.delivery||o.delivery.status==='cancelada')
      ?`<button class="btn small" onclick="callCourier('${o.id}')">🛵 Chamar entregador</button>`:''}
    ${(NEXT[o.status]||[]).map(([s,l])=>`<button class="btn small ${s==='recusado'?'red':''}" onclick="setStatus('${o.id}','${s}')">${l}</button>`).join('')}
    ${o.delivery&&o.delivery.status==='ofertada'
      ?`<button class="btn small ghost" onclick="cancelCourier('${o.id}')">Cancelar oferta</button>`:''}
    <button class="btn small ghost" onclick="printOrder('${o.id}')">🖨️ Imprimir comanda</button>
    ${o.whatsapp?`<a href="https://wa.me/55${o.whatsapp}" target="_blank"><button class="btn small ghost">WhatsApp do cliente</button></a>`:''}</div>
  </div>`).join(''):'<div class="empty">Nenhum pedido ainda.</div>';
  }catch(e){if(/login/.test(e.message)){localStorage.removeItem('cf_store_token');location.reload();}}
}

const DELIVERY_LABEL={ofertada:'⏳ Oferta enviada pros entregadores online — quem aceitar primeiro fica',
  aceita:'🛵 Entregador aceitou, vem retirar',coletada:'🛵 Saiu com o entregador',
  chegou:'📍 Entregador chegou no cliente',entregue:'✅ Entregue pelo entregador',cancelada:'Oferta cancelada'};
function deliveryHtml(o){
  if(!o.delivery||o.delivery.status==='cancelada')return '';
  const d=o.delivery;
  return `<p class="muted">${DELIVERY_LABEL[d.status]||d.status}`
    +(d.courierName?` • <b>${esc(d.courierName)}</b>`:'')
    +(d.courierWhatsapp?` • <a href="https://wa.me/${esc(d.courierWhatsapp)}" target="_blank">WhatsApp dele</a>`:'')
    +`<br>Entregador recebe ${brl(o.courierAmount)} no Pix dele (${o.payment==='dinheiro'?'a taxa veio no dinheiro do cliente; separa esse valor pra repassar':'taxa já paga no app; esse valor ficou na tua conta pra repassar'})`
    +(d.status==='entregue'?(d.payoutStatus==='pago'?' • ✅ repasse feito'+(d.payoutMethod==='dinheiro'?' em dinheiro':' no Pix'):' • ⏳ repasse pendente'):'')
    +'</p>';
}
async function callCourier(id){try{const d=await api('/api/panel/orders/'+id+'/call-courier',{method:'POST',body:'{}'});
  toast(d.couriersOnline?'🛵 Oferta enviada pra '+d.couriersOnline+' entregador(es) online!':'Oferta criada, mas nenhum entregador online agora.');
  loadOrders();}catch(e){toast(e.message);}}
async function cancelCourier(id){try{await api('/api/panel/orders/'+id+'/cancel-courier',{method:'POST',body:'{}'});loadOrders();}catch(e){toast(e.message);}}
/* Fim da corrida: pagar o entregador — QR Pix com valor, chave pra
   copiar, código Pix copia-e-cola, ou pago em dinheiro. */
function courierPayHtml(o){const d=o.delivery;return `<div class="card" style="margin:10px 0;text-align:center">
  <h3>💸 Pagar entregador — ${brl(o.courierAmount)}</h3>
  <p class="muted">${esc(d.courierName||'Entregador')} terminou a corrida. Paga no Pix dele ou em dinheiro:</p>
  ${d.courierPixQrSvg?`<div>${d.courierPixQrSvg}</div>`:''}
  ${d.courierPixKey?`<p>Chave Pix: <b>${esc(d.courierPixKey)}</b></p>
  <div class="row" style="justify-content:center">
    <button class="btn small ghost" onclick="copyCourierPix('${o.id}','key')">📋 Copiar chave Pix</button>
    ${d.courierPixPayload?`<button class="btn small ghost" onclick="copyCourierPix('${o.id}','payload')">📋 Copiar código Pix (${brl(o.courierAmount)})</button>`:''}
  </div>`:'<p class="muted">Entregador sem chave Pix cadastrada — paga em dinheiro.</p>'}
  <div class="row" style="justify-content:center;margin-top:8px">
    <button class="btn small" onclick="courierPayout('${o.id}','pix')">✅ Já fiz o Pix</button>
    <button class="btn small" onclick="courierPayout('${o.id}','dinheiro')">💵 Pago em dinheiro</button>
  </div></div>`;}
async function copyCourierPix(id,kind){
  const o=lastOrders.find(x=>x.id===id);if(!o||!o.delivery)return;
  const txt=kind==='payload'?o.delivery.courierPixPayload:o.delivery.courierPixKey;
  try{await navigator.clipboard.writeText(txt);toast('Copiado! Cola no teu banco.');}
  catch(e){const i=document.createElement('input');i.value=txt;document.body.appendChild(i);
    i.select();document.execCommand('copy');i.remove();toast('Copiado! Cola no teu banco.');}}
async function courierPayout(id,method){
  if(!confirm(method==='dinheiro'?'Confirma que pagou o entregador em dinheiro?':'Confirma que já fez o Pix do entregador?'))return;
  try{await api('/api/panel/orders/'+id+'/courier-payout',{method:'POST',body:JSON.stringify({method:method||'pix'})});
  toast('Entregador pago ('+(method==='dinheiro'?'dinheiro':'Pix')+').');loadOrders();}catch(e){toast(e.message);}}
async function loadRatings(){
  const box=$('ratingsbox');if(!box)return;
  try{const d=await api('/api/panel/ratings');
    box.innerHTML=(d.count>0
      ?`<p><b style="font-size:22px">★ ${String(d.avg).replace('.',',')}</b> <span class="muted">média de ${d.count} avaliações — é essa nota que o cliente vê no app.</span></p>`
      :'<p class="muted">Ainda sem avaliações: no app sua loja aparece como "Novo no app". Depois do pedido entregue, o cliente avalia de 1 a 5 estrelas.</p>')
      +d.ratings.slice(0,10).map(r=>`<div style="border-top:1px solid var(--line);padding:8px 0">
        <b>${'★'.repeat(r.stars)}${'☆'.repeat(5-r.stars)}</b> <span class="muted">${esc(r.customerName||'Cliente')} • pedido #${r.orderNumber} • ${new Date(r.createdAt).toLocaleDateString('pt-BR')}</span>
        ${r.comment?`<br>${esc(r.comment)}`:''}</div>`).join('');
  }catch(e){box.innerHTML='<p class="muted">Não consegui carregar as avaliações agora.</p>';}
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
function editPrice(id){$('item-'+id).innerHTML=`<button class="back" onclick="this.parentElement.innerHTML=''" aria-label="Voltar sem editar">← Voltar</button><label>Novo preço R$</label>
  <input id="p-${id}" inputmode="decimal"><button class="btn small" onclick="savePrice('${id}')">Salvar preço</button>`;}
async function savePrice(id){const price=parseFloat($('p-'+id).value.replace(',','.'));
  if(!(price>0))return toast('Preço inválido.');
  try{await api('/api/panel/items/'+id,{method:'PATCH',body:JSON.stringify({price})});loadItems();}catch(e){toast(e.message);}}
async function toggleItem(id,available){try{await api('/api/panel/items/'+id,{method:'PATCH',body:JSON.stringify({available})});loadItems();}catch(e){toast(e.message);}}
async function deleteItem(id){if(!confirm('Apagar este item?'))return;
  try{await api('/api/panel/items/'+id,{method:'DELETE'});loadItems();}catch(e){toast(e.message);}}
init();

/* Suporte no painel */
async function loadSupport(){
  try{const ms=await api('/api/panel/support');
    $('supportthread').innerHTML=ms.length?ms.map(m=>`<div style="margin:8px 0;padding:10px 12px;border-radius:14px;background:${m.from==='suporte'?'#123a22':'#221c15'}"><b>${m.from==='suporte'?'🆘 Suporte':'Você'}</b><br>${esc(m.text)}</div>`).join(''):'<p class="muted">Nenhuma mensagem ainda.</p>';
  }catch(e){}
}
async function sendSupport(){
  const text=$('support_text').value.trim(); if(text.length<2)return toast('Escreve sua mensagem.');
  try{await api('/api/panel/support',{method:'POST',body:JSON.stringify({text})});
    $('support_text').value='';toast('Mensagem enviada pro suporte! ✅');loadSupport();
  }catch(e){toast(e.message);}
}
setInterval(()=>{if(token&&myStore)loadSupport();},20000);

async function filtrarPedidosData(){
  pedidosData=$('pedidos_date').value; if(!pedidosData)return toast('Escolhe a data.');
  loadOrders();
  try{const d=await api('/api/panel/cash?date='+pedidosData);const t=d.day;
    $('dayreportbox').innerHTML=`<div class="line"><span>📅 ${pedidosData.split('-').reverse().join('/')} • ${t.orders} pedidos</span><span><b>${brl(t.total)}</b></span></div>`;
  }catch(e){}
}
