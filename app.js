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
 *                   Pagamento no Pix/cartão no app ou dinheiro na
 *                   entrega. Sem Mercado Pago configurado/conectado, a
 *                   loja não recebe pedido em método nenhum: a comissão
 *                   do dinheiro acumula e desconta no próximo split.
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
const QRCode = require('qrcode');
const { AsyncLocalStorage } = require('async_hooks');

const app = express();
app.use(express.json({ limit: '1mb' }));
app.get('/cadastrar', (req, res) => res.sendFile(path.join(__dirname, 'public', 'cadastrar.html')));
app.use(express.static(path.join(__dirname, 'public')));

const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'coruripe123';
const TOKEN_SECRET = process.env.TOKEN_SECRET || 'coruripe-food-troque-este-segredo';
const BAIRROS = { 'Pindorama': 3, 'Botafogo': 7, 'Santa Terezinha': 8, 'Bom Sucesso': 7 };
const STATUS = ['recebido', 'aceito', 'preparando', 'pronto', 'saiu', 'entregue', 'recusado'];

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
  /* Caixa igual ao ADM do SENSHI (pedido do Wesley, 2026-12-25):
     a loja dele só recebe pedido com o caixa do dia aberto. */
  if (store.id === 'senshi' && state && !cashRegisterToday('senshi')) return false;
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
/* Fotos exatamente como no cardápio público que o Wesley mandou
   (pedido.brendi.com.br/italianbox, conferidas em 2026-12-23). */
const ITALIANBOX_ITEMS = [
  { name: 'Monte seu Macarrão Box 500ml', price: 34.90, category: 'Massas',
    description: 'Espaguete ou penne, molho e recheios à escolha • Box 500ml • 4 queijos +R$ 15,00',
    image: 'https://images.brendi.com.br/optimized/59aeae05e7a166e090a7287395dd9c47' },
  { name: 'Penne Segredo da Nonna com Almôndegas Box 500ml', price: 39.90, category: 'Massas', description: 'Box 500ml',
    image: 'https://images.brendi.com.br/optimized/6cf8f53fa738002e4964e223d7ab63d6' },
  { name: 'Espaguete à Bolonhesa Box 500ml', price: 29.90, category: 'Massas', description: 'Box 500ml',
    image: 'https://images.brendi.com.br/optimized/6ab4a8098f137620957f510524cbe1f2' },
  { name: 'Penne 4 Queijos com Filé-Mignon Box 500ml', price: 57.00, category: 'Massas', description: 'Box 500ml',
    image: 'https://images.brendi.com.br/optimized/4d8ac6953c0b9ff9e43e696e2fe39316' },
  { name: 'Penne à Parisiense Box 500ml', price: 29.90, category: 'Massas', description: 'Box 500ml',
    image: 'https://images.brendi.com.br/optimized/d5abf6a216e5e854e95a1285100ba27c' },
  { name: 'Coca-Cola 1L', price: 12.99, category: 'Bebidas', description: '',
    image: 'https://images.brendi.com.br/optimized/f9f47145f4b5b4d4bf42f68fabca8cf8' },
  { name: 'Pepsi 1L', price: 11.99, category: 'Bebidas', description: '',
    image: 'https://images.brendi.com.br/optimized/bd4f82231d3ac86e446815abcd6f5437' },
  { name: 'Guaraná Antarctica 1L', price: 11.99, category: 'Bebidas', description: '',
    image: 'https://images.brendi.com.br/optimized/5a62e507886c00b993881132e9841a1a' },
  { name: 'Coca-Cola Lata 350ml', price: 7.00, category: 'Bebidas', description: '',
    image: 'https://images.brendi.com.br/optimized/728d8716780ea223e4b1617221bf51f9' },
];
function italianBoxStoreAndItems() {
  const claimPassword = makeClaimPassword();
  /* Cardápio público (2026-12-23): dom e ter a sáb 11:00–14:30 e
     18:00–22:00, segunda fechado. O sistema só tem um abre/fecha por
     dia: entra 11:00–22:00 como base e o dono ajusta no painel. */
  const store = { id: 'italianbox', name: 'ITALIANBOX', category: 'Massas', emoji: '🍝',
    description: 'Massas italianas — Lagoa do Pau', ownerName: '', whatsapp: '', pixKey: '',
    commissionPct: 7, deliveryTime: '', rating: null, image: '',
    address: 'Lagoa do Pau, Coruripe - AL', instagram: '',
    hours: 'dom e ter a sáb 11:00–14:30 e 18:00–22:00 (segunda fechado)',
    opensAt: '11:00', closesAt: '22:00', manualOverride: null,
    isExample: false, pendingOwner: true, open: false, sort: 2,
    claimPassword, mustChangePassword: true, signupAt: new Date().toISOString(),
    passwordHash: sha(claimPassword) };
  const items = ITALIANBOX_ITEMS.map((m, i) => ({
    id: 'italianbox_' + (i + 1), storeId: 'italianbox', name: m.name,
    description: m.description, price: money(m.price), category: m.category,
    image: m.image || '', available: true, sort: i + 1 }));
  return { store, items };
}
/* Migração única: coloca a ITALIANBOX aguardando dono no banco já no ar,
   sem duplicar se ela já existir e sem ressuscitar se for apagada depois
   (a flag italianBoxVersion fica). Não mexe em SENSHI, pedidos nem lojas.
   v2 (2026-12-23): liga as fotos do cardápio público aos 9 itens já
   cadastrados, só onde ainda não tem foto — foto que o dono já trocou
   fica, item apagado não volta e loja apagada não ressuscita. */
function migrateItalianBox(s) {
  s.settings = s.settings || {};
  const version = s.settings.italianBoxVersion || 0;
  if (version >= 2) return false;
  const findStore = () => (s.stores || []).find((x) => x.id === 'italianbox' || slugify(x.name) === 'italianbox');
  if (version < 1 && !findStore()) {
    const { store, items } = italianBoxStoreAndItems();
    s.stores = [...(s.stores || []), store];
    s.items = [...(s.items || []), ...items];
  }
  const store = findStore();
  if (store) {
    const used = new Set();
    ITALIANBOX_ITEMS.forEach((m, i) => {
      const item = (s.items || []).find((x) => x.storeId === store.id && !used.has(x.id)
        && (x.id === 'italianbox_' + (i + 1) || x.name === m.name));
      if (!item) return; // item apagado pelo dono não volta
      used.add(item.id);
      if (!String(item.image || '').trim()) item.image = m.image;
    });
  }
  s.settings.italianBoxVersion = 2;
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
    settings: { adminPasswordHash: sha(ADMIN_PASSWORD), showcaseStoresVersion: 2, italianBoxVersion: 2, comboGVersion: 2,
      deliveryCommissionPct: 20, // % da taxa de entrega pro Wesley (resto é do entregador)
      adPriceHour: 5, adPriceDay: 30 }, // preço do anúncio na home (Wesley muda no ADM)
    stores: [
      { id: 'senshi', name: 'SENSHI', category: 'Japonesa', emoji: '🍣',
        description: 'Sushi • Combos • Temakis — Pindorama', whatsapp: '5582991116249',
        pixKey: '82 99111-6249', commissionPct: 0, deliveryTime: '40-60 min', rating: null,
        image: '/images/senshi/logo-senshi.jpg', isExample: false, open: true, sort: 1,
        opensAt: null, closesAt: null, manualOverride: null,
        passwordHash: sha('senshi123') },
      italian.store,
    ],
    items: [...items, ...italian.items],
    orders: [],
    coupons: [], // cupons liberados pelo Wesley no ADM
    ads: [], // anúncios do Wesley na home (espaço que ele vende pras lojas)
    couriers: [], // entregadores da plataforma
    ratings: [], // avaliações dos clientes (1 por pedido entregue)
    supportMessages: [], // suporte das lojas no painel (Wesley/chefe respondem no ADM)
    cashReports: [],
    /* Seed nasce com caixa do SENSHI aberto hoje (teste/demo); no banco
       já no ar, normalizeState cria vazio e ele abre no painel. */
    cashRegisters: [{ id: 'caixa_seed', storeId: 'senshi', date: dateMaceio(),
      openingAmount: 0, openedAt: new Date().toISOString(), closedAt: null }],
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
  /* max baixo: cada instância serverless serializa /api (fila abaixo) e
     usa UMA conexão por requisição; pool grande por instância só ajuda a
     estourar o limite de conexões do Supabase/pooler. Timeouts em tudo:
     sem eles, uma espera de lock/conexão segura a fila pra sempre e a
     tela do ADM fica vazia carregando (2026-12-29). */
  pool = new Pool({ connectionString: process.env.DATABASE_URL,
    max: 3, connectionTimeoutMillis: 5000, idleTimeoutMillis: 10000,
    statement_timeout: 8000, lock_timeout: 7000,
    idle_in_transaction_session_timeout: 20000,
    ssl: /supabase|neon|railway|render/i.test(process.env.DATABASE_URL) ? { rejectUnauthorized: false } : undefined });
}
let state = null;
/* Conexão da transação da requisição atual (ver middleware `ready`):
   reload/save rodam NELA, nunca numa segunda conexão do pool. */
const dbContext = new AsyncLocalStorage();
function dbQuery(text, params) {
  const client = dbContext.getStore();
  return client ? client.query(text, params) : pool.query(text, params);
}
/* Anúncio do SENSHI na home (2026-12-29): sumiu depois da trava da
   API — pode ter vencido a duração ou sido desativado/apagado na
   confusão de estado. Recoloca UMA vez só (flag na settings): se já
   existe anúncio do SENSHI, reativa o mais recente sem prazo; se não
   existe nenhum, cria o do Combo 02. Depois disso o Wesley manda no
   ADM — desativar/apagar lá não volta sozinho. */
function restoreSenshiAd(s) {
  s.settings = s.settings || {};
  if ((s.settings.senshiAdRestoredVersion || 0) >= 1) return false;
  s.settings.senshiAdRestoredVersion = 1;
  if (!(s.stores || []).some((x) => x.id === 'senshi')) return true;
  s.ads = Array.isArray(s.ads) ? s.ads : [];
  const senshiAds = s.ads.filter((a) => a.storeId === 'senshi')
    .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
  const vivo = senshiAds.some((a) => a.active
    && !(a.expiresAt && Date.parse(a.expiresAt) <= Date.now()));
  if (vivo) return true;
  if (senshiAds.length) {
    const ad = senshiAds[0];
    ad.active = true;
    ad.expiresAt = null; ad.durationValue = null; ad.durationUnit = '';
    if (!ad.image) ad.image = '/images/senshi/combo02.jpg';
    if (ad.sort === null || ad.sort === undefined) ad.sort = 0;
  } else {
    s.ads.push({ id: uid('anuncio'), title: 'Combo 02',
      text: 'Peça agora no SENSHI', image: '/images/senshi/combo02.jpg',
      link: '', storeId: 'senshi', sort: 0,
      durationValue: null, durationUnit: '', expiresAt: null,
      active: true, createdAt: new Date().toISOString() });
  }
  return true;
}
/* Combo G no SENSHI (2027-01-01, pedido do Wesley, foto aprovada dele):
   v1 entrou UMA vez no banco já no ar, logo depois do Combo 02.
   v2 (mesmo dia, correção dele: "na ordem, depois do quatro"):
   Combo 01, 02, 03, 04, Combo G, Bora Bora — preservando a ordem
   relativa do resto do cardápio. Depois disso ele manda no painel —
   apagar/pausar lá não volta sozinho. Comissão não é tocada. */
function ensureComboG(s) {
  s.settings = s.settings || {};
  const prev = s.settings.comboGVersion || 0;
  if (prev >= 2) return false;
  s.settings.comboGVersion = 2;
  if (!(s.stores || []).some((x) => x.id === 'senshi')) return true;
  s.items = Array.isArray(s.items) ? s.items : [];
  const isComboG = (x) => x.storeId === 'senshi'
    && (x.id === 'senshi_combog' || x.name === 'Combo G'
      || x.name === 'Combo 5' || x.name === 'Combo5');
  let comboG = s.items.find(isComboG);
  if (!comboG) {
    if (prev >= 1) return true; // já entrou e ele apagou: não ressuscita
    comboG = { id: 'senshi_combog', storeId: 'senshi', name: 'Combo G',
      description: '10 uramaki hot, 10 uramaki cru, 5 dragon, 5 jow e 5 niguiri • 35 peças',
      price: 109.9, category: 'Combos', image: '/images/senshi/combog.jpg',
      available: true, sort: 99 };
    s.items.push(comboG);
  }
  /* Reordena só o SENSHI: tira o Combo G da posição atual (3º na v1)
     e recoloca logo depois do Combo 04, renumerando o sort na ordem
     final — sem colisão e sem mexer na ordem dos demais itens. */
  const senshiItems = s.items.filter((x) => x.storeId === 'senshi')
    .sort((a, b) => (a.sort || 99) - (b.sort || 99));
  senshiItems.splice(senshiItems.indexOf(comboG), 1);
  let anchor = senshiItems.findIndex((x) => x.id === 'senshi_combo04' || x.name === 'Combo 04');
  if (anchor < 0) anchor = senshiItems.findIndex((x) => x.id === 'senshi_combo02' || x.name === 'Combo 02');
  senshiItems.splice(anchor + 1, 0, comboG);
  senshiItems.forEach((it, i) => { it.sort = i + 1; });
  return true;
}

function normalizeState() {
  let dirty = false;
  if (!Array.isArray(state.coupons)) { state.coupons = []; dirty = true; }
  if (!Array.isArray(state.ads)) { state.ads = []; dirty = true; }
  if (!Array.isArray(state.ratings)) { state.ratings = []; dirty = true; }
  if (!Array.isArray(state.supportMessages)) { state.supportMessages = []; dirty = true; }
  for(const st of state.stores||[]) if(!st.city){st.city='Coruripe';dirty=true;}
  if (!Array.isArray(state.couriers)) { state.couriers = []; dirty = true; }
  if (!Array.isArray(state.cashReports)) { state.cashReports = []; dirty = true; }
  if (!Array.isArray(state.cashRegisters)) { state.cashRegisters = []; dirty = true; }
  if (state.settings.deliveryCommissionPct === undefined) {
    state.settings.deliveryCommissionPct = 20; dirty = true; }
  if (state.settings.adPriceHour === undefined) {
    state.settings.adPriceHour = 5; dirty = true; }
  if (state.settings.adPriceDay === undefined) {
    state.settings.adPriceDay = 30; dirty = true; }
  dirty = migrateShowcaseStores(state) || dirty;
  dirty = migrateItalianBox(state) || dirty;
  dirty = restoreSenshiAd(state) || dirty;
  dirty = ensureComboG(state) || dirty;
  // ADMIN_PASSWORD da Vercel manda: se mudou, atualiza a senha do ADM
  if (process.env.ADMIN_PASSWORD && state.settings.adminPasswordHash !== sha(process.env.ADMIN_PASSWORD)) {
    state.settings.adminPasswordHash = sha(process.env.ADMIN_PASSWORD); dirty = true;
  }
  return dirty;
}
async function initDb() {
  if (state) return state;
  if (pool) {
    await dbQuery('CREATE TABLE IF NOT EXISTS cf_state (id INT PRIMARY KEY, data JSONB NOT NULL)');
    const { rows } = await dbQuery('SELECT data FROM cf_state WHERE id = 1');
    if (rows.length) { state = rows[0].data;
      if (normalizeState()) await save(); }
    else { state = seedState(); await save(); }
  } else state = seedState();
  return state;
}
/* A Vercel roda várias instâncias, cada uma com seu `state` em memória.
   Sem recarregar, uma instância velha salva o JSON inteiro por cima e
   apaga o que outra acabou de gravar (pedido feito sumia do ADM e o
   cliente via "Não consegui carregar o pedido", 2026-12-25).
   Por isso toda requisição /api relê o estado do banco antes de agir. */
async function reloadState() {
  if (!pool) return initDb();
  if (!state) return initDb();
  const { rows } = await dbQuery('SELECT data FROM cf_state WHERE id = 1');
  if (rows.length) {
    state = rows[0].data;
    if (normalizeState()) await save();
  }
  return state;
}
async function save() {
  if (!pool) return;
  await dbQuery('INSERT INTO cf_state (id, data) VALUES (1, $1) ON CONFLICT (id) DO UPDATE SET data = $1',
    [JSON.stringify(state)]);
}
/* O estado é um JSON inteiro: duas requisições ao mesmo tempo (poll do
   entregador /me + /offers, poll do ADM, loja marcando pronto) liam a
   mesma cópia velha e a última a salvar apagava o que a outra gravou —
   o entregador ligava o online e o heartbeat do poll seguinte salvava
   por cima com online=false, ou a oferta do pedido pronto sumia do
   banco e nunca aparecia pra ele (2026-12-29). Por isso /api roda UMA
   requisição por vez: fila na instância + advisory lock no Postgres
   entre instâncias da Vercel, do reload até a resposta terminar.

   A primeira versão do lock travou o ADM (tela Pedidos vazia,
   2026-12-29): pg_advisory_lock é lock de SESSÃO, mas o Supabase via
   pooler (Supavisor/PgBouncer em modo transaction) troca a conexão de
   servidor entre queries — o unlock podia cair noutra sessão e o lock
   ficava preso numa conexão do pool, bloqueando todo mundo sem
   timeout. E quem esperava o lock segurava uma conexão do pool
   enquanto quem tinha o lock precisava de OUTRA conexão pra
   reload/save: com várias instâncias esperando, o pool esgotava e
   nem o dono do lock andava (deadlock).

   Correção: a requisição inteira roda numa TRANSAÇÃO numa conexão só —
   BEGIN + pg_advisory_xact_lock (lock morre no COMMIT/ROLLBACK, sem
   unlock manual, e a transação fixa a conexão no pooler), reload e
   save nessa mesma conexão (dbContext/dbQuery), COMMIT antes de
   enviar a resposta. Quem espera o lock segura a própria conexão, mas
   quem tem o lock não precisa de nenhuma outra: anda e libera.
   lock_timeout/statement_timeout/idle_in_transaction (no Pool e
   SET LOCAL) + watchdog abaixo garantem que nada espera pra sempre:
   no pior caso responde 503 e o front tenta de novo, em vez de tela
   vazia carregando. */
let apiQueue = Promise.resolve();
/* Chave NOVA do lock (2026-12-29, home sem lojas/anúncio): a versão
   anterior usava pg_advisory_lock de SESSÃO na chave 727001 e esse lock
   pode ter ficado preso numa conexão do pooler do Supabase — com a
   mesma chave, toda requisição nova esperava o lock_timeout e a home
   ficava só com o card estático "Anuncie aqui" (lojas e anúncio do
   SENSHI vêm da API). Trocar a chave ignora o lock preso sem apagar
   dado nenhum; o xact lock novo morre no COMMIT/ROLLBACK. */
const STATE_LOCK_KEY = 727002;
const ready = (req, res, next) => {
  /* Rotas estáticas não precisam do estado nem do lock: respondem na
     hora mesmo se o banco estiver ocupado. */
  if (req.method === 'GET' && (req.url === '/bairros' || req.url === '/health')) return next();
  let releaseQueue;
  const mine = new Promise((resolve) => { releaseQueue = resolve; });
  const prev = apiQueue;
  apiQueue = prev.then(() => mine);
  prev.then(async () => {
    let released = false;
    const releaseOnce = () => { if (!released) { released = true; releaseQueue(); } };
    if (res.destroyed || res.writableEnded) return releaseOnce(); // cliente já foi embora na fila
    if (!pool) { // memória (teste/local): só a fila da instância
      try { await reloadState(); } catch (e) {
        releaseOnce();
        return res.status(500).json({ error: 'banco indisponível' });
      }
      res.on('finish', releaseOnce);
      res.on('close', releaseOnce);
      return next();
    }
    let client = null;
    try {
      client = await pool.connect();
      await client.query('BEGIN');
      await client.query("SET LOCAL lock_timeout = '7000ms'");
      await client.query("SET LOCAL statement_timeout = '8000ms'");
      await client.query("SET LOCAL idle_in_transaction_session_timeout = '20000ms'");
      await client.query('SELECT pg_advisory_xact_lock($1)', [STATE_LOCK_KEY]);
      await dbContext.run(client, () => reloadState());
    } catch (e) {
      if (client) {
        try { await client.query('ROLLBACK'); client.release(); }
        catch (_) { client.release(true); } // derruba a conexão: lock/transação caem juntos
      }
      releaseOnce();
      if (res.destroyed || res.writableEnded) return;
      // 55P03 = lock_timeout: fila cheia, não é banco fora do ar
      return res.status(e && e.code === '55P03' ? 503 : 500)
        .json({ error: e && e.code === '55P03' ? 'servidor ocupado, tenta de novo' : 'banco indisponível' });
    }
    /* COMMIT antes de mandar a resposta: se o commit falhar, o cliente
       recebe 503 em vez de um "ok" que não gravou. res.end é o funil de
       res.json/res.redirect/res.send do Express. */
    const origEnd = res.end.bind(res);
    let ending = false;
    const watchdog = setTimeout(() => {
      if (ending) return; ending = true;
      client.release(true); // handler travado (ex.: fetch externo sem fim): solta lock e fila
      releaseOnce();
      if (!res.headersSent && !res.destroyed) {
        res.statusCode = 503;
        res.removeHeader('Content-Length'); res.removeHeader('ETag');
        res.setHeader('Content-Type', 'application/json');
        origEnd('{"error":"servidor ocupado, tenta de novo"}');
      }
    }, 30000);
    if (watchdog.unref) watchdog.unref();
    res.end = (...args) => {
      if (ending) return origEnd(...args);
      ending = true;
      clearTimeout(watchdog);
      client.query('COMMIT').then(
        () => { client.release(); releaseOnce(); origEnd(...args); },
        async () => {
          try { await client.query('ROLLBACK'); client.release(); }
          catch (_) { client.release(true); }
          releaseOnce();
          if (res.headersSent || res.destroyed) return origEnd(...args);
          const cb = typeof args[args.length - 1] === 'function' ? args[args.length - 1] : undefined;
          res.statusCode = 503;
          res.removeHeader('Content-Length'); res.removeHeader('ETag');
          res.setHeader('Content-Type', 'application/json');
          origEnd('{"error":"banco indisponível, tenta de novo"}', cb);
        });
      return res;
    };
    res.on('close', async () => {
      if (ending) return; ending = true;
      clearTimeout(watchdog);
      try { await client.query('ROLLBACK'); client.release(); }
      catch (_) { client.release(true); }
      releaseOnce();
    });
    return dbContext.run(client, () => next());
  });
};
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
/* Pagamento no app (Pix/cartão com split) ou dinheiro na entrega: loja
   sem Mercado Pago conectado NÃO recebe pedido em método nenhum, porque
   é o split do próximo Pix/cartão que desconta a comissão acumulada do
   dinheiro. Cartão na entrega continua fora. */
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
/* ---------- cupons (liberados pelo Wesley no ADM) ----------
   Cupom pra trazer pedido extra: desconto em R$ ou % com pedido mínimo
   (ex.: R$5 off acima de R$50), pra todas as lojas ou uma específica.
   O desconto sai do subtotal dos itens (taxa de entrega fora) e a
   comissão do Wesley é calculada sobre o valor COM desconto — o que o
   cliente realmente paga pelos itens. Uso só conta em pedido PAGO. */
/* Comissão da entrega: a taxa que o cliente paga se divide entre o
   Wesley (% configurável no ADM, padrão 20%) e o entregador (o resto,
   líquido pra ele). Split do Mercado Pago é 1:1 (loja + marketplace):
   a comissão total do Wesley (itens + entrega) sai no application_fee;
   a parte do entregador quem paga é o cliente, no fim da corrida
   (Pix pelo QR na tela do entregador ou dinheiro). */
const deliveryCommissionPct = () => {
  const v = Number(state.settings && state.settings.deliveryCommissionPct);
  return Number.isFinite(v) ? Math.max(0, Math.min(90, v)) : 20;
};
/* ---------- dinheiro: comissão acumulada desconta no próximo split ----------
   Ideia do Wesley (2026-12-23): venda em dinheiro, a comissão dele
   (itens + parte da entrega) fica ACUMULADA como saldo da loja; na
   próxima venda Pix/cartão da mesma loja, o application_fee desconta a
   comissão daquele pedido MAIS o acumulado, de uma vez (limitado ao
   total do pagamento; se o acumulado for maior, desconta o que der e o
   resto continua acumulado). O dono nunca paga depois na mão.
   O saldo é derivado dos pedidos (sem campo solto pra dessincronizar):
   - pedido em dinheiro (não recusado) gera comissão acumulada;
   - pedido Pix/cartão guarda em accumulatedCommission quanto do
     acumulado entrou no application_fee dele, com as alocações por
     pedido em dinheiro (FIFO, separando itens/entrega);
   - ao criar o pagamento a alocação fica RESERVADA (outro Pix pendente
     não desconta o mesmo acumulado duas vezes), só vira DESCONTADA
     quando o pagamento aprova; recusado/cancelado libera a reserva e
     estorno/chargeback devolve o valor pro acumulado.
   Pix reservado há muito tempo (expirou e ninguém pagou) libera a
   reserva sozinho pra não travar o saldo pra sempre. */
const orderItemCommission = (o) => money(o.commissionAmount || 0);
const orderDeliveryCommission = (o) => money(o.deliveryCommissionAmount || 0);
const orderOwnCommission = (o) => money(orderItemCommission(o) + orderDeliveryCommission(o));
const isCashOrder = (o) => o.payment === 'dinheiro';
const ACCUMULATED_RESERVATION_MS = 2 * 3600e3; // Pix expira em 30 min; 2h é folga
function accumulatedAllocations(storeId) {
  const list = [];
  for (const o of state.orders || []) {
    if (o.storeId !== storeId || !o.accumulatedCommission) continue;
    const acc = o.accumulatedCommission;
    if (!['reservada', 'descontada'].includes(acc.status)) continue;
    const expiredPix = acc.status === 'reservada' && o.payment === 'pix'
      && o.paymentStatus === 'aguardando_pix'
      && Date.now() - new Date(o.createdAt).getTime() > ACCUMULATED_RESERVATION_MS;
    if (expiredPix) continue;
    for (const a of acc.allocations || [])
      list.push({ ...a, fromOrderId: o.id, status: acc.status });
  }
  return list;
}
/* Saldo da loja: gerado pelo dinheiro, reservado em pagamento pendente,
   já descontado em split aprovado e o que ainda falta descontar
   (remaining; available = o que o próximo Pix/cartão pode descontar).
   remaining negativo = crédito da loja (ex.: dinheiro recusado depois
   de a comissão já ter sido descontada) — abate os próximos acumulados. */
function commissionBalance(storeId) {
  const cash = (state.orders || []).filter((o) => o.storeId === storeId
    && isCashOrder(o) && o.status !== 'recusado');
  const allocs = accumulatedAllocations(storeId);
  const sum = (list, pick) => money(list.reduce((a, x) => a + pick(x), 0));
  const generatedItem = sum(cash, orderItemCommission);
  const generatedDelivery = sum(cash, orderDeliveryCommission);
  const reserved = allocs.filter((a) => a.status === 'reservada');
  const settled = allocs.filter((a) => a.status === 'descontada');
  const reservedItem = sum(reserved, (a) => a.itemAmount || 0);
  const reservedDelivery = sum(reserved, (a) => a.deliveryAmount || 0);
  const settledItem = sum(settled, (a) => a.itemAmount || 0);
  const settledDelivery = sum(settled, (a) => a.deliveryAmount || 0);
  const remainingItem = money(generatedItem - reservedItem - settledItem);
  const remainingDelivery = money(generatedDelivery - reservedDelivery - settledDelivery);
  const remaining = money(remainingItem + remainingDelivery);
  return {
    generated: money(generatedItem + generatedDelivery),
    reserved: money(reservedItem + reservedDelivery),
    settled: money(settledItem + settledDelivery),
    remaining,
    available: Math.max(0, remaining),
    itemAmount: Math.max(0, money(generatedItem - settledItem)), // a descontar (itens, inclui reservado)
    deliveryAmount: Math.max(0, money(generatedDelivery - settledDelivery)), // a descontar (entrega)
    accumulated: Math.max(0, money(generatedItem + generatedDelivery - settledItem - settledDelivery)),
  };
}
/* Reserva até `limit` do acumulado disponível, FIFO pelos pedidos em
   dinheiro mais antigos, separando itens/entrega proporcionalmente em
   cada pedido. Retorna null se não há nada pra descontar. */
function reserveAccumulatedCommission(storeId, limit) {
  let left = money(Math.max(0, limit));
  if (!(left > 0)) return null;
  const allocs = accumulatedAllocations(storeId);
  const usedByCash = {};
  for (const a of allocs) {
    const u = usedByCash[a.orderId] || { item: 0, delivery: 0 };
    u.item = money(u.item + (a.itemAmount || 0));
    u.delivery = money(u.delivery + (a.deliveryAmount || 0));
    usedByCash[a.orderId] = u;
  }
  const allocations = [];
  const cash = [...(state.orders || [])]
    .filter((o) => o.storeId === storeId && isCashOrder(o) && o.status !== 'recusado')
    .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)) || a.number - b.number);
  for (const o of cash) {
    if (!(left > 0)) break;
    const used = usedByCash[o.id] || { item: 0, delivery: 0 };
    const itemLeft = money(Math.max(0, orderItemCommission(o) - used.item));
    const deliveryLeft = money(Math.max(0, orderDeliveryCommission(o) - used.delivery));
    const totalLeft = money(itemLeft + deliveryLeft);
    if (!(totalLeft > 0)) continue;
    const amount = money(Math.min(left, totalLeft));
    let itemAmount = totalLeft > 0 ? money(amount * itemLeft / totalLeft) : 0;
    itemAmount = Math.min(itemAmount, itemLeft, amount);
    let deliveryAmount = money(amount - itemAmount);
    if (deliveryAmount > deliveryLeft) { deliveryAmount = deliveryLeft; itemAmount = money(amount - deliveryAmount); }
    allocations.push({ orderId: o.id, amount, itemAmount, deliveryAmount });
    left = money(left - amount);
  }
  if (!allocations.length) return null;
  return { status: 'reservada',
    amount: money(allocations.reduce((a, x) => a + x.amount, 0)),
    itemAmount: money(allocations.reduce((a, x) => a + x.itemAmount, 0)),
    deliveryAmount: money(allocations.reduce((a, x) => a + x.deliveryAmount, 0)),
    allocations, reservedAt: new Date().toISOString() };
}
const couponCodeNorm = (c) => String(c || '').trim().toUpperCase().replace(/\s+/g, '');
function couponDiscount(coupon, subtotal) {
  const raw = coupon.type === 'percent' ? subtotal * coupon.value / 100 : coupon.value;
  return money(Math.min(raw, subtotal)); // nunca passa do subtotal
}
function validateCoupon(codeRaw, store, subtotal) {
  const code = couponCodeNorm(codeRaw);
  if (!code) return { error: 'digita o código do cupom' };
  const coupon = (state.coupons || []).find((c) => c.code === code);
  if (!coupon || !coupon.active) return { error: 'cupom inválido ou desativado' };
  if (coupon.storeId && coupon.storeId !== store.id)
    return { error: 'esse cupom não vale pra essa loja' };
  if (coupon.expiresAt && new Date(coupon.expiresAt).getTime() < Date.now())
    return { error: 'esse cupom já venceu' };
  if (coupon.maxUses && (coupon.uses || 0) >= coupon.maxUses)
    return { error: 'esse cupom já acabou (limite de usos)' };
  if (subtotal < (coupon.minOrder || 0))
    return { error: 'esse cupom vale em pedido a partir de R$ '
      + Number(coupon.minOrder).toFixed(2).replace('.', ',') + ' (sem a entrega)' };
  const discount = couponDiscount(coupon, subtotal);
  if (!(discount > 0)) return { error: 'cupom sem desconto nesse pedido' };
  return { coupon, discount };
}
/* Conta o uso quando o pagamento aprova (uma vez só, via flag no pedido);
   estorno/chargeback depois devolve o uso. Tentativa recusada não conta. */
function couponCountUse(order, delta) {
  if (!order.couponId) return;
  const coupon = (state.coupons || []).find((c) => c.id === order.couponId);
  if (coupon) coupon.uses = Math.max(0, (coupon.uses || 0) + delta);
}
/* ---------- avaliações e ranking ----------
   Cliente avalia 1–5 estrelas depois do pedido entregue, sem conta,
   uma avaliação por pedido. Nota da loja = média REAL das avaliações;
   sem avaliação, sem nota (nada de nota inventada). Ranking: SENSHI
   sempre no topo; as outras ordenam por nota (mínimo de avaliações pra
   não distorcer), depois quantidade e ordem manual. */
const RATING_MIN_RANK = 3;
function storeRating(storeId) {
  const list = (state.ratings || []).filter((r) => r.storeId === storeId);
  if (!list.length) return { avg: null, count: 0 };
  return { avg: Math.round(list.reduce((a, r) => a + r.stars, 0) / list.length * 10) / 10,
    count: list.length };
}
function rankStores(list) {
  const withRating = list.map((s) => ({ s, r: storeRating(s.id) }));
  const eligible = withRating.filter((x) => x.r.count >= RATING_MIN_RANK)
    .sort((a, b) => b.r.avg - a.r.avg || b.r.count - a.r.count);
  const topId = eligible.length ? eligible[0].s.id : null;
  /* Ordem geral pelo ranking: melhor nota primeiro. Faixas: avaliadas
     com o mínimo (nota confiável), avaliadas com poucas, sem avaliação
     por último (sem nota inventada). SENSHI fica em destaque no topo. */
  const tier = (x) => x.r.count >= RATING_MIN_RANK ? 0 : x.r.count > 0 ? 1 : 2;
  const rest = withRating.filter((x) => x.s.id !== OWNER_STORE_ID).sort((a, b) => {
    if (tier(a) !== tier(b)) return tier(a) - tier(b);
    if (tier(a) < 2 && b.r.avg !== a.r.avg) return b.r.avg - a.r.avg;
    if (tier(a) < 2 && b.r.count !== a.r.count) return b.r.count - a.r.count;
    return (a.s.sort || 99) - (b.s.sort || 99);
  });
  const senshi = withRating.find((x) => x.s.id === OWNER_STORE_ID);
  return [...(senshi ? [senshi] : []), ...rest]
    .map((x) => ({ store: x.s, topRated: x.s.id === topId }));
}
const publicStore = (s, admin, extra) => { const { passwordHash, mp: mpConn, ownerName, claimPassword, ...rest } = s;
  /* claimPassword (senha temporária da loja aguardando dono) SÓ pro ADM,
     pro Wesley repassar; some quando o dono troca a senha. */
  const rating = storeRating(s.id);
  return { ...rest, rating: rating.avg, ratingCount: rating.count,
    topRated: !!(extra && extra.topRated), mustChangePassword: !!s.mustChangePassword,
    ...(admin ? { ownerName: ownerName || '', claimPassword: claimPassword || '',
      adminEditable: adminCanEditStore(s),
      commissionBalance: commissionBalance(s.id) } : {}),
    open: storeOpenNow(s), cashOpen: !!cashRegisterToday(s.id),
    opensAt: s.opensAt || null, closesAt: s.closesAt || null,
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

/* Pix do entregador no fim da corrida (correção do Wesley, 2026-12-29):
   quem paga o entregador é o CLIENTE, na porta — Pix (QR na tela do
   entregador pra cliente escanear) ou dinheiro. Loja/ADM não pagam. */
const pixField=(id,v)=>id+String(v.length).padStart(2,'0')+v;
const normPixKey=(k)=>{k=String(k||'').trim();if(!k)return '';
  if(k.includes('@'))return k.toLowerCase();
  const d=k.replace(/\D/g,'');
  if(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(k))return k.toLowerCase();
  if(d.length===11&&/^[1-9]{2}9/.test(d))return '+55'+d; /* celular */
  if(d.length===13&&d.startsWith('55'))return '+'+d;
  if(d.length===10)return '+55'+d;
  return d||k;};
const normPixText=(t,max)=>(String(t||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'')
  .toUpperCase().replace(/[^A-Z0-9 ]/g,'').trim().slice(0,max)||'ENTREGADOR');
function pixPayload(key,amount,name){
  const gui=pixField('00','br.gov.bcb.pix')+pixField('01',normPixKey(key));
  let p=pixField('00','01')+pixField('26',gui)+pixField('52','0000')
    +pixField('53','986')+pixField('54',Number(amount||0).toFixed(2))
    +pixField('58','BR')+pixField('59',normPixText(name,25))
    +pixField('60','CORURIPE')+pixField('62',pixField('05','***'))+'6304';
  let crc=0xFFFF;
  for(const ch of p){crc^=ch.charCodeAt(0)<<8;
    for(let i=0;i<8;i++)crc=(crc&0x8000)?((crc<<1)^0x1021):(crc<<1),crc&=0xFFFF;}
  return p+crc.toString(16).toUpperCase().padStart(4,'0');}
function pixQrSvg(payload){
  try{const qr=QRCode.create(payload,{errorCorrectionLevel:'M'});
    const n=qr.modules.size,data=qr.modules.data;let rects='';
    for(let y=0;y<n;y++)for(let x=0;x<n;x++)
      if(data[y*n+x])rects+='<rect x="'+(x+2)+'" y="'+(y+2)+'" width="1" height="1"/>';
    return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 '+(n+4)+' '+(n+4)
      +'" width="210" height="210" role="img" aria-label="QR Code Pix do entregador">'
      +'<rect width="100%" height="100%" fill="#fff"/><g fill="#000">'+rects+'</g></svg>';
  }catch(e){return '';}}
/* Pedido sem o QR/copia-e-cola (isso só vai pro cliente que fez o pedido)
   e sem token/CPF do cartão (nunca são salvos). */
const panelOrder = (o) => {
  let out = o.mp ? { ...o, mp: { paymentId: o.mp.paymentId, status: o.mp.status,
    method: o.mp.method || 'pix', paymentMethodId: o.mp.paymentMethodId || null,
    installments: o.mp.installments || null, applicationFee: o.mp.applicationFee } } : { ...o };
  out.usePlatformCourier = storeUsesPlatformCourier(o.storeId);
  const d = o.delivery;
  if (d && d.courierId) {
    const courier = (state && state.couriers || []).find((c) => c.id === d.courierId);
    const pixKey = d.courierPixKey || (courier && courier.pixKey) || '';
    out.delivery = { ...d, courierPixKey: pixKey };
    delete out.delivery.courierPixPayload;
    delete out.delivery.courierPixQrSvg;
  }
  return out; };
const findStore = (id) => state.stores.find((s) => s.id === id);
/* Pedido pronto aciona o entregador sozinho (pedido do Wesley,
   2026-12-29): ao entrar em pronto (ou pular direto pra saiu),
   pedido pago ou em dinheiro já nasce ofertado pros entregadores
   online — sem depender do botão manual, que só existia em
   aceito/preparando e o pedido avançava pra saiu/entregue sem oferta
   nenhuma chegar. Oferta cancelada na mão NÃO reaciona sozinha (a loja
   cancelou por algum motivo; o botão manual volta a chamar). */
const createDeliveryOffer = (o, auto) => {
  o.delivery = { status: 'ofertada', courierId: null, courierName: '',
    courierWhatsapp: '', offeredAt: new Date().toISOString(),
    payoutStatus: 'pendente', paidAt: null, auto: !!auto };
};
/* Opção da loja (painel do parceiro, 2026-12-31): usar ou não o
   entregador da plataforma. Sem o campo (loja antiga) = usa, como
   sempre foi. Desligado = entrega própria: pronto NÃO oferta e o
   botão manual não chama; a loja marca saiu/entregue na mão. */
const storeUsesPlatformCourier = (storeId) => {
  const s = findStore(storeId);
  return !s || s.usePlatformCourier !== false;
};
const offerCourierIfReady = (o) => {
  if (!storeUsesPlatformCourier(o.storeId)) return false;
  if (!['pronto', 'saiu'].includes(o.status)) return false;
  if (o.paymentStatus !== 'pago' && !isCashOrder(o)) return false;
  if (o.delivery) return false;
  createDeliveryOffer(o, true);
  return true;
};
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
  const acc = order.accumulatedCommission;
  if (status === 'approved') { order.paymentStatus = 'pago'; order.paidAt = order.paidAt || new Date().toISOString();
    offerCourierIfReady(order); // já estava pronto/saiu esperando pagar: oferta sai agora
    if (order.couponId && !order.couponCounted) { order.couponCounted = true; couponCountUse(order, 1); }
    /* Só agora o acumulado do dinheiro baixa de verdade. */
    if (acc && acc.status === 'reservada') { acc.status = 'descontada'; acc.settledAt = new Date().toISOString(); } }
  else if (['rejected', 'cancelled'].includes(status)) { order.paymentStatus = 'pagamento_recusado';
    if (acc && acc.status === 'reservada') { acc.status = 'liberada'; acc.releasedAt = new Date().toISOString(); } }
  else if (['refunded', 'charged_back'].includes(status)) { order.paymentStatus = 'estornado';
    if (order.couponId && order.couponCounted) { order.couponCounted = false; couponCountUse(order, -1); }
    /* Estorno devolve o acumulado: volta a descontar no próximo split. */
    if (acc && ['reservada', 'descontada'].includes(acc.status)) {
      acc.status = 'devolvida'; acc.returnedAt = new Date().toISOString(); } }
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

/* ---------- anúncios (espaço na home que o Wesley vende) ----------
   Só anúncio dele, criado no ADM: foto (link da imagem), título, texto
   curto e destino — uma loja do app OU um link (WhatsApp/site). Sem
   rede externa (AdSense etc.). Na home aparece em carrossel abaixo das
   categorias; sem anúncio ativo, nada aparece. Preço aprovado pelo
   Wesley (2026-12-23): R$5 por hora e R$30 por dia, editável no ADM
   (aba Anúncios); a home mostra o valor atual no card "Anuncie aqui"
   e o botão abre o WhatsApp dele com o plano escolhido. Anúncio pode
   ter duração (horas ou dias) e sai do ar sozinho quando vencer. */
const adPrices = () => {
  const h = Number(state.settings && state.settings.adPriceHour);
  const d = Number(state.settings && state.settings.adPriceDay);
  return { hour: Number.isFinite(h) && h >= 0 ? money(h) : 5,
    day: Number.isFinite(d) && d >= 0 ? money(d) : 30 };
};
const adExpired = (a) => !!(a && a.expiresAt && Date.parse(a.expiresAt) <= Date.now());
const sortAds = (list) => [...list].sort((a, b) =>
  ((a.sort ?? 999) - (b.sort ?? 999))
  || String(a.createdAt || '').localeCompare(String(b.createdAt || '')));
/* Link colado pelo Wesley: aceita https://, www., wa.me e até o número
   do WhatsApp solto (vira wa.me). Recusa javascript:/data: e afins. */
function normalizeAdLink(raw) {
  const v = String(raw || '').trim();
  if (!v) return '';
  if (/^\/(?!\/)/.test(v)) return v.slice(0, 300); // caminho do próprio app
  const digits = v.replace(/\D/g, '');
  if (/^[\d\s()+.-]+$/.test(v) && digits.length >= 10 && digits.length <= 13)
    return 'https://wa.me/' + (digits.length <= 11 ? '55' + digits : digits);
  const withProto = /^https?:\/\//i.test(v) ? v : 'https://' + v;
  try {
    const u = new URL(withProto);
    if (!['http:', 'https:'].includes(u.protocol) || !u.hostname.includes('.')) return null;
    return withProto.slice(0, 300);
  } catch (e) { return null; }
}
function parseAd(b, current) {
  const base = current || {};
  const title = String(b.title !== undefined ? b.title : (base.title || '')).trim().slice(0, 80);
  if (!title) return { error: 'bota o título do anúncio' };
  const text = String(b.text !== undefined ? b.text : (base.text || '')).trim().slice(0, 140);
  let image = b.image !== undefined ? String(b.image || '').trim() : (base.image || '');
  if (image) {
    image = normalizeAdLink(image);
    if (!image) return { error: 'link da foto inválido (cola o endereço da imagem, começando com https://)' };
  }
  const storeId = b.storeId !== undefined ? (b.storeId || null) : (base.storeId || null);
  if (storeId && !findStore(storeId)) return { error: 'loja do anúncio não encontrada' };
  let link = '';
  if (!storeId) {
    link = normalizeAdLink(b.link !== undefined ? b.link : (base.link || ''));
    if (link === null) return { error: 'link de destino inválido (cola o WhatsApp ou o site, ex.: wa.me/5582999999999)' };
    if (!link) return { error: 'escolhe a loja do anúncio ou cola o link de destino (WhatsApp/site)' };
  }
  let sort = b.sort !== undefined ? b.sort : base.sort;
  sort = (sort === null || sort === '' || sort === undefined) ? null : parseInt(sort, 10);
  if (sort !== null && !(sort >= 0 && sort <= 999)) return { error: 'ordem do anúncio inválida (0 a 999, menor aparece primeiro)' };
  /* Duração opcional (horas ou dias): vira expiresAt e o anúncio sai
     do ar sozinho ao vencer. Editar sem mudar a duração mantém o
     vencimento original (não renova sem querer); mudar a duração
     conta de agora; limpar a duração deixa sem prazo. expiresAt
     direto (só ADM) também vale, pra ajustar um vencimento na mão. */
  let durationValue = base.durationValue ?? null;
  let durationUnit = base.durationUnit || '';
  let expiresAt = base.expiresAt || null;
  if (b.expiresAt !== undefined) {
    if (!b.expiresAt) { durationValue = null; durationUnit = ''; expiresAt = null; }
    else {
      const t = Date.parse(b.expiresAt);
      if (!Number.isFinite(t)) return { error: 'data de vencimento do anúncio inválida' };
      expiresAt = new Date(t).toISOString();
    }
  } else if (b.durationValue !== undefined || b.durationUnit !== undefined) {
    const unit = String(b.durationUnit !== undefined ? (b.durationUnit || '') : durationUnit);
    const raw = b.durationValue !== undefined ? b.durationValue : durationValue;
    const value = (raw === null || raw === '' || raw === undefined) ? null : Number(raw);
    if (!unit && value === null) { durationValue = null; durationUnit = ''; expiresAt = null; }
    else {
      if (!['horas', 'dias'].includes(unit))
        return { error: 'duração do anúncio inválida (escolhe horas ou dias)' };
      if (!Number.isFinite(value) || value <= 0 || value > (unit === 'horas' ? 24 * 365 : 365))
        return { error: 'duração do anúncio inválida (quantidade maior que zero)' };
      if (!(value === durationValue && unit === durationUnit && expiresAt))
        expiresAt = new Date(Date.now() + value * (unit === 'horas' ? 3600e3 : 86400e3)).toISOString();
      durationValue = value; durationUnit = unit;
    }
  }
  return { title, text, image, link, storeId, sort, durationValue, durationUnit, expiresAt };
}
const publicAd = (a) => ({ id: a.id, title: a.title, text: a.text || '',
  image: a.image || '', link: a.link || '', storeId: a.storeId || null,
  sort: a.sort ?? null, active: !!a.active,
  durationValue: a.durationValue ?? null, durationUnit: a.durationUnit || '',
  expiresAt: a.expiresAt || null, expired: adExpired(a),
  storeName: a.storeId ? ((findStore(a.storeId) || {}).name || a.storeId) : '' });

// ---------- público ----------
app.get('/api/health', (req, res) => res.json({ ok: true, app: 'coruripe-food', db: pool ? 'postgres' : 'memoria' }));
app.get('/api/bairros', (req, res) => res.json(BAIRROS));
/* Anúncios ativos da home, em ordem; anúncio de loja apagada ou
   vencido (duração acabou) não sai — sai do ar sozinho. */
app.get('/api/ads', (req, res) => res.json(sortAds((state.ads || [])
  .filter((a) => a.active && !adExpired(a) && (!a.storeId || findStore(a.storeId)))).map(publicAd)));
/* Preço atual do anúncio pro card "Anuncie aqui" da home. */
app.get('/api/ads/prices', (req, res) => res.json(adPrices()));
app.get('/api/stores', (req, res) => res.json(
  rankStores(state.stores).map((x) => publicStore(x.store, false, x))));

/* Cadastro público: qualquer dono cadastra a própria loja sozinho.
   Nasce PENDENTE (pendingOwner/EM BREVE, sem pedido) até o Wesley
   aprovar/ativar no ADM — protege contra cadastro falso. Comissão
   padrão 7%. Dono já entra no painel /loja com a senha que criou,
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
  const city=['Coruripe','Penedo','Arapiraca'].includes(b.city)?b.city:'Coruripe';
  const store = { id, name, category, emoji, city, description: '', ownerName,
    whatsapp, pixKey: String(b.pixKey || '').trim().slice(0, 120),
    commissionPct: 7, deliveryTime: '30-45 min', rating: null, image: '',
    usePlatformCourier: true,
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


/* Entrega por distância: R$1,50/km da loja até o destino, mínimo R$5.
   Endereço -> mapa (Nominatim) -> rota de rua (OSRM). Se o mapa não
   achar o endereço, volta pra taxa fixa do bairro (não trava o pedido). */
const DELIVERY_PER_KM = 1.5, DELIVERY_MIN = 5;
const geoCache = new Map();
async function geocode(q){
  const key=q.toLowerCase();
  if(geoCache.has(key))return geoCache.get(key);
  let out=null;
  try{
    const r=await fetch('https://nominatim.openstreetmap.org/search?format=json&limit=1&q='+encodeURIComponent(q),
      {headers:{'User-Agent':'coruripe-food/1.0'},signal:AbortSignal.timeout(2500)});
    const d=await r.json();
    if(d&&d[0])out={lat:parseFloat(d[0].lat),lon:parseFloat(d[0].lon)};
  }catch(e){}
  geoCache.set(key,out);return out;
}
const PINDORAMA={lat:-10.1504271,lon:-36.3316637};
async function storeCoords(store){
  if(store.id==='senshi')return PINDORAMA;
  if(store.lat&&store.lon)return{lat:store.lat,lon:store.lon};
  if(!store.address)return PINDORAMA;
  const c=await geocode(store.address+', Coruripe, Alagoas, Brasil');
  // endereço que o mapa joga longe da região não vale: volta pra Pindorama
  if(c&&Math.abs(c.lat-PINDORAMA.lat)<0.25&&Math.abs(c.lon-PINDORAMA.lon)<0.25){
    store.lat=c.lat;store.lon=c.lon;return c;}
  return PINDORAMA;
}
async function deliveryQuote(store,address,bairro){
  if(process.env.DELIVERY_GEOCODE==='off')return{fee:Math.max(DELIVERY_MIN,BAIRROS[bairro]??DELIVERY_MIN),km:null,byDistance:false};
  const fallback={fee:Math.max(DELIVERY_MIN,BAIRROS[bairro]??DELIVERY_MIN),km:null,byDistance:false};
  try{
    const from=await storeCoords(store);
    const to=await geocode(`${address}, ${bairro}, Coruripe, Alagoas, Brasil`)
      ||await geocode(`${bairro}, Coruripe, Alagoas, Brasil`);
    if(!from||!to)return fallback;
    const r=await fetch(`https://router.project-osrm.org/route/v1/driving/${from.lon},${from.lat};${to.lon},${to.lat}?overview=false`,
      {signal:AbortSignal.timeout(2500)});
    const d=await r.json();
    const meters=d&&d.routes&&d.routes[0]&&d.routes[0].distance;
    if(!meters)return fallback;
    const km=Math.round(meters/100)/10;
    return {fee:Math.max(DELIVERY_MIN,money(km*DELIVERY_PER_KM)),km,byDistance:true};
  }catch(e){return fallback;}
}
app.get('/api/delivery/quote', async (req,res)=>{
  const store=findStore(req.query.storeId);
  if(!store)return res.status(404).json({error:'loja não encontrada'});
  const bairro=String(req.query.bairro||'');
  if(!(bairro in BAIRROS))return res.status(400).json({error:'escolha o bairro'});
  res.json(await deliveryQuote(store,String(req.query.address||'').slice(0,200),bairro));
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
  if (!['pix', 'cartao_credito', 'dinheiro'].includes(b.payment))
    return res.status(400).json({ error: 'pagamento no Pix, cartão de crédito no app ou dinheiro na entrega — cartão na entrega não é aceito' });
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
    return res.status(400).json({ error: 'essa loja ainda não liberou pagamento no app — ela precisa conectar o Mercado Pago pra receber pedidos, inclusive em dinheiro' });
  const useMp = b.payment === 'pix';
  const useCard = b.payment === 'cartao_credito';
  const useCash = b.payment === 'dinheiro';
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
  const quote = await deliveryQuote(store, String(b.address).slice(0,200), b.bairro);
  const deliveryFee = quote.fee;
  /* Cupom (opcional): servidor valida tudo de novo aqui — código, loja,
     validade, mínimo e limite. Inválido = erro claro, sem criar pedido
     (cliente tira o cupom e pede normal). Desconto só nos itens. */
  let coupon = null, discount = 0;
  if (couponCodeNorm(b.couponCode)) {
    const v = validateCoupon(b.couponCode, store, subtotal);
    if (v.error) return res.status(400).json({ error: v.error, couponError: true });
    coupon = v.coupon; discount = v.discount;
  }
  const itemsTotal = money(subtotal - discount);
  const delivPct = deliveryCommissionPct();
  const deliveryCommissionAmount = money(deliveryFee * delivPct / 100);
  const courierAmount = money(deliveryFee - deliveryCommissionAmount);
  const total = money(itemsTotal + deliveryFee);
  /* Troco do dinheiro: opcional; se informar, tem que cobrir o total. */
  let changeFor = null;
  if (useCash && b.changeFor !== undefined && b.changeFor !== null && b.changeFor !== '') {
    changeFor = money(String(b.changeFor).replace(',', '.'));
    if (!Number.isFinite(changeFor) || changeFor < total || changeFor > 10000)
      return res.status(400).json({ error: 'troco inválido — informa um valor maior ou igual ao total do pedido' });
  }
  /* Comissão sobre o que o cliente realmente paga pelos itens (com
     desconto), nunca maior que o total do pedido. */
  const commissionAmount = Math.min(money(itemsTotal * store.commissionPct / 100), total);
  const order = {
    id: uid('ped'), number: ++state.orderSeq, storeId: store.id, storeName: store.name,
    customerName: String(b.customerName).slice(0, 80), whatsapp: String(b.whatsapp).replace(/\D/g, '').slice(0, 15),
    address: String(b.address).slice(0, 200), bairro: b.bairro, reference: String(b.reference || '').slice(0, 120),
    payment: b.payment, changeFor,
    items: lines, subtotal, discount, couponId: coupon ? coupon.id : null,
    couponCode: coupon ? coupon.code : '', couponCounted: false,
    deliveryFee, deliveryKm: quote.km, total,
    commissionPct: store.commissionPct, commissionAmount,
    deliveryCommissionPct: delivPct, deliveryCommissionAmount, courierAmount,
    /* Dinheiro: comissão (itens + entrega) acumula pra descontar no
       próximo Pix/cartão. Pix/cartão: accumulatedCommission guarda
       quanto do acumulado entrou no application_fee deste pedido. */
    cashCommissionAmount: useCash ? money(commissionAmount + deliveryCommissionAmount) : 0,
    accumulatedCommission: null,
    delivery: null, // entregador: preenchido quando a loja chama
    status: 'recebido', createdAt: new Date().toISOString(),
    paymentStatus: useCash ? 'na_entrega' : useMp ? 'aguardando_pix' : 'aguardando_cartao',
  };
  state.orders.push(order);
  if (useCash && coupon) { order.couponCounted = true; couponCountUse(order, 1); }
  if (useMp || useCard) {
    try {
      const token = await mpSellerToken(store);
      const ownFee = money(order.commissionAmount + order.deliveryCommissionAmount);
      /* Desconta as duas de uma vez: comissão deste pedido + acumulado
         do dinheiro, limitado ao total (o resto continua acumulado).
         Fica reservado até aprovar; recusado libera, estorno devolve. */
      const balance = commissionBalance(store.id);
      order.accumulatedCommission = reserveAccumulatedCommission(store.id,
        Math.min(balance.available, Math.max(0, money(order.total - ownFee))));
      const totalFee = money(ownFee + (order.accumulatedCommission
        ? order.accumulatedCommission.amount : 0));
      if (useMp) {
        const pay = await mp.createPixPayment({ sellerToken: token, amount: order.total,
          applicationFee: totalFee,
          description: 'Coruripe Food pedido #' + order.number + ' - ' + store.name,
          externalReference: order.id, payerEmail });
        order.mp = { paymentId: pay.paymentId, status: pay.status, method: 'pix',
          applicationFee: totalFee, qrCode: pay.qrCode,
          qrCodeBase64: pay.qrCodeBase64, ticketUrl: pay.ticketUrl };
        mpApplyPaymentStatus(order, pay.status);
      } else {
        const pay = await mp.createCardPayment({ sellerToken: token, amount: order.total,
          applicationFee: totalFee,
          description: 'Coruripe Food pedido #' + order.number + ' - ' + store.name,
          externalReference: order.id, payerEmail, cardToken: cardData.token,
          paymentMethodId: cardData.paymentMethodId, issuerId: cardData.issuerId,
          identification: cardData.identification });
        order.mp = { paymentId: pay.paymentId, status: pay.status, method: 'card',
          paymentMethodId: cardData.paymentMethodId, installments: 1,
          applicationFee: totalFee };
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
    storePixKey: '', // sem Pix manual: Pix só dentro do app
    cash: useCash ? { changeFor: order.changeFor,
      commissionAccumulated: commissionBalance(store.id).accumulated } : null,
    pix: order.mp && order.mp.method === 'pix' ? { qrCode: order.mp.qrCode, qrCodeBase64: order.mp.qrCodeBase64,
      ticketUrl: order.mp.ticketUrl, paymentStatus: order.paymentStatus } : null,
    card: order.mp && order.mp.method === 'card' ? { status: order.mp.status,
      paymentStatus: order.paymentStatus, installments: 1 } : null });
});
app.get('/api/orders/:id', (req, res) => {
  const o = state.orders.find((x) => x.id === req.params.id);
  if (!o) return res.status(404).json({ error: 'pedido não encontrado' });
  res.json({ id: o.id, number: o.number, storeId: o.storeId, storeName: o.storeName, status: o.status,
    payment: o.payment, changeFor: o.changeFor || null,
    paymentStatus: o.paymentStatus || 'na_entrega', total: o.total, createdAt: o.createdAt,
    discount: o.discount || 0, couponCode: o.couponCode || '',
    rated: !!o.ratingId, canRate: o.status === 'entregue' && !o.ratingId,
    deliveryStatus: o.delivery ? o.delivery.status : null,
    courierName: o.delivery ? (o.delivery.courierName || '') : '' });
});
/* Preview do cupom no checkout: calcula o subtotal pelos itens reais do
   cardápio (nunca confia no valor que o cliente manda). O pedido valida
   tudo de novo ao criar. Limite simples anti-chute de código. */
const couponHits = new Map();
app.post('/api/coupons/validate', (req, res) => {
  const ip = req.ip || 'sem-ip';
  const now = Date.now();
  const hits = (couponHits.get(ip) || []).filter((t) => now - t < 3600e3);
  if (hits.length >= 60) return res.status(429).json({ error: 'muitas tentativas de cupom, espera um pouco' });
  hits.push(now); couponHits.set(ip, hits);
  const b = req.body || {};
  const store = findStore(b.storeId);
  if (!store) return res.status(404).json({ error: 'loja não encontrada' });
  if (!Array.isArray(b.items) || !b.items.length) return res.status(400).json({ error: 'carrinho vazio' });
  let subtotal = 0;
  for (const it of b.items) {
    const item = state.items.find((i) => i.id === it.id && i.storeId === store.id);
    const qty = Math.max(1, Math.min(50, parseInt(it.qty, 10) || 1));
    if (!item || !item.available) return res.status(400).json({ error: 'item indisponível no carrinho' });
    subtotal += item.price * qty;
  }
  subtotal = money(subtotal);
  const v = validateCoupon(b.code, store, subtotal);
  if (v.error) return res.status(400).json({ error: v.error, couponError: true });
  res.json({ ok: true, code: v.coupon.code, discount: v.discount, subtotal,
    itemsTotal: money(subtotal - v.discount) });
});
/* Avaliar a loja: só pedido entregue, uma vez por pedido, sem conta —
   o link/id do pedido é a chave. Estrelas 1–5 + comentário opcional. */
app.post('/api/orders/:id/rating', async (req, res) => {
  const o = state.orders.find((x) => x.id === req.params.id);
  if (!o) return res.status(404).json({ error: 'pedido não encontrado' });
  const stars = Number((req.body || {}).stars);
  if (!Number.isInteger(stars) || stars < 1 || stars > 5)
    return res.status(400).json({ error: 'avalia de 1 a 5 estrelas' });
  if (o.status !== 'entregue')
    return res.status(400).json({ error: 'só dá pra avaliar depois que o pedido for entregue' });
  if (o.ratingId) return res.status(409).json({ error: 'esse pedido já foi avaliado' });
  const rating = { id: uid('aval'), orderId: o.id, orderNumber: o.number,
    storeId: o.storeId, stars,
    comment: String((req.body || {}).comment || '').trim().slice(0, 200),
    customerName: String(o.customerName || '').trim().split(/\s+/)[0] || '',
    createdAt: new Date().toISOString() };
  state.ratings = state.ratings || [];
  state.ratings.push(rating);
  o.ratingId = rating.id;
  await save();
  const agg = storeRating(o.storeId);
  res.status(201).json({ ok: true, rating: { stars, comment: rating.comment },
    storeRating: agg.avg, ratingCount: agg.count });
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
/* Caixa do dia da loja (pedido do Wesley, 2026-12-25): resumo dos
   pedidos de hoje (fuso America/Maceio) por forma de pagamento e
   fechamento que salva o relatório do dia e fecha a loja. Pedido
   recusado, pagamento recusado/estornado e Pix/cartão aguardando
   não entram na venda. */
function dateMaceio(date) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Maceio',
    year: 'numeric', month: '2-digit', day: '2-digit' }).format(date || new Date());
}
function cashSummary(storeId, date) {
  const day = date || dateMaceio();
  const orders = state.orders.filter((o) => o.storeId === storeId
    && dateMaceio(new Date(o.createdAt)) === day
    && o.status !== 'recusado'
    && !['pagamento_recusado', 'estornado', 'aguardando_pix', 'aguardando_cartao'].includes(o.paymentStatus));
  const sum = (list, f) => money(list.reduce((a, o) => a + f(o), 0));
  const byPay = (p) => orders.filter((o) => o.payment === p);
  return { date: day, orders: orders.length,
    total: sum(orders, (o) => o.total),
    itemsTotal: sum(orders, (o) => (o.subtotal || 0) - (o.discount || 0)),
    deliveryFees: sum(orders, (o) => o.deliveryFee || 0),
    pix: { count: byPay('pix').length, total: sum(byPay('pix'), (o) => o.total) },
    card: { count: byPay('cartao_credito').length, total: sum(byPay('cartao_credito'), (o) => o.total) },
    cash: { count: byPay('dinheiro').length, total: sum(byPay('dinheiro'), (o) => o.total) },
    commission: sum(orders, (o) => (o.commissionAmount || 0) + (o.deliveryCommissionAmount || 0)),
    accumulatedCommission: commissionBalance(storeId).accumulated };
}
/* Registro do caixa de hoje: aberto enquanto closedAt for nulo,
   igual ao ADM do SENSHI. */
function cashRegisterToday(storeId) {
  if (!state || !Array.isArray(state.cashRegisters)) return null;
  const day = dateMaceio();
  return [...state.cashRegisters].reverse()
    .find((r) => r.storeId === storeId && r.date === day && !r.closedAt) || null;
}
function openCashRegister(storeId, openingAmount) {
  state.cashRegisters = state.cashRegisters || [];
  let reg = cashRegisterToday(storeId);
  if (!reg) {
    reg = { id: uid('caixa'), storeId, date: dateMaceio(),
      openingAmount: money(openingAmount || 0),
      openedAt: new Date().toISOString(), closedAt: null };
    state.cashRegisters.push(reg);
  }
  return reg;
}
function closeCashRegister(storeId) {
  const report = { ...cashSummary(storeId), closedAt: new Date().toISOString() };
  state.cashReports = state.cashReports || [];
  state.cashReports = state.cashReports.filter((r) => !(r.storeId === storeId && r.date === report.date));
  state.cashReports.push({ id: uid('relatorio'), storeId, ...report });
  const reg = cashRegisterToday(storeId);
  if (reg) { reg.closedAt = report.closedAt; reg.report = report; }
  return report;
}
app.get('/api/panel/cash', needStoreOrAdmin, (req, res) => {
  const id = req.auth.role === 'store' ? req.auth.storeId : req.query.storeId;
  const s = findStore(id);
  if (!s) return res.status(404).json({ error: 'loja não encontrada' });
  const reports = (state.cashReports || []).filter((r) => r.storeId === id).slice(-30).reverse();
  const reg = cashRegisterToday(id);
  const qdate=/^\d{4}-\d{2}-\d{2}$/.test(req.query.date||'')?req.query.date:null;
  res.json({ today: cashSummary(id), day: qdate?cashSummary(id,qdate):null, open: storeOpenNow(s), reports,
    register: reg ? { open: true, openingAmount: reg.openingAmount, openedAt: reg.openedAt }
      : { open: false } });
});
app.post('/api/panel/cash/open', needStoreOrAdmin, async (req, res) => {
  const id = req.auth.role === 'store' ? req.auth.storeId : (req.body || {}).storeId;
  const s = findStore(id);
  if (!s) return res.status(404).json({ error: 'loja não encontrada' });
  if (blockAdminEdit(req, res, s)) return;
  const openingAmount = money(String((req.body || {}).openingAmount ?? '0').replace(',', '.'));
  if (!Number.isFinite(openingAmount) || openingAmount < 0 || openingAmount > 100000)
    return res.status(400).json({ error: 'valor inicial inválido' });
  const reg = openCashRegister(id, openingAmount);
  s.open = true; s.manualOverride = true;
  await save();
  res.json({ register: { open: true, openingAmount: reg.openingAmount, openedAt: reg.openedAt },
    store: publicStore(s) });
});
app.post('/api/panel/cash/close', needStoreOrAdmin, async (req, res) => {
  const id = req.auth.role === 'store' ? req.auth.storeId : (req.body || {}).storeId;
  const s = findStore(id);
  if (!s) return res.status(404).json({ error: 'loja não encontrada' });
  if (blockAdminEdit(req, res, s)) return;
  const report = closeCashRegister(id);
  s.open = false; s.manualOverride = false;
  await save();
  res.json({ report, store: publicStore(s) });
});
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
  /* Saiu pra entrega só depois que o entregador aceitar E retirar:
     quem marca é ele ao coletar (passo coletada põe o pedido em saiu).
     A loja não adianta essa etapa na mão. */
  if (req.body.status === 'saiu' && storeUsesPlatformCourier(o.storeId)
      && !['coletada', 'chegou', 'entregue'].includes(o.delivery && o.delivery.status))
    return res.status(400).json({ error: 'Saiu pra entrega só depois que o entregador aceitar e retirar o pedido' });
  const wasRefused = o.status === 'recusado';
  o.status = req.body.status;
  offerCourierIfReady(o); // pronto/saiu: entregador acionado automaticamente
  /* Dinheiro recusado pela loja não gera comissão acumulada (o saldo é
     derivado e ignora recusado) e devolve o uso do cupom; se voltar
     atrás, conta de novo. */
  if (isCashOrder(o) && o.couponId) {
    if (o.status === 'recusado' && o.couponCounted) { o.couponCounted = false; couponCountUse(o, -1); }
    else if (wasRefused && o.status !== 'recusado' && !o.couponCounted) {
      o.couponCounted = true; couponCountUse(o, 1); }
  }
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
  else { s.manualOverride = open; s.open = open;
    if (s.id === OWNER_STORE_ID) { if (open) openCashRegister(s.id, 0); else closeCashRegister(s.id); } }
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
  res.json({ ...publicStore(s), ownerName: s.ownerName || '',
    commissionBalance: commissionBalance(s.id) });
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
  if (b.usePlatformCourier !== undefined) {
    if (b.usePlatformCourier !== true && b.usePlatformCourier !== false)
      return res.status(400).json({ error: 'informe se quer usar o entregador da plataforma' });
    s.usePlatformCourier = b.usePlatformCourier;
  }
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

/* Suporte no painel: loja escreve, cai no ADM do Wesley (chefe ajuda a
   responder). Sem expor número pessoal. */
app.get('/api/panel/support', needStoreOrAdmin, (req,res)=>{
  const id=panelStoreId(req);
  res.json((state.supportMessages||[]).filter(m=>m.storeId===id).slice(-50));
});
app.post('/api/panel/support', needStoreOrAdmin, async (req,res)=>{
  const s=findStore(panelStoreId(req)); if(!s) return res.status(404).json({error:'loja não encontrada'});
  const text=String((req.body||{}).text||'').trim().slice(0,1000);
  if(text.length<2) return res.status(400).json({error:'escreve sua mensagem'});
  const m={id:uid('sup'),storeId:s.id,storeName:s.name,from:'loja',text,at:new Date().toISOString(),readByAdmin:false};
  state.supportMessages.push(m); await save(); res.json(m);
});
app.get('/api/admin/support', needAdmin, (req,res)=>{
  res.json([...(state.supportMessages||[])].slice(-100).reverse());
});
app.post('/api/admin/support/:storeId', needAdmin, async (req,res)=>{
  const s=findStore(req.params.storeId); if(!s) return res.status(404).json({error:'loja não encontrada'});
  const text=String((req.body||{}).text||'').trim().slice(0,1000);
  if(text.length<2) return res.status(400).json({error:'escreve a resposta'});
  state.supportMessages.forEach(m=>{if(m.storeId===s.id)m.readByAdmin=true;});
  const m={id:uid('sup'),storeId:s.id,storeName:s.name,from:'suporte',text,at:new Date().toISOString(),readByAdmin:true};
  state.supportMessages.push(m); await save(); res.json(m);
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

/* Avaliações recentes: dono vê as da loja dele (com a nota média);
   token de ADM vê as de todas (ou de uma loja via ?storeId=). */
app.get('/api/panel/ratings', needStoreOrAdmin, (req, res) => {
  let list = [...(state.ratings || [])].reverse();
  if (req.auth.role === 'store') list = list.filter((r) => r.storeId === req.auth.storeId);
  else if (req.query.storeId) list = list.filter((r) => r.storeId === req.query.storeId);
  const storeId = req.auth.role === 'store' ? req.auth.storeId : req.query.storeId;
  const agg = storeId ? storeRating(storeId) : { avg: null, count: list.length };
  res.json({ avg: agg.avg, count: agg.count,
    ratings: list.slice(0, 50).map((r) => ({ ...r,
      storeName: (findStore(r.storeId) || {}).name || '' })) });
});
app.get('/api/panel/mp/status', needStoreOrAdmin, (req, res) => {
  const id = req.auth.role === 'store' ? req.auth.storeId : req.query.storeId;
  const s = findStore(id);
  if (!s) return res.status(404).json({ error: 'loja não encontrada' });
  res.json({ configured: mp.configured(), connected: !!(s.mp && s.mp.accessToken),
    cardConfigured: mp.cardConfigured(),
    commissionBalance: commissionBalance(s.id),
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

// ---------- entregadores da plataforma ----------
/* App do entregador (/entregador), igual ao do SENSHI: cadastro próprio,
   online/offline, loja chama pra pedido pago/pronto, oferta vai pros
   online e quem aceitar primeiro fica. Na oferta ele vê loja, bairro/
   endereço resumido e quanto ELE recebe (líquido, já sem a comissão da
   entrega do Wesley) — não vê itens nem valor do pedido. No fim da
   corrida quem paga ele é o cliente: Pix pelo QR na tela dele ou
   dinheiro; confirmar o pagamento finaliza e soma no ganho do dia. */
const needCourier = (req, res, next) => {
  const p = auth(req, ['courier']);
  if (!p) return res.status(401).json({ error: 'login do entregador necessário' });
  const courier = (state.couriers || []).find((c) => c.id === p.storeId);
  if (!courier || courier.active === false)
    return res.status(401).json({ error: 'entregador não encontrado ou desativado' });
  req.courier = courier; next();
};
const courierOnlineNow = (c) => !!c.online
  && Date.now() - new Date(c.lastSeenAt || 0).getTime() < 2 * 60000;
function courierEarnings(courierId) {
  const done = state.orders.filter((o) => o.delivery
    && o.delivery.courierId === courierId && o.delivery.status === 'entregue');
  const dayBrt = (iso) => new Date(iso).toLocaleDateString('en-CA', { timeZone: 'America/Maceio' });
  const today = dayBrt(new Date().toISOString());
  const sum = (list) => money(list.reduce((a, o) => a + (o.courierAmount || 0), 0));
  const doneToday = done.filter((o) => o.delivery.deliveredAt && dayBrt(o.delivery.deliveredAt) === today);
  return { deliveries: done.length, todayDeliveries: doneToday.length,
    today: sum(doneToday),
    total: sum(done),
    pending: sum(done.filter((o) => o.delivery.payoutStatus !== 'pago')),
    received: sum(done.filter((o) => o.delivery.payoutStatus === 'pago')) };
}
const publicCourier = (c, admin) => ({ id: c.id, name: c.name, whatsapp: c.whatsapp,
  photo: c.photo || '', pixKey: c.pixKey || '', online: courierOnlineNow(c),
  active: c.active !== false, createdAt: c.createdAt,
  earnings: courierEarnings(c.id),
  currentOrderId: (state.orders.find((o) => o.delivery && o.delivery.courierId === c.id
    && ['aceita', 'coletada', 'chegou'].includes(o.delivery.status)) || {}).id || null });
const offerView = (o) => { const store = findStore(o.storeId) || {};
  return { orderId: o.id, number: o.number, storeName: o.storeName,
    storeAddress: store.address || '', bairro: o.bairro,
    addressResumo: String(o.address || '').split(',')[0].trim(),
    courierAmount: o.courierAmount || 0, offeredAt: o.delivery.offeredAt }; };
const deliveryView = (o) => { const d = o.delivery;
  const courier = (state.couriers || []).find((c) => c.id === d.courierId);
  const pixKey = d.courierPixKey || (courier && courier.pixKey) || '';
  const view = { orderId: o.id, number: o.number, storeName: o.storeName,
    storeAddress: (findStore(o.storeId) || {}).address || '',
    storeWhatsapp: (findStore(o.storeId) || {}).whatsapp || '',
    customerName: o.customerName, customerWhatsapp: o.whatsapp,
    address: o.address, bairro: o.bairro, reference: o.reference || '',
    courierAmount: o.courierAmount || 0, status: d.status,
    payment: o.payment, total: o.total, changeFor: o.changeFor || null,
    payoutStatus: d.payoutStatus || 'pendente',
    payoutMethod: d.payoutMethod || null, paidBy: d.paidBy || null,
    courierPixKey: pixKey };
  /* Fim da corrida (chegou): QR Pix do entregador com o valor dele,
     pro cliente escanear na tela do entregador e pagar direto. */
  if (d.status === 'chegou' && pixKey && o.courierAmount > 0) {
    view.courierPixPayload = pixPayload(pixKey, o.courierAmount, d.courierName);
    view.courierPixQrSvg = pixQrSvg(view.courierPixPayload);
  }
  return view; };

const courierHits = new Map();
app.post('/api/courier/signup', async (req, res) => {
  const ip = req.ip || 'sem-ip';
  const now = Date.now();
  const hits = (courierHits.get(ip) || []).filter((t) => now - t < 3600e3);
  if (hits.length >= 20) return res.status(429).json({ error: 'muitos cadastros seguidos, tenta daqui a pouco' });
  hits.push(now); courierHits.set(ip, hits);
  const b = req.body || {};
  const name = String(b.name || '').trim().slice(0, 80);
  let whatsapp = String(b.whatsapp || '').replace(/\D/g, '');
  if (whatsapp.length === 10 || whatsapp.length === 11) whatsapp = '55' + whatsapp;
  const pixKey = String(b.pixKey || '').trim().slice(0, 120);
  const password = String(b.password || '');
  const photo = String(b.photo || '');
  if (name.length < 2) return res.status(400).json({ error: 'bota teu nome' });
  if (!/^55\d{10,11}$/.test(whatsapp)) return res.status(400).json({ error: 'WhatsApp inválido — usa DDD + número' });
  if (!pixKey) return res.status(400).json({ error: 'bota tua chave Pix pra receber as entregas' });
  if (password.length < 6) return res.status(400).json({ error: 'senha precisa de pelo menos 6 caracteres' });
  if (photo && !(/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(photo) && photo.length <= 400000)
    && !/^https:\/\//.test(photo))
    return res.status(400).json({ error: 'foto inválida' });
  state.couriers = state.couriers || [];
  if (state.couriers.some((c) => c.whatsapp === whatsapp))
    return res.status(409).json({ error: 'já tem entregador cadastrado com esse WhatsApp — faz login' });
  const courier = { id: uid('ent'), name, whatsapp, pixKey, photo,
    passwordHash: sha(password), online: false, active: true,
    lastSeenAt: new Date().toISOString(), createdAt: new Date().toISOString() };
  state.couriers.push(courier);
  await save();
  res.status(201).json({ token: makeToken('courier', courier.id), courier: publicCourier(courier) });
});
app.post('/api/courier/login', async (req, res) => {
  const b = req.body || {};
  let whatsapp = String(b.whatsapp || '').replace(/\D/g, '');
  if (whatsapp.length === 10 || whatsapp.length === 11) whatsapp = '55' + whatsapp;
  const courier = (state.couriers || []).find((c) => c.whatsapp === whatsapp);
  if (!courier || sha(b.password || '') !== courier.passwordHash)
    return res.status(401).json({ error: 'WhatsApp ou senha incorreta' });
  if (courier.active === false) return res.status(403).json({ error: 'cadastro desativado — fala com o dono do app' });
  /* Login conta como sinal de vida: sem isto o lastSeenAt ficava da data
     do cadastro e o primeiro poll salvava o estado inteiro por cima. */
  courier.lastSeenAt = new Date().toISOString();
  await save();
  res.json({ token: makeToken('courier', courier.id), courier: publicCourier(courier) });
});
async function courierHeartbeat(courier) {
  const last = new Date(courier.lastSeenAt || 0).getTime();
  courier.lastSeenAt = new Date().toISOString();
  if (Date.now() - last > 60000) await save();
}
app.get('/api/courier/me', needCourier, async (req, res) => {
  await courierHeartbeat(req.courier);
  const current = state.orders.find((o) => o.delivery
    && o.delivery.courierId === req.courier.id
    && ['aceita', 'coletada', 'chegou'].includes(o.delivery.status));
  const history = [...state.orders].reverse().filter((o) => o.delivery
    && o.delivery.courierId === req.courier.id && o.delivery.status === 'entregue')
    .slice(0, 20).map(deliveryView);
  res.json({ courier: publicCourier(req.courier),
    current: current ? deliveryView(current) : null, history });
});
app.patch('/api/courier/online', needCourier, async (req, res) => {
  req.courier.online = !!(req.body || {}).online;
  req.courier.lastSeenAt = new Date().toISOString();
  await save();
  res.json({ courier: publicCourier(req.courier) });
});
app.get('/api/courier/offers', needCourier, async (req, res) => {
  await courierHeartbeat(req.courier);
  if (!req.courier.online) return res.json({ online: false, offers: [] });
  const busy = state.orders.some((o) => o.delivery
    && o.delivery.courierId === req.courier.id
    && ['aceita', 'coletada', 'chegou'].includes(o.delivery.status));
  const offers = busy ? [] : state.orders
    .filter((o) => o.delivery && o.delivery.status === 'ofertada')
    .map(offerView);
  res.json({ online: true, busy, offers });
});
app.post('/api/courier/offers/:orderId/accept', needCourier, async (req, res) => {
  const o = state.orders.find((x) => x.id === req.params.orderId);
  if (!o || !o.delivery) return res.status(404).json({ error: 'oferta não encontrada' });
  if (!req.courier.online) return res.status(400).json({ error: 'fica online pra aceitar corrida' });
  const busy = state.orders.some((x) => x.delivery
    && x.delivery.courierId === req.courier.id
    && ['aceita', 'coletada', 'chegou'].includes(x.delivery.status));
  if (busy) return res.status(409).json({ error: 'termina a corrida atual primeiro' });
  /* Quem aceitar primeiro fica: checa e atribui sem await no meio. */
  if (o.delivery.status !== 'ofertada' || o.delivery.courierId)
    return res.status(409).json({ error: 'outro entregador já pegou essa corrida' });
  o.delivery.status = 'aceita';
  o.delivery.courierId = req.courier.id;
  o.delivery.courierName = req.courier.name;
  o.delivery.courierWhatsapp = req.courier.whatsapp;
  o.delivery.courierPixKey = req.courier.pixKey || '';
  o.delivery.acceptedAt = new Date().toISOString();
  await save();
  res.json({ delivery: deliveryView(o) });
});
app.post('/api/courier/delivery/:orderId/step', needCourier, async (req, res) => {
  const o = state.orders.find((x) => x.id === req.params.orderId);
  if (!o || !o.delivery || o.delivery.courierId !== req.courier.id)
    return res.status(404).json({ error: 'corrida não encontrada' });
  const step = (req.body || {}).step;
  const flow = { aceita: 'coletada', coletada: 'chegou', chegou: 'entregue' };
  if (flow[o.delivery.status] !== step)
    return res.status(400).json({ error: 'etapa fora de ordem' });
  /* Fim da corrida: cliente paga o entregador (Pix ou dinheiro) e só
     aí finaliza — sem confirmar o pagamento não entrega. */
  const paidMethod = step === 'entregue'
    ? ((req.body || {}).paidMethod === 'pix' ? 'pix'
      : ((req.body || {}).paidMethod === 'dinheiro' || (req.body || {}).paidCash) ? 'dinheiro' : null)
    : null;
  if (step === 'entregue' && !paidMethod)
    return res.status(400).json({ error: 'confirma como o cliente te pagou: Pix ou dinheiro' });
  o.delivery.status = step;
  const nowIso = new Date().toISOString();
  if (step === 'coletada') { o.delivery.collectedAt = nowIso; o.status = 'saiu'; }
  if (step === 'chegou') o.delivery.arrivedAt = nowIso;
  if (step === 'entregue') { o.delivery.deliveredAt = nowIso; o.status = 'entregue';
    /* Cliente pagou o entregador direto (Pix pelo QR ou dinheiro):
       baixa o repasse na hora e o ganho soma no acumulado do dia. */
    o.delivery.payoutStatus = 'pago';
    o.delivery.payoutMethod = paidMethod;
    o.delivery.paidBy = 'cliente';
    o.delivery.paidAt = nowIso;
    if (paidMethod === 'dinheiro') {
      o.delivery.cashCollected = true; o.delivery.cashCollectedAt = nowIso; } }
  await save();
  res.json({ delivery: deliveryView(o), earnings: courierEarnings(req.courier.id) });
});
/* Loja chama entregador na mão pra pedido pago (Pix/cartão) ou em
   dinheiro (paga na entrega), só DEPOIS do pedido pronto (ou em saiu,
   pedido antigo) — o automático já oferta no pronto; o botão cobre
   rechamar depois de cancelar a oferta. Antes do pronto não chama. */
app.post('/api/panel/orders/:id/call-courier', needStoreOrAdmin, async (req, res) => {
  const o = state.orders.find((x) => x.id === req.params.id);
  if (!o) return res.status(404).json({ error: 'pedido não encontrado' });
  if (req.auth.role === 'store' && o.storeId !== req.auth.storeId)
    return res.status(403).json({ error: 'pedido de outra loja' });
  if (req.auth.role === 'admin' && o.storeId !== OWNER_STORE_ID)
    return res.status(403).json({ error: 'quem chama o entregador é o dono da loja, no painel dele' });
  if (!storeUsesPlatformCourier(o.storeId))
    return res.status(400).json({ error: 'sua loja está com entrega própria — liga o entregador da plataforma no Config pra chamar' });
  if (o.paymentStatus !== 'pago' && !isCashOrder(o))
    return res.status(400).json({ error: 'só chama entregador depois que o pedido estiver pago (ou em dinheiro na entrega)' });
  if (!['pronto', 'saiu'].includes(o.status))
    return res.status(400).json({ error: 'só chama o entregador depois que o pedido estiver pronto' });
  if (o.delivery && o.delivery.status !== 'cancelada')
    return res.status(409).json({ error: 'já tem entregador chamado pra esse pedido' });
  createDeliveryOffer(o, false);
  await save();
  const online = (state.couriers || []).filter(courierOnlineNow).length;
  res.json({ order: panelOrder(o), couriersOnline: online });
});
app.post('/api/panel/orders/:id/cancel-courier', needStoreOrAdmin, async (req, res) => {
  const o = state.orders.find((x) => x.id === req.params.id);
  if (!o) return res.status(404).json({ error: 'pedido não encontrado' });
  if (req.auth.role === 'store' && o.storeId !== req.auth.storeId)
    return res.status(403).json({ error: 'pedido de outra loja' });
  if (req.auth.role === 'admin' && o.storeId !== OWNER_STORE_ID)
    return res.status(403).json({ error: 'quem mexe na entrega é o dono da loja, no painel dele' });
  if (!o.delivery || o.delivery.status !== 'ofertada')
    return res.status(400).json({ error: 'só cancela oferta que ninguém aceitou ainda' });
  o.delivery.status = 'cancelada';
  await save();
  res.json({ order: panelOrder(o) });
});
/* Sem repasse pela loja: quem paga o entregador é o cliente, no fim
   da corrida (Pix pelo QR na tela dele ou dinheiro). */

// ---------- ADM do dono ----------
/* ADM é o geral do app: lista/status das lojas, aprovar/ativar, comissão %
   de cada loja, pedidos em leitura, comissão do mês e a senha temporária
   pra repassar. Cardápio/dados/horário/senha de loja dos outros só o dono
   edita no painel dele — exceção: loja ainda não reivindicada (montada
   aqui, dono não trocou a senha temporária) e o SENSHI, que é dele. */
app.get('/api/admin/customers', needAdmin, (req,res)=>{
  const map=new Map();
  for(const o of state.orders){
    const key=(o.whatsapp||'').replace(/\D/g,'')||o.customerName;
    const c=map.get(key)||{name:o.customerName,whatsapp:o.whatsapp||'',orders:0,spent:0,lastAt:o.createdAt,bairro:o.bairro||''};
    c.orders++; if(o.status!=='recusado')c.spent=money(c.spent+(o.total||0));
    if(o.createdAt>c.lastAt){c.lastAt=o.createdAt;c.name=o.customerName;c.bairro=o.bairro||c.bairro;}
    map.set(key,c);
  }
  res.json([...map.values()].sort((a,b)=>b.lastAt-a.lastAt));
});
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
    usePlatformCourier: b.usePlatformCourier !== false,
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
    else { s.open = !!b.open; s.manualOverride = !!b.open; // abrir/fechar na mão
      /* Botãozão do ADM abre/fecha o caixa do SENSHI junto, pra
         abertura continuar fácil (troco inicial fica no painel /loja). */
      if (s.id === OWNER_STORE_ID) {
        if (b.open) openCashRegister(s.id, 0); else closeCashRegister(s.id);
      } }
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
/* Cupons no ADM (geral do app, só o Wesley libera): criar, listar com
   usos, ativar/desativar, editar e apagar. */
const publicCoupon = (c) => ({ ...c, storeName: c.storeId
  ? ((findStore(c.storeId) || {}).name || c.storeId) : '' });
function parseCoupon(b, current) {
  const base = current || {};
  const code = couponCodeNorm(b.code !== undefined ? b.code : base.code);
  if (!/^[A-Z0-9][A-Z0-9_-]{2,29}$/.test(code))
    return { error: 'código do cupom: 3 a 30 letras/números, sem espaço (ex.: BEMVINDO5)' };
  const type = b.type !== undefined ? b.type : base.type;
  if (!['valor', 'percent'].includes(type))
    return { error: 'tipo do cupom: desconto em R$ ou em %' };
  const value = money(b.value !== undefined ? b.value : base.value);
  if (!(value > 0)) return { error: 'valor do desconto precisa ser maior que zero' };
  if (type === 'percent' && value > 100) return { error: 'desconto em % no máximo 100%' };
  if (type === 'valor' && value > 1000) return { error: 'desconto em R$ muito alto (máx. R$ 1.000)' };
  const minOrder = money(b.minOrder !== undefined ? b.minOrder : (base.minOrder || 0));
  if (minOrder < 0) return { error: 'pedido mínimo inválido' };
  let maxUses = b.maxUses !== undefined ? b.maxUses : base.maxUses;
  maxUses = (maxUses === null || maxUses === '' || maxUses === undefined) ? null
    : parseInt(maxUses, 10);
  if (maxUses !== null && !(maxUses >= 1)) return { error: 'limite de usos inválido' };
  let expiresAt = b.expiresAt !== undefined ? b.expiresAt : base.expiresAt;
  if (!expiresAt) expiresAt = null;
  else {
    const d = String(expiresAt).slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || isNaN(new Date(d + 'T12:00:00-03:00')))
      return { error: 'validade inválida' };
    expiresAt = d + 'T23:59:59-03:00'; // vale até o fim do dia (Maceio)
  }
  const storeId = b.storeId !== undefined ? (b.storeId || null) : (base.storeId || null);
  if (storeId && !findStore(storeId)) return { error: 'loja do cupom não encontrada' };
  return { code, type, value, minOrder, maxUses, expiresAt, storeId };
}
app.get('/api/admin/coupons', needAdmin, (req, res) =>
  res.json([...(state.coupons || [])].reverse().map(publicCoupon)));
app.post('/api/admin/coupons', needAdmin, async (req, res) => {
  const parsed = parseCoupon(req.body || {});
  if (parsed.error) return res.status(400).json({ error: parsed.error });
  state.coupons = state.coupons || [];
  if (state.coupons.some((c) => c.code === parsed.code))
    return res.status(409).json({ error: 'já existe um cupom com esse código' });
  const coupon = { id: uid('cupom'), ...parsed, uses: 0,
    active: (req.body || {}).active !== false, createdAt: new Date().toISOString() };
  state.coupons.push(coupon);
  await save();
  res.status(201).json(publicCoupon(coupon));
});
app.patch('/api/admin/coupons/:id', needAdmin, async (req, res) => {
  const coupon = (state.coupons || []).find((c) => c.id === req.params.id);
  if (!coupon) return res.status(404).json({ error: 'cupom não encontrado' });
  const b = req.body || {};
  if (Object.keys(b).some((k) => k !== 'active')) {
    const parsed = parseCoupon(b, coupon);
    if (parsed.error) return res.status(400).json({ error: parsed.error });
    if (state.coupons.some((c) => c.id !== coupon.id && c.code === parsed.code))
      return res.status(409).json({ error: 'já existe um cupom com esse código' });
    Object.assign(coupon, parsed);
  }
  if (b.active !== undefined) coupon.active = !!b.active;
  await save();
  res.json(publicCoupon(coupon));
});
app.delete('/api/admin/coupons/:id', needAdmin, async (req, res) => {
  state.coupons = (state.coupons || []).filter((c) => c.id !== req.params.id);
  await save();
  res.json({ ok: true });
});
/* Anúncios no ADM (geral do app, só o Wesley): criar, listar em ordem,
   editar, ativar/desativar e apagar. Trocar o anúncio vendido é editar
   foto/título/destino aqui — simples, sem mexer em código. */
app.get('/api/admin/ads', needAdmin, (req, res) =>
  res.json(sortAds(state.ads || []).map(publicAd)));
app.post('/api/admin/ads', needAdmin, async (req, res) => {
  const parsed = parseAd(req.body || {});
  if (parsed.error) return res.status(400).json({ error: parsed.error });
  state.ads = state.ads || [];
  if (parsed.sort === null)
    parsed.sort = state.ads.reduce((m, a) => Math.max(m, a.sort ?? 0), 0) + 1;
  const ad = { id: uid('anuncio'), ...parsed,
    active: (req.body || {}).active !== false, createdAt: new Date().toISOString() };
  state.ads.push(ad);
  await save();
  res.status(201).json(publicAd(ad));
});
app.patch('/api/admin/ads/:id', needAdmin, async (req, res) => {
  const ad = (state.ads || []).find((a) => a.id === req.params.id);
  if (!ad) return res.status(404).json({ error: 'anúncio não encontrado' });
  const b = req.body || {};
  if (Object.keys(b).some((k) => k !== 'active')) {
    const parsed = parseAd(b, ad);
    if (parsed.error) return res.status(400).json({ error: parsed.error });
    if (parsed.sort === null) parsed.sort = ad.sort ?? null;
    Object.assign(ad, parsed);
  }
  if (b.active !== undefined) ad.active = !!b.active;
  await save();
  res.json(publicAd(ad));
});
app.delete('/api/admin/ads/:id', needAdmin, async (req, res) => {
  state.ads = (state.ads || []).filter((a) => a.id !== req.params.id);
  await save();
  res.json({ ok: true });
});
/* Relatório só das comissões (?period=dia|semana|mes|ano, padrão mês;
   ?month=2026-12 antigo continua valendo), por loja e total. Período
   no horário de Coruripe (America/Maceio); semana = segunda a domingo.
   - sales/discounts: vendas do período (pedidos não recusados, sem
     pagamento recusado/estornado), já com desconto de cupom;
   - commissionReceived/deliveryCommissionReceived: o que JÁ CAIU no
     split dos Pix/cartão pagos do período — comissão do próprio pedido
     MAIS o acumulado do dinheiro descontado neles;
   - commissionAccumulated/deliveryCommissionAccumulated: comissão do
     dinheiro vendido NO período que ainda falta descontar no próximo
     Pix/cartão (inclui o reservado em pagamento pendente; o que já foi
     descontado sai daqui e entra no "já caiu" do período do desconto);
   - commissionDue/deliveryCommissionDue: só o pendente de verdade
     (Pix/cartão aguardando pagamento, cartão na entrega antigo) — o
     dinheiro não entra aqui, ele é o acumulado acima. */
const localDateKey = (date) => {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Maceio', year: 'numeric', month: '2-digit', day: '2-digit' })
    .formatToParts(date).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}`;
};
function commissionPeriod(req) {
  const valid = ['dia', 'semana', 'mes', 'ano'];
  const monthParam = /^\d{4}-\d{2}$/.test(req.query.month || '') ? req.query.month : null;
  const period = valid.includes(req.query.period) ? req.query.period : 'mes';
  const today = localDateKey(new Date());
  const [y, m, d] = (period === 'mes' && monthParam && !req.query.period
    ? monthParam + '-01' : today).split('-').map(Number);
  const key = (dt) => dt.toISOString().slice(0, 10);
  const at = (yy, mm, dd) => new Date(Date.UTC(yy, mm - 1, dd, 12));
  const br = (k) => k.slice(8, 10) + '/' + k.slice(5, 7);
  const months = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho',
    'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
  if (period === 'dia') return { period, from: today, to: today, label: 'hoje, ' + br(today) };
  if (period === 'semana') {
    const base = at(y, m, d);
    const monday = new Date(base.getTime() - ((base.getUTCDay() + 6) % 7) * 86400e3);
    const sunday = new Date(monday.getTime() + 6 * 86400e3);
    return { period, from: key(monday), to: key(sunday),
      label: br(key(monday)) + ' a ' + br(key(sunday)) };
  }
  if (period === 'ano') return { period, from: `${y}-01-01`, to: `${y}-12-31`, label: String(y) };
  const last = new Date(Date.UTC(y, m, 0, 12)).getUTCDate();
  const mm = String(m).padStart(2, '0');
  return { period, from: `${y}-${mm}-01`, to: `${y}-${mm}-${String(last).padStart(2, '0')}`,
    label: months[m - 1] + ' de ' + y };
}
app.get('/api/admin/commission', needAdmin, (req, res) => {
  const range = commissionPeriod(req);
  const inPeriod = (o) => {
    const t = new Date(o.createdAt);
    if (Number.isNaN(t.getTime())) return false;
    const k = localDateKey(t);
    return k >= range.from && k <= range.to;
  };
  const rows = state.stores.map((s) => {
    const orders = state.orders.filter((o) => o.storeId === s.id
      && inPeriod(o) && o.status !== 'recusado'
      && !['pagamento_recusado', 'estornado'].includes(o.paymentStatus));
    const received = orders.filter((o) => o.mp && o.paymentStatus === 'pago');
    const due = orders.filter((o) => !isCashOrder(o) && !(o.mp && o.paymentStatus === 'pago'));
    const cash = orders.filter(isCashOrder);
    const cashIds = new Set(cash.map((o) => o.id));
    const allocs = accumulatedAllocations(s.id).filter((a) => cashIds.has(a.orderId));
    const allocSum = (status, pick) => money(allocs
      .filter((a) => a.status === status).reduce((acc, a) => acc + pick(a), 0));
    const settledAcc = (pick) => money(received.reduce((a, o) => a
      + (o.accumulatedCommission && o.accumulatedCommission.status === 'descontada'
        ? pick(o.accumulatedCommission) : 0), 0));
    const commissionAccumulated = Math.max(0, money(
      cash.reduce((a, o) => a + orderItemCommission(o), 0)
      - allocSum('descontada', (a) => a.itemAmount || 0)));
    const deliveryCommissionAccumulated = Math.max(0, money(
      cash.reduce((a, o) => a + orderDeliveryCommission(o), 0)
      - allocSum('descontada', (a) => a.deliveryAmount || 0)));
    return { storeId: s.id, storeName: s.name, isExample: s.isExample, pendingOwner: !!s.pendingOwner,
      commissionPct: s.commissionPct, orders: orders.length,
      mpConnected: !!(s.mp && s.mp.accessToken),
      sales: money(orders.reduce((a, o) => a + o.subtotal - (o.discount || 0), 0)),
      discounts: money(orders.reduce((a, o) => a + (o.discount || 0), 0)),
      commissionReceived: money(received.reduce((a, o) => a + o.commissionAmount, 0)
        + settledAcc((acc) => acc.itemAmount || 0)),
      deliveryCommissionReceived: money(received.reduce((a, o) => a + (o.deliveryCommissionAmount || 0), 0)
        + settledAcc((acc) => acc.deliveryAmount || 0)),
      commissionAccumulated, deliveryCommissionAccumulated,
      accumulatedTotal: money(commissionAccumulated + deliveryCommissionAccumulated),
      accumulatedReserved: allocSum('reservada', (a) => a.amount || 0),
      commissionDue: money(due.reduce((a, o) => a + o.commissionAmount, 0)),
      deliveryCommissionDue: money(due.reduce((a, o) => a + (o.deliveryCommissionAmount || 0), 0)) };
  });
  res.json({ period: range.period, label: range.label, from: range.from, to: range.to,
    month: range.from.slice(0, 7), deliveryCommissionPct: deliveryCommissionPct(), rows,
    totalReceived: money(rows.reduce((a, r) => a + r.commissionReceived + r.deliveryCommissionReceived, 0)),
    totalAccumulated: money(rows.reduce((a, r) => a + r.accumulatedTotal, 0)),
    totalDue: money(rows.reduce((a, r) => a + r.commissionDue + r.deliveryCommissionDue
      + r.accumulatedTotal, 0)),
    totalItemCommission: money(rows.reduce((a, r) => a + r.commissionReceived
      + r.commissionAccumulated + r.commissionDue, 0)),
    totalDeliveryCommission: money(rows.reduce((a, r) => a + r.deliveryCommissionReceived
      + r.deliveryCommissionAccumulated + r.deliveryCommissionDue, 0)) });
});
/* Config geral do app no ADM: % da taxa de entrega que é do Wesley
   (padrão 20%; o resto é do entregador, líquido na oferta) e preço do
   anúncio na home (padrão R$5/hora e R$30/dia, muda na aba Anúncios).
   PATCH aceita qualquer um dos campos, sozinho ou junto. */
const publicSettings = () => ({ deliveryCommissionPct: deliveryCommissionPct(),
  adPriceHour: adPrices().hour, adPriceDay: adPrices().day });
app.get('/api/admin/settings', needAdmin, (req, res) => res.json(publicSettings()));
app.patch('/api/admin/settings', needAdmin, async (req, res) => {
  const b = req.body || {};
  if (b.deliveryCommissionPct !== undefined) {
    const v = Number(b.deliveryCommissionPct);
    if (!Number.isFinite(v) || v < 0 || v > 90)
      return res.status(400).json({ error: 'porcentagem da entrega inválida (0 a 90%)' });
    state.settings.deliveryCommissionPct = money(v);
  }
  for (const [field, label] of [['adPriceHour', 'por hora'], ['adPriceDay', 'por dia']]) {
    if (b[field] === undefined) continue;
    const v = Number(b[field]);
    if (!Number.isFinite(v) || v < 0 || v > 100000)
      return res.status(400).json({ error: `preço do anúncio ${label} inválido` });
    state.settings[field] = money(v);
  }
  await save();
  res.json(publicSettings());
});
/* Entregadores no ADM: lista, online agora, corridas, ganhos e a
   receber; marcar repasse pago (baixa tudo que está pendente dele). */
app.get('/api/admin/couriers', needAdmin, (req, res) => {
  const list = (state.couriers || []).map((c) => publicCourier(c, true));
  res.json({ onlineNow: list.filter((c) => c.online).length,
    deliveryCommissionPct: deliveryCommissionPct(), couriers: list });
});
app.patch('/api/admin/couriers/:id', needAdmin, async (req, res) => {
  const courier = (state.couriers || []).find((c) => c.id === req.params.id);
  if (!courier) return res.status(404).json({ error: 'entregador não encontrado' });
  if ((req.body || {}).active !== undefined) {
    courier.active = !!req.body.active;
    if (!courier.active) courier.online = false;
  }
  await save();
  res.json(publicCourier(courier, true));
});
app.post('/api/admin/couriers/:id/payout', needAdmin, async (req, res) => {
  const courier = (state.couriers || []).find((c) => c.id === req.params.id);
  if (!courier) return res.status(404).json({ error: 'entregador não encontrado' });
  let total = 0, count = 0;
  for (const o of state.orders) {
    if (o.delivery && o.delivery.courierId === courier.id
      && o.delivery.status === 'entregue' && o.delivery.payoutStatus !== 'pago') {
      o.delivery.payoutStatus = 'pago';
      o.delivery.paidAt = new Date().toISOString();
      total += o.courierAmount || 0; count++;
    }
  }
  await save();
  res.json({ ok: true, paid: money(total), deliveries: count,
    courier: publicCourier(courier, true) });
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
app.get('/entregador', (req, res) => res.sendFile(path.join(__dirname, 'public', 'entregador.html')));
app.get('*', (req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));

app.initDb = initDb;
app.migrateShowcaseStores = migrateShowcaseStores; // teste da migração
app.migrateItalianBox = migrateItalianBox;
app.ensureComboG = ensureComboG;
app.storeOpenNow = storeOpenNow; // teste do horário
app.inOpeningHours = inOpeningHours;
app.stateForTest = () => state; // só teste local: simular pedido antigo (sem rota HTTP)
module.exports = app;
if (require.main === module) {
  initDb().then(() => app.listen(process.env.PORT || 3000,
    () => console.log('Coruripe Food em http://localhost:' + (process.env.PORT || 3000))));
}
