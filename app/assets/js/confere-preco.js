// =============================================================================
// O PREÇO DO PEDIDO DO SITE BATE COM O CARDÁPIO? (01/01/2027, ok do Nathan)
//
// O pedido chega do navegador do cliente com o preço de cada item, e dá para mexer nele. Aqui o PAINEL refaz a conta
// pelo que vai IMPRESSO na comanda (é isso que a cozinha faz) e diz quanto falta. É só um aviso para a equipe: não
// bloqueia, não muda o pedido e não roda no site nem na Íaça. Oferta do cardápio conta como preço certo, e nome repetido
// vale o mais barato: na dúvida, não acusa.
// =============================================================================
import { taxaBairro } from './data.js';

const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const norm = (s) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const menor = (l) => (l.length ? Math.min(...l) : null);
const linha = (x) => { const m = String(x).match(/^\s*(\d+)x\s+(.*)$/); return m ? { q: Number(m[1]), nome: norm(m[2]) } : { q: 1, nome: norm(x) }; };

// Todo acompanhamento da comanda: "2x Mousse Morango" na seção Mousses, "1x Kiwi" na PORÇÃO SEPARADA.
function extras(blocos, menu) {
  let soma = 0; const fora = [], grupos = menu.ACOMPANHAMENTOS || [];
  for (const b of blocos) {
    if (b?.t !== 'sec') continue;
    const daSecao = grupos.filter((g) => norm(g.nome) === norm(b.nome)), separada = norm(b.nome) === 'porcao separada';
    if (!daSecao.length && !separada) continue;
    const itens = (daSecao.length ? daSecao : grupos).flatMap((g) => g.itens || []);
    for (const x of b.itens || []) {
      const l = linha(x), exatos = itens.filter((i) => norm(i.nome) === l.nome);
      const p = menor((exatos.length ? exatos : itens.filter((i) => l.nome.endsWith(' ' + norm(i.nome)))).map((i) => Number(i.preco) || 0));
      if (p == null) fora.push(l.nome); else soma += p * l.q;
    }
  }
  return { soma, fora };
}

// Quanto o item custa no cardápio, pelo que está escrito nele. null = esse produto não está no cardápio.
export function precoNoCardapio(it, menu = {}) {
  const blocos = Array.isArray(it?.blocos) ? it.blocos : [], nome = norm(it?.nome);
  const quantos = (n) => blocos.filter((b) => b?.t === 'sec' && norm(b.nome) === n).flatMap((b) => b.itens || []).reduce((s, x) => s + linha(x).q, 0);
  const ex = extras(blocos, menu), ofertas = menu.secao2?.ativa ? menu.secao2.itens || [] : [];
  const tam = nome.match(/^(.+) (\d+)ml$/), precos = [];
  // oferta de um produto do cardápio: o preço dela cobre a base e o MENOR tamanho; o que a pessoa acrescenta soma
  const oferta = (refs, soma, ml, menorMl) => ofertas.forEach((o) => { if (o.tipo !== 'custom' && refs.includes(o.refId) && Number(o.preco) > 0 && (ml == null || ml === menorMl)) precos.push(Number(o.preco) + soma); });
  const doTamanho = (lista, ml) => menor((lista || []).filter((t) => Number(t.ml) === ml).map((t) => Number(t.preco) || 0));
  const mls = (l) => menor((l || []).map((t) => Number(t.ml)).filter(Boolean));

  if (tam) {
    const ml = Number(tam[2]), qual = tam[1];
    if (qual === 'frape') {
      const p = doTamanho(menu.FRAPE?.tamanhos, ml); if (p != null) precos.push(p + ex.soma);
      oferta([menu.FRAPE?.id || 'frape'], ex.soma, ml, mls(menu.FRAPE?.tamanhos));
    } else if (qual === 'milk shake') {
      const mais = Math.max(0, quantos('sabores') - 1) * (menu.MILKSHAKE?.precoSaborExtra ?? 5);
      const p = doTamanho(menu.MILKSHAKE?.tamanhos, ml); if (p != null) precos.push(p + mais);
      oferta([menu.MILKSHAKE?.id || 'milkshake'], mais, ml, mls(menu.MILKSHAKE?.tamanhos));
    } else {
      const p = doTamanho((menu.RECIPIENTES || []).filter((r) => norm(r.nome) === qual).flatMap((r) => r.tamanhos || []), ml);
      const bloco = blocos.find((b) => b?.t === 'combo');
      const combos = bloco ? (menu.COMBOS || []).filter((c) => norm(c.nome) === norm(bloco.nome)) : [];
      const base = bloco ? menor(combos.map((c) => Number(c.valorBase) || 0)) : 0;
      if (p != null && base != null) precos.push(p + base + ex.soma);
      const todos = (menu.RECIPIENTES || []).filter((r) => !bloco || ['copo', 'tigela'].includes(r.id)).flatMap((r) => r.tamanhos || []);
      if (p != null) oferta(bloco ? combos.map((c) => c.id) : ['monte'], ex.soma, ml, mls(todos));
    }
  }
  // produto simples (salada, sobremesa, bebida), oferta livre da semana e sugestão da sacola
  const bolas = (p) => (p.sorvete ? Math.max(0, quantos('sorvete') - 1) * (p.precoBolaExtra ?? 3.5) : 0);
  [...(menu.SALADAS || []), ...(menu.SOBREMESAS || []), ...(menu.BEBIDAS || [])].filter((p) => norm(p.nome) === nome).forEach((p) => {
    precos.push((Number(p.preco) || 0) + bolas(p) + ex.soma); oferta([p.id], bolas(p) + ex.soma);
  });
  ofertas.filter((o) => o.tipo === 'custom' && norm(o.nome) === nome).forEach((o) => precos.push(Number(o.preco) || 0));
  (menu.upsell?.ativo ? menu.upsell.itens || [] : []).filter((u) => norm(u.nome) === nome).forEach((u) => precos.push(Number(u.preco) || 0));
  return precos.length ? { preco: r2(Math.min(...precos)), fora: ex.fora } : null;
}

const bairroDo = (end) => String(end || '').split(' | Obs:')[0].split(' - Votuporanga')[0].split(' - ').pop();

// null = está certo, ou não é pedido do site. Senão: quanto falta e em quê.
export function conferePreco(order, { menu, settings } = {}) {
  try {
    if (!order || (order.canal || 'site') !== 'site' || !menu?.RECIPIENTES) return null;
    const itens = []; let falta = 0;
    for (const it of order.items || []) {
      const qtd = Math.max(1, Number(it.qtd) || 1), certo = precoNoCardapio(it, menu);
      const cobrado = r2(Math.max(0, Number(it.precoUnit) || 0) * Math.max(0, Number(it.qtd ?? 1) || 0));   // igual ao banco: quantidade zero ou negativa sai de graça
      if (!certo) { itens.push({ nome: it.nome, motivo: 'fora' }); continue; }
      const devia = r2(certo.preco * qtd);
      if (devia - cobrado > 0.05) { falta += devia - cobrado; itens.push({ nome: it.nome, motivo: 'preco', devia, cobrado }); }
    }
    if (order.delivery_type !== 'retirada' && settings) {
      const taxa = r2(taxaBairro(bairroDo(order.address), settings)), veio = r2(order.delivery_fee);
      if (taxa - veio > 0.05) { falta += taxa - veio; itens.push({ nome: 'Taxa de entrega', motivo: 'preco', devia: taxa, cobrado: veio }); }
    }
    return itens.length ? { falta: r2(falta), certo: r2(Number(order.total) + falta), itens } : null;
  } catch { return null; }   // conta que não fecha nunca atrapalha a lista de pedidos
}
