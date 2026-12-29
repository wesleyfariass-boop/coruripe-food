'use strict';
/* Entrega Coruripe Food (/entregador): exclusivo do entregador — cadastro, online,
   oferta de corrida com alerta sonoro, quem aceitar primeiro fica,
   etapas retirar → cheguei → finalizar e ganhos líquidos registrados. */
const $ = (id) => document.getElementById(id);
const brl = (n) => 'R$ ' + Number(n || 0).toFixed(2).replace('.', ',');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
let token = localStorage.getItem('cf_courier_token') || '';
let me = null, pollTimer = null, knownOffers = new Set(), firstPoll = true, currentRide = null;
function toast(m){const t=$('toast');t.textContent=m;t.style.display='block';setTimeout(()=>t.style.display='none',2800);}
async function api(p,opts={}){const r=await fetch(p,{cache:'no-store',...opts,headers:{'Content-Type':'application/json',Authorization:'Bearer '+token,...(opts.headers||{})}});
  const d=await r.json().catch(()=>({}));if(!r.ok)throw new Error(d.error||'Deu um erro aqui. Tenta de novo.');return d;}

/* Alerta sonoro de oferta nova (igual ao painel da loja): sino gerado no
   navegador + vibração; só libera depois de um toque (ativar uma vez). */
let audioCtx=null, alertTimer=null;
const alertOn=()=>localStorage.getItem('cf_courier_alert')==='1';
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
/* Sininho pequeno no topo: tocar abre menu com ativar/testar/desativar.
   Desligado = 🔕 com pontinho vermelho; ligado = 🔔 com borda verde. */
function renderAlertBell(){
  const on=alertOn(),btn=$('bellbtn');
  btn.textContent=on?'🔔':'🔕';
  btn.className='bellbtn '+(on?'on':'off');
  btn.setAttribute('aria-label',on?'Alerta sonoro ativado':'Alerta sonoro desligado — tocar pra ativar');
  btn.title=on?'Alerta sonoro ativado':'Alerta sonoro desligado';
  $('bellmenu').innerHTML=on
    ?`<p>🔔 Alerta ativado. Corrida nova toca até você aceitar — deixa a tela aberta e o volume ligado.</p>
      <button onclick="enableAlert()">🔔 Testar som</button>
      <button onclick="disableAlert()">🔕 Desativar</button>`
    :`<p>🔕 Alerta desligado: corrida nova <b>não toca</b> e outro entregador pega antes.</p>
      <button onclick="enableAlert()">🔔 Ativar alerta sonoro</button>`;
}
function toggleAlertMenu(ev){ev.stopPropagation();renderAlertBell();$('bellmenu').classList.toggle('open');}
function closeAlertMenu(){$('bellmenu').classList.remove('open');}
function enableAlert(){localStorage.setItem('cf_courier_alert','1');ensureAudio();bell();renderAlertBell();closeAlertMenu();toast('🔔 Alerta sonoro ativado!');}
function disableAlert(){localStorage.setItem('cf_courier_alert','0');stopAlert();renderAlertBell();closeAlertMenu();toast('🔕 Alerta sonoro desligado.');}
function startAlert(){if(!alertOn()||alertTimer)return;bell();alertTimer=setInterval(bell,2600);}
function stopAlert(){if(alertTimer){clearInterval(alertTimer);alertTimer=null;}}

function showSignup(){$('login').style.display='none';$('signup').style.display='block';}
function showLogin(){$('signup').style.display='none';$('login').style.display='block';}
function photoData(){
  const file=$('s_photo').files&&$('s_photo').files[0];
  if(!file)return Promise.resolve('');
  return new Promise((resolve)=>{
    const img=new Image();
    img.onload=()=>{const c=document.createElement('canvas');
      const scale=Math.min(1,256/Math.max(img.width,img.height));
      c.width=Math.round(img.width*scale);c.height=Math.round(img.height*scale);
      c.getContext('2d').drawImage(img,0,0,c.width,c.height);
      resolve(c.toDataURL('image/jpeg',.8));};
    img.onerror=()=>resolve('');
    img.src=URL.createObjectURL(file);
  });
}
async function signup(){
  try{const photo=await photoData();
    const d=await api('/api/courier/signup',{method:'POST',body:JSON.stringify({
      name:$('s_name').value.trim(),whatsapp:$('s_whats').value,pixKey:$('s_pix').value.trim(),
      password:$('s_pw').value,photo})});
    token=d.token;localStorage.setItem('cf_courier_token',token);show();
  }catch(e){toast(e.message);}
}
async function login(){
  try{const d=await api('/api/courier/login',{method:'POST',body:JSON.stringify({
      whatsapp:$('l_whats').value,password:$('l_pw').value})});
    token=d.token;localStorage.setItem('cf_courier_token',token);show();
  }catch(e){toast(e.message);}
}
function logout(){token='';localStorage.removeItem('cf_courier_token');location.reload();}
async function show(){
  $('login').style.display='none';$('signup').style.display='none';$('app').style.display='block';
  $('bellwrap').style.display='block';renderAlertBell();
  await refresh();
  if(pollTimer)clearInterval(pollTimer);
  pollTimer=setInterval(refresh,5000);
}
async function toggleOnline(){
  try{const d=await api('/api/courier/online',{method:'PATCH',
      body:JSON.stringify({online:$('online').checked})});
    me=d.courier;renderMe();refresh();
    toast(me.online?'🟢 Você está online!':'🔴 Você ficou offline.');
  }catch(e){toast(e.message);}
}
function renderMe(){
  if(!me)return;
  $('couriername').innerHTML=(me.photo?`<img src="${esc(me.photo)}" alt="" style="width:44px;height:44px;border-radius:50%;object-fit:cover;vertical-align:-14px"> `:'🛵 ')+esc(me.name);
  $('online').checked=!!me.online;
  $('onlinestatus').textContent=me.online?'🟢 Online — recebendo oferta de corrida.':'🔴 Offline — liga o botão pra receber corrida.';
  const e=me.earnings||{};
  $('todaygain').innerHTML=`<div class="muted">💰 Ganho de hoje (${e.todayDeliveries||0} corrida${(e.todayDeliveries||0)===1?'':'s'})</div>
    <div style="font-size:34px;font-weight:800">${brl(e.today)}</div>`;
  $('earnings').innerHTML=`<div class="line"><span>Hoje</span><span>${brl(e.today)}</span></div>
    <div class="line"><span>A receber (corridas antigas)</span><span><b>${brl(e.pending)}</b></span></div>
    <div class="line"><span>Já recebido</span><span>${brl(e.received)}</span></div>
    <div class="line total"><span>Total (${e.deliveries||0} corridas)</span><span>${brl(e.total)}</span></div>
    <p class="muted">Chave Pix cadastrada: ${esc(me.pixKey||'—')}</p>`;
}
const STEP_LABEL={aceita:'🛵 Retirar pedido na loja',coletada:'📍 Cheguei no cliente',chegou:'✅ Finalizar corrida'};
const NEXT_STEP={aceita:'coletada',coletada:'chegou',chegou:'entregue'};
let refreshing=false;
async function refresh(){
  if(refreshing)return; refreshing=true;
  try{
    /* Sequencial, nunca em paralelo: /me e /offers juntos disputavam o
       estado no servidor e um apagava o online/oferta do outro. */
    const mine=await api('/api/courier/me');
    const offers=await api('/api/courier/offers');
    me=mine.courier;renderMe();
    const cur=mine.current;currentRide=cur;
    $('current').innerHTML=cur?`<div class="card"><h3>Corrida atual — pedido #${cur.number}</h3>
      <p class="muted">🏪 ${esc(cur.storeName)}${cur.storeAddress?' • '+esc(cur.storeAddress):''}<br>
      👤 ${esc(cur.customerName)} • ${esc(cur.address)}, ${esc(cur.bairro)}${cur.reference?' • '+esc(cur.reference):''}<br>
      Você recebe: <b>${brl(cur.courierAmount)}</b> — quem te paga é o cliente, no fim da corrida (Pix ou dinheiro)${cur.payment==='dinheiro'
        ?`<br>💵 <b>Pedido em dinheiro: receber ${brl(cur.total)} do cliente</b>${cur.changeFor?' • troco pra '+brl(cur.changeFor)+' (volta '+brl(cur.changeFor-cur.total)+')':' • sem troco'}`
        :''}</p>
      ${cur.status==='chegou'?`<div style="text-align:center;border-top:1px solid var(--line);padding-top:12px">
        <h3>💸 Cliente te paga ${brl(cur.courierAmount)}</h3>
        ${cur.courierPixQrSvg?`<p class="muted">Mostra o QR pro cliente escanear e fazer o Pix pra você:</p>
        <div>${cur.courierPixQrSvg}</div>
        <p>Chave Pix: <b>${esc(cur.courierPixKey)}</b></p>
        <div class="row" style="justify-content:center">
          <button class="btn small ghost" onclick="copyPix('${cur.orderId}','key')">📋 Copiar chave Pix</button>
          <button class="btn small ghost" onclick="copyPix('${cur.orderId}','payload')">📋 Copiar código Pix</button>
        </div>`:'<p class="muted">Sem chave Pix cadastrada — recebe em dinheiro.</p>'}
        <p class="muted">Caiu o Pix ou pegou o dinheiro? Aperta pra finalizar:</p>
        <div class="row" style="justify-content:center">
          <button class="btn small" onclick="step('${cur.orderId}','entregue','pix')">✅ Pago no Pix — finalizar</button>
          <button class="btn small" onclick="step('${cur.orderId}','entregue','dinheiro')">💵 Pago em dinheiro — finalizar</button>
        </div></div>`:''}
      <div class="row">
        <a href="https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(cur.address+', '+cur.bairro+', Coruripe - AL')}" target="_blank" style="text-decoration:none"><button class="btn small ghost">🧭 Rota</button></a>
        ${cur.customerWhatsapp?`<a href="https://wa.me/${esc(cur.customerWhatsapp)}" target="_blank" style="text-decoration:none"><button class="btn small ghost">WhatsApp do cliente</button></a>`:''}
        ${cur.status!=='chegou'?`<button class="btn small" onclick="step('${cur.orderId}','${NEXT_STEP[cur.status]}')">${STEP_LABEL[cur.status]}</button>`:''}
      </div></div>`:'';
    const list=offers.offers||[];
    $('offers').innerHTML=!me.online
      ?'<div class="empty">Você está offline. Liga o botão aí em cima pra receber corrida.</div>'
      :offers.busy?'<div class="empty">Termina a corrida atual pra receber outra.</div>'
      :list.length?list.map(o=>`<div class="card">
        <h3>🛵 Corrida — ${esc(o.storeName)}</h3>
        <p class="muted">Retirar na loja${o.storeAddress?' ('+esc(o.storeAddress)+')':''}<br>
        Entregar: ${esc(o.addressResumo)}, ${esc(o.bairro)}<br>
        Você recebe: <b style="font-size:19px">${brl(o.courierAmount)}</b></p>
        <button class="btn" onclick="accept('${o.orderId}')">Aceitar corrida</button></div>`).join('')
      :'<div class="empty">Nenhuma corrida agora. Fica online que a oferta toca aqui. 🔔</div>';
    const ids=new Set(list.map(o=>o.orderId));
    const hasNew=[...ids].some(id=>!knownOffers.has(id));
    knownOffers=ids;
    if(list.length&&hasNew&&!firstPoll)startAlert();
    if(!list.length)stopAlert();
    firstPoll=false;
    $('history').innerHTML=mine.history.length?mine.history.map(h=>`<div class="card">
      <p class="muted" style="margin:0">Pedido #${h.number} • ${esc(h.storeName)} • ${esc(h.bairro)}<br>
      <b>${brl(h.courierAmount)}</b> • ${h.payoutStatus==='pago'?'✅ cliente pagou '+(h.payoutMethod==='dinheiro'?'em dinheiro':'no Pix'):'⏳ a receber'}</p></div>`).join('')
      :'<div class="empty">Nenhuma corrida entregue ainda.</div>';
  }catch(e){
    if(/login|desativado/.test(e.message)){localStorage.removeItem('cf_courier_token');location.reload();}
  }finally{refreshing=false;}
}
async function accept(orderId){
  try{await api('/api/courier/offers/'+orderId+'/accept',{method:'POST',body:'{}'});
    stopAlert();toast('Corrida sua! 🛵 Retira na loja.');refresh();
  }catch(e){toast(e.message);refresh();}
}
async function copyPix(orderId,kind){
  if(!currentRide||currentRide.orderId!==orderId)return;
  const txt=kind==='payload'?currentRide.courierPixPayload:currentRide.courierPixKey;
  try{await navigator.clipboard.writeText(txt);toast('Copiado! Cola no banco do cliente.');}
  catch(e){const i=document.createElement('input');i.value=txt;document.body.appendChild(i);
    i.select();document.execCommand('copy');i.remove();toast('Copiado! Cola no banco do cliente.');}}
async function step(orderId,next,paidMethod){
  try{const d=await api('/api/courier/delivery/'+orderId+'/step',{method:'POST',
      body:JSON.stringify({step:next,paidMethod:paidMethod||null})});
    toast(next==='entregue'?((paidMethod==='dinheiro'?'💵 Pago em dinheiro! ':'✅ Pago no Pix! ')
      +brl(d.delivery.courierAmount)+' somou no teu ganho de hoje.'):'Beleza!');
    refresh();
  }catch(e){toast(e.message);}
}
document.addEventListener('click',()=>{if(alertOn())ensureAudio();},{once:true});
document.addEventListener('click',(ev)=>{if(!$('bellwrap').contains(ev.target))closeAlertMenu();});
document.addEventListener('visibilitychange',()=>{if(!document.hidden&&token)refresh();});
window.addEventListener('focus',()=>{if(token)refresh();});
if(token)show().catch(()=>{localStorage.removeItem('cf_courier_token');});
