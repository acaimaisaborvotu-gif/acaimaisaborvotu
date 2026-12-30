// =============================================================================
// IMPRESSÃO TÉRMICA ESC/POS via Web Serial (Chrome/Edge no desktop).
// Via do entregador (1 via) + via de produção (1 papel por item).
// Acentos são normalizados para ASCII p/ sair limpo em qualquer térmica.
// QZ Tray fica como alternativa (veja docs/GUIA-IMPRESSORA.md).
// =============================================================================

const ESC = 0x1b, GS = 0x1d, LF = 0x0a;
const WIDTH = 32; // 58mm = 32 colunas (use 48 para 80mm)
// Tamanho do "corpo" do papel (detalhes/acompanhamentos): altura dobrada, largura normal.
// Deixa a letra menor um pouco maior sem estourar as 32 colunas. Títulos seguem em 0x11 (maiores).
const BODY = 0x01;

// A impressora só conhece letra comum: emoji e letra enfeitada saíam como lixo no papel. O nome que vem do WhatsApp
// ("Fê 🌸", "𝓐𝓷𝓪") é onde isso mais aparece. NFKD troca a enfeitada pela comum; o que sobra fora do teclado sai.
const noAccent = (s) => String(s ?? '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
  .replace(/[\u201c\u201d]/g, '"').replace(/[\u2018\u2019]/g, "'").replace(/[\u2010-\u2015]/g, '-').replace(/[\u2022\u00b7]/g, '-')
  .replace(/[^\x00-\x7e]/g, '');
const enc = new TextEncoder();

// Construtor de comandos ESC/POS
class Ticket {
  constructor() { this.parts = []; this.cmd(ESC, 0x40); } // init
  cmd(...b) { this.parts.push(new Uint8Array(b)); return this; }
  raw(bytes) { this.parts.push(bytes); return this; }
  align(a) { return this.cmd(ESC, 0x61, a); }          // 0 esq, 1 centro, 2 dir
  bold(on) { return this.cmd(ESC, 0x45, on ? 1 : 0); }
  size(n) { return this.cmd(GS, 0x21, n); }             // 0x00 normal, 0x11 2x
  text(s) { this.parts.push(enc.encode(noAccent(s))); return this; }
  line(s = '') { return this.text(s).feed(1); }
  feed(n = 1) { for (let i = 0; i < n; i++) this.parts.push(new Uint8Array([LF])); return this; }
  rule(ch = '-') { return this.line(ch.repeat(WIDTH)); }
  cut() { return this.feed(3).cmd(GS, 0x56, 66, 0); }   // corte parcial
  bytes() { const len = this.parts.reduce((s, p) => s + p.length, 0); const out = new Uint8Array(len); let o = 0; for (const p of this.parts) { out.set(p, o); o += p.length; } return out; }
}

const padNum = (n) => String(n ?? 0).padStart(3, '0');
const money = (v) => 'R$ ' + (Number(v) || 0).toFixed(2).replace('.', ',');
// Cabeçalho com tipo + número do pedido: "Pedido Entrega 001" / "Pedido Retirada 001"
// Pedido anotado pela casa (a Íaça ou a equipe no PDV): a observação geral do pedido vai no papel.
const daCasa = (order) => order?.canal === 'whatsapp' || order?.canal === 'pdv';
// Pedido da Lia para tomar NA LOJA: na comanda é retirada, com a anotação (NF CRM, NOTA_NA_LOJA). A loja serve aberto, sem tampa.
export const tomarNaLoja = (order) => daCasa(order) && /tomar na loja/i.test(String(order.atribuicao?.observacao || ''));
const semNotaDaLoja = (s) => String(s || '').replace(/tomar na loja(?:\s*,\s*deixar aberto)?\s*\.?\s*/i, '').replace(/^[\s,.]+/, '').trim();
// Acréscimo lançado no PDV: vai na mesma sacola e na mesma viagem do pedido que já está na loja, sem outra taxa (casos #13 e #44, 29/12/2026).
const JUNTO = /JUNTO COM O #(\d+)\.?\s*/;
const juntoCom = (order) => (order?.canal === 'pdv' ? (String(order.atribuicao?.observacao || '').match(JUNTO) || [])[1] : null);
const obsDaCasa = (order) => { const o = String(order.atribuicao?.observacao || ''); return semNotaDaLoja(order.canal === 'pdv' ? o.replace(JUNTO, '') : o); };
const avisoJunto = (t, order) => { if (juntoCom(order)) t.size(0x11).bold(true).line('JUNTO COM O ' + juntoCom(order)).size(BODY).bold(false); };
// Onde o cliente toma. No PDV cada item pode ter o seu: um copo na loja e outro para viagem, no mesmo pedido (Tauany, 29/12/2026, #133). "Viagem" é de quem está
// no balcão esperando; "Retirada" continua sendo de quem vem buscar (site, Íaça, iFood, telefone), para a cozinha não confundir um com o outro.
const misturado = (order) => order?.canal === 'pdv' && order.delivery_type === 'retirada' && new Set((order.items || []).map((i) => i.onde).filter(Boolean)).size > 1;
const paraLevar = (order) => (order.canal === 'pdv' && order.atribuicao?.pdv_origem === 'balcao' ? 'Viagem' : 'Retirada');
const lugar = (order, item) => ((misturado(order) && item?.onde ? item.onde === 'loja' : tomarNaLoja(order)) ? 'Loja' : order.delivery_type === 'retirada' ? paraLevar(order) : 'Entrega');
/** Como o card do painel chama: "Tomar na loja", "Viagem", "Loja e viagem", "Retirada" ou "Entrega". Com o item, só quando o pedido é misturado. */
export const ondeEh = (order, item) => (item ? misturado(order) ? lugar(order, item) : '' : misturado(order) ? 'Loja e ' + paraLevar(order).toLowerCase() : lugar(order) === 'Loja' ? 'Tomar na loja' : lugar(order));
const avisoDoLugar = (t, order, item) => {
  const l = !item && misturado(order) ? ondeEh(order) : lugar(order, item);
  if (l === 'Retirada' || l === 'Entrega') return;
  t.size(0x11).bold(true).line(l === 'Loja' ? 'TOMAR NA LOJA' : l.toUpperCase());
  if (l === 'Loja' && /deixar aberto/i.test(String(order.atribuicao?.observacao || ''))) t.line('DEIXAR ABERTO');
  t.size(BODY).bold(false);
};
const pedidoLabel = (order, item) => 'Pedido ' + (!item && misturado(order) ? '' : lugar(order, item) + ' ') + padNum(order.daily_number);

// O telefone que vem do WhatsApp chega cru ("5517996410108"): sai igual ao do site, "(17) 99641-0108".
export const foneLegivel = (f) => { const m = String(f || '').match(/^55(\d{2})(\d{4,5})(\d{4})$/); return m ? '(' + m[1] + ') ' + m[2] + '-' + m[3] : String(f ?? ''); };

// De onde veio, em destaque: o do iFood, com o número que o cliente vê no app dele, e o que a equipe lançou no PDV (Nathan, 29/12/2026).
const origemLinha = (order) => (order.canal === 'ifood' ? '*** PEDIDO IFOOD' + (order.ifood_display_id ? ' #' + order.ifood_display_id : '') + ' ***' : order.canal === 'pdv' ? '*** PEDIDO PDV ***' : null);

// "Mousses: 1x Leite Ninho" vira "1x Mousse Leite Ninho" (pedido do dono, 03/12/2026): na cozinha
// a pessoa lê só a linha e confundia mousse de morango com a fruta. Vale para mousse, sorvete e cobertura.
const TIPO_DO_GRUPO = [[/^mousses?$/i, 'Mousse'], [/^sorvetes?$/i, 'Sorvete'], [/^coberturas?$/i, 'Cobertura']];
function comTipo(grupo, item) {
  const tipo = (TIPO_DO_GRUPO.find(([re]) => re.test(String(grupo || '').trim())) || [])[1];
  if (!tipo) return item;
  const m = String(item).match(/^(\s*\d+\s*x\s+)?(.*)$/i);
  const nome = m[2] || '';
  if (noAccent(nome).toLowerCase().startsWith(noAccent(tipo).toLowerCase())) return item;   // já vem "Mousse Morango"
  return (m[1] || '') + tipo + ' ' + nome;
}

// Expande linhas do pedido em unidades (qtd 2 => 2 papeis)
function explode(items) {
  const units = [];
  for (const it of items) for (let i = 0; i < (it.qtd || 1); i++) units.push(it);
  return units;
}

// Bebida com sabor e quantidade dentro (iFood manda "Refrigerante Lata" 1x com "2x Coca"): a quantidade
// de latas é a do sabor, não a da linha. Antes saía "1x Refrigerante Lata (Coca)" e ia 1 lata só (19/12/2026).
function bebidaLinha(b) {
  const q = b.qtd || 1;
  const sab = (b.blocos || []).find((x) => x.t === 'sec' && /sabor/i.test(x.nome || ''));
  if (!sab || !(sab.itens || []).length) return { qtd: q, txt: '' };
  const partes = sab.itens.map((s) => {
    const m = String(s).match(/^\s*(\d+)\s*x\s+(.*)$/i);
    return { n: m ? Number(m[1]) : 1, nome: m ? m[2] : String(s) };
  });
  const total = q * partes.reduce((a, p) => a + p.n, 0);
  const txt = partes.length === 1
    ? ' (' + partes[0].nome + ')'
    : ' (' + partes.map((p) => (p.n * q) + 'x ' + p.nome).join(', ') + ')';
  return { qtd: total, txt };
}
const ehBebida = (it) => it && it.catId === 'bebidas';
// Bebida, bala, chiclete: a cozinha não faz nada (o avulso do PDV diz se precisa dela).
const semPreparo = (it) => ehBebida(it) || it?.semPreparo === true;
// Lançado no PDV para levar ou tomar na loja: o papel fica com o cliente (Dijalma, 29/12/2026).
const viaDoCliente = (order) => order?.canal === 'pdv' && order.delivery_type === 'retirada';
const FORMA = { pix: 'Pix', cartao: 'Cartao', dinheiro: 'Dinheiro' }, forma = (order) => FORMA[order.payment_method] || order.payment_method;
const jaPagou = (order) => 'JA PAGO' + (order.atribuicao?.pago?.conferido_em ? '' : ' (' + forma(order) + ')');   // pagou depois de lançar: a forma pode ser outra

// Observação de cada item do pedido da Lia: a porta grava como bloco de texto "Obs: ...".
const obsDoItem = (it) => (it.blocos || []).filter((b) => b && b.t !== 'sec' && /^obs:/i.test(String(b.txt || ''))).map((b) => String(b.txt).replace(/^obs:\s*/i, ''));

// PAGAMENTO SEPARADO (pedido da Lia): quanto cobrar de cada pessoa, com a taxa ja dividida igual entre elas.
// Mesma conta e mesmo formato do NF CRM (src/features/loja/pagamento-separado.ts): mudou um, muda o outro.
// O nome vem da observação do item ("Martim" ou "Martim, sem granola"). Conta em centavos: a soma bate com o
// total (a sobra de centavo vai nos primeiros). Item sem nome, ou uma pessoa só: devolve null e nao arrisca a conta.
export function valorPorPessoa(order) {
  const grupos = new Map();
  for (const it of order.items || []) {
    const nome = String(obsDoItem(it)[0] || '').split(/[,.;:(\n]| - /)[0].replace(/^(para|pra|pro)\s+(o\s+|a\s+)?/i, '').trim();
    if (!nome) return null;
    const k = noAccent(nome).toLowerCase();
    const g = grupos.get(k) || { nome, cent: 0 };
    g.cent += Math.round(Number(it.precoUnit || 0) * 100) * (it.qtd || 1);
    grupos.set(k, g);
  }
  const lista = [...grupos.values()];
  if (lista.length < 2) return null;
  const total = Math.round(Number(order.total || 0) * 100);
  const resto = total - lista.reduce((n, g) => n + g.cent, 0);   // taxa (menos desconto, se houver)
  if (resto < 0) return null;
  const base = Math.floor(resto / lista.length); const sobra = resto - base * lista.length;
  // a forma de cada um vem na observação do pedido: "PAGAMENTO SEPARADO: Martim (Pix), Joao (Cartao)"
  const formas = {};
  for (const m of String(order.atribuicao?.observacao || '').replace(/^.*?pagamento\s+separado\s*:?/i, '').matchAll(/([^,.;:()]+)\(([^()]+)\)/g)) {
    formas[noAccent(m[1].trim()).toLowerCase()] = m[2].trim();
  }
  return lista.map((g, i) => ({ nome: g.nome, forma: formas[noAccent(g.nome).toLowerCase()] || '', valor: (g.cent + base + (i < sobra ? 1 : 0)) / 100 }));
}

// Pedido da Lia com PAGAMENTO SEPARADO: quem pagou no Pix a equipe só confere (ninguém cobra de novo) e o resto o
// entregador cobra. Usado aqui e na faixa vermelha do card do painel. Pedido comum, ou item sem dono: null.
export function pagamentoSeparado(order) {
  if (order.canal !== 'whatsapp' || !/pagamento\s+separado/i.test(String(order.atribuicao?.observacao || ''))) return null;
  const partes = valorPorPessoa(order);
  if (!partes) return null;
  const ehPix = (x) => /^pix/i.test(x.forma) || (!x.forma && order.payment_method === 'pix');
  const cobrar = partes.filter((x) => !ehPix(x));
  return { pix: partes.filter(ehPix), cobrar, totalACobrar: Math.round(cobrar.reduce((n, x) => n + x.valor * 100, 0)) / 100 };
}
// Quem retira pela Íaça paga no caixa como quiser: a comanda guarda "cartao" só porque precisa de uma forma, e a anotação diz a verdade.
export const pagaNoBalcao = (order) => order?.canal === 'whatsapp' && order.delivery_type === 'retirada' && /paga no balc[aã]o/i.test(String(order.atribuicao?.observacao || ''));

// Pix pago ANTES de o pedido chegar, com a comanda mandando cobrar (site ou Íaça). Quem anota é o sistema, ao receber o comprovante no
// WhatsApp (atribuicao.pago). caiu: null = a loja ainda não conferiu; true = não cobrar; false = cobrar normal. O pedido #36 de
// 28/12/2026 foi cobrado duas vezes: o cliente pagou antes, o papel dizia "PIX na entrega" e a loja teve de devolver R$ 43,00.
export function pixAntes(order) {
  const p = order?.atribuicao?.pago;
  if (!p || order.canal === 'ifood' || pagamentoSeparado(order)) return null;
  const valor = Number(p.valor) || 0;
  const falta = valor > 0 ? Math.max(0, Math.round((Number(order.total || 0) - valor) * 100) / 100) : 0;   // pagou menos: o resto se cobra
  return { valor, falta, confere: valor > 0 && Math.abs(valor - Number(order.total || 0)) < 0.01, caiu: typeof p.caiu === 'boolean' ? p.caiu : null };
}
// "Maria Eduarda (Cartao)   R$ 23,67": nome comprido corta o NOME, nunca a forma nem o valor.
const linhaPessoa = (nome, forma, valor) => {
  const suf = forma ? ' (' + noAccent(forma) + ')' : ''; const val = money(valor);
  return lr(noAccent(nome).slice(0, WIDTH - suf.length - val.length - 1) + suf, val);
};
// O que a cozinha precisa ler da observação geral do pedido da Lia: tudo, menos a parte do pagamento. No site isso não
// existe (cada item tem a sua), mas a Lia pode anotar aqui o preparo ("metade iogurte, creme de pistache extra").
export function obsParaCozinha(order) {
  if (!daCasa(order)) return '';
  if (order.canal === 'pdv') return obsDaCasa(order);   // recado escrito à mão pela equipe: a cozinha lê inteiro
  return obsDaCasa(order)
    .replace(/pagamento\s+separado\s*:?\s*(?:[^(),.]+\([^()]+\)\s*,?\s*)*\.?/i, '').replace(/pagamento em 2 formas:[^.]*\.?/i, '')   // a divisão é do entregador (duas-formas.ts, no NF CRM)
    .replace(/(?:^|\.\s*)(?:pix na (?:maquininha|entrega)|levar (?:a )?maquininha|troco para [^.]+)\.?(?=\s|$)/gi, '.')
    .replace(/^[\s.]+/, '').replace(/\s+/g, ' ').trim();
}
const formaCurta = (f) => String(f || '').split(',')[0].trim();                                   // "Dinheiro, troco para 50" -> "Dinheiro"
const trocoDe = (f) => { const m = String(f || '').match(/troco\s+para\s+(.+)$/i); return m ? m[1].trim() : ''; };

// ---- Via do entregador (1 via) ----
export function deliveryTicket(order, store, rotulo) {
  const t = new Ticket();
  const totalItens = (order.items || []).reduce((n, it) => n + (ehBebida(it) ? bebidaLinha(it).qtd : (it.qtd || 1)), 0);
  const retirada = order.delivery_type === 'retirada';
  t.align(1).bold(true).size(0x11).line(noAccent(store?.nome || 'ACAI MAIS SABOR'));
  t.size(0).line(rotulo || (viaDoCliente(order) ? 'VIA DO CLIENTE' : tomarNaLoja(order) ? 'VIA DO CAIXA' : retirada ? 'VIA DA RETIRADA' : 'VIA DO ENTREGADOR')).bold(false);
  t.size(0x11).bold(true).line(pedidoLabel(order)).size(BODY).bold(false);
  if (origemLinha(order)) t.bold(true).line(origemLinha(order)).bold(false);
  avisoJunto(t, order);
  avisoDoLugar(t, order);
  t.align(0).rule();
  if (!(viaDoCliente(order) && /^balc[aã]o$/i.test(String(order.customer_name || '')))) t.line('Cliente: ' + order.customer_name);
  if (order.customer_phone) t.line('Tel: ' + foneLegivel(order.customer_phone));
  if (!retirada && order.address) { t.bold(true); wrap('End: ' + order.address).forEach((l) => t.line(l)); t.bold(false); } // endereço em negrito p/ o entregador ler fácil
  else if (retirada && order.address) wrap(order.address).forEach((l) => t.line(l)); // na retirada o address carrega a observação do cliente
  // Observação geral do pedido da Lia (ex.: PAGAMENTO SEPARADO). Antes só aparecia no card do painel (21/12/2026).
  const antes = pixAntes(order), obsBruta = daCasa(order) ? obsDaCasa(order) : '';
  // tudo pago: a nota de como cobrar não sai, para o papel não dizer duas coisas
  const obsPedido = antes?.caiu === true && !antes.falta ? obsBruta.replace(/(?:pix na (?:maquininha|entrega)|paga no balc[aã]o|troco para combinar na hora)\s*\.?\s*/gi, '').trim() : obsBruta;
  const separado = /pagamento\s+separado/i.test(obsPedido);
  const porPessoa = pagamentoSeparado(order);
  // com o quadro de valores embaixo, a lista de nomes nao se repete aqui em cima
  const obsCurta = porPessoa ? obsPedido.replace(/(pagamento\s+separado)\s*:\s*[^()]+\([^()]+\)(?:\s*,\s*[^(),.]+\([^()]+\))*/i, '$1') : obsPedido;
  if (obsPedido) { t.bold(true); wrap('OBS: ' + noAccent(obsCurta)).forEach((l) => t.line(l)); t.bold(false); }
  // Itens com valor unitario (pra cobrar por copo / dividir a conta). 1 linha por item.
  t.bold(true).line('Itens na sacola: ' + totalItens).bold(false);
  const donoDoItem = (it) => { if (separado) obsDoItem(it).forEach((o) => wrap('> ' + noAccent(o)).forEach((l) => t.line('   ' + l))); };   // de quem é o copo
  const linhaDoItem = (it) => {
    if (ehBebida(it) && bebidaLinha(it).txt) { const bl = bebidaLinha(it); t.line(lr(bl.qtd + 'x ' + noAccent(it.nome), money(it.precoUnit * (it.qtd || 1)))); donoDoItem(it); return; }
    const q = it.qtd || 1;
    const right = money(it.precoUnit) + (q > 1 ? ' c/u' : '');
    t.line(lr(q + 'x ' + noAccent(it.nome), right));
    donoDoItem(it);
  };
  if (misturado(order)) ['loja', 'viagem'].forEach((k) => { t.bold(true).line((k === 'loja' ? 'TOMAR NA LOJA' : paraLevar(order).toUpperCase()) + ':').bold(false); order.items.filter((it) => (it.onde === 'loja') === (k === 'loja')).forEach(linhaDoItem); });
  else (order.items || []).forEach(linhaDoItem);
  // Aviso de bebida (que não vai pra produção): o entregador/atendente vê o que pegar.
  const bebidas = (order.items || []).filter((it) => it.catId === 'bebidas');
  if (bebidas.length) {
    t.feed(1).bold(true).line('ATENCAO - TEM BEBIDA:');
    bebidas.forEach((b) => {
      const bl = bebidaLinha(b);
      t.line('  ' + bl.qtd + 'x ' + noAccent(b.nome) + noAccent(bl.txt));
    });
    t.bold(false).feed(1);
  }
  t.rule();
  if (order.canal === 'ifood') {
    const x = order.ifood_extra || {};
    const receber = Number(x.a_receber) || 0;
    t.size(0x11).bold(true);
    (receber > 0 ? ['RECEBER: ' + money(receber)] : ['JA PAGO NO IFOOD', 'NAO COBRAR']).forEach((l) => t.line(l));
    t.size(BODY).bold(false);
    if (order._valoresLoja) t.line('Valores do cardapio da loja');   // o valor do iFood fica so no painel
    else (x.pagamentos || []).forEach((pg) => wrap(noAccent(pg.rotulo + ': ' + money(pg.valor))).forEach((l) => t.line(l)));   // o troco sai na linha "Troco para" logo abaixo
    if (!order._valoresLoja) (x.cupons || []).forEach((c) => wrap(noAccent('Cupom -' + money(c.valor) + ((c.patrocinio || []).length ? ' pago por ' + c.patrocinio.map((pp) => (pp.quem === 'IFOOD' ? 'iFood' : pp.quem === 'MERCHANT' ? 'loja' : pp.quem)).join('+') : ''))).forEach((l) => t.line(l)));
    if (x.codigo_coleta) t.bold(true).line('Cod. coleta: ' + x.codigo_coleta).bold(false);
    if (x.localizador) t.line('Localizador: ' + x.localizador);
    if (x.cpf_cnpj) t.line('CPF/CNPJ na nota: ' + x.cpf_cnpj);
  }
  const pg = pagaNoBalcao(order) ? 'no balcao, na hora' : order.canal === 'pdv' && retirada ? ({ pix: 'PIX', cartao: 'Cartao', dinheiro: 'Dinheiro' }[order.payment_method] || '') + ', no balcao' : { pix: 'PIX na entrega', cartao: 'Cartao na maquininha', dinheiro: 'Dinheiro' }[order.payment_method] || order.payment_method || '';
  // Pix pelo WhatsApp (Lia): o cliente paga antes, pela chave; a equipe confere o comprovante na conversa.
  if (porPessoa) {
    if (porPessoa.pix.length) {
      t.size(0x11).bold(true).line('PIX: CONFERIR SE CAIU').size(BODY);
      porPessoa.pix.forEach((x) => t.line(linhaPessoa(x.nome, 'pagou no Pix', x.valor)));
      t.bold(false).line('Confira o comprovante na conversa');
      t.line('Caiu? Nao cobrar de novo.').feed(1);
    } else t.line('Pagamento: cada um paga o seu');
  } else if (viaDoCliente(order) && antes?.caiu === true && !antes.falta) {
    t.bold(true).line(jaPagou(order)).bold(false);   // quem lê é o cliente: sem "NAO COBRAR"
  } else if (antes && antes.caiu === true) {
    t.size(0x11).bold(true);
    (antes.falta ? ['PAGO EM PARTE', 'COBRAR ' + money(antes.falta)] : [order.canal === 'pdv' ? 'JA PAGO' : 'JA PAGO NO PIX', 'NAO COBRAR']).forEach((l) => t.line(l));
    t.size(BODY).bold(false);
    if (order.canal === 'pdv' && !order.atribuicao.pago.conferido_em) t.line('Pago em ' + ({ pix: 'Pix', cartao: 'Cartao', dinheiro: 'Dinheiro' }[order.payment_method] || order.payment_method));   // para o fechamento do caixa; pagou depois de lançar, a forma pode ser outra
    else if (!antes.confere && antes.valor > 0) t.line('Pix de ' + money(antes.valor) + ' ja recebido');
  } else if (antes && antes.caiu === null) {
    t.size(0x11).bold(true).line('PIX: CONFERIR SE CAIU').size(BODY).bold(false);
    t.line('Cliente mandou comprovante' + (antes.valor > 0 ? ' de ' + money(antes.valor) : ''));
    t.line('Caiu? Nao cobrar de novo.');
  } else if (order.canal === 'whatsapp' && order.payment_method === 'pix') {
    t.size(0x11).bold(true);
    ['PIX PELO WHATSAPP', 'CONFIRMAR RECEBIMENTO'].forEach((l) => t.line(l));
    t.size(BODY).bold(false);
    t.line('Confira o comprovante na conversa');
  } else if (order.canal !== 'ifood') t.line('Pagamento: ' + pg);
  const aCobrar = antes?.caiu === true ? antes.falta : Number(order.total);   // o Pix que caiu não se cobra: o troco é sobre o que falta
  if (!porPessoa && aCobrar > 0 && order.payment_method === 'dinheiro' && order.change_for) {
    const troco = parseFloat(String(order.change_for).replace(',', '.')) - aCobrar;
    t.line('Troco para: R$ ' + order.change_for + (isFinite(troco) ? '  (troco ' + money(troco) + ')' : ''));
  }
  if (!viaDoCliente(order) || Number(order.discount) > 0) t.line('Subtotal: ' + money(order.subtotal));
  if (!retirada) t.line(juntoCom(order) && !Number(order.delivery_fee) ? 'Entrega: ja cobrada no ' + juntoCom(order) : 'Taxa de entrega: ' + money(order.delivery_fee));
  if (Number(order.discount) > 0) t.line('Desconto' + (order.coupon ? ' (' + order.coupon + ')' : '') + ': -' + money(order.discount));
  t.size(0x11).bold(true).line('TOTAL: ' + money(order.total)).size(BODY).bold(false);
  if (porPessoa && porPessoa.cobrar.length) {
    t.feed(1).size(0x11).bold(true).line(tomarNaLoja(order) ? 'COBRAR NA LOJA' : retirada ? 'COBRAR NA RETIRADA' : 'COBRAR NA ENTREGA').size(BODY);
    porPessoa.cobrar.forEach((x) => {
      t.line(linhaPessoa(x.nome, formaCurta(x.forma), x.valor));
      const tr = trocoDe(x.forma);
      if (tr) {
        const volta = parseFloat(tr.replace(/[^\d,.]/g, '').replace(',', '.')) - x.valor;
        t.bold(false).line('   Troco para ' + noAccent(tr) + (isFinite(volta) && volta >= 0 ? ' (levar ' + money(volta) + ')' : '')).bold(true);
      }
    });
    t.line(lr('Total a cobrar', money(porPessoa.totalACobrar))).bold(false);
    if (!retirada) t.line('(a taxa ja esta dividida)');
  } else if (porPessoa) t.feed(1).bold(true).line('Nada a cobrar se o Pix caiu').bold(false);
  t.rule();
  const tempo = order.eta_max || order.eta_min;
  if (tempo) {
    const base = new Date(order.created_at || Date.now());
    const lim = new Date(base.getTime() + Number(tempo) * 60000);
    const hora = String(lim.getHours()).padStart(2, '0') + 'h' + String(lim.getMinutes()).padStart(2, '0');
    t.align(1).bold(true).line((retirada ? 'Pronto ate ' : 'Entrega maxima ate ') + hora).bold(false);
  }
  t.cut();
  return t.bytes();
}

// ---- Via das bebidas: sai junto com a via do entregador (pra grampear). NÃO vai pra produção. ----
// so: é o único papel do pedido (só água ou bala, no balcão): leva também o valor e o pagamento.
export function bebidaTicket(order, so = false) {
  const bebidas = (order.items || []).filter(semPreparo);
  if (!bebidas.length) return null;
  const t = new Ticket();
  t.align(1).size(0x11).bold(true).line(pedidoLabel(order)).size(0).bold(false);
  t.line(so ? 'PDV - entregar no balcao' : tomarNaLoja(order) ? 'BEBIDAS - servir na loja' : viaDoCliente(order) ? 'BEBIDAS - entregar no balcao' : 'BEBIDAS - vai com a entrega');
  avisoJunto(t, order);
  t.align(0).rule();
  t.size(BODY).bold(true);
  bebidas.forEach((b) => {
    const sab = (b.blocos || []).find((x) => x.t === 'sec' && /sabor/i.test(x.nome || ''));
    const bl = bebidaLinha(b);
    const lin = bl.qtd + 'x ' + noAccent(b.nome) + noAccent(bl.txt);
    if (misturado(order)) wrap(lin + ' - ' + lugar(order, b).toUpperCase()).forEach((l) => t.line(l)); else t.line(lin);
    if (order.canal === 'whatsapp') obsDoItem(b).forEach((o) => wrap('> ' + noAccent(o)).forEach((l) => t.line('   ' + l)));   // "bem gelada", de quem e
  });
  if (so) { const p = pixAntes(order); t.bold(false).rule().bold(true).line(money(order.total)).line(p?.caiu === true && !p.falta ? jaPagou(order) : 'COBRAR (' + forma(order) + ')'); }
  t.bold(false).size(0);
  t.line(''.padEnd(WIDTH, '='));
  t.cut();
  return t.bytes();
}

// ---- Vias de produção (1 papel por item) ----
export function productionTickets(order) {
  // Bebidas (água, refri, etc.) NÃO geram via de produção: a cozinha não faz bebida.
  // Elas saem só na via do entregador (aviso "TEM BEBIDA"). Veja deliveryTicket.
  const units = explode((order.items || []).filter((it) => !semPreparo(it)));
  const total = units.length;
  const chunks = [];
  units.forEach((it, idx) => {
    const t = new Ticket();
    t.align(1).size(0x11).bold(true).line(pedidoLabel(order, it)).size(BODY).bold(false);
    if (origemLinha(order)) t.bold(true).line(origemLinha(order)).bold(false);
    avisoJunto(t, order);
    t.line('Producao ' + padNum(idx + 1) + ' - Item ' + String(idx + 1).padStart(2, '0') + ' de ' + String(total).padStart(2, '0'));
    avisoDoLugar(t, order, it);
    t.align(0).rule();
    t.bold(true).size(0x11).line(it.nomeCozinha || it.nome).size(BODY).bold(false);   // nomeCozinha/blocosCozinha: iFood no padrão do cardápio (ifood-valores.js)
    const blocos = it.blocosCozinha || it.blocos || [];
    if (blocos.length) {
      blocos.forEach((b) => {
        if (b.t === 'sec') { t.bold(true).line(noAccent(b.nome + ':')).bold(false); (b.itens || []).forEach((x) => t.line('  ' + noAccent(comTipo(b.nome, x)))); }
        else if (b.t === 'combo') { t.bold(true).line('Combinado:').line('  ' + noAccent(b.nome)).bold(false); if (b.desc) wrap(noAccent(b.desc)).forEach((l) => t.line(l)); }
        else if (b.t === 'obs') { t.feed(1).bold(true).line('OBS: ' + noAccent(b.txt)).bold(false); }
        else if (order.canal === 'whatsapp' && /^obs:/i.test(String(b.txt || ''))) { t.feed(1).bold(true); wrap('OBS: ' + noAccent(String(b.txt).replace(/^obs:\s*/i, ''))).forEach((l) => t.line(l)); t.bold(false); }   // da Lia: em destaque, como a do site
        else t.line(noAccent(b.txt));
      });
    } else if (it.detalhes && it.detalhes.length) {
      it.detalhes.forEach((d) => t.line(noAccent(d)));   // pedidos antigos (formato anterior)
    }
    const geral = obsParaCozinha(order);
    if (geral) { t.feed(1).bold(true); wrap('OBS DO PEDIDO: ' + noAccent(geral)).forEach((l) => t.line(l)); t.bold(false); }
    // itens simples (bebida, chocolate quente) saem so com o nome, sem "Puro, sem acompanhamento"
    if (it.precoUnit != null) t.feed(1).bold(true).line('Valor: ' + money(it.precoUnit)).bold(false);
    t.line(''.padEnd(WIDTH, '='));
    t.cut();
    chunks.push(t.bytes());
  });
  return chunks;
}

function wrap(s, width = WIDTH) {
  const words = String(s).split(' '); const lines = []; let cur = '';
  for (const w of words) { if ((cur + ' ' + w).trim().length > width) { lines.push(cur.trim()); cur = w; } else cur += ' ' + w; }
  if (cur.trim()) lines.push(cur.trim());
  return lines.length ? lines : [''];
}

// Alinha numa linha: texto à esquerda + valor à direita (trunca a esquerda se faltar espaço).
function lr(left, right, width = WIDTH) {
  left = String(left); right = String(right);
  const max = width - right.length - 1;
  if (left.length > max) left = left.slice(0, Math.max(0, max));
  return left.padEnd(width - right.length) + right;
}

// ---- Relatório de vendas do dia (impressão térmica) ----
export function reportTicket(report, store) {
  const t = new Ticket();
  t.align(1).bold(true).size(0x11).line(noAccent(store?.nome || 'ACAI MAIS SABOR')).size(0).bold(false);
  t.line('RELATORIO DE VENDAS').line(report.dataLabel || '');
  t.align(0).rule();
  // Só os TOTAIS do dia (sem listar venda por venda).
  const vendas = report.vendas || [];
  const canc = report.cancelados || [];
  const cancVal = canc.reduce((s, o) => s + Number(o.total || 0), 0);
  t.bold(true).line(lr('Vendas do dia:', String(vendas.length))).bold(false);
  t.line(lr('Venda (produtos):', money(report.vendaSemTaxa)));
  t.line(lr('Taxa de entrega:', money(report.taxaTotal)));
  t.feed(1).size(0x11).bold(true).line('TOTAL: ' + money(report.vendaComTaxa)).size(BODY).bold(false);
  t.rule();
  t.bold(true).line(lr('Cancelados:', String(canc.length))).bold(false);
  t.line(lr('Valor cancelado:', money(cancVal)));
  t.rule();
  t.align(1).line('Zera amanha junto com os pedidos').align(0);
  t.cut();
  return t.bytes();
}

// =============================================================================
// Transporte: QZ Tray (impressora instalada no Windows, ex: EPSON TM-T20)
// ou Web Serial (impressora em porta serial/USB direta) como alternativa.
// =============================================================================
const PCFG_KEY = 'ams_printer_cfg';
let pcfg = {};
try { pcfg = JSON.parse(localStorage.getItem(PCFG_KEY) || '{}'); } catch (e) {}

let port = null;   // web serial
let _qz = null;    // window.qz

function bytesToB64(bytes) {
  let bin = ''; const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  return btoa(bin);
}

async function loadQz() {
  if (window.qz) return window.qz;
  await new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = 'https://cdn.jsdelivr.net/npm/qz-tray@2.2.4/qz-tray.js';
    s.onload = resolve;
    s.onerror = () => reject(new Error('Não consegui carregar o QZ Tray (sem internet?)'));
    document.head.appendChild(s);
  });
  return window.qz;
}

async function qzConnect() {
  const qz = await loadQz();
  // Modo sem assinatura: o QZ Tray pede pra você liberar uma vez (marque "lembrar").
  qz.security.setCertificatePromise((resolve) => resolve());
  qz.security.setSignaturePromise(() => (resolve) => resolve());
  if (!qz.websocket.isActive()) await qz.websocket.connect();
  _qz = qz;
  return qz;
}

export const printer = {
  supportsSerial() { return 'serial' in navigator; },
  config() { return pcfg; },
  setConfig(method, printerName) { pcfg = { method, printer: printerName }; localStorage.setItem(PCFG_KEY, JSON.stringify(pcfg)); },

  // ---- QZ Tray ----
  async qzListPrinters() { const qz = await qzConnect(); return await qz.printers.find(); },
  async qzPrint(jobs) {
    const qz = _qz?.websocket.isActive() ? _qz : await qzConnect();   // o QZ caiu e voltou: reconecta, sem precisar de F5
    if (!pcfg.printer) throw new Error('Escolha a impressora primeiro');
    const config = qz.configs.create(pcfg.printer);
    const data = jobs.map((b) => ({ type: 'raw', format: 'base64', data: bytesToB64(b) }));
    await qz.print(config, data);
  },

  // ---- Web Serial ----
  connected() { return !!port; },
  async reconnectSerial() {
    if (!this.supportsSerial()) return false;
    try { const ports = await navigator.serial.getPorts(); if (ports.length) { port = ports[0]; if (!port.readable) await port.open({ baudRate: 9600 }); return true; } } catch (e) {}
    return false;
  },
  async connectSerial() {
    if (!this.supportsSerial()) throw new Error('Web Serial não suportado. Use o QZ Tray.');
    port = await navigator.serial.requestPort();
    await port.open({ baudRate: 9600 });
    this.setConfig('serial', 'Serial (USB)');
    return true;
  },
  async writeSerial(bytes) {
    if (!port) { const ok = await this.reconnectSerial(); if (!ok) throw new Error('Impressora serial não conectada'); }
    if (!port.writable) await port.open({ baudRate: 9600 });
    const writer = port.writable.getWriter();
    try { await writer.write(bytes); } finally { writer.releaseLock(); }
  },

  // ---- Comum ----
  // Imprime: vias do entregador + via das bebidas (grampear junto) + vias de produção (1 por item, sem bebida)
  async printOrder(order, store) {
    // 1 via do entregador, tanto na entrega quanto na retirada.
    // iFood: 2 vias (pedido do Djalma, 24/11/2026): uma fica na caixinha do iFood pra sangria, a outra vai com o entregador.
    const vias = order.canal === 'ifood'
      ? [deliveryTicket(order, store, 'VIA CAIXA IFOOD (SANGRIA)'), deliveryTicket(order, store)]
      : [deliveryTicket(order, store)];
    const bebida = bebidaTicket(order); // sai logo após a via do entregador, pra grampear junto
    // só água ou bala, no balcão: um papel pequeno e pronto (Dijalma, 29/12/2026: "gasta papel")
    const soPequeno = viaDoCliente(order) && (order.items || []).length > 0 && order.items.every(semPreparo);
    const jobs = soPequeno ? [bebidaTicket(order, true)] : [...vias, ...(bebida ? [bebida] : []), ...productionTickets(order)];
    if (pcfg.method === 'serial') { for (const j of jobs) { await this.writeSerial(j); await new Promise((r) => setTimeout(r, 250)); } }
    else { await this.qzPrint(jobs); }
    return jobs.length;
  },
  // Só a via do entregador, quando o pagamento mudou depois de impressa.
  async printEntrega(order, store) {
    const jobs = [deliveryTicket(order, store, (order.delivery_type === 'retirada' ? 'RETIRADA' : 'ENTREGADOR') + ': VALE ESTA VIA')];
    if (pcfg.method === 'serial') { for (const j of jobs) await this.writeSerial(j); }
    else { await this.qzPrint(jobs); }
    return jobs.length;
  },
  // Relatório de vendas do dia (1 papel).
  async printReport(report, store) {
    const jobs = [reportTicket(report, store)];
    if (pcfg.method === 'serial') { for (const j of jobs) { await this.writeSerial(j); await new Promise((r) => setTimeout(r, 250)); } }
    else { await this.qzPrint(jobs); }
    return jobs.length;
  },
  async test(store) {
    const t = new Ticket();
    t.align(1).bold(true).size(0x11).line(noAccent(store?.nome || 'ACAI MAIS SABOR')).size(0).bold(false);
    t.line('Teste de impressao').rule().align(0)
      .line('Se voce esta lendo isso,').line('a impressora esta OK!').cut();
    if (pcfg.method === 'serial') await this.writeSerial(t.bytes());
    else await this.qzPrint([t.bytes()]);
  },
};
