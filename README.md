# Coruripe Food

App de delivery das lojas de Coruripe/Pindorama (AL), tipo iFood da cidade.
Dono: Wesley (Cumpadi). Ele cobra comissão % das lojas; o **SENSHI** fica no
topo e paga **0%**. Projeto separado do sistema do SENSHI e do app de corridas.

## Telas
- `/` — cliente: lojas, cardápio, carrinho, checkout (Pix/dinheiro/cartão na
  entrega), taxa por bairro (Pindorama R$3, Botafogo R$7, Santa Terezinha R$8,
  Bom Sucesso R$7). Ao enviar, o pedido cai no painel da loja e o cliente pode
  confirmar no WhatsApp da loja.
- `/loja` — painel da loja: pedidos, aceitar/recusar, etapas
  (preparando → saiu → entregue), abrir/fechar a loja.
- `/admin` — ADM do dono: cadastrar/editar/apagar loja, cardápio de cada loja,
  comissão %, pedidos de todas, **comissão do mês** (quanto cada loja deve),
  trocar senha do ADM.

Começa com o SENSHI real (27 itens, WhatsApp 82 99111-6249, Pix mesmo número)
+ 3 lojas de **exemplo** (Pizzaria da Praça, Lanche do Zé, Açaí Pontal, selo
EXEMPLO, comissão 10%) pra trocar/apagar no ADM.

## Senhas iniciais (trocar no primeiro uso!)
- ADM: variável `ADMIN_PASSWORD` (padrão de código `coruripe123`) → trocar em
  ADM → Config.
- SENSHI (painel da loja): `senshi123` → trocar em ADM → Lojas → Editar.
- Lojas de exemplo: `loja123`. Loja nova: senha definida no cadastro.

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

## Limites do MVP
- Estado inteiro num documento JSON no Postgres (`cf_state`): ótimo pra cidade
  pequena; se crescer muito, migrar pra tabelas separadas.
- Pagamento é na entrega (Pix direto pra loja); o app não processa pagamento
  nem confere Pix no banco.
- Comissão calculada sobre os itens (sem taxa de entrega), pedidos não
  recusados do mês; cobrança é manual (mostra quanto cada loja deve).
- Sem notificação push: a loja vê o pedido com a página do painel aberta
  (atualiza sozinha a cada 15s) + confirmação no WhatsApp dela.
