'use strict';
const $ = (id) => document.getElementById(id);
const brl = (n) => 'R$ ' + Number(n).toFixed(2).replace('.', ',');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
let token = localStorage.getItem('cf_admin_token') || '';
let stores = [], currentTab = 'lojas', adminOrders = [];
function printOrder(id){const o=adminOrders.find(x=>x.id===id);if(o)printComanda(o,o.storeName);}
const LABEL = { recebido:'Novo', aceito:'Aceito', preparando:'Preparando', saiu:'Saiu', entregue:'Entregue', recusado:'Recusado' };
function toast(m){const t=$('toast');t.textContent=m;t.style.display='block';setTimeout(()=>t.style.display='none',2800);}
function toastError(e){const m=String((e&&e.message)||'');
  const tecnica=/maximum call stack|failed to fetch|network|load failed|unexpected|syntaxerror|typeerror|rangeerror|referenceerror|json/i.test(m);
  toast(!m||tecnica?'Deu um erro aqui. Tenta de novo.':m);}
window.addEventListener('unhandledrejection',e=>toastError(e.reason));
async function api(p,opts={}){const r=await fetch(p,{...opts,headers:{'Content-Type':'application/json',Authorization:'Bearer '+token,...(opts.headers||{})}});
  const d=await r.json().catch(()=>({}));if(!r.ok)throw new Error(d.error||'Deu um erro aqui. Tenta de novo.');return d;}
async function login(){try{const d=await api('/api/admin/login',{method:'POST',body:JSON.stringify({password:$('pw').value})});
  token=d.token;localStorage.setItem('cf_admin_token',token);show();}catch(e){toastError(e);}}
async function show(){$('login').style.display='none';$('app').style.display='block';
  stores=await api('/api/admin/stores');tab(currentTab);}
function tab(t){currentTab=t;document.querySelectorAll('.chip').forEach(c=>c.classList.toggle('on',c.dataset.tab===t));
  ({lojas:viewLojas,pedidos:viewPedidos,comissao:viewComissao,config:viewConfig}[t])().catch(e=>toastError(e));}

let showCreate=false;
const adminEditable=s=>!!(s.adminEditable??(s.id==='senshi'||!!s.mustChangePassword));
async function viewLojas(){
  stores=await api('/api/admin/stores');
  const pending=stores.filter(s=>s.pendingOwner);
  const card=(s,sec='')=>`<div class="card">
      <h3>${esc(s.emoji||'🍽️')} ${esc(s.name)}${s.pendingOwner?'<span class="badge">AGUARDANDO APROVAÇÃO</span>':s.isExample?'<span class="badge">EXEMPLO</span>':''}${!(s.paymentEnabled??s.mpConnected)?'<span class="badge">⚠️ SEM MERCADO PAGO — NÃO RECEBE PEDIDO</span>':''}</h3>
      <p class="muted">${esc(s.category)} • comissão ${s.commissionPct}% • ${s.pendingOwner?'🟡 EM BREVE — falta você aprovar':s.open?'🟢 aberta':'🔴 fechada'+(s.opensAt&&s.manualOverride!==false&&s.scheduleOpen===false?' — abre às '+esc(s.opensAt):'')}<br>
      ${s.ownerName?'👤 Dono: '+esc(s.ownerName)+'<br>':''}
      ${s.claimPassword?'🔑 <b>Senha temporária pro dono: '+esc(s.claimPassword)+'</b> — manda pra ele entrar em /loja, escolher a loja e trocar a senha no primeiro acesso.<br>':s.mustChangePassword?'🔑 Dono ainda não trocou a senha temporária.<br>':''}
      ${s.address?esc(s.address)+'<br>':''}${s.instagram?esc(s.instagram)+' • ':''}${s.opensAt?'🕐 '+esc(s.opensAt)+'–'+esc(s.closesAt)+(s.manualOverride===true?' (aberta na mão)':s.manualOverride===false?' (fechada na mão)':' (automático)')+'<br>':s.hours?'🕐 '+esc(s.hours)+'<br>':''}
      WhatsApp: ${esc(s.whatsapp||'—')}<br>
      Mercado Pago: ${s.mpConnected?'✅ conectado (Pix/cartão no app, comissão separada)':'⚠️ não conectado — loja aparece, mas NÃO recebe pedido até conectar'}<br>
      ${s.id==='senshi'?'🏠 Sua loja: você edita tudo.':adminEditable(s)?'🛠️ Ainda não reivindicada: você monta o cardápio; quando o dono trocar a senha, só ele edita.':'🔒 Cardápio, dados, horário e senha só o dono edita, no painel dele.'}</p>
      ${s.id!=='senshi'?`<div class="row" style="align-items:center">
        <label style="margin:0">Comissão %</label>
        <input id="comm-${sec}${s.id}" inputmode="decimal" value="${s.commissionPct}" style="width:80px">
        <button class="btn small ghost" onclick="saveCommission('${s.id}','${sec}')">Salvar comissão</button>
      </div>`:''}
      <div class="row">
        ${s.pendingOwner?`<button class="btn small" onclick="activateStore('${s.id}')">✅ Aprovar e ativar</button>`:''}
        ${s.whatsapp?`<a href="https://wa.me/${esc(s.whatsapp)}" target="_blank" style="text-decoration:none"><button class="btn small ghost">WhatsApp do dono</button></a>`:''}
        ${adminEditable(s)?`<button class="btn small ghost" onclick="editStore('${s.id}')">Editar</button>`:''}
        <button class="btn small ghost" onclick="viewItems('${s.id}')">${adminEditable(s)?'Cardápio':'Ver cardápio'}</button>
        ${s.id==='senshi'&&!s.pendingOwner?`<button class="btn small ghost" onclick="toggleStore('${s.id}',${!s.open})">${s.open?'Fechar':'Abrir'}</button>`:''}
        ${s.id!=='senshi'?`<button class="btn small red" onclick="deleteStore('${s.id}','${esc(s.name)}')">Apagar</button>`:''}
      </div><div id="edit-${sec}${s.id}"></div></div>`;
  $('view').innerHTML=`
    <button class="btn" style="margin:4px 18px 12px;width:calc(100% - 36px);font-size:19px;padding:18px" onclick="showCreate=!showCreate;viewLojas()">➕ Cadastrar loja</button>
    ${showCreate?`<div class="card"><h3>Cadastrar loja nova</h3>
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
    <h2>Lojas (${stores.length})</h2>` + stores.map(card).join('');
}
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
  box.innerHTML=`<label>Nome</label><input id="e_name" value="${esc(s.name)}">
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
async function toggleStore(id,open){await api('/api/admin/stores/'+id,{method:'PATCH',body:JSON.stringify({open})});viewLojas();}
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
  if(!confirm('Aprovar essa loja? Confere o cardápio e a comissão de '+(s?s.commissionPct:10)+'%.'+(semMp?' ATENÇÃO: ela ainda NÃO conectou o Mercado Pago — aprovar não libera pedido até ela conectar no painel.':' Ativar libera os pedidos.')))return;
  try{await api('/api/admin/stores/'+id,{method:'PATCH',body:JSON.stringify({pendingOwner:false,open:true})});
    toast('Loja ativada!');viewLojas();}catch(e){toastError(e);}}
async function deleteStore(id,name){if(!confirm('Apagar a loja '+name+' e o cardápio dela?'))return;
  await api('/api/admin/stores/'+id,{method:'DELETE'});viewLojas();}
async function viewItems(storeId){
  const s=stores.find(x=>x.id===storeId);
  const items=await api('/api/admin/stores/'+storeId+'/items');
  const editable=adminEditable(s);
  $('view').innerHTML=`<button class="back" onclick="viewLojas()">← Lojas</button>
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
function editItem(storeId,id){$('item-'+id).innerHTML=`<label>Novo preço R$</label>
  <input id="p-${id}" inputmode="decimal"><button class="btn small" onclick="saveItem('${storeId}','${id}')">Salvar preço</button>`;}
async function saveItem(storeId,id){const price=parseFloat($('p-'+id).value.replace(',','.'));
  if(!(price>0))return toast('Preço inválido.');
  await api('/api/admin/items/'+id,{method:'PATCH',body:JSON.stringify({price})});viewItems(storeId);}
async function toggleItem(storeId,id,available){await api('/api/admin/items/'+id,{method:'PATCH',body:JSON.stringify({available})});viewItems(storeId);}
async function deleteItem(storeId,id){if(!confirm('Apagar este item?'))return;
  await api('/api/admin/items/'+id,{method:'DELETE'});viewItems(storeId);}

async function viewPedidos(){
  const orders=await api('/api/panel/orders');
  adminOrders=orders;
  $('view').innerHTML='<h2>Pedidos de todas as lojas</h2>'+(orders.length?orders.map(o=>`<div class="card">
    <h3>#${o.number} ${esc(o.storeName)} <span class="status ${o.status}">${LABEL[o.status]}</span>
    ${o.paymentStatus==='pago'?(o.payment==='cartao_credito'?'<span class="badge">💳 CARTÃO PAGO</span>':'<span class="badge">PIX PAGO</span>')
      :o.paymentStatus==='aguardando_cartao'?'<span class="badge">⏳ AGUARDANDO CARTÃO</span>'
      :o.paymentStatus==='aguardando_pix'?'<span class="badge">AGUARDANDO PIX</span>'
      :o.paymentStatus==='pagamento_recusado'?'<span class="badge">❌ PAGAMENTO RECUSADO</span>':''}</h3>
    <p class="muted">${new Date(o.createdAt).toLocaleString('pt-BR')} • ${esc(o.customerName)} • ${esc(o.bairro)}</p>
    ${o.items.map(l=>`<div class="line"><span>${l.qty}× ${esc(l.name)}</span><span>${brl(l.price*l.qty)}</span></div>`).join('')}
    <div class="line total"><span>Total ${brl(o.total)}</span><span class="muted">comissão ${brl(o.commissionAmount)}</span></div>
    <div class="row"><button class="btn small ghost" onclick="printOrder('${o.id}')">🖨️ Imprimir comanda</button></div>
  </div>`).join(''):'<div class="empty">Nenhum pedido ainda.</div>');
}
async function viewComissao(){
  const month=new Date().toISOString().slice(0,7);
  const d=await api('/api/admin/commission?month='+month);
  $('view').innerHTML=`<h2>Comissão de ${month}</h2>
    <table><tr><th>Loja</th><th>Pedidos</th><th>Vendeu</th><th>Já caiu</th><th>Te deve</th></tr>
    ${d.rows.map(r=>`<tr><td>${esc(r.storeName)}${r.pendingOwner?' (aguardando dono)':r.isExample?' (ex.)':''}<br><span class="muted">${r.commissionPct}%${r.mpConnected?' • MP ✅':''}</span></td>
      <td>${r.orders}</td><td>${brl(r.sales)}</td><td>${brl(r.commissionReceived||0)}</td><td><b>${brl(r.commissionDue)}</b></td></tr>`).join('')}
    <tr><td colspan="3"><b>Total</b></td><td><b>${brl(d.totalReceived||0)}</b></td><td><b>${brl(d.totalDue)}</b></td></tr></table>
    <p class="muted" style="margin:14px 18px">Comissão sobre o valor dos itens (sem a taxa de entrega), pedidos não recusados. Pagamento agora é só Pix/cartão no app: "Já caiu" = comissão separada pelo Mercado Pago na hora; "Te deve" só aparece em pedido antigo (dinheiro/cartão na entrega) ou ainda aguardando pagamento. O SENSHI paga 0%.</p>`;
}
function viewConfig(){
  $('view').innerHTML=`<div class="card"><h3>Trocar senha do ADM</h3>
    <label>Senha atual</label><input id="c_cur" type="password">
    <label>Nova senha</label><input id="c_new" type="password">
    <button class="btn" onclick="changePw()">Trocar</button></div>
    <div class="card"><h3>Links</h3><p class="muted">
    Cliente: <a href="/">/</a><br>Painel da loja: <a href="/loja">/loja</a><br>
    Taxas: Pindorama R$3 • Botafogo R$7 • Santa Terezinha R$8 • Bom Sucesso R$7</p></div>`;
}
async function changePw(){try{await api('/api/admin/password',{method:'POST',
  body:JSON.stringify({current:$('c_cur').value,next:$('c_new').value})});toast('Senha trocada!');}catch(e){toastError(e);}}
if(token)show().catch(()=>{localStorage.removeItem('cf_admin_token');});
