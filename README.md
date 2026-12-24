# Coruripe Food

App de delivery das lojas de Coruripe/Pindorama (AL), tipo iFood da cidade.
Dono: Wesley (Cumpadi). Ele cobra comissão % das lojas; o **SENSHI** fica no
topo e paga **0%**. Projeto separado do sistema do SENSHI e do app de corridas.

Foto de fundo do topo da home: Praia do Pontal de Coruripe (farol listrado à
esquerda, coqueiros e barco no mar), `public/images/pontal-coruripe.jpg` —
recorte em faixa larga da foto **enviada pelo Wesley** (só a praia, sem a
interface do print), sob véu vermelho no CSS. Crédito também no rodapé da home.

## Telas
- `/` — cliente: lojas, cardápio, carrinho, checkout **Pix, cartão de
  crédito no app ou dinheiro na entrega (com troco)** — cartão na entrega
  continua fora. No dinheiro, a comissão acumula e desconta no próximo
  Pix/cartão (modelo do Wesley, 2026-12-23; ver "Dinheiro" abaixo), taxa por bairro
  (Pindorama R$3, Botafogo R$7, Santa Terezinha R$8, Bom Sucesso R$7). Loja
  sem Mercado Pago conectado aparece com "PAGAMENTO EM BREVE" e **não recebe
  pedido** até conectar. Pedido pago cai no painel da loja e o cliente pode
  confirmar no WhatsApp da loja.
- `/loja` — painel da loja: pedidos, aceitar/recusar, etapas
  (preparando → saiu → entregue), abrir/fechar a loja, horário de
  funcionamento, conectar/desconectar o Mercado Pago, **alerta sonoro de
  pedido novo** e **imprimir comanda**.
- `/entregador` — **Entrega Coruripe Food**, app exclusivo do entregador: cadastro (nome, WhatsApp,
  foto opcional, chave Pix, senha), login, **online/offline**, oferta de
  corrida com **alerta sonoro** (quem aceitar primeiro fica), etapas
  retirar na loja → cheguei no cliente → finalizar, ganhos e histórico.
  Na oferta ele vê loja, bairro/endereço resumido e quanto **ele** recebe
  (líquido) — não vê itens nem valor do pedido.
- `/admin` — ADM do dono do app, só o geral: cadastrar loja pra reivindicar,
  **aprovar/ativar**, **comissão % de cada loja**, pedidos de todas em
  leitura, **💰 Comissão** (relatório só das comissões: 📅 Dia, 🗓️ Semana
  seg–dom, 📆 Mês e 🎯 Ano — por loja e total, itens/entrega, já caiu,
  acumulada do dinheiro e te deve), **🎟️ Cupons**, **📣 Anúncios** (banner na home,
  espaço pra vender pras lojas), **🛵 Entrega Coruripe Food** (online
  agora, corridas, ganhos, a receber), senha temporária pra repassar, apagar loja,
  trocar senha do ADM, **imprimir comanda**. Cardápio, dados, horário e
  senha das lojas dos outros ele **não edita** (decisão do Wesley em
  2026-12-23: só o dono da loja tem acesso, no painel `/loja` dele) — no
  ADM o cardápio alheio é só leitura, pra conferir antes de aprovar.
  Exceções: o **SENSHI** (loja dele, comissão travada em 0%) e a loja
  ainda **não reivindicada** (montada por ele, dono não trocou a senha
  temporária), que ele monta/corrige até o dono reivindicar. A trava é no
  servidor, inclusive nas rotas `/api/panel/*` com token de ADM.

**Alerta de pedido novo + comanda** (2026-12-23): no painel `/loja`,
pedido novo pago (Pix/cartão aprovado; aguardando pagamento só alerta
quando aprovar) ou em dinheiro na entrega abre modal grande "🔔 Pedido novo!" com número, itens,
total e pagamento, tocando sino repetido (gerado no navegador, sem
arquivo) + vibração até aceitar ou silenciar — botões Aceitar, Ver
pedido, Imprimir comanda e Silenciar; o título da aba também pisca a
contagem. O navegador só libera som depois de um toque: o dono toca uma
vez em **"🔔 Ativar alerta sonoro"** no painel (destrava e testa; fica
salvo no aparelho, com aviso vermelho visível enquanto não ativar e
botão de testar/desativar depois). A tela precisa ficar aberta e o
volume ligado — sem push com o app fechado. **Imprimir comanda** em cada
pedido do painel e do ADM: comanda limpa de 80mm (térmica ou impressão
normal do iPhone, CSS de impressão só com ela) com loja, número grande,
data/hora, cliente, WhatsApp, endereço/bairro/referência ou retirada,
itens com quantidade e observação, taxa, total, pagamento e selo
**PAGO** quando aprovado (`public/comanda.js`).

Começa com o SENSHI real no topo (27 itens, comissão 0%) e a
**ITALIANBOX aguardando o dono** (massas, Lagoa do Pau; cardápio público
que o Wesley mandou em 2026-12-23, com as fotos dos pratos exatamente
como no link e sem WhatsApp/Pix inventados).

**Loja montada aguardando o dono reivindicar** (ITALIANBOX e, no ADM,
loja EM BREVE cadastrada sem senha): nasce **PENDENTE/EM BREVE**, comissão
**10%**, sem Mercado Pago e **sem receber pedido**. O ADM mostra a
**senha temporária** dela (só lá — nunca aparece no site do cliente);
o Wesley repassa pro dono, que termina o cadastro assim:
1. Entra em `/loja`, escolhe a loja e usa a senha temporária.
2. Troca a senha em **🔑 Trocar senha do painel** (obrigatório: sem trocar
   não conecta o Mercado Pago, a temporária morre e some do ADM).
3. Completa **🏪 Dados da loja** (nome dele, WhatsApp, endereço, descrição).
4. Confere cardápio e horário (ITALIANBOX entrou 11:00–22:00 como base;
   o cardápio público dizia dom e ter a sáb 11:00–14:30 e 18:00–22:00,
   segunda fechado — o sistema só tem um abre/fecha por dia, o dono
   ajusta no painel).
5. Conecta o Mercado Pago dele no painel (rápido, uma vez).
6. O Wesley aprova em ADM → **⏳ Aguardando aprovação** → **✅ Aprovar e
   ativar** (o ADM não ativa antes da troca de senha e do WhatsApp).
Só então os pedidos liberam (Pix, cartão ou dinheiro, comissão separada ou acumulada).
A ITALIANBOX entra no banco já no ar por migração única
(`italianBoxVersion`), sem duplicar e sem ressuscitar se for apagada.
A v2 da migração liga as fotos do cardápio público aos 9 itens já
cadastrados, só onde ainda não tem foto (foto trocada pelo dono fica).

**Cadastro público de loja** (`/cadastrar`, botão "Cadastre sua loja" no
site do cliente e no painel `/loja`): qualquer dono cadastra a própria
loja sozinho — nome, categoria, nome do dono, WhatsApp e senha do painel.
Comissão padrão **10%**, informada na tela, junto com o aviso de que
o cliente paga Pix, cartão ou dinheiro (no dinheiro a comissão acumula e
desconta no próximo Pix/cartão) e que **conectar o Mercado Pago no painel
(rápido, uma vez) é o que libera os pedidos — inclusive em dinheiro**. A loja nasce
**PENDENTE/EM BREVE**, sem receber pedido, até o Wesley aprovar em
ADM → Lojas → **⏳ Aguardando aprovação** → **✅ Aprovar e ativar** (lá
aparece nome e WhatsApp do dono pra chamar antes) **e** o dono conectar o
Mercado Pago. Enquanto aguarda, o dono entra em `/loja` com a senha que
criou, monta o cardápio (item, preço, foto por link) e conecta o Mercado
Pago dele. Validação: nome
único, WhatsApp com DDD, senha mínima de 6; limite de 20 tentativas/hora
por IP e teto de 100 lojas pendentes. Nome do dono só aparece no ADM.

**Horário de funcionamento** (opcional, no cadastro e no painel `/loja` →
🕐 Horário de funcionamento): abre às HH:MM e fecha às HH:MM, todo dia,
fuso America/Maceio — pode virar a madrugada (ex.: 18:00–02:00). Com
horário, a loja abre/fecha sozinha e o cliente vê "Fechada agora — abre
às HH:MM" fora dele. O botão abrir/fechar do painel **manda mais que o
horário**: fechou na mão, fica fechada até abrir de novo (ou tocar em
"Voltar ao horário automático"); abriu na mão fora do horário, recebe
pedido. Salvar um horário novo volta ao automático. Sem horário, vale só
o botão manual, como sempre foi (o SENSHI continua assim até definir um).

O Wesley também cadastra manual no ADM → Lojas → botão grande
**➕ Cadastrar loja** no topo (nome, categoria, dono, WhatsApp se souber,
comissão %, horário opcional; nasce EM BREVE pra reivindicar, com senha
temporária gerada) e cai direto no cardápio da loja nova pra montar os
itens. Depois que o dono reivindica, ele não edita mais o conteúdo dela. A migração
do banco já no ar (v2: tira exemplos e as 4 vitrines de 2026-12-23,
preservando vitrine ativada/conectada) roda sozinha no primeiro acesso
após o deploy, sem mexer no SENSHI nem nos pedidos.

## Senhas iniciais (trocar no primeiro uso!)
- ADM: variável `ADMIN_PASSWORD` (padrão de código `coruripe123`) → trocar em
  ADM → ⚙️ Config.
- SENSHI (painel da loja): `senshi123` → trocar no painel `/loja` dele.
- Loja nova cadastrada no ADM: nasce com **senha temporária** (gerada, ou a
  definida na criação via API), visível só no ADM pra repassar. O dono
  troca no primeiro acesso; o ADM não troca senha de loja dos outros.

## Rodar local
```
npm install
npm start        # http://localhost:3000
npm test         # fluxo completo sem banco
```
Sem `DATABASE_URL` roda em memória (teste/demonstração; dados somem ao reiniciar).

## Publicar de graça (Vercel + Supabase, igual ao app de corridas)
1. Subir esta pasta pra um repositório novo no GitHub do Wesley
   (`wesleyfariass-boop/coruripe-food`), sem `node_modules`.
2. Supabase (grátis): criar projeto novo `coruripe-food`, copiar a connection
   string do Postgres.
3. Vercel (Hobby, grátis): importar o repositório, preset **Other**.
4. Variáveis de ambiente na Vercel:
   - `DATABASE_URL` = connection string do Supabase
   - `ADMIN_PASSWORD` = senha forte do ADM
   - `TOKEN_SECRET` = texto aleatório longo
5. Deploy. As tabelas/seed são criados sozinhos na primeira visita.
   Não precisa cartão nem upgrade em nenhum dos dois.

## Como cadastrar uma loja nova (pro Wesley)
ADM (`/admin`) → Lojas → **➕ Cadastrar loja** → preencher nome, categoria,
dono, WhatsApp (se souber), comissão % e horário (opcional) → **Cadastrar**
→ montar o cardápio dela (editável enquanto o dono não reivindica) →
repassar a **senha temporária** do card da loja. O dono entra em `/loja`,
troca a senha, completa os dados e conecta o Mercado Pago dele; aí você
aprova no ADM. Depois disso, cardápio/dados/horário/senha são só dele —
no seu ADM ficam aprovação, comissão %, pedidos (leitura) e comissão do mês.

## Pagamento dividido — Mercado Pago (split 1:1)
Com a loja conectada, o cliente paga Pix ou cartão de crédito (1x) dentro do
app e o Mercado Pago divide sozinho: a taxa dele sai primeiro da parte da
loja e a comissão do Coruripe Food (`application_fee`, % da loja sobre os
itens, sem a taxa de entrega) cai na conta do dono na hora. **Loja sem
conectar não recebe pedido** (aparece no app com "PAGAMENTO EM BREVE";
servidor recusa com "essa loja ainda não liberou pagamento no app") e
cartão na entrega continua fora do checkout e recusado no servidor.

**Dinheiro na entrega — comissão acumulada (ideia do Wesley, 2026-12-23):**
o checkout voltou a ter **Dinheiro (com troco)**. Na venda em dinheiro, a
comissão do app (itens com desconto de cupom + % da entrega; no SENSHI, só
a entrega) fica **acumulada** como saldo da loja; na **próxima venda
Pix/cartão da mesma loja**, o `application_fee` desconta a comissão daquele
pedido **mais o acumulado**, de uma vez, limitado ao total do pagamento
(se o acumulado for maior, desconta o que der e o resto continua
acumulado). O saldo é derivado dos pedidos: o Pix/cartão **reserva** o
acumulado ao criar (outro pagamento pendente não desconta o mesmo valor),
só **baixa quando aprova**; recusado/cancelado libera a reserva e
estorno/chargeback devolve. Pedido em dinheiro recusado pela loja sai do
acumulado e devolve o uso do cupom (no dinheiro, o uso conta na criação).
Loja sem Mercado Pago conectado **não recebe nem em dinheiro** — é o split
que desconta o acumulado, e o dono nunca paga depois na mão. O painel da
loja mostra "comissão acumulada do dinheiro: R$ X, desconta na próxima
venda Pix/cartão"; o ADM mostra o acumulado por loja e, no relatório
💰 Comissão (dia/semana seg–dom/mês/ano, horário de Coruripe), **"Já
caiu"** (inclui o acumulado descontado), **"Acumulada"** (dinheiro do
período ainda a descontar) e "Te deve" (só Pix/cartão aguardando ou
cartão na entrega antigo). Pedidos antigos em dinheiro entram no acumulado do
mesmo jeito. Comanda/painel mostram selo **DINHEIRO NA ENTREGA** e troco
(inclusive quanto voltar). No ADM, loja sem conexão ganha o selo "⚠️ SEM MERCADO PAGO —
NÃO RECEBE PEDIDO"; no painel `/loja`, o card do Mercado Pago avisa que
conectar é o que libera os pedidos (desconectar para de receber).

**Cartão de crédito (Checkout Transparente + Card Payment Brick):** os campos
seguros do Brick (SDK JS oficial do Mercado Pago) tokenizam o cartão no
navegador do cliente; número/CVV nunca passam pelo nosso servidor nem ficam
salvos (só o token de uso único vai pro backend, e nem ele é salvo). Escolha
pela doc oficial do split 1:1: no frontend vai a `public_key` da aplicação do
marketplace (integrador) e no backend o pagamento é criado em `/v1/payments`
com o `access_token` OAuth da loja + `application_fee` — mesmo contrato do
Pix, sem redirect do Checkout Pro. Parcelamento travado em **1x** no Brick
(`maxInstallments: 1`, só `credit_card`) e no servidor. Aprovado marca pago;
recusado na hora não vira pedido pra loja (cliente tenta outro cartão/Pix);
pendente fica "aguardando cartão" com polling + webhook iguais aos do Pix, e
a loja só prepara quando aprovar. Painel/ADM mostram "💳 Cartão pago" /
"⏳ aguardando cartão". 3DS não está ligado nesta versão (padrão do MP);
validar com um pedido pequeno real antes de divulgar.

### O que o Wesley precisa fazer (uma vez)
1. Entrar em **Mercado Pago Developers** (mercadopago.com.br/developers) com a
   conta dele → **Suas integrações** → **Criar aplicação**.
2. Nome: `Coruripe Food`. Solução: **Pagamentos online**. Produto:
   **Checkout API**. Modelo de integração: **Marketplace**. Criar.
3. Na aplicação, editar e preencher a **Redirect URL** exatamente:
   `https://coruripe-food.vercel.app/api/mp/callback`
4. Em **Webhooks → Configurar notificações** (modo produção): URL
   `https://coruripe-food.vercel.app/api/mp/webhook`, evento **Pagamentos**
   (`payment`). Salvar e copiar a **chave secreta** gerada.
5. Nas credenciais de **produção** da aplicação, pegar **Client ID**,
   **Client Secret** e **Public Key** e cadastrar na Vercel (Settings →
   Environment Variables do projeto `coruripe-food`), junto com a chave do
   webhook:
   - `MP_CLIENT_ID` = Client ID da aplicação
   - `MP_CLIENT_SECRET` = Client Secret da aplicação
   - `MP_PUBLIC_KEY` = Public Key de produção da aplicação (libera o cartão
     de crédito no app; sem ela o botão fica desativado e o Pix segue normal)
   - `MP_WEBHOOK_SECRET` = chave secreta do webhook
   (Nunca mandar esses valores no chat/WhatsApp; digitar direto na Vercel.
   A Public Key em si é pública — ela vai no navegador do cliente — mas
   cadastrar direto na Vercel do mesmo jeito.)
6. Redeploy na Vercel pra valer.
7. Cada loja entra em `/loja` → **Conectar Mercado Pago** e autoriza com a
   conta Mercado Pago dela (precisa ter **chave Pix cadastrada** na conta).
   O SENSHI também pode conectar (comissão 0%: recebe Pix/cartão no app sem
   taxa de comissão). O token da loja vale 180 dias; o app renova sozinho com
   o refresh token e, se vencer, é só conectar de novo no painel.
8. Testar primeiro com um pedido pequeno de verdade (Pix e cartão) e conferir
   a divisão no extrato das duas contas antes de divulgar pras lojas. No
   cartão, conferir também a taxa do Mercado Pago do crédito, que sai da
   parte da loja antes da comissão.

## Cupons, avaliação/ranking e Entrega Coruripe Food (2026-12-23)
- **Cupons** (ADM → 🎟️ Cupons): o Wesley libera cupom de desconto em R$
  fixo ou % com **pedido mínimo** (ex.: R$5 off acima de R$50), pra todas
  as lojas ou uma específica, com validade e limite de usos opcionais;
  ativar/desativar/apagar e ver usos. Cliente aplica no checkout e vê o
  desconto no total antes de pagar; cupom inválido/expirado/sem mínimo dá
  mensagem clara e não trava o pedido. O desconto sai do subtotal dos
  itens (taxa de entrega fora, limitado ao subtotal) e a **comissão do
  Wesley é calculada sobre o valor COM desconto** — o que o cliente
  realmente paga pelos itens; o split Pix/cartão usa esse valor. Uso só
  conta em pedido **pago** (tentativa recusada não conta; estorno devolve).
  Comanda, painel e comissão do mês mostram cupom/desconto e o valor real.
- **Anúncios** (ADM → 📣 Anúncios, 2026-12-23): o Wesley cria anúncio com
  foto (link da imagem), título, texto curto e destino — uma **loja do
  app** ou um **link** (WhatsApp/site; número solto vira `wa.me`) — com
  ordem (menor primeiro) e ativo/inativo; lista, edita e apaga. Na home
  aparece em **carrossel de arrastar** abaixo das categorias, com selo
  "Anúncio"; tocar abre a loja ou o link. Sem anúncio ativo, nada
  aparece (sem espaço vazio). Só anúncio dele — sem rede externa
  (AdSense etc.). Trocar o anúncio vendido é editar foto/título/destino
  no ADM. **Preço** (aprovado 2026-12-23): **R$5 por hora e R$30 por
  dia**, editável no ADM → 📣 Anúncios ("💰 Preço do anúncio"); a home
  mostra o valor atual. Anúncio pode ter **duração** (quantidade em
  horas ou dias) e **sai do ar sozinho quando vencer** (no ADM fica
  com selo ⏰ VENCIDO; editar sem mudar a duração não renova, mudar a
  duração conta de agora). Abaixo do carrossel fica sempre o convite
  **📣 Anuncie aqui — Quer anunciar sua loja? 1 hora R$ 5 · 1 dia
  R$ 30**, com um botão por plano que abre o WhatsApp do Wesley
  (82 99111-6249) com a mensagem pronta dizendo o plano escolhido
  ("Quero anunciar no Coruripe Food por 1 hora (R$ 5)") — aparece
  mesmo sem anúncio ativo, pra loja contratar o espaço.
- **Avaliação e ranking**: depois do pedido **entregue**, o cliente avalia
  a loja de 1 a 5 estrelas (+ comentário opcional) na tela de acompanhar
  o pedido, sem conta, **uma avaliação por pedido** (servidor valida).
  Card e cardápio mostram a **nota média real** e a quantidade; sem
  avaliação aparece "Novo no app", sem nota inventada (o 4.9 fixo do
  SENSHI saiu). Home: **SENSHI em destaque no topo** e o resto em ordem
  de ranking — melhor nota primeiro (mínimo de 3 avaliações pra nota
  confiável; depois as com poucas avaliações; sem avaliação por último).
  A primeira do ranking com avaliações suficientes ganha o selo
  "⭐ Mais bem avaliada". Painel da loja vê a própria nota e avaliações
  recentes; ADM vê a nota de todas no card da loja.
- **Comissão da entrega**: a taxa de entrega se divide entre o Wesley e o
  entregador. Percentual do Wesley **configurável no ADM → ⚙️ Config**
  (padrão **20%**; ex.: taxa de R$7 → R$1,40 pra ele e **R$5,60 pro
  entregador**). No split, a comissão total dele = comissão dos itens +
  comissão da entrega (`application_fee`). Vale pros próximos pedidos
  (cada pedido guarda o % da época), inclusive SENSHI (itens 0%, entrega
  divide igual). Comissão do mês mostra a parte da entrega separada.
- **Entrega Coruripe Food** (`/entregador`): loja chama no painel pra pedido **pago** e
  aceito/preparando; oferta vai pros online e quem aceitar primeiro fica
  (trava no servidor). Etapas sincronizam o pedido (coletada = saiu,
  entregue libera a avaliação). **Limitação do split**: o Mercado Pago
  divide 1:1 (loja + marketplace), então a parte do entregador fica na
  conta da loja e é repassada pra ele **via Pix na chave dele** — o app
  registra quanto cada entregador tem a receber, a loja marca "já fiz o
  Pix" no pedido ou o Wesley marca o repasse em lote no ADM. Sem
  transferência automática inventada.

## Google (SEO)

Pra aparecer ao pesquisar "Coruripe Food": home com title/description,
canonical, Open Graph/Twitter com o ícone verde e dados estruturados
(WebSite/Organization); `public/robots.txt` libera a home, esconde
`/admin`, `/loja`, `/entregador` e `/api/`, e aponta o
`public/sitemap.xml` (home + `/cadastrar`). Indexação leva dias e
melhora com o link divulgado (Instagram/WhatsApp); cadastrar o site
no Google Search Console acelera.

## Limites do MVP
- Estado inteiro num documento JSON no Postgres (`cf_state`): ótimo pra cidade
  pequena; se crescer muito, migrar pra tabelas separadas.
- Pagamento **Pix/cartão de crédito dentro do app ou dinheiro na entrega**,
  e só pra loja conectada ao Mercado Pago (cartão exige também
  `MP_PUBLIC_KEY`; sem ela, cartão desativa e Pix/dinheiro seguem). Sem
  conectar, a loja não recebe pedido em método nenhum.
- Comissão calculada sobre os itens com desconto de cupom + % da taxa de
  entrega, pedidos não recusados do mês; no Pix/cartão ela cai separada na
  hora ("Já caiu", incluindo o acumulado do dinheiro descontado nele), no
  dinheiro fica "Acumulada a descontar" até o próximo Pix/cartão. "Te deve"
  só resta de Pix/cartão ainda aguardando pagamento ou cartão na entrega
  antigo. Pagamento recusado/estornado não entra na comissão (estorno
  devolve o acumulado descontado).
- Sem notificação push: a loja vê o pedido com a página do painel aberta
  (atualiza sozinha a cada 15s) + confirmação no WhatsApp dela.
