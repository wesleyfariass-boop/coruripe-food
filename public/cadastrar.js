'use strict';
const $ = (id) => document.getElementById(id);
function toast(m){const t=$('toast');t.textContent=m;t.style.display='block';setTimeout(()=>t.style.display='none',3200);}
async function signup(){
  const b={name:$('s_name').value.trim(),category:$('s_cat').value.trim()||'Comida',
    ownerName:$('s_owner').value.trim(),whatsapp:$('s_whats').value,
    pixKey:$('s_pix').value.trim(),password:$('s_pw').value,
    opensAt:$('s_open').value||null,closesAt:$('s_close').value||null};
  if(!b.name)return toast('Bota o nome da loja.');
  if(!b.ownerName)return toast('Bota seu nome.');
  if(!!b.opensAt!==!!b.closesAt)return toast('Coloca os dois horários (abre e fecha) ou deixa os dois vazios.');
  if(b.opensAt&&b.opensAt===b.closesAt)return toast('O horário de abrir e de fechar não pode ser igual.');
  if(b.whatsapp.replace(/\D/g,'').length<10)return toast('WhatsApp com DDD, por favor.');
  if(b.password.length<6)return toast('Senha precisa de pelo menos 6 caracteres.');
  if(b.password!==$('s_pw2').value)return toast('As senhas não batem.');
  try{
    const r=await fetch('/api/stores/signup',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(b)});
    const d=await r.json().catch(()=>({}));
    if(!r.ok)throw new Error(d.error||'não consegui cadastrar agora');
    // já entra logado no painel da loja
    localStorage.setItem('cf_store_token',d.token);
    localStorage.setItem('cf_store',JSON.stringify(d.store));
    $('form').style.display='none';$('done').style.display='block';window.scrollTo(0,0);
  }catch(e){toast(e.message);}
}
