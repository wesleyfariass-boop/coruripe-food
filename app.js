'use strict';
/**
 * Coruripe Food — app de delivery das lojas de Coruripe/Pindorama (AL).
 * Projeto SEPARADO do sistema do SENSHI e do app de corridas.
 * Dono: Wesley (Cumpadi). Ele cobra comissão % das lojas; o SENSHI fica
 * no topo e paga 0%.
 *
 * Hospedagem grátis pensada: Vercel Hobby (api/index.js) + Supabase
 * Postgres grátis via DATABASE_URL. Também roda local/Railway: `node app.js`.
 * Sem DATABASE_URL usa memória (teste/demonstração; dados não persistem).
 *
 * Variáveis de ambiente:
 *   DATABASE_URL    Postgres (Supabase). Sem ela = memória.
 *   ADMIN_PASSWORD  Senha inicial do ADM do dono (trocar depois no ADM).
 *   TOKEN_SECRET    Segredo dos tokens de login.
 *   MP_CLIENT_ID / MP_CLIENT_SECRET / MP_WEBHOOK_SECRET
 *                   App marketplace no Mercado Pago Developers (split 1:1).
 *                   Pagamento é SÓ Pix/cartão no app: sem Mercado Pago
 *                   configurado/conectado, a loja não recebe pedido.
 *   MP_PUBLIC_KEY   Public Key de produção da aplicação: o Brick tokeniza
 *                   o cartão no navegador do cliente. Sem ela, cartão de
 *                   crédito no app fica desativado (Pix não muda).
 *   PORT            Porta local (padrão 3000).
 *
 * Estado inteiro num documento JSON (tabela cf_state, 1 linha): lojas,
 * cardápios e pedidos de uma cidade pequena cabem folgados e o código
 * fica simples de manter. Se crescer muito, migrar pra tabelas separadas.
 */
const express = require('express');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const mp = require('./mp');

const app = express();
app.use(express.json({ limit: '1mb' }));
app.get('/cadastrar', (req, res) => res.sendFile(path.join(__dirname, 'public', 'cadastrar.html')));
app.use(express.static(path.join(__dirname, 'public')));

const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'coruripe123';
const TOKEN_SECRET = process.env.TOKEN_SECRET || 'coruripe-food-troque-este-segredo';
const BAIRROS = { 'Pindorama': 3, 'Botafogo': 7, 'Santa Terezinha': 8, 'Bom Sucesso': 7 };
const STATUS = ['recebido', 'aceito', 'preparando', 'saiu', 'entregue', 'recusado'];

const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const uid = (p) => p + '_' + crypto.randomBytes(6).toString('hex');
const slugify = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  .replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || uid('loja');
const money = (n) => Math.round(Number(n || 0) * 100) / 100;

// ---------- horário de funcionamento ----------
/* Cada loja pode ter opensAt/closesAt ("HH:MM", todo dia, fuso
   America/Maceio; fecha pode virar a madrugada, ex.: 18:00–02:00).
   Sem horário, vale só o botão manual (campo open), como sempre foi.
   Com horário, a loja abre/fecha sozinha — MAS o botão manual manda
   mais: manualOverride true/false (dono abriu/fechou na mão) fica
   valendo até ele mudar no botão ou voltar ao automático
   (manualOverride null). Salvar um horário novo volta ao automático. */
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
function parseHours(b) {
  const opensAt = String((b || {}).opensAt || '').trim();
  const closesAt = String((b || {}).closesAt || '').trim();
  if (!opensAt && !closesAt) return { opensAt: null, closesAt: null };
  if (!opensAt || !closesAt)
    return { error: 'coloca os dois horários (abre e fecha) ou deixa os dois vazios' };
  if (!TIME_RE.test(opensAt) || !TIME_RE.test(closesAt))
    return { error: 'horário inválido — usa o formato HH:MM' };
  if (opensAt === closesAt)
    return { error: 'o horário de abrir e de fechar não pode ser igual' };
  return { opensAt, closesAt };
}
const toMinutes = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
function nowMinutesMaceio(date) {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: 'America/Maceio',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(date || new Date());
  const get = (type) => Number(parts.find((p) => p.type === type).value);
  return (get('hour') % 24) * 60 + get('minute');
}
/* true/false se a loja tem horário; null se não tem. */
function inOpeningHours(store, date) {
  if (!store.opensAt || !store.closesAt) return null;
  const now = nowMinutesMaceio(date);
  const opens = toMinutes(store.opensAt), closes = toMinutes(store.closesAt);
  return opens < closes ? (now >= opens && now < closes)
    : (now >= opens || now < closes); // vira a madrugada
}
/* A loja está recebendo pedido agora? Pendente nunca; manual manda;
   depois o horário; sem horário, o botão manual antigo (open). */
function storeOpenNow(store, date) {
  if (store.pendingOwner) return false;
  if (typeof store.manualOverride === 'boolean') return store.manualOverride;
  const scheduled = inOpeningHours(store, date);
  return scheduled === null ? !!store.open : scheduled;
}
/* Aplica horário novo; se mudou, volta ao automático (limpa o manual). */
function applyHours(store, parsed) {
  const changed = (store.opensAt || null) !== parsed.opensAt
    || (store.closesAt || null) !== parsed.closesAt;
  store.opensAt = parsed.opensAt;
  store.closesAt = parsed.closesAt;
  if (changed) { store.manualOverride = null; store.hours = ''; }
  return changed;
}

/* Loja montada pelo Wesley a partir do cardápio público, aguardando o
   dono terminar o cadastro (reivindicar): nasce pendingOwner/EM BREVE,
   sem WhatsApp/Pix inventados e sem Mercado Pago — não recebe pedido.
   O dono entra em /loja com a senha temporária (claimPassword, visível
   SÓ no ADM pro Wesley repassar), troca a senha, completa os dados,
   conecta o Mercado Pago dele e só então o Wesley aprova no ADM. */
const makeClaimPassword = () => {
  const alphabet = 'abcdefghjkmnpqrstuvwxyz23456789'; // sem letras/números confusos
  return 'loja-' + Array.from(crypto.randomBytes(8), (b) => alphabet[b % alphabet.length]).join('');
};
const ITALIANBOX_ITEMS = [
  { name: 'Monte seu Macarrão Box 500ml', price: 34.90, category: 'Massas',
    description: 'Espaguete ou penne, molho e recheios à escolha • Box 500ml • 4 queijos +R$ 15,00' },
  { name: 'Penne Segredo da Nonna com Almôndegas Box 500ml', price: 39.90, category: 'Massas', description: 'Box 500ml' },
  { name: 'Espaguete à Bolonhesa Box 500ml', price: 29.90, category: 'Massas', description: 'Box 500ml' },
  { name: 'Penne 4 Queijos com Filé-Mignon Box 500ml', price: 57.00, category: 'Massas', description: 'Box 500ml' },
  { name: 'Penne à Parisiense Box 500ml', price: 29.90, category: 'Massas', description: 'Box 500ml' },
  { name: 'Coca-Cola 1L', price: 12.99, category: 'Bebidas', description: '' },
  { name: 'Pepsi 1L', price: 11.99, category: 'Bebidas', description: '' },
  { name: 'Guaraná Antarctica 1L', price: 11.99, category: 'Bebidas', description: '' },
  { name: 'Coca-Cola Lata 350ml', price: 7.00, category: 'Bebidas', description: '' },
];
function italianBoxStoreAndItems() {
  const claimPassword = makeClaimPassword();
  /* Cardápio público (2026-12-23): dom e ter a sáb 11:00–14:30 e
     18:00–22:00, segunda fechado. O sistema só tem um abre/fecha por
     dia: entra 11:00–22:00 como base e o dono ajusta no painel. */
  const store = { id: 'italianbox', name: 'ITALIANBOX', category: 'Massas', emoji: '🍝',
    description: 'Massas italianas — Lagoa do Pau', ownerName: '', whatsapp: '', pixKey: '',
    commissionPct: 10, deliveryTime: '', rating: null, image: '',
    address: 'Lagoa do Pau, Coruripe - AL', instagram: '',
    hours: 'dom e ter a sáb 11:00–14:30 e 18:00–22:00 (segunda fechado)',
    opensAt: '11:00', closesAt: '22:00', manualOverride: null,
    isExample: false, pendingOwner: true, open: false, sort: 2,
    claimPassword, mustChangePassword: true, signupAt: new Date().toISOString(),
    passwordHash: sha(claimPassword) };
  const items = ITALIANBOX_ITEMS.map((m, i) => ({
    id: 'italianbox_' + (i + 1), storeId: 'italianbox', name: m.name,
    description: m.description, price: money(m.price), category: m.category,
    image: '', available: true, sort: i + 1 }));
  return { store, items };
}
/* Migração única: coloca a ITALIANBOX aguardando dono no banco já no ar,
   sem duplicar se ela já existir e sem ressuscitar se for apagada depois
   (a flag italianBoxVersion fica). Não mexe em SENSHI, pedidos nem lojas. */
function migrateItalianBox(s) {
  s.settings = s.settings || {};
  if ((s.settings.italianBoxVersion || 0) >= 1) return false;
  s.settings.italianBoxVersion = 1;
  const exists = (s.stores || []).some((x) => x.id === 'italianbox' || slugify(x.name) === 'italianbox');
  if (!exists) {
    const { store, items } = italianBoxStoreAndItems();
    s.stores = [...(s.stores || []), store];
    s.items = [...(s.items || []), ...items];
  }
  return true;
}

// ---------- seed ----------
function seedState() {
  let senshiMenu = [];
  try { senshiMenu = JSON.parse(fs.readFileSync(path.join(__dirname, 'seed-senshi.json'), 'utf8')); } catch (e) { /* sem seed */ }
  const items = senshiMenu.map((m) => ({
    id: 'senshi_' + m.id, storeId: 'senshi', name: m.name,
    description: [m.description, m.units].filter(Boolean).join(' • '),
    price: money(m.price), category: m.category || 'Cardápio',
    image: m.image ? '/images/senshi/' + path.basename(m.image) : '',
    available: m.available !== false, sort: m.sort_order || 99,
  }));
  /* SENSHI real no topo + ITALIANBOX aguardando o dono reivindicar
     (cardápio público que o Wesley mandou em 2026-12-23). As 4 lojas
     vitrine antigas continuam fora. */
  const italian = italianBoxStoreAndItems();
  return {
    settings: { adminPasswordHash: sha(ADMIN_PASSWORD), showcaseStoresVersion: 2, italianBoxVersion: 1 },
    stores: [
      { id: 'senshi', name: 'SENSHI', category: 'Japonesa', emoji: '🍣',
        description: 'Sushi • Combos • Temakis — Pindorama', whatsapp: '5582991116249',
        pixKey: '82 99111-6249', commissionPct: 0, deliveryTime: '40-60 min', rating: 4.9,
        image: '/images/senshi/logo-senshi.jpg', isExample: false, open: true, sort: 1,
        opensAt: null, closesAt: null, manualOverride: null,
        passwordHash: sha('senshi123') },
      italian.store,
    ],
    items: [...items, ...italian.items],
    orders: [],
    orderSeq: 0,
  };
}

/* Migração do banco já no ar.
   v1 (2026-12-23, madrugada): tirou as 3 lojas de exemplo e entrou com
   4 lojas reais em vitrine. v2 (mesma madrugada, ordem do Wesley): tira
   as 4 vitrines e seus itens, sem voltar com os exemplos — fica só o
   SENSHI. Preserva SENSHI (inclusive Mercado Pago conectado), pedidos e
   qualquer vitrine que já tenha sido ativada/conectada ou ganhado Pix/
   pedido: essa virou loja real e NÃO é apagada. */
function migrateShowcaseStores(s) {
  s.settings = s.settings || {};
  if ((s.settings.showcaseStoresVersion || 0) >= 2) return false;
  const exampleIds = ['pizzaria-da-praca', 'lanche-do-ze', 'acai-pontal'];
  const showcaseIds = ['garota-do-atlantico', 'daruma', 'panificacao-doce-mel', 'jo-burgerr'];
  const orderStoreIds = new Set((s.orders || []).map((o) => o.storeId));
  const removeIds = new Set(exampleIds);
  for (const store of s.stores || []) {
    if (!showcaseIds.includes(store.id)) continue;
    const untouchedShowcase = store.pendingOwner === true
      && !(store.mp && store.mp.accessToken) && !store.pixKey
      && !orderStoreIds.has(store.id);
    if (untouchedShowcase) removeIds.add(store.id);
  }
  s.stores = (s.stores || []).filter((x) => !removeIds.has(x.id));
  s.items = (s.items || []).filter((x) => !removeIds.has(x.storeId));
  s.settings.showcaseStoresVersion = 2;
  return true;
}

// ---------- persistência ----------
let pool = null;
if (process.env.DATABASE_URL) {
  const { Pool } = require('pg');
  pool = new Pool({ connectionString: process.env.DATABASE_URL,
    ssl: /supabase|neon|railway|render/i.test(process.env.DATABASE_URL) ? { rejectUnauthorized: false } : undefined });
}
let state = null;
async function initDb() {
  if (state) return state;
  if (pool) {
    await pool.query('CREATE TABLE IF NOT EXISTS cf_state (id INT PRIMARY KEY, data JSONB NOT NULL)');
    const { rows } = await pool.query('SELECT data FROM cf_state WHERE id = 1');
    if (rows.length) { state = rows[0].data;
      let dirty = migrateShowcaseStores(state);
      dirty = migrateItalianBox(state) || dirty;
      // ADMIN_PASSWORD da Vercel manda: se mudou, atualiza a senha do ADM
      if (process.env.ADMIN_PASSWORD && state.settings.adminPasswordHash !== sha(process.env.ADMIN_PASSWORD)) {
        state.settings.adminPasswordHash = sha(process.env.ADMIN_PASSWORD); dirty = true;
      }
      if (dirty) await save(); }
    else { state = seedState(); await save(); }
  } else state = seedState();
  return state;
}
async function save() {
  if (!pool) return;
  await pool.query('INSERT INTO cf_state (id, data) VALUES (1, $1) ON CONFLICT (id) DO UPDATE SET data = $1',
    [JSON.stringify(state)]);
}
const ready = async (req, res, next) => { try { await initDb(); next(); } catch (e) { res.status(500).json({ error: 'banco indisponível' }); } };
app.use('/api', ready);

// ---------- auth ----------
function makeToken(role, storeId) {
  const body = Buffer.from(JSON.stringify({ role, storeId: storeId || null, exp: Date.now() + 30 * 864e5 })).toString('base64url');
  return body + '.' + crypto.createHmac('sha256', TOKEN_SECRET).update(body).digest('base64url');
}
function auth(req, roles) {
  const t = (req.headers.authorization || '').replace(/^Bearer /, '');
  const [body, sig] = t.split('.');
  if (!body || sig !== crypto.createHmac('sha256', TOKEN_SECRET).update(body).digest('base64url')) return null;
  try {
    const p = JSON.parse(Buffer.from(body, 'base64url').toString());
    if (p.exp < Date.now() || (roles && !roles.includes(p.role))) return null;
    return p;
  } catch (e) { return null; }
}
const needAdmin = (req, res, next) => auth(req, ['admin']) ? next() : res.status(401).json({ error: 'login do ADM necessário' });
const needStoreOrAdmin = (req, res, next) => {
  const p = auth(req, ['admin', 'store']);
  if (!p) return res.status(401).json({ error: 'login necessário' });
  req.auth = p; next();
};
/* ownerName (nome do dono, do cadastro público) só aparece pro ADM.
   open sai CALCULADO (horário + botão manual); scheduleOpen diz se o
   horário sozinho estaria aberto (null = sem horário definido). */
/* Pagamento só no app (Pix/cartão com split): loja sem Mercado Pago
   conectado NÃO recebe pedido — comissão nunca depende de cobrar depois.
   Pedidos antigos em dinheiro/cartão na entrega continuam no histórico. */
const storePaymentEnabled = (s) => !!(s && s.mp && s.mp.accessToken && mp.configured());
/* Quem edita o conteúdo de uma loja: SÓ o dono dela, no painel /loja.
   O ADM do Wesley é o geral do app (aprovar loja, comissão %, pedidos em
   leitura, senha temporária pra repassar) — não edita cardápio, dados,
   horário nem senha das lojas dos outros. Exceções: o SENSHI (loja dele)
   e a loja ainda NÃO reivindicada (mustChangePassword: montada por ele
   com senha temporária, dono ainda não entrou e trocou a senha) — essa
   ele pode montar/corrigir; depois da troca, trava. */
const OWNER_STORE_ID = 'senshi';
const adminCanEditStore = (s) => !!s && (s.id === OWNER_STORE_ID || !!s.mustChangePassword);
const ADMIN_EDIT_BLOCKED = 'loja de outro dono: cardápio, dados, horário e senha só ele edita no painel da loja';
const publicStore = (s, admin) => { const { passwordHash, mp: mpConn, ownerName, claimPassword, ...rest } = s;
  /* claimPassword (senha temporária da loja aguardando dono) SÓ pro ADM,
     pro Wesley repassar; some quando o dono troca a senha. */
  return { ...rest, mustChangePassword: !!s.mustChangePassword,
    ...(admin ? { ownerName: ownerName || '', claimPassword: claimPassword || '',
      adminEditable: adminCanEditStore(s) } : {}),
    open: storeOpenNow(s), opensAt: s.opensAt || null, closesAt: s.closesAt || null,
    manualOverride: typeof s.manualOverride === 'boolean' ? s.manualOverride : null,
    scheduleOpen: inOpeningHours(s),
    mpConnected: !!(mpConn && mpConn.accessToken),
    paymentEnabled: storePaymentEnabled(s),
    mpConnectedAt: (mpConn && mpConn.connectedAt) || null,
    /* Cartão no app: só loja conectada + public key da aplicação.
       A public key é pública (vai no navegador pro Brick tokenizar);
       token da loja continua nunca saindo daqui. */
    mpCardEnabled: !!(mpConn && mpConn.accessToken && mp.cardConfigured()),
    mpCardPublicKey: (mpConn && mpConn.accessToken && mp.cardConfigured()) ? mp.publicKey() : '' }; };
/* Pedido sem o QR/copia-e-cola (isso só vai pro cliente que fez o pedido)
   e sem token/CPF do cartão (nunca são salvos). */
const panelOrder = (o) => o.mp ? { ...o, mp: { paymentId: o.mp.paymentId, status: o.mp.status,
  method: o.mp.method || 'pix', paymentMethodId: o.mp.paymentMethodId || null,
  installments: o.mp.installments || null, applicationFee: o.mp.applicationFee } } : o;
const findStore = (id) => state.stores.find((s) => s.id === id);
/* Trava das rotas /api/panel/*: token de ADM não é atalho pra editar a
   loja dos outros (só SENSHI e loja ainda não reivindicada). O dono, com
   token da loja dele, segue editando tudo no painel. Retorna true se barrou. */
function blockAdminEdit(req, res, store) {
  if (req.auth.role === 'admin' && !adminCanEditStore(store)) {
    res.status(403).json({ error: ADMIN_EDIT_BLOCKED });
    return true;
  }
  return false;
}

// ---------- Mercado Pago (split 1:1) ----------
/* state do OAuth assinado (loja + validade), sem guardar nada no banco. */
function mpState(storeId) {
  const body = Buffer.from(JSON.stringify({ storeId, exp: Date.now() + 15 * 60000,
    nonce: crypto.randomBytes(6).toString('hex') })).toString('base64url');
  return body + '.' + crypto.createHmac('sha256', TOKEN_SECRET).update(body).digest('base64url');
}
function mpStateStore(stateParam) {
  const [body, sig] = String(stateParam || '').split('.');
  if (!body || sig !== crypto.createHmac('sha256', TOKEN_SECRET).update(body).digest('base64url')) return null;
  try { const p = JSON.parse(Buffer.from(body, 'base64url').toString());
    return p.exp > Date.now() ? p.storeId : null; } catch (e) { return null; }
}
async function mpSaveTokens(store, d) {
  store.mp = { userId: String(d.user_id || ''), accessToken: d.access_token,
    refreshToken: d.refresh_token || '', publicKey: d.public_key || '',
    connectedAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + (Number(d.expires_in) || 15552000) * 1000).toISOString() };
  await save();
}
/* Token do vendedor válido; renova com refresh_token perto do vencimento. */
async function mpSellerToken(store) {
  if (!store.mp || !store.mp.accessToken) return null;
  const soon = Date.now() + 7 * 864e5;
  if (store.mp.refreshToken && new Date(store.mp.expiresAt).getTime() < soon) {
    try { await mpSaveTokens(store, await mp.refreshToken(store.mp.refreshToken)); }
    catch (e) { /* mantém o atual; se já venceu, a loja reconecta no painel */ }
  }
  return store.mp.accessToken;
}
function mpApplyPaymentStatus(order, status) {
  if (!order.mp) return;
  order.mp.status = status;
  if (status === 'approved') { order.paymentStatus = 'pago'; order.paidAt = order.paidAt || new Date().toISOString(); }
  else if (['rejected', 'cancelled'].includes(status)) order.paymentStatus = 'pagamento_recusado';
  else if (['refunded', 'charged_back'].includes(status)) order.paymentStatus = 'estornado';
  else if (order.paymentStatus !== 'pago')
    order.paymentStatus = (order.mp.method === 'card' || order.payment === 'cartao_credito')
      ? 'aguardando_cartao' : 'aguardando_pix';
}
async function mpRefreshOrder(order) {
  const store = findStore(order.storeId);
  const token = store && await mpSellerToken(store);
  if (!token || !order.mp) return;
  const d = await mp.getPayment({ sellerToken: token, paymentId: order.mp.paymentId });
  mpApplyPaymentStatus(order, d.status);
  await save();
}

// ---------- público ----------
app.get('/api/health', (req, res) => res.json({ ok: true, app: 'coruripe-food', db: pool ? 'postgres' : 'memoria' }));
app.get('/api/bairros', (req, res) => res.json(BAIRROS));
app.get('/api/stores', (req, res) => res.json(
  [...state.stores].sort((a, b) => a.sort - b.sort).map((s) => publicStore(s))));

/* Cadastro público: qualquer dono cadastra a própria loja sozinho.
   Nasce PENDENTE (pendingOwner/EM BREVE, sem pedido) até o Wesley
   aprovar/ativar no ADM — protege contra cadastro falso. Comissão
   padrão 10%. Dono já entra no painel /loja com a senha que criou,
   monta o cardápio e conecta o Mercado Pago enquanto aguarda. */
const signupHits = new Map(); // ip -> [timestamps], limite simples anti-abuso
app.post('/api/stores/signup', async (req, res) => {
  const ip = req.ip || 'sem-ip';
  const now = Date.now();
  const hits = (signupHits.get(ip) || []).filter((t) => now - t < 3600e3);
  if (hits.length >= 20) return res.status(429).json({ error: 'muitos cadastros seguidos, tenta daqui a pouco' });
  hits.push(now); signupHits.set(ip, hits);
  const b = req.body || {};
  const name = String(b.name || '').trim().slice(0, 80);
  const ownerName = String(b.ownerName || '').trim().slice(0, 80);
  const password = String(b.password || '');
  let whatsapp = String(b.whatsapp || '').replace(/\D/g, '');
  if (whatsapp.length === 10 || whatsapp.length === 11) whatsapp = '55' + whatsapp;
  if (name.length < 2) return res.status(400).json({ error: 'bota o nome da loja' });
  if (ownerName.length < 2) return res.status(400).json({ error: 'bota seu nome (dono da loja)' });
  if (!/^55\d{10,11}$/.test(whatsapp)) return res.status(400).json({ error: 'WhatsApp inválido — usa DDD + número' });
  if (password.length < 6) return res.status(400).json({ error: 'senha precisa de pelo menos 6 caracteres' });
  const norm = (s) => slugify(s);
  if (state.stores.some((s) => norm(s.name) === norm(name)))
    return res.status(409).json({ error: 'já existe uma loja com esse nome no app' });
  if (state.stores.filter((s) => s.pendingOwner).length >= 100)
    return res.status(429).json({ error: 'cadastros pausados no momento, fala com o dono do app' });
  const hours = parseHours(b);
  if (hours.error) return res.status(400).json({ error: hours.error });
  const category = String(b.category || 'Comida').trim().slice(0, 40) || 'Comida';
  const emoji = /pizza/i.test(category) ? '🍕' : /lanche|burger|hamb/i.test(category) ? '🍔'
    : /açaí|acai/i.test(category) ? '🍧' : /japones|sushi/i.test(category) ? '🍣'
    : /padaria/i.test(category) ? '🍞' : '🍽️';
  let id = slugify(name);
  if (findStore(id)) id = id + '-' + crypto.randomBytes(2).toString('hex');
  const store = { id, name, category, emoji, description: '', ownerName,
    whatsapp, pixKey: String(b.pixKey || '').trim().slice(0, 120),
    commissionPct: 10, deliveryTime: '30-45 min', rating: null, image: '',
    address: '', instagram: '', hours: '', isExample: false,
    opensAt: hours.opensAt, closesAt: hours.closesAt, manualOverride: null,
    pendingOwner: true, open: false, sort: 50, signupAt: new Date().toISOString(),
    passwordHash: sha(password) };
  state.stores.push(store);
  await save();
  res.status(201).json({ store: publicStore(store), token: makeToken('store', store.id) });
});
app.get('/api/stores/:id/menu', (req, res) => {
  const s = findStore(req.params.id);
  if (!s) return res.status(404).json({ error: 'loja não encontrada' });
  res.json({ store: publicStore(s),
    items: state.items.filter((i) => i.storeId === s.id).sort((a, b) => a.sort - b.sort) });
});

app.post('/api/orders', async (req, res) => {
  const b = req.body || {};
  const store = findStore(b.storeId);
  if (!store) return res.status(404).json({ error: 'loja não encontrada' });
  if (store.pendingOwner) return res.status(400).json({ error: 'loja em implantação — pedidos em breve' });
  if (!storeOpenNow(store)) return res.status(400).json({ error: 'loja fechada agora'
    + (store.opensAt && store.manualOverride !== false && inOpeningHours(store) === false
      ? ' — abre às ' + store.opensAt : '') });
  if (!b.customerName || !b.whatsapp || !b.address) return res.status(400).json({ error: 'nome, WhatsApp e endereço são obrigatórios' });
  if (!(b.bairro in BAIRROS)) return res.status(400).json({ error: 'escolha o bairro: ' + Object.keys(BAIRROS).join(', ') });
  if (!['pix', 'cartao_credito'].includes(b.payment))
    return res.status(400).json({ error: 'pagamento só no Pix ou cartão de crédito no app — dinheiro e cartão na entrega não são aceitos' });
  if (!Array.isArray(b.items) || !b.items.length) return res.status(400).json({ error: 'carrinho vazio' });
  const lines = [];
  for (const it of b.items) {
    const item = state.items.find((i) => i.id === it.id && i.storeId === store.id);
    const qty = Math.max(1, Math.min(50, parseInt(it.qty, 10) || 1));
    if (!item || !item.available) return res.status(400).json({ error: 'item indisponível: ' + (it.id || '') });
    lines.push({ id: item.id, name: item.name, price: item.price, qty, note: String(it.note || '').slice(0, 200) });
  }
  const storeConnected = storePaymentEnabled(store);
  if (!storeConnected)
    return res.status(400).json({ error: 'essa loja ainda não liberou pagamento no app — ela precisa conectar o Mercado Pago pra receber pedidos' });
  const useMp = b.payment === 'pix';
  const useCard = b.payment === 'cartao_credito';
  /* Cartão no app exige também a public key do Brick. Sem ela, Pix segue. */
  if (useCard && !mp.cardConfigured())
    return res.status(400).json({ error: 'cartão de crédito no app ainda não está liberado nesta loja — paga no Pix' });
  const card = (b.card && typeof b.card === 'object') ? b.card : {};
  const payerEmail = String((useCard && card.payer && card.payer.email) || b.email || '').trim().slice(0, 120);
  if ((useMp || useCard) && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(payerEmail))
    return res.status(400).json({ error: useCard ? 'informe seu e-mail pra pagar no cartão' : 'informe seu e-mail pra pagar o Pix no app' });
  let cardData = null;
  if (useCard) {
    const token = String(card.token || '').trim();
    const paymentMethodId = String(card.payment_method_id || '').trim().slice(0, 40);
    const issuerId = String(card.issuer_id || '').trim().slice(0, 20);
    const ident = (card.payer && card.payer.identification) || {};
    const identType = String(ident.type || '').trim().toUpperCase();
    const identNumber = String(ident.number || '').replace(/\D/g, '');
    if (!token || token.length > 200 || !/^[a-z0-9_]+$/i.test(paymentMethodId))
      return res.status(400).json({ error: 'dados do cartão incompletos — confere e tenta de novo' });
    if (issuerId && !/^\d+$/.test(issuerId))
      return res.status(400).json({ error: 'dados do cartão incompletos — confere e tenta de novo' });
    if (identType && !((identType === 'CPF' && identNumber.length === 11)
      || (identType === 'CNPJ' && identNumber.length === 14)))
      return res.status(400).json({ error: 'CPF/CNPJ do cartão inválido' });
    cardData = { token, paymentMethodId, issuerId: issuerId || null,
      identification: identType ? { type: identType, number: identNumber } : null };
  }
  const subtotal = money(lines.reduce((a, l) => a + l.price * l.qty, 0));
  const deliveryFee = BAIRROS[b.bairro];
  const order = {
    id: uid('ped'), number: ++state.orderSeq, storeId: store.id, storeName: store.name,
    customerName: String(b.customerName).slice(0, 80), whatsapp: String(b.whatsapp).replace(/\D/g, '').slice(0, 15),
    address: String(b.address).slice(0, 200), bairro: b.bairro, reference: String(b.reference || '').slice(0, 120),
    payment: b.payment, changeFor: null, // troco era do dinheiro na entrega (pedidos antigos mantêm o deles)
    items: lines, subtotal, deliveryFee, total: money(subtotal + deliveryFee),
    commissionPct: store.commissionPct, commissionAmount: money(subtotal * store.commissionPct / 100),
    status: 'recebido', createdAt: new Date().toISOString(),
    paymentStatus: useMp ? 'aguardando_pix' : 'aguardando_cartao',
  };
  state.orders.push(order);
  if (useMp || useCard) {
    try {
      const token = await mpSellerToken(store);
      if (useMp) {
        const pay = await mp.createPixPayment({ sellerToken: token, amount: order.total,
          applicationFee: order.commissionAmount,
          description: 'Coruripe Food pedido #' + order.number + ' - ' + store.name,
          externalReference: order.id, payerEmail });
        order.mp = { paymentId: pay.paymentId, status: pay.status, method: 'pix',
          applicationFee: order.commissionAmount, qrCode: pay.qrCode,
          qrCodeBase64: pay.qrCodeBase64, ticketUrl: pay.ticketUrl };
        mpApplyPaymentStatus(order, pay.status);
      } else {
        const pay = await mp.createCardPayment({ sellerToken: token, amount: order.total,
          applicationFee: order.commissionAmount,
          description: 'Coruripe Food pedido #' + order.number + ' - ' + store.name,
          externalReference: order.id, payerEmail, cardToken: cardData.token,
          paymentMethodId: cardData.paymentMethodId, issuerId: cardData.issuerId,
          identification: cardData.identification });
        order.mp = { paymentId: pay.paymentId, status: pay.status, method: 'card',
          paymentMethodId: cardData.paymentMethodId, installments: 1,
          applicationFee: order.commissionAmount };
        mpApplyPaymentStatus(order, pay.status);
        /* Recusado na hora: não vira pedido pra loja nem comissão a cobrar.
           Cliente tenta outro cartão/Pix com o carrinho intacto. */
        if (order.paymentStatus === 'pagamento_recusado') {
          state.orders = state.orders.filter((o) => o.id !== order.id);
          await save();
          return res.status(402).json({ paymentStatus: 'pagamento_recusado',
            error: 'Cartão recusado. Confere os dados ou tenta outro cartão ou Pix.' });
        }
      }
    } catch (e) {
      state.orders = state.orders.filter((o) => o.id !== order.id);
      return res.status(502).json({ error: useCard
        ? 'não consegui processar o cartão agora, tenta de novo ou paga no Pix'
        : 'não consegui gerar o Pix agora, tenta de novo daqui a pouco' });
    }
  }
  await save();
  res.status(201).json({ order: panelOrder(order), storeWhatsapp: store.whatsapp,
    storePixKey: '', // sem Pix manual: pagamento só dentro do app
    pix: order.mp && order.mp.method === 'pix' ? { qrCode: order.mp.qrCode, qrCodeBase64: order.mp.qrCodeBase64,
      ticketUrl: order.mp.ticketUrl, paymentStatus: order.paymentStatus } : null,
    card: order.mp && order.mp.method === 'card' ? { status: order.mp.status,
      paymentStatus: order.paymentStatus, installments: 1 } : null });
});
app.get('/api/orders/:id', (req, res) => {
  const o = state.orders.find((x) => x.id === req.params.id);
  if (!o) return res.status(404).json({ error: 'pedido não encontrado' });
  res.json({ id: o.id, number: o.number, storeName: o.storeName, status: o.status,
    paymentStatus: o.paymentStatus || 'na_entrega', total: o.total, createdAt: o.createdAt });
});
/* Polling do pagamento no app (Pix/cartão): confere no Mercado Pago e
   devolve status (+ QR quando Pix). Webhook faz o mesmo caminho. */
app.get('/api/orders/:id/payment', async (req, res) => {
  const o = state.orders.find((x) => x.id === req.params.id);
  if (!o) return res.status(404).json({ error: 'pedido não encontrado' });
  if (o.mp && ['aguardando_pix', 'aguardando_cartao'].includes(o.paymentStatus)) {
    try { await mpRefreshOrder(o); } catch (e) { /* tenta no próximo polling */ }
  }
  res.json({ id: o.id, number: o.number, total: o.total,
    payment: o.payment, paymentStatus: o.paymentStatus || 'na_entrega',
    pix: o.mp && o.mp.method !== 'card' ? { qrCode: o.mp.qrCode, qrCodeBase64: o.mp.qrCodeBase64,
      ticketUrl: o.mp.ticketUrl, status: o.mp.status } : null,
    card: o.mp && o.mp.method === 'card' ? { status: o.mp.status, installments: 1 } : null });
});
/* Webhook do Mercado Pago (tópico payment): valida a assinatura e confirma
   o status na API — o corpo da notificação nunca é a verdade. */
app.post('/api/mp/webhook', async (req, res) => {
  const body = req.body || {};
  const dataId = (body.data && body.data.id) || req.query['data.id'] || '';
  const type = body.type || req.query.type || '';
  if (!mp.validWebhookSignature({ signature: req.headers['x-signature'],
    requestId: req.headers['x-request-id'], dataId }))
    return res.status(401).json({ error: 'assinatura inválida' });
  if (type && type !== 'payment') return res.json({ ok: true, ignored: type });
  const order = state.orders.find((o) => o.mp && o.mp.paymentId === String(dataId));
  if (!order) return res.json({ ok: true, unknown: true });
  try { await mpRefreshOrder(order); }
  catch (e) { return res.status(500).json({ error: 'não consegui confirmar, tenta de novo' }); }
  res.json({ ok: true, paymentStatus: order.paymentStatus });
});
/* Volta do OAuth da loja: troca o code pelo token do vendedor. */
app.get('/api/mp/callback', async (req, res) => {
  const storeId = mpStateStore(req.query.state);
  const store = storeId && findStore(storeId);
  if (!store || !req.query.code) return res.redirect('/loja?mp=erro');
  try { await mpSaveTokens(store, await mp.exchangeCode(String(req.query.code))); }
  catch (e) { return res.redirect('/loja?mp=erro'); }
  res.redirect('/loja?mp=ok');
});

// ---------- login ----------
app.post('/api/admin/login', (req, res) => {
  if (sha((req.body || {}).password || '') !== state.settings.adminPasswordHash)
    return res.status(401).json({ error: 'senha incorreta' });
  res.json({ token: makeToken('admin') });
});
app.post('/api/store/login', (req, res) => {
  const { storeId, password } = req.body || {};
  const s = findStore(storeId);
  if (!s || sha(password || '') !== s.passwordHash) return res.status(401).json({ error: 'loja ou senha incorreta' });
  res.json({ token: makeToken('store', s.id), store: publicStore(s) });
});

// ---------- painel da loja / pedidos ----------
app.get('/api/panel/orders', needStoreOrAdmin, (req, res) => {
  let orders = [...state.orders].reverse();
  if (req.auth.role === 'store') orders = orders.filter((o) => o.storeId === req.auth.storeId);
  else if (req.query.storeId) orders = orders.filter((o) => o.storeId === req.query.storeId);
  res.json(orders.slice(0, 200).map(panelOrder));
});
app.patch('/api/panel/orders/:id/status', needStoreOrAdmin, async (req, res) => {
  const o = state.orders.find((x) => x.id === req.params.id);
  if (!o) return res.status(404).json({ error: 'pedido não encontrado' });
  if (req.auth.role === 'store' && o.storeId !== req.auth.storeId) return res.status(403).json({ error: 'pedido de outra loja' });
  /* No ADM, pedido das outras lojas é só leitura (+ imprimir comanda):
     quem aceita/avança etapa é o dono, no painel dele. SENSHI é dele. */
  if (req.auth.role === 'admin' && o.storeId !== OWNER_STORE_ID)
    return res.status(403).json({ error: 'pedido de outra loja: no ADM é só leitura, quem mexe é o dono no painel dele' });
  if (!STATUS.includes((req.body || {}).status)) return res.status(400).json({ error: 'etapa inválida' });
  o.status = req.body.status;
  await save();
  res.json(panelOrder(o));
});
/* Botão abrir/fechar na mão: manda mais que o horário e fica valendo
   até o dono mudar de novo. open:null volta ao horário automático. */
app.patch('/api/panel/store/open', needStoreOrAdmin, async (req, res) => {
  const id = req.auth.role === 'store' ? req.auth.storeId : (req.body || {}).storeId;
  const s = findStore(id);
  if (!s) return res.status(404).json({ error: 'loja não encontrada' });
  if (blockAdminEdit(req, res, s)) return;
  const open = (req.body || {}).open;
  if (open !== true && open !== false && open !== null)
    return res.status(400).json({ error: 'informe se quer abrir ou fechar a loja' });
  if (s.pendingOwner && open === true)
    return res.status(403).json({ error: 'loja aguardando ativação pelo dono do app' });
  if (open === null) s.manualOverride = null;
  else { s.manualOverride = open; s.open = open; }
  await save();
  res.json(publicStore(s));
});
/* Horário de funcionamento pelo painel (dono pode ajustar mesmo
   aguardando aprovação). Os dois vazios = sem horário, só manual. */
app.patch('/api/panel/store/hours', needStoreOrAdmin, async (req, res) => {
  const id = req.auth.role === 'store' ? req.auth.storeId : (req.body || {}).storeId;
  const s = findStore(id);
  if (!s) return res.status(404).json({ error: 'loja não encontrada' });
  if (blockAdminEdit(req, res, s)) return;
  const b = req.body || {};
  const parsed = parseHours({
    opensAt: b.opensAt !== undefined ? b.opensAt : s.opensAt,
    closesAt: b.closesAt !== undefined ? b.closesAt : s.closesAt });
  if (parsed.error) return res.status(400).json({ error: parsed.error });
  applyHours(s, parsed);
  await save();
  res.json(publicStore(s));
});


/* Dados da própria loja no painel: dono completa o cadastro (nome dele,
   WhatsApp, endereço, descrição) — inclusive loja montada pelo Wesley
   aguardando reivindicação, que nasce sem WhatsApp inventado. */
const panelStoreId = (req) => req.auth.role === 'store' ? req.auth.storeId : (req.query.storeId || (req.body || {}).storeId);
app.get('/api/panel/store', needStoreOrAdmin, (req, res) => {
  const s = findStore(panelStoreId(req));
  if (!s) return res.status(404).json({ error: 'loja não encontrada' });
  res.json({ ...publicStore(s), ownerName: s.ownerName || '' });
});
app.patch('/api/panel/store', needStoreOrAdmin, async (req, res) => {
  const s = findStore(panelStoreId(req));
  if (!s) return res.status(404).json({ error: 'loja não encontrada' });
  if (blockAdminEdit(req, res, s)) return;
  const b = req.body || {};
  if (b.whatsapp !== undefined) {
    let whatsapp = String(b.whatsapp || '').replace(/\D/g, '');
    if (whatsapp.length === 10 || whatsapp.length === 11) whatsapp = '55' + whatsapp;
    if (!/^55\d{10,11}$/.test(whatsapp))
      return res.status(400).json({ error: 'WhatsApp inválido — usa DDD + número' });
    s.whatsapp = whatsapp;
  }
  if (b.ownerName !== undefined) {
    if (String(b.ownerName).trim().length < 2)
      return res.status(400).json({ error: 'bota seu nome (dono da loja)' });
    s.ownerName = String(b.ownerName).trim().slice(0, 80);
  }
  for (const k of ['description', 'address', 'category', 'deliveryTime', 'instagram'])
    if (b[k] !== undefined) s[k] = String(b[k]).trim().slice(0, 200);
  await save();
  res.json({ ...publicStore(s), ownerName: s.ownerName || '' });
});
/* Troca de senha pelo painel. Loja aguardando dono entra com a senha
   temporária e é obrigada a trocar aqui (some a temporária do ADM). */
app.post('/api/panel/store/password', needStoreOrAdmin, async (req, res) => {
  const s = findStore(panelStoreId(req));
  if (!s) return res.status(404).json({ error: 'loja não encontrada' });
  if (req.auth.role === 'admin' && s.id !== OWNER_STORE_ID)
    return res.status(403).json({ error: 'senha da loja só o dono troca, no painel dele' });
  const b = req.body || {};
  if (sha(b.current || '') !== s.passwordHash)
    return res.status(401).json({ error: 'senha atual incorreta' });
  const next = String(b.next || '');
  if (next.length < 6) return res.status(400).json({ error: 'nova senha com pelo menos 6 caracteres' });
  if (sha(next) === s.passwordHash)
    return res.status(400).json({ error: 'a nova senha precisa ser diferente da atual' });
  const wasClaim = !!s.mustChangePassword;
  s.passwordHash = sha(next);
  s.mustChangePassword = false;
  delete s.claimPassword;
  if (wasClaim) s.claimedAt = new Date().toISOString();
  await save();
  res.json({ ok: true, store: { ...publicStore(s), ownerName: s.ownerName || '' } });
});

/* Cardápio pelo painel da loja: dono monta/edita só os itens dele,
   inclusive enquanto a loja aguarda aprovação. */
app.get('/api/panel/items', needStoreOrAdmin, (req, res) => {
  const id = panelStoreId(req);
  if (!findStore(id)) return res.status(404).json({ error: 'loja não encontrada' });
  res.json(state.items.filter((i) => i.storeId === id).sort((a, b) => a.sort - b.sort));
});
app.post('/api/panel/items', needStoreOrAdmin, async (req, res) => {
  const s = findStore(panelStoreId(req));
  if (!s) return res.status(404).json({ error: 'loja não encontrada' });
  if (blockAdminEdit(req, res, s)) return;
  const b = req.body || {};
  if (!b.name || !(Number(b.price) > 0)) return res.status(400).json({ error: 'nome e preço são obrigatórios' });
  const item = { id: uid('item'), storeId: s.id, name: String(b.name).slice(0, 100),
    description: String(b.description || '').slice(0, 250), price: money(b.price),
    category: String(b.category || 'Cardápio').slice(0, 60), image: String(b.image || '').slice(0, 300),
    available: b.available !== false,
    sort: state.items.filter((i) => i.storeId === s.id).length + 1 };
  state.items.push(item);
  await save();
  res.status(201).json(item);
});
const ownItem = (req, res) => {
  const item = state.items.find((i) => i.id === req.params.id);
  if (!item) { res.status(404).json({ error: 'item não encontrado' }); return null; }
  if (req.auth.role === 'store' && item.storeId !== req.auth.storeId) {
    res.status(403).json({ error: 'item de outra loja' }); return null; }
  if (req.auth.role === 'admin' && !adminCanEditStore(findStore(item.storeId))) {
    res.status(403).json({ error: ADMIN_EDIT_BLOCKED }); return null; }
  return item;
};
app.patch('/api/panel/items/:id', needStoreOrAdmin, async (req, res) => {
  const item = ownItem(req, res); if (!item) return;
  const b = req.body || {};
  if (b.name !== undefined) item.name = String(b.name).slice(0, 100);
  if (b.description !== undefined) item.description = String(b.description).slice(0, 250);
  if (b.category !== undefined) item.category = String(b.category).slice(0, 60);
  if (b.image !== undefined) item.image = String(b.image).slice(0, 300);
  if (b.price !== undefined && Number(b.price) > 0) item.price = money(b.price);
  if (b.available !== undefined) item.available = !!b.available;
  await save();
  res.json(item);
});
app.delete('/api/panel/items/:id', needStoreOrAdmin, async (req, res) => {
  const item = ownItem(req, res); if (!item) return;
  state.items = state.items.filter((i) => i.id !== item.id);
  await save();
  res.json({ ok: true });
});

app.get('/api/panel/mp/status', needStoreOrAdmin, (req, res) => {
  const id = req.auth.role === 'store' ? req.auth.storeId : req.query.storeId;
  const s = findStore(id);
  if (!s) return res.status(404).json({ error: 'loja não encontrada' });
  res.json({ configured: mp.configured(), connected: !!(s.mp && s.mp.accessToken),
    cardConfigured: mp.cardConfigured(),
    connectedAt: (s.mp && s.mp.connectedAt) || null, commissionPct: s.commissionPct });
});
app.get('/api/panel/mp/connect', needStoreOrAdmin, (req, res) => {
  const id = req.auth.role === 'store' ? req.auth.storeId : req.query.storeId;
  const s = findStore(id);
  if (!s) return res.status(404).json({ error: 'loja não encontrada' });
  if (req.auth.role === 'admin' && s.id !== OWNER_STORE_ID)
    return res.status(403).json({ error: 'Mercado Pago só o dono conecta, com a conta dele, no painel da loja' });
  if (s.mustChangePassword)
    return res.status(403).json({ error: 'troca a senha temporária da loja antes de conectar o Mercado Pago' });
  if (!mp.configured()) return res.status(400).json({ error: 'Mercado Pago ainda não configurado pelo dono do app' });
  res.json({ url: mp.authUrl(mpState(s.id)) });
});
app.post('/api/panel/mp/disconnect', needStoreOrAdmin, async (req, res) => {
  const id = req.auth.role === 'store' ? req.auth.storeId : (req.body || {}).storeId;
  const s = findStore(id);
  if (!s) return res.status(404).json({ error: 'loja não encontrada' });
  if (req.auth.role === 'admin' && s.id !== OWNER_STORE_ID)
    return res.status(403).json({ error: 'Mercado Pago só o dono desconecta, no painel da loja' });
  delete s.mp;
  await save();
  res.json({ ok: true, connected: false });
});

// ---------- ADM do dono ----------
/* ADM é o geral do app: lista/status das lojas, aprovar/ativar, comissão %
   de cada loja, pedidos em leitura, comissão do mês e a senha temporária
   pra repassar. Cardápio/dados/horário/senha de loja dos outros só o dono
   edita no painel dele — exceção: loja ainda não reivindicada (montada
   aqui, dono não trocou a senha temporária) e o SENSHI, que é dele. */
app.get('/api/admin/stores', needAdmin, (req, res) => res.json(state.stores.map((s) => publicStore(s, true))));
app.post('/api/admin/stores', needAdmin, async (req, res) => {
  const b = req.body || {};
  if (!b.name) return res.status(400).json({ error: 'nome da loja é obrigatório' });
  if (b.password && String(b.password).length < 6)
    return res.status(400).json({ error: 'senha temporária com pelo menos 6 caracteres' });
  const hours = parseHours(b);
  if (hours.error) return res.status(400).json({ error: hours.error });
  let id = slugify(b.name);
  if (findStore(id)) id = id + '-' + crypto.randomBytes(2).toString('hex');
  /* Loja montada no ADM nasce pra reivindicar: senha temporária (gerada ou
     a que ele definir) visível só no ADM pra repassar; o dono entra em
     /loja, troca a senha e aí o conteúdo trava pra ele. Enquanto não
     reivindica, o Wesley monta o cardápio aqui. */
  const claimPassword = b.password ? String(b.password) : makeClaimPassword();
  const store = { id, name: String(b.name).slice(0, 80), category: b.category || 'Comida',
    emoji: b.emoji || '🍽️', description: b.description || '',
    whatsapp: String(b.whatsapp || '').replace(/\D/g, ''), pixKey: b.pixKey || '',
    ownerName: String(b.ownerName || '').slice(0, 80),
    commissionPct: Math.max(0, Math.min(50, Number(b.commissionPct) || 0)),
    deliveryTime: b.deliveryTime || '30-45 min', rating: null, image: b.image || '',
    address: b.address || '', instagram: b.instagram || '', hours: b.hours || '',
    opensAt: hours.opensAt, closesAt: hours.closesAt, manualOverride: null,
    isExample: !!b.isExample, pendingOwner: !!b.pendingOwner,
    open: b.pendingOwner ? false : b.open !== false,
    claimPassword, mustChangePassword: true,
    sort: Number(b.sort) || 10, passwordHash: sha(claimPassword) };
  state.stores.push(store);
  await save();
  res.status(201).json(publicStore(store, true));
});
app.patch('/api/admin/stores/:id', needAdmin, async (req, res) => {
  const s = findStore(req.params.id);
  if (!s) return res.status(404).json({ error: 'loja não encontrada' });
  const b = req.body || {};
  /* Geral do app (sempre pode): aprovar/ativar (pendingOwner), comissão %,
     ordem/exemplo. Conteúdo da loja (dados, horário, abrir/fechar na mão)
     só SENSHI ou loja ainda não reivindicada; senha de loja dos outros,
     nunca — nem a temporária ele troca, só repassa. */
  if (b.password && s.id !== OWNER_STORE_ID)
    return res.status(403).json({ error: 'senha da loja só o dono troca, no painel dele' });
  if (s.id === OWNER_STORE_ID && b.commissionPct !== undefined && Number(b.commissionPct) !== 0)
    return res.status(400).json({ error: 'o SENSHI é 0% de comissão' });
  const contentKeys = ['name', 'category', 'emoji', 'description', 'whatsapp', 'pixKey',
    'deliveryTime', 'image', 'address', 'instagram', 'hours', 'opensAt', 'closesAt'];
  const touchesContent = contentKeys.some((k) => b[k] !== undefined)
    || (b.open !== undefined && b.pendingOwner === undefined); // open junto da aprovação é ativar
  if (touchesContent && !adminCanEditStore(s))
    return res.status(403).json({ error: ADMIN_EDIT_BLOCKED });
  const wasPending = !!s.pendingOwner;
  /* Ativar só depois de o dono terminar o cadastro: senha trocada e
     WhatsApp dele no painel (sem isso não tem como chamar nem confirmar). */
  if (wasPending && b.pendingOwner === false) {
    if (s.mustChangePassword)
      return res.status(400).json({ error: 'o dono ainda não entrou com a senha temporária e trocou a senha' });
    const whatsapp = b.whatsapp !== undefined ? String(b.whatsapp).replace(/\D/g, '') : s.whatsapp;
    if (!whatsapp)
      return res.status(400).json({ error: 'falta o WhatsApp do dono — ele completa no painel da loja' });
  }
  let parsedHours = null;
  if (b.opensAt !== undefined || b.closesAt !== undefined) {
    parsedHours = parseHours({
      opensAt: b.opensAt !== undefined ? b.opensAt : s.opensAt,
      closesAt: b.closesAt !== undefined ? b.closesAt : s.closesAt });
    if (parsedHours.error) return res.status(400).json({ error: parsedHours.error });
  }
  for (const k of ['name', 'category', 'emoji', 'description', 'pixKey', 'deliveryTime', 'image', 'address', 'instagram', 'hours'])
    if (b[k] !== undefined) s[k] = String(b[k]).slice(0, 200);
  if (parsedHours) applyHours(s, parsedHours); // horário mudou = volta ao automático
  if (b.whatsapp !== undefined) s.whatsapp = String(b.whatsapp).replace(/\D/g, '');
  if (b.commissionPct !== undefined) s.commissionPct = Math.max(0, Math.min(50, Number(b.commissionPct) || 0));
  if (b.isExample !== undefined) s.isExample = !!b.isExample;
  if (b.pendingOwner !== undefined) s.pendingOwner = !!b.pendingOwner;
  if (s.pendingOwner) { s.open = false; s.manualOverride = null; }
  else if (b.open !== undefined) {
    if (wasPending && b.open) { s.open = true; s.manualOverride = null; } // ativação: segue o horário
    else if (b.open === null) s.manualOverride = null; // voltar ao automático
    else { s.open = !!b.open; s.manualOverride = !!b.open; } // abrir/fechar na mão
  }
  if (b.sort !== undefined) s.sort = Number(b.sort) || 10;
  if (b.password) { s.passwordHash = sha(b.password); s.mustChangePassword = false; delete s.claimPassword; }
  await save();
  res.json(publicStore(s, true));
});
app.delete('/api/admin/stores/:id', needAdmin, async (req, res) => {
  if (req.params.id === 'senshi') return res.status(400).json({ error: 'o SENSHI não pode ser apagado' });
  state.stores = state.stores.filter((s) => s.id !== req.params.id);
  state.items = state.items.filter((i) => i.storeId !== req.params.id);
  await save();
  res.json({ ok: true });
});
app.get('/api/admin/stores/:id/items', needAdmin, (req, res) =>
  res.json(state.items.filter((i) => i.storeId === req.params.id).sort((a, b) => a.sort - b.sort)));
app.post('/api/admin/stores/:id/items', needAdmin, async (req, res) => {
  const s = findStore(req.params.id);
  if (!s) return res.status(404).json({ error: 'loja não encontrada' });
  if (!adminCanEditStore(s)) return res.status(403).json({ error: ADMIN_EDIT_BLOCKED });
  const b = req.body || {};
  if (!b.name || !(Number(b.price) > 0)) return res.status(400).json({ error: 'nome e preço são obrigatórios' });
  const item = { id: uid('item'), storeId: s.id, name: String(b.name).slice(0, 100),
    description: String(b.description || '').slice(0, 250), price: money(b.price),
    category: b.category || 'Cardápio', image: b.image || '', available: b.available !== false,
    sort: Number(b.sort) || state.items.filter((i) => i.storeId === s.id).length + 1 };
  state.items.push(item);
  await save();
  res.status(201).json(item);
});
app.patch('/api/admin/items/:id', needAdmin, async (req, res) => {
  const item = state.items.find((i) => i.id === req.params.id);
  if (!item) return res.status(404).json({ error: 'item não encontrado' });
  if (!adminCanEditStore(findStore(item.storeId)))
    return res.status(403).json({ error: ADMIN_EDIT_BLOCKED });
  const b = req.body || {};
  if (b.name !== undefined) item.name = String(b.name).slice(0, 100);
  if (b.description !== undefined) item.description = String(b.description).slice(0, 250);
  if (b.category !== undefined) item.category = String(b.category).slice(0, 60);
  if (b.image !== undefined) item.image = String(b.image).slice(0, 300);
  if (b.price !== undefined) item.price = money(b.price);
  if (b.available !== undefined) item.available = !!b.available;
  if (b.sort !== undefined) item.sort = Number(b.sort) || item.sort;
  await save();
  res.json(item);
});
app.delete('/api/admin/items/:id', needAdmin, async (req, res) => {
  const item = state.items.find((i) => i.id === req.params.id);
  if (item && !adminCanEditStore(findStore(item.storeId)))
    return res.status(403).json({ error: ADMIN_EDIT_BLOCKED });
  state.items = state.items.filter((i) => i.id !== req.params.id);
  await save();
  res.json({ ok: true });
});
/* Comissão do mês: pedidos não recusados, comissão sobre o subtotal
   (sem a taxa de entrega). ?month=2026-12 (padrão: mês atual). */
app.get('/api/admin/commission', needAdmin, (req, res) => {
  const month = /^\d{4}-\d{2}$/.test(req.query.month || '') ? req.query.month
    : new Date().toISOString().slice(0, 7);
  const rows = state.stores.map((s) => {
    const orders = state.orders.filter((o) => o.storeId === s.id
      && o.createdAt.startsWith(month) && o.status !== 'recusado'
      && !['pagamento_recusado', 'estornado'].includes(o.paymentStatus));
    const received = orders.filter((o) => o.mp && o.paymentStatus === 'pago');
    const due = orders.filter((o) => !(o.mp && o.paymentStatus === 'pago'));
    return { storeId: s.id, storeName: s.name, isExample: s.isExample, pendingOwner: !!s.pendingOwner,
      commissionPct: s.commissionPct, orders: orders.length,
      mpConnected: !!(s.mp && s.mp.accessToken),
      sales: money(orders.reduce((a, o) => a + o.subtotal, 0)),
      commissionReceived: money(received.reduce((a, o) => a + o.commissionAmount, 0)),
      commissionDue: money(due.reduce((a, o) => a + o.commissionAmount, 0)) };
  });
  res.json({ month, rows,
    totalDue: money(rows.reduce((a, r) => a + r.commissionDue, 0)),
    totalReceived: money(rows.reduce((a, r) => a + r.commissionReceived, 0)) });
});
app.post('/api/admin/password', needAdmin, async (req, res) => {
  const { current, next } = req.body || {};
  if (sha(current || '') !== state.settings.adminPasswordHash) return res.status(401).json({ error: 'senha atual incorreta' });
  if (!next || String(next).length < 6) return res.status(400).json({ error: 'nova senha com pelo menos 6 caracteres' });
  state.settings.adminPasswordHash = sha(next);
  await save();
  res.json({ ok: true });
});

// páginas
app.get('/admin', (req, res) => res.sendFile(path.join(__dirname, 'public', 'admin.html')));
app.get('/loja', (req, res) => res.sendFile(path.join(__dirname, 'public', 'loja.html')));
app.get('*', (req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));

app.initDb = initDb;
app.migrateShowcaseStores = migrateShowcaseStores; // teste da migração
app.migrateItalianBox = migrateItalianBox;
app.storeOpenNow = storeOpenNow; // teste do horário
app.inOpeningHours = inOpeningHours;
app.stateForTest = () => state; // só teste local: simular pedido antigo (sem rota HTTP)
module.exports = app;
if (require.main === module) {
  initDb().then(() => app.listen(process.env.PORT || 3000,
    () => console.log('Coruripe Food em http://localhost:' + (process.env.PORT || 3000))));
}
