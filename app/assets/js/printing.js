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

const noAccent = (s) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '');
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
const pedidoLabel = (order) => 'Pedido ' + (order.delivery_type === 'retirada' ? 'Retirada' : 'Entrega') + ' ' + padNum(order.daily_number);

// Pedido do iFood: linha de destaque com o número que o cliente vê no app do iFood.
const ifoodLinha = (order) => (order.canal === 'ifood' ? '*** PEDIDO IFOOD' + (order.ifood_display_id ? ' #' + order.ifood_display_id : '') + ' ***' : null);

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

// ---- Via do entregador (1 via) ----
export function deliveryTicket(order, store, rotulo) {
  const t = new Ticket();
  const totalItens = (order.items || []).reduce((n, it) => n + (ehBebida(it) ? bebidaLinha(it).qtd : (it.qtd || 1)), 0);
  const retirada = order.delivery_type === 'retirada';
  t.align(1).bold(true).size(0x11).line(noAccent(store?.nome || 'ACAI MAIS SABOR'));
  t.size(0).line(rotulo || (retirada ? 'VIA DA RETIRADA' : 'VIA DO ENTREGADOR')).bold(false);
  t.size(0x11).bold(true).line(pedidoLabel(order)).size(BODY).bold(false);
  if (ifoodLinha(order)) t.bold(true).line(ifoodLinha(order)).bold(false);
  t.align(0).rule();
  t.line('Cliente: ' + order.customer_name);
  t.line('Tel: ' + order.customer_phone);
  if (!retirada && order.address) { t.bold(true); wrap('End: ' + order.address).forEach((l) => t.line(l)); t.bold(false); } // endereço em negrito p/ o entregador ler fácil
  else if (retirada && order.address) wrap(order.address).forEach((l) => t.line(l)); // na retirada o address carrega a observação do cliente
  // Itens com valor unitario (pra cobrar por copo / dividir a conta). 1 linha por item.
  t.bold(true).line('Itens na sacola: ' + totalItens).bold(false);
  (order.items || []).forEach((it) => {
    if (ehBebida(it) && bebidaLinha(it).txt) { const bl = bebidaLinha(it); t.line(lr(bl.qtd + 'x ' + noAccent(it.nome), money(it.precoUnit * (it.qtd || 1)))); return; }
    const q = it.qtd || 1;
    const right = money(it.precoUnit) + (q > 1 ? ' c/u' : '');
    t.line(lr(q + 'x ' + noAccent(it.nome), right));
  });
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
  const pg = { pix: 'PIX na entrega', cartao: 'Cartao na maquininha', dinheiro: 'Dinheiro' }[order.payment_method] || order.payment_method || '';
  // Pix pelo WhatsApp (Lia): o cliente paga antes, pela chave; a equipe confere o comprovante na conversa.
  if (order.canal === 'whatsapp' && order.payment_method === 'pix') {
    t.size(0x11).bold(true);
    ['PIX PELO WHATSAPP', 'CONFIRMAR RECEBIMENTO'].forEach((l) => t.line(l));
    t.size(BODY).bold(false);
    t.line('Confira o comprovante na conversa');
  } else if (order.canal !== 'ifood') t.line('Pagamento: ' + pg);
  if (order.payment_method === 'dinheiro' && order.change_for) {
    const troco = parseFloat(String(order.change_for).replace(',', '.')) - Number(order.total);
    t.line('Troco para: R$ ' + order.change_for + (isFinite(troco) ? '  (troco ' + money(troco) + ')' : ''));
  }
  t.line('Subtotal: ' + money(order.subtotal));
  if (!retirada) t.line('Taxa de entrega: ' + money(order.delivery_fee));
  if (Number(order.discount) > 0) t.line('Desconto' + (order.coupon ? ' (' + order.coupon + ')' : '') + ': -' + money(order.discount));
  t.size(0x11).bold(true).line('TOTAL: ' + money(order.total)).size(BODY).bold(false);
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
export function bebidaTicket(order) {
  const bebidas = (order.items || []).filter((it) => it.catId === 'bebidas');
  if (!bebidas.length) return null;
  const t = new Ticket();
  t.align(1).size(0x11).bold(true).line(pedidoLabel(order)).size(0).bold(false);
  t.line('BEBIDAS - vai com a entrega');
  t.align(0).rule();
  t.size(BODY).bold(true);
  bebidas.forEach((b) => {
    const sab = (b.blocos || []).find((x) => x.t === 'sec' && /sabor/i.test(x.nome || ''));
    const bl = bebidaLinha(b);
    t.line(bl.qtd + 'x ' + noAccent(b.nome) + noAccent(bl.txt));
  });
  t.bold(false).size(0);
  t.line(''.padEnd(WIDTH, '='));
  t.cut();
  return t.bytes();
}

// ---- Vias de produção (1 papel por item) ----
export function productionTickets(order) {
  // Bebidas (água, refri, etc.) NÃO geram via de produção: a cozinha não faz bebida.
  // Elas saem só na via do entregador (aviso "TEM BEBIDA"). Veja deliveryTicket.
  const units = explode((order.items || []).filter((it) => it.catId !== 'bebidas'));
  const total = units.length;
  const chunks = [];
  units.forEach((it, idx) => {
    const t = new Ticket();
    t.align(1).size(0x11).bold(true).line(pedidoLabel(order)).size(BODY).bold(false);
    if (ifoodLinha(order)) t.bold(true).line(ifoodLinha(order)).bold(false);
    t.line('Producao ' + padNum(idx + 1) + ' - Item ' + String(idx + 1).padStart(2, '0') + ' de ' + String(total).padStart(2, '0'));
    t.align(0).rule();
    t.bold(true).size(0x11).line(it.nomeCozinha || it.nome).size(BODY).bold(false);   // nomeCozinha/blocosCozinha: iFood no padrão do cardápio (ifood-valores.js)
    const blocos = it.blocosCozinha || it.blocos || [];
    if (blocos.length) {
      blocos.forEach((b) => {
        if (b.t === 'sec') { t.bold(true).line(noAccent(b.nome + ':')).bold(false); (b.itens || []).forEach((x) => t.line('  ' + noAccent(comTipo(b.nome, x)))); }
        else if (b.t === 'combo') { t.bold(true).line('Combinado:').line('  ' + noAccent(b.nome)).bold(false); if (b.desc) wrap(noAccent(b.desc)).forEach((l) => t.line(l)); }
        else if (b.t === 'obs') { t.feed(1).bold(true).line('OBS: ' + noAccent(b.txt)).bold(false); }
        else t.line(noAccent(b.txt));
      });
    } else if (it.detalhes && it.detalhes.length) {
      it.detalhes.forEach((d) => t.line(noAccent(d)));   // pedidos antigos (formato anterior)
    }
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
    const qz = _qz || await qzConnect();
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
    const jobs = [...vias, ...(bebida ? [bebida] : []), ...productionTickets(order)];
    if (pcfg.method === 'serial') { for (const j of jobs) { await this.writeSerial(j); await new Promise((r) => setTimeout(r, 250)); } }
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
