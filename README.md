# Coruripe Food

App de delivery das lojas de Coruripe/Pindorama (AL), tipo iFood da cidade.
Dono: Wesley (Cumpadi). Ele cobra comissão % das lojas; o **SENSHI** fica no
topo e paga **0%**. Projeto separado do sistema do SENSHI e do app de corridas.

## Telas
- `/` — cliente: lojas, cardápio, carrinho, checkout (Pix, dinheiro, cartão
  na entrega e cartão de crédito no app), taxa por bairro (Pindorama R$3,
  Botafogo R$7, Santa Terezinha R$8, Bom Sucesso R$7). Ao enviar, o pedido
  cai no painel da loja e o cliente pode confirmar no WhatsApp da loja. Se a
  loja conectou o Mercado Pago, Pix e cartão de crédito (1x) são pagos dentro
  do app, com confirmação automática e comissão já separada.
- `/loja` — painel da loja: pedidos, aceitar/recusar, etapas
  (preparando → saiu → entregue), abrir/fechar a loja, horário de
  funcionamento, conectar/desconectar o Mercado Pago.
- `/admin` — ADM do dono: cadastrar/editar/apagar loja, cardápio de cada loja,
  comissão %, pedidos de todas, **comissão do mês** (quanto cada loja deve),
  trocar senha do ADM.

Começa só com o SENSHI real no topo (27 itens, comissão 0%).

**Cadastro público de loja** (`/cadastrar`, botão "Cadastre sua loja" no
site do cliente e no painel `/loja`): qualquer dono cadastra a própria
loja sozinho — nome, categoria, nome do dono, WhatsApp, Pix opcional e
senha do painel. Comissão padrão **10%**, informada na tela. A loja nasce
**PENDENTE/EM BREVE**, sem receber pedido, até o Wesley aprovar em
ADM → Lojas → **⏳ Aguardando aprovação** → **✅ Aprovar e ativar** (lá
aparece nome e WhatsApp do dono pra chamar antes). Enquanto aguarda, o
dono entra em `/loja` com a senha que criou, monta o cardápio (item,
preço, foto por link) e conecta o Mercado Pago dele. Validação: nome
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
**➕ Cadastrar loja** no topo (nome, categoria, dono, WhatsApp, Pix,
comissão %, senha; nasce EM BREVE se marcar a opção) e cai direto no
cardápio da loja nova pra montar os itens. A migração
do banco já no ar (v2: tira exemplos e as 4 vitrines de 2026-12-23,
preservando vitrine ativada/conectada) roda sozinha no primeiro acesso
após o deploy, sem mexer no SENSHI nem nos pedidos.

## Senhas iniciais (trocar no primeiro uso!)
- ADM: variável `ADMIN_PASSWORD` (padrão de código `coruripe123`) → trocar em
  ADM → Config.
- SENSHI (painel da loja): `senshi123` → trocar em ADM → Lojas → Editar.
- Loja nova cadastrada no ADM: senha definida no cadastro. Antes de
  entregar o painel ao dono, definir uma nova em ADM → Lojas → Editar →
  Nova senha da loja; o dono troca no primeiro uso.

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
ADM (`/admin`) → Lojas → preencher nome, categoria, WhatsApp, Pix, comissão %
e senha da loja → **Cadastrar loja** → na loja, **Cardápio** → adicionar os
itens com preço. A loja entra no app na hora; o dono dela usa `/loja` com a
senha que você definiu.

## Pagamento dividido — Mercado Pago (split 1:1)
Com a loja conectada, o cliente paga Pix ou cartão de crédito (1x) dentro do
app e o Mercado Pago divide sozinho: a taxa dele sai primeiro da parte da
loja e a comissão do Coruripe Food (`application_fee`, % da loja sobre os
itens, sem a taxa de entrega) cai na conta do dono na hora. Loja sem conectar
continua no Pix manual (chave da loja, comissão cobrada no fim do mês em
ADM → Comissão: "Já caiu" × "Te deve") e **não** oferece cartão no app —
comissão não depende de cobrar depois.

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

## Limites do MVP
- Estado inteiro num documento JSON no Postgres (`cf_state`): ótimo pra cidade
  pequena; se crescer muito, migrar pra tabelas separadas.
- Pix/cartão dentro do app só pra loja conectada ao Mercado Pago (cartão
  exige também `MP_PUBLIC_KEY`); sem conectar, pagamento é na entrega (Pix
  direto pra chave da loja, dinheiro ou maquininha) e o app não confere esse
  Pix no banco.
- Comissão calculada sobre os itens (sem taxa de entrega), pedidos não
  recusados do mês; no Pix/cartão conectado ela já cai separada, no resto a
  cobrança é manual (ADM mostra quanto cada loja deve). Pagamento recusado/
  estornado não entra na comissão.
- Sem notificação push: a loja vê o pedido com a página do painel aberta
  (atualiza sozinha a cada 15s) + confirmação no WhatsApp dela.
