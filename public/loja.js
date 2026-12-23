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
function show(){$('login').style.display='none';$('app').style.display='block';
  $('storename').textContent=myStore.name;$('open').checked=myStore.open;
  $('open').disabled=!!myStore.pendingOwner;
  if(myStore.pendingOwner)toast('Loja em implantação: pedidos liberam quando o dono do app ativar.');
  loadOrders();loadMp();
  setInterval(loadOrders,15000);
  const mpq=new URLSearchParams(location.search).get('mp');
  if(mpq==='ok')toast('Mercado Pago conectado! ✅');
  if(mpq==='erro')toast('Não conectou. Tenta de novo.');}
async function loadMp(){
  try{const s=await api('/api/panel/mp/status');
  $('mpbox').innerHTML=!s.configured
    ? '<p class="muted">O dono do app ainda não configurou o Mercado Pago. Por enquanto o Pix cai direto na sua chave.</p>'
    : s.connected
    ? `<p class="muted">✅ <b>Conectado.</b> O cliente paga o Pix no app, a comissão de ${s.commissionPct}% do Coruripe Food já sai separada e o resto cai na sua conta Mercado Pago na hora.</p>
       <button class="btn small ghost" onclick="disconnectMp()">Desconectar</button>`
    : `<p class="muted">Conecte sua conta Mercado Pago pra receber o Pix dentro do app, já com a comissão de ${s.commissionPct}% separada. Precisa ter chave Pix cadastrada na conta.</p>
       <button class="btn" onclick="connectMp()">Conectar Mercado Pago</button>`;
  }catch(e){$('mpbox').innerHTML='<p class="muted">Não consegui conferir agora.</p>';}
}
async function connectMp(){try{const d=await api('/api/panel/mp/connect');location.href=d.url;}catch(e){toast(e.message);}}
async function disconnectMp(){if(!confirm('Desconectar o Mercado Pago? O Pix volta pra sua chave manual.'))return;
  try{await api('/api/panel/mp/disconnect',{method:'POST',body:'{}'});loadMp();}catch(e){toast(e.message);}}
async function toggleOpen(){try{myStore=await api('/api/panel/store/open',{method:'POST',body:JSON.stringify({open:$('open').checked})});
  localStorage.setItem('cf_store',JSON.stringify(myStore));toast(myStore.open?'Loja aberta':'Loja fechada');}
  catch(e){$('open').checked=myStore.open;toast(e.message);}}
async function setStatus(id,status){try{await api('/api/panel/orders/'+id+'/status',{method:'PATCH',body:JSON.stringify({status})});loadOrders();}catch(e){toast(e.message);}}
async function loadOrders(){
  try{const orders=await api('/api/panel/orders');
  $('orders').innerHTML=orders.length?orders.map(o=>`<div class="card">
    <h3>Pedido #${o.number} <span class="status ${o.status}">${LABEL[o.status]}</span></h3>
    <p class="muted">${new Date(o.createdAt).toLocaleString('pt-BR')}</p>
    ${o.items.map(l=>`<div class="line"><span>${l.qty}× ${esc(l.name)}</span><span>${brl(l.price*l.qty)}</span></div>`).join('')}
    <div class="line"><span>Entrega (${esc(o.bairro)})</span><span>${brl(o.deliveryFee)}</span></div>
    <div class="line total"><span>Total</span><span>${brl(o.total)}</span></div>
    <p class="muted">👤 ${esc(o.customerName)} • ${esc(o.address)}, ${esc(o.bairro)}${o.reference?' • '+esc(o.reference):''}<br>
    💳 ${o.payment}${o.changeFor?' • troco pra '+brl(o.changeFor):''}
    ${o.paymentStatus==='pago'?' • <b>✅ Pix pago no app</b>':o.paymentStatus==='aguardando_pix'?' • ⏳ aguardando Pix':''
    }${o.paymentStatus==='pagamento_recusado'?' • ❌ Pix recusado/expirado':''}</p>
    <div class="row">${(NEXT[o.status]||[]).map(([s,l])=>`<button class="btn small ${s==='recusado'?'red':''}" onclick="setStatus('${o.id}','${s}')">${l}</button>`).join('')}
    ${o.whatsapp?`<a href="https://wa.me/55${o.whatsapp}" target="_blank"><button class="btn small ghost">WhatsApp do cliente</button></a>`:''}</div>
  </div>`).join(''):'<div class="empty">Nenhum pedido ainda.</div>';
  }catch(e){if(/login/.test(e.message)){localStorage.removeItem('cf_store_token');location.reload();}}
}
init();
