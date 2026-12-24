'use strict';
/* Comanda imprimível (painel da loja e ADM): monta um bloco limpo de 80mm
   em #comanda-print e chama a impressão do aparelho. O CSS de impressão
   (styles.css) mostra só a comanda — serve pra térmica 80mm e pra
   impressão normal do iPhone. */
(function () {
  const brl = (n) => 'R$ ' + Number(n || 0).toFixed(2).replace('.', ',');
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const PAY = { pix: 'Pix no app', cartao_credito: 'Cartão de crédito no app',
    dinheiro: 'Dinheiro na entrega', cartao: 'Cartão na entrega' };

  function fone(w) {
    let d = String(w || '').replace(/\D/g, '');
    if (d.startsWith('55') && d.length > 11) d = d.slice(2);
    if (d.length === 11) return `(${d.slice(0, 2)}) ${d.slice(2, 7)}-${d.slice(7)}`;
    if (d.length === 10) return `(${d.slice(0, 2)}) ${d.slice(2, 6)}-${d.slice(6)}`;
    return d || '—';
  }

  function comandaHtml(o, storeName) {
    const retirada = !o.address || /retirada/i.test(o.bairro || '');
    const pago = o.paymentStatus === 'pago';
    const aguardando = ['aguardando_pix', 'aguardando_cartao'].includes(o.paymentStatus);
    const recusado = o.paymentStatus === 'pagamento_recusado';
    const quando = new Date(o.createdAt).toLocaleString('pt-BR',
      { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
    const subtotal = o.subtotal != null ? o.subtotal
      : (o.items || []).reduce((s, l) => s + l.price * l.qty, 0);
    return `
    <div class="cmd-store">${esc(storeName || o.storeName || 'Coruripe Food')}</div>
    <div class="cmd-sub">Coruripe Food</div>
    <div class="cmd-num">PEDIDO #${esc(o.number)}</div>
    <div class="cmd-center">${esc(quando)}</div>
    ${pago ? '<div class="cmd-stamp">*** PAGO ***</div>'
      : aguardando ? '<div class="cmd-stamp cmd-wait">AGUARDANDO PAGAMENTO</div>'
      : recusado ? '<div class="cmd-stamp cmd-wait">PAGAMENTO RECUSADO</div>'
      : o.payment === 'dinheiro' ? '<div class="cmd-stamp cmd-wait">DINHEIRO NA ENTREGA</div>' : ''}
    <div class="cmd-sep"></div>
    <div><b>Cliente:</b> ${esc(o.customerName || '—')}</div>
    <div><b>WhatsApp:</b> ${esc(fone(o.whatsapp))}</div>
    ${retirada
      ? '<div class="cmd-retirada">RETIRADA NO LOCAL</div>'
      : `<div><b>Endereço:</b> ${esc(o.address)}</div>
         <div><b>Bairro:</b> ${esc(o.bairro || '')}</div>
         ${o.reference ? `<div><b>Referência:</b> ${esc(o.reference)}</div>` : ''}`}
    <div class="cmd-sep"></div>
    ${(o.items || []).map((l) => `
      <div class="cmd-line"><span>${l.qty}× ${esc(l.name)}</span><span>${brl(l.price * l.qty)}</span></div>
      ${l.note ? `<div class="cmd-note">Obs: ${esc(l.note)}</div>` : ''}`).join('')}
    <div class="cmd-sep"></div>
    <div class="cmd-line"><span>Subtotal</span><span>${brl(subtotal)}</span></div>
    ${o.discount ? `<div class="cmd-line"><span>Cupom ${esc(o.couponCode || '')}</span><span>-${brl(o.discount)}</span></div>` : ''}
    <div class="cmd-line"><span>${retirada ? 'Retirada' : 'Taxa de entrega'}</span><span>${brl(retirada ? 0 : o.deliveryFee)}</span></div>
    <div class="cmd-line cmd-total"><span>TOTAL</span><span>${brl(o.total)}</span></div>
    <div class="cmd-sep"></div>
    <div><b>Pagamento:</b> ${esc(PAY[o.payment] || o.payment || '—')}${pago ? ' (PAGO)' : ''}</div>
    ${o.payment === 'dinheiro' && o.changeFor
      ? `<div><b>Troco pra:</b> ${brl(o.changeFor)} (volta ${brl(o.changeFor - o.total)})</div>`
      : o.payment === 'dinheiro' ? '<div><b>Troco:</b> sem troco</div>'
      : o.changeFor ? `<div><b>Troco pra:</b> ${brl(o.changeFor)}</div>` : ''}
    <div class="cmd-foot">Obrigado pela preferência!</div>`;
  }

  window.printComanda = function (order, storeName) {
    if (!order) return;
    let box = document.getElementById('comanda-print');
    if (!box) {
      box = document.createElement('div');
      box.id = 'comanda-print';
      document.body.appendChild(box);
    }
    box.innerHTML = comandaHtml(order, storeName);
    window.print();
  };
  window.comandaHtml = comandaHtml; // pra teste/conferência
})();
