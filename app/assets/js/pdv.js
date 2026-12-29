// =============================================================================
// PDV: a aba do painel onde a equipe lança o pedido que ela mesma fechou no balcão, no telefone ou no WhatsApp (Nathan, 29/12/2026).
// O cardápio, os preços e a janela de montar são os MESMOS do site (data.js e product-modal.js). O banco refaz a conta (0061_pdv.sql).
// Só lança no computador da impressora: o papel da cozinha sai ali, na hora. Fica aberto a noite toda: preço, esgotado, taxa e fila são relidos a cada venda.
// O rascunho fica guardado neste computador: foi ver outra aba ou a tela recarregou, o pedido continua ali.
// =============================================================================
import { el, money, toast, maskPhone, phoneCanon, phoneValido, uid } from './util.js';
import { hydrate, menu, buildCatalog, secao2, getSettings, precosVersao, esgotadosNaSacola, taxaBairro, sugestaoBairro, tempoEntrega, tempoRetirada } from './data.js';
import { openProduct } from './product-modal.js';

const KEY = 'ams_pdv_rascunho';
const vazio = () => ({ chave: uid() + uid() + uid(), em: 0, itens: [], tipo: 'levar', origem: 'balcao', fone: '', nome: '', rua: '', numero: '', compl: '', bairro: '', taxa: '', pag: '', troco: '', recebi: '', pago: null, desconto: '', obs: '', ficha: null });
/** Vale 3 horas: o pedido esquecido na tela ontem não volta hoje. Sem itens, a chave é nova: duas janelas abertas não podem mandar vendas diferentes com a mesma chave (a segunda sumiria). */
const lerRascunho = () => { try { const r = JSON.parse(localStorage.getItem(KEY)) || {}; return Date.now() - (r.em || 0) > 3 * 3600000 ? vazio() : { ...vazio(), ...r, ...(r.itens?.length ? {} : { chave: vazio().chave }) }; } catch { return vazio(); } };
const simples = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
/** "12,50", "R$ 12.5" e "1.200" em número; vazio ou inválido é 0. */
export const emReais = (v) => {
  let t = String(v ?? '').replace(/[^\d.,]/g, '');
  if (t.includes(',') || /^\d{1,3}(\.\d{3})+$/.test(t)) t = t.replace(/\./g, '').replace(',', '.');
  const n = Number(t); return Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : 0;
};
/** "5" são cinco reais; "10%" é a parte dos itens. Nunca passa do valor dos itens. */
export const descontoDe = (v, sub) => Math.min(/%/.test(String(v)) ? Math.round(sub * Math.min(emReais(v), 100)) / 100 : emReais(v), sub);
/** Número sem o DDD é da cidade: ganha o 17. */
export const foneCompleto = (v) => { const d = String(v || '').replace(/\D/g, ''); return d.length === 8 || d.length === 9 ? '17' + d : d; };

// O PDV aberto e parado não segura a atualização automática do painel; no meio de um pedido, segura.
let ultimoUso = 0;
export const pdvAberto = () => !!document.querySelector('.pdv') && (Date.now() - ultimoUso < 5 * 60000 || !!document.querySelector('.pdv-item'));
/** O que espera a equipe na aba Pedidos, com o PDV na frente: a faixa fica até resolverem. */
export function pdvAvisos(lista) {
  const f = document.querySelector('.pdv-avisos'); if (!f) return;
  f.hidden = !lista.length; f.textContent = lista.join('  ·  ') + '. Toque para ver';
}
/** Lançou e o papel não saiu: a faixa fica até imprimir. Com outra aba na frente, quem mostra é o card do pedido. */
export function pdvNaoImprimiu(texto, tentar) {
  const f = el('button', { type: 'button', class: 'pdv-falhou', text: '⚠ ' + texto, onclick: () => { f.remove(); tentar(); } });
  document.querySelector('.pdv')?.prepend(f);
}
// O segundo toque de um clique duplo cairia no que aparece embaixo (Lançar, Limpar, "Já pagou", o "Fechar agora" da loja): ele não vale.
// Quem diz que é o segundo é o navegador (detail): um toque rápido em outro lugar continua valendo.
let mudoAte = 0;
const semDuplo = () => { mudoAte = performance.now() + 600; };
globalThis.document?.addEventListener?.('click', (e) => { if (e.isTrusted && e.detail > 1 && performance.now() < mudoAte) { e.stopImmediatePropagation(); e.preventDefault(); } }, true);

/** O último endereço do cliente, como o site e a Íaça escrevem, de volta em campos. Sem rua e número, não preenche nada. */
export function lerEndereco(txt) {
  const s = String(txt || '').split(' | Obs:')[0].replace(/\s*\(Ref:[^)]*\)/i, '').replace(/\s*-\s*Votuporanga\s*\/\s*SP\s*$/i, '');
  const p = s.split(' - ').map((x) => x.trim()).filter(Boolean);
  const m = /^(.+?),\s*([^,]+)$/.exec(p[0] || '');
  if (!m || /^obs:/i.test(s)) return null;
  return { rua: m[1], numero: m[2], bairro: p.length > 1 ? p[p.length - 1] : '', compl: p.slice(1, -1).join(' - ') };
}
const ENDERECO = ['rua', 'numero', 'compl', 'bairro'];
const mesmoEndereco = (a, b) => ENDERECO.every((k) => (a[k] || '') === (b[k] || ''));
/** O último endereço do cliente entra INTEIRO, e só se a equipe tocar no botão: a casa antiga nunca se mistura com a rua que foi digitada. */
export const usarEndereco = (d) => ({ ...d, ...Object.fromEntries(ENDERECO.map((k) => [k, d.ficha.end[k] || ''])), taxa: '', ficha: { ...d.ficha, usouEndereco: true } });
/** Trocou o telefone: o nome e o endereço que vieram da ficha da outra pessoa saem (o endereço, inteiro). O que foi digitado à mão fica. */
export function trocarFicha(d, ficha) {
  const n = { ...d }, antes = d.ficha || {};
  if (antes.usouNome && n.nome === antes.nome) n.nome = '';
  if (antes.usouEndereco && mesmoEndereco(n, antes.end)) { ENDERECO.forEach((k) => { n[k] = ''; }); n.taxa = ''; }
  const usouNome = !!ficha?.nome && !n.nome.trim(); if (usouNome) n.nome = ficha.nome;
  n.ficha = ficha ? { ...ficha, usouNome } : null;
  return n;
}

/** A conta que aparece na tela. A que vale é a do banco, feita com os mesmos itens. */
export function conta(d, settings = getSettings()) {
  const sub = Math.round(d.itens.reduce((s, i) => s + i.precoUnit * i.qtd, 0) * 100) / 100;
  const taxa = d.tipo !== 'entrega' ? 0 : String(d.taxa).trim() !== '' ? emReais(d.taxa) : taxaBairro(d.bairro, settings);
  const desc = descontoDe(d.desconto, sub);
  return { sub, taxa, desc, total: Math.round((sub + taxa - desc) * 100) / 100 };
}
/** Já pagou? Quem diz é a equipe, sempre: marcado sozinho, o papel saía "não cobrar" para quem não tinha pago. */
export const jaPago = (d) => d.pago === true;

/** O que falta para lançar, na ordem em que a equipe preenche. Vazio: pode lançar. */
export function faltando(d) {
  if (!d.itens.length) return 'Escolha os itens';
  const entrega = d.tipo === 'entrega', fone = foneCompleto(d.fone);
  if (entrega && d.itens.some((i) => /^barca/i.test(i.nome))) return 'Barca não vai na entrega';
  if (entrega && !fone) return 'Falta o telefone do cliente';
  if (fone && !phoneValido(fone)) return 'Confira o telefone';
  if ((entrega || fone) && !d.nome.trim()) return 'Falta o nome do cliente';
  if (entrega && (!d.rua.trim() || !d.numero.trim())) return 'Falta a rua e o número';
  if (entrega && !d.bairro.trim()) return 'Falta o bairro (é ele que dá a taxa)';
  if (conta(d).taxa > 99) return 'Confira a taxa de entrega';                      // esqueceu a vírgula: 1250
  if (!d.pag) return 'Escolha a forma de pagamento';
  if (d.pago === null && !entrega) return 'Já pagou ou paga depois?';
  if (d.pag === 'dinheiro' && !jaPago(d) && emReais(d.troco) > 0 && emReais(d.troco) < conta(d).total) return 'O troco é menor que o total';
  return '';
}

/** O pedido como o banco recebe. */
export function pedidoDoPDV(d, slug, eta) {
  const c = conta(d), entrega = d.tipo === 'entrega', pago = jaPago(d);
  return {
    store_slug: slug, chave: d.chave, origem: d.origem,
    customer_name: d.nome.trim(), customer_phone: phoneCanon(foneCompleto(d.fone)),
    delivery_type: entrega ? 'entrega' : 'retirada',
    address: entrega ? `${d.rua.trim()}, ${d.numero.trim()}${d.compl.trim() ? ' - ' + d.compl.trim() : ''} - ${d.bairro.trim()} - Votuporanga/SP` : null,
    payment_method: d.pag, change_for: d.pag === 'dinheiro' && !pago && emReais(d.troco) ? String(emReais(d.troco)).replace('.', ',') : '',
    delivery_fee: c.taxa.toFixed(2), discount: c.desc.toFixed(2), ja_pago: pago,
    observacao: [d.tipo === 'loja' ? 'Tomar na loja' : '', d.obs.trim()].filter(Boolean).join('. '),
    eta_min: String(eta.min), eta_max: String(eta.max),
    items: d.itens.map((i) => ({ nome: i.print?.titulo || i.nome, prodNome: i.prodNome || i.nome, detalhes: i.print?.detalhes || [], blocos: i.print?.blocos || [], qtd: i.qtd, precoUnit: i.precoUnit, tipo: i.tipo, refId: i.refId, catId: i.catId, tamanho: i.tamanho || null, acomps: i.acomps || [] })),
  };
}

/** Só na loja (o site não vende): a barca e o sorvete por bola, com os mesmos preços que a Íaça usa (0041 e 0052). */
export function soNaLoja(m = menu(), settings = getSettings()) {
  const barca = settings.barca || { nome: 'BARCA', tamanhos: [{ id: 'barca-1300', ml: 1300, preco: 44 }, { id: 'barca-1500', ml: 1500, preco: 51 }] };
  const bola = Math.min(...((m.ACOMPANHAMENTOS || []).find((g) => g.id === 'sorvetes')?.itens || []).map((i) => Number(i.preco)).filter((n) => n > 0));
  return [
    { id: 'monte', nome: 'Barca', tipo: 'monte', catId: 'monte', desc: 'Para tomar na loja ou retirar. Não vai na entrega.', precoFrom: Math.min(...barca.tamanhos.map((t) => t.preco)), recipientes: [{ id: 'barca', nome: barca.nome || 'BARCA', tamanhos: barca.tamanhos }], raw: null },
    ...(Number.isFinite(bola) ? [{ id: 'sorvete', nome: 'Sorvete por bola', tipo: 'sorvete', catId: 'monte', desc: 'Só o sorvete, sem açaí. Paga por bola.', precoFrom: bola, raw: { preco: bola, precoBolaExtra: bola } }] : []),
  ];
}
/** A "impressão digital" dos preços: a mesma da sacola do site, mais a oferta da semana e a barca. */
const versao = () => [precosVersao(), ...(secao2()?.items || []).map((i) => i.id + '=' + i.precoFrom), JSON.stringify(getSettings().barca || 0)].join('|');
/** A linha da janela de montar, do jeito que a cozinha já recebe da Íaça. */
export function linhaDaLoja(item, l) {
  if (item.recipientes) return { ...l, prodNome: 'Monte Seu Açaí' };
  if (item.id !== 'sorvete') return l;
  const bolas = l.print.blocos.find((b) => b.nome === 'Sorvete')?.itens || [], n = bolas.reduce((s, x) => s + (parseInt(x, 10) || 0), 0);
  const titulo = `SORVETE ${n} ${n === 1 ? 'bola' : 'bolas'}`, blocos = [{ t: 'txt', txt: 'SEM AÇAÍ, só o sorvete' }, ...l.print.blocos.map((b) => (b.nome === 'Sorvete' ? { ...b, nome: 'Sorvetes' } : b))];
  return { ...l, tipo: 'monte', nome: titulo, prodNome: 'Sorvete', print: { titulo, blocos, detalhes: ['Sem açaí, só o sorvete', ...l.print.detalhes.map((t) => t.replace(/^Sorvete:/, 'Sorvetes:'))] } };
}

/** Desenha a aba. aoLancar recebe { id, numero } depois de gravado: o painel imprime e atualiza a lista. irAosPedidos: a faixa dos avisos leva à aba Pedidos. */
export async function renderPDV(host, { client, slug, aoLancar, temImpressora, irAosPedidos }) {
  let d = lerRascunho(), cat = 'todos', busca = '', abertos = 0, enviando = false, secoes = [];
  let resumo, botao, dica;
  const guardar = () => { ultimoUso = d.em = Date.now(); try { localStorage.setItem(KEY, JSON.stringify(d)); } catch (e) {} };
  const tela = el('div', { class: 'pdv' }); tela.addEventListener('click', () => { ultimoUso = Date.now(); }); ultimoUso = Date.now();
  function naJanela(e) {
    ultimoUso = Date.now();
    const janela = e.currentTarget, l = e.target.closest?.('.opt');
    if (!janela.classList.contains('show')) return semDuplo();                      // adicionou ou fechou
    if (!l) return;
    // o açaí já vem marcado; tocou em outra base, é SÓ ela (quem quer as duas toca no açaí de novo)
    const acai = janela.acaiAutomatico;
    if (acai && l.querySelector('.mark.sq') && l.parentElement === acai.parentElement) { janela.acaiAutomatico = null; if (l !== acai) acai.click(); return; }
    // tocar em qualquer ponto da linha do acompanhamento põe mais um (no site é só no "+")
    if (!e.target.closest('.stepper')) l.querySelector('.stepper button:last-child')?.click();
  }

  const achar = el('input', { class: 'pdv-busca', type: 'search', placeholder: 'Buscar no cardápio (ex: ninho, água, milk)', autocomplete: 'off' });
  const cats = el('div', { class: 'pdv-cats' }), lista = el('div', { class: 'pdv-lista' }), lado = el('div', { class: 'pdv-lado' });
  // janela estreita (o WhatsApp do lado): o pedido fica embaixo dos produtos, e este botão leva até ele
  const irPedido = el('button', { type: 'button', class: 'pdv-ir btn btn-primary btn-block', hidden: true, onclick: () => lado.scrollIntoView?.({ behavior: 'smooth' }) });
  tela.append(
    el('button', { type: 'button', class: 'pdv-avisos', hidden: true, onclick: () => { if (!enviando) { semDuplo(); irAosPedidos(); } } }),
    el('div', { class: 'pdv-corpo' }, [el('div', { class: 'pdv-esq' }, [achar, cats, lista, irPedido]), lado]),
  );
  host.append(tela);
  lista.append(el('div', { class: 'spin', style: 'margin:40px auto' }));
  pintarLado();

  /** O cardápio, os preços, os esgotados, a taxa e a fila de AGORA. Sem internet fica como estava, e o pedido também não sai. */
  async function reler() {
    await hydrate();
    try { const { data, error } = await client.rpc('open_orders_count', { p_store: slug }); if (!error) abertos = Number(data) || 0; montarSecoes(); } catch (e) { console.error(e); }
  }
  function montarSecoes() {
    const v = versao(), sec = secao2(), doSite = buildCatalog().filter((c) => c.id !== 'destaques');
    const monte = doSite.find((c) => c.id === 'monte'); if (monte) monte.items.push(...soNaLoja());
    secoes = [...(monte ? [{ ...monte, nome: 'Monte, barca e sorvete' }] : []), ...(sec ? [{ id: 'promo', nome: sec.titulo, items: sec.items }] : []), ...doSite.filter((c) => c.id !== 'monte')].filter((c) => c.items.length);
    secoes.unshift({ id: 'todos', nome: 'Todos', items: secoes.flatMap((c) => c.items) });
    secoes[0].items.forEach((it) => { it.v = v; });                                 // cada item lembra de quando é o preço dele
  }
  /** Preço de outra hora não vale: o item sai e a equipe escolhe de novo, como na sacola do site. O item avulso fica, o preço foi digitado. Devolve o que saiu. */
  function tirarVelhos() {
    const v = versao(), velhos = d.itens.filter((i) => i.catId !== 'avulso' && i.v !== v);
    d.itens = d.itens.filter((i) => !velhos.includes(i));
    return velhos.map((i) => i.nome).join(', ');
  }
  function precoMudou(velhos) { return `O preço do cardápio mudou.\n\nEscolha de novo: ${velhos}.\nO resto do pedido ficou.`; }
  /** Na hora de lançar, o que mudou desde que a equipe leu a tela. Vazio: pode gravar. */
  function mudou(antes) {
    const velhos = tirarVelhos();
    if (velhos) return precoMudou(velhos);
    if (conta(d).total !== antes) return `A taxa de entrega mudou agora há pouco.\n\nO total era ${money(antes)} e agora é ${money(conta(d).total)}. Confira e toque em lançar de novo.`;
    return '';
  }
  // só onde tem teclado, e sem rolar a tela
  function focarBusca() { if (window.matchMedia?.('(hover: none)').matches !== true) achar.focus({ preventScroll: true }); }
  function limparBusca() { busca = achar.value = ''; pintarLista(); }
  function comecarOutro() { d = vazio(); guardar(); limparBusca(); pintarLado(); lado.querySelector('.pdv-rola').scrollTop = 0; document.documentElement.scrollTop = 0; focarBusca(); }
  function por(linha, v) {
    if (enviando) return;
    const igual = d.itens.find((i) => i.precoUnit === linha.precoUnit && i.nome === linha.nome && JSON.stringify(i.print?.blocos) === JSON.stringify(linha.print?.blocos));
    if (igual) { igual.qtd += linha.qtd; igual.v = v; } else d.itens.push({ ...linha, v, uid: uid() });
    guardar(); pintarLado(); toast(`${linha.qtd}x ${linha.nome} no pedido`);
    if (busca) { semDuplo(); limparBusca(); }
    focarBusca();
  }
  function escolher(it) {
    if (enviando || document.querySelector('.overlay')) return;                      // toque duplo não abre duas janelas
    if (it.v !== versao()) { montarSecoes(); pintarLista(); return toast('O cardápio mudou agora: confira e toque de novo'); }
    // bebida e produto sem opção entram num toque só; o resto abre a mesma janela do site
    if (it.tipo === 'simples' && !it.raw?.acomp && !(it.raw?.tipos || []).filter(Boolean).length) {
      const blocos = it.catId === 'saladas' && it.desc ? [{ t: 'txt', txt: it.desc }] : [];
      return por({ tipo: 'simples', refId: it.id, catId: it.catId, nome: it.nome, prodNome: it.nome, precoUnit: Number(it.promo?.preco ?? it.raw?.preco ?? it.precoFrom), qtd: 1, tamanho: null, acomps: [], print: { titulo: it.nome, blocos, detalhes: blocos.map((b) => b.txt) } }, it.v);
    }
    openProduct(it, (l) => por(linhaDaLoja(it, l), it.v), it.promo || undefined);
    // o mais comum já vem marcado: copo e base açaí
    const janela = [...document.querySelectorAll('.overlay')].pop();
    [...janela.querySelectorAll('.seg-recip button')].find((b) => b.textContent === 'Copo')?.click();
    const acai = [...janela.querySelectorAll('.opt')].find((o) => o.querySelector('.mark.sq') && o.querySelector('.oname')?.textContent === 'Açaí');
    acai?.click(); janela.acaiAutomatico = acai || null;
    janela.addEventListener('click', naJanela); semDuplo();
  }
  function avulso() {
    const nome = (prompt('Nome do item (ex: Caixa de açaí 10 litros)') || '').trim(); if (!nome) return;
    const preco = emReais(prompt(`Preço de "${nome}" (ex: 120,00)`)); if (!preco) return toast('Preço inválido');
    por({ tipo: 'simples', refId: null, catId: 'avulso', nome, prodNome: nome, precoUnit: preco, qtd: 1, tamanho: null, acomps: [], print: { titulo: nome, blocos: [], detalhes: [] } });
  }
  function pintarLista() {
    if (!secoes.length) return;
    const b = simples(busca).trim();
    cats.innerHTML = '';
    secoes.forEach((c) => cats.append(el('button', { type: 'button', class: !b && c.id === cat ? 'active' : '', text: c.nome, onclick: () => { cat = c.id; limparBusca(); } })));
    cats.append(el('button', { type: 'button', class: 'pdv-avulso', text: '+ Item avulso', onclick: avulso }));
    const itens = b ? secoes[0].items.filter((it) => b.split(/\s+/).every((p) => simples(it.nome + ' ' + (it.desc || '')).includes(p))) : secoes.find((c) => c.id === cat)?.items || [];
    lista.innerHTML = '';
    if (!itens.length) lista.append(el('p', { class: 'muted', style: 'padding:20px', text: 'Nada com esse nome. Use "+ Item avulso" para lançar assim mesmo.' }));
    itens.forEach((it) => lista.append(el('button', { type: 'button', class: 'pdv-prod', disabled: !!it.esgotado, onclick: () => escolher(it) }, [
      el('b', { text: it.nome }), it.desc ? el('small', { text: it.desc }) : null,
      el('span', { text: it.esgotado ? 'Esgotado' : (it.tipo === 'simples' ? '' : 'a partir de ') + money(it.promo?.preco ?? it.precoFrom) }),
    ])));
  }

  function campo(rotulo, chave, mais = {}) {
    const { mascara, depois, saiu, ...attrs } = mais;
    const i = el('input', { type: 'text', autocomplete: 'off', value: d[chave], 'data-chave': chave, ...attrs });
    // apagando, a máscara não volta a pôr o que saiu
    i.addEventListener('input', (e) => { if (mascara && !/^delete/.test(e.inputType || '')) i.value = mascara(i.value); d[chave] = i.value; guardar(); depois?.(i); contaNova(); });
    if (saiu) i.addEventListener('change', () => saiu(i));
    return el('label', { class: 'pdv-campo' }, [el('span', { text: rotulo }), i]);
  }
  function escolha(opcoes, chave, mudou, agora = d[chave]) {
    return el('div', { class: 'pdv-escolha' }, opcoes.map(([v, t]) => el('button', { type: 'button', class: agora === v ? 'active' : '', 'aria-pressed': String(agora === v), text: t, onclick: () => { semDuplo(); d[chave] = v; guardar(); pintarLado(); mudou?.(v); } })));
  }
  const focar = (chave) => { const i = lado.querySelector(`[data-chave="${chave}"]`); i?.scrollIntoView?.({ block: 'nearest' }); i?.focus({ preventScroll: true }); };

  function contaNova() {
    if (!resumo) return;
    const c = conta(d), f = temImpressora() ? faltando(d) : 'Lança só no computador da impressora';
    irPedido.hidden = !d.itens.length; irPedido.textContent = `Ver pedido • ${money(c.total)}`;
    resumo.innerHTML = '';
    const lin = (a, b, cls = '') => resumo.append(el('div', { class: 'pdv-lin ' + cls }, [el('span', { text: a }), el('span', { text: b })]));
    lin('Itens', money(c.sub)); if (d.tipo === 'entrega') lin('Entrega', money(c.taxa)); if (c.desc) lin('Desconto', '-' + money(c.desc)); lin('Total', money(c.total), 'pdv-total');
    const nota = emReais(jaPago(d) ? d.recebi : d.troco);
    if (d.pag === 'dinheiro' && nota > c.total) lin(jaPago(d) ? 'Troco para dar agora' : 'Levar de troco', money(nota - c.total), 'pdv-troco');
    if (d.pag === 'dinheiro' && jaPago(d) && nota > 0 && nota < c.total) lin('Falta receber', money(c.total - nota), 'pdv-troco');
    botao.disabled = enviando || !!f; botao.textContent = enviando ? 'Lançando...' : f || `Lançar e imprimir • ${money(c.total)}`;
    if (dica) dica.textContent = d.tipo === 'entrega' && d.bairro ? (sugestaoBairro(d.bairro) ? `É ${sugestaoBairro(d.bairro).bairro}? Toque para usar` : `Taxa deste bairro: ${money(taxaBairro(d.bairro))}`) : '';
  }
  async function procurarCliente() {
    const f = phoneCanon(foneCompleto(d.fone));
    if (d.ficha && d.ficha.fone !== f) { d = trocarFicha(d, null); guardar(); mostrarFicha(); }
    if (!phoneValido(foneCompleto(d.fone)) || d.ficha?.fone === f) return;
    try {
      const { data } = await client.rpc('pdv_cliente', { p_store: slug, p_fone: f });
      if (phoneCanon(foneCompleto(d.fone)) !== f || d.ficha?.fone === f || enviando) return;   // já mudou o número, já veio, ou já está lançando
      d = trocarFicha(d, { fone: f, pedidos: data?.pedidos || 0, aberto: data?.aberto || null, nome: /^balc[aã]o$/i.test(data?.nome || '') ? '' : data?.nome || '', end: lerEndereco(data?.endereco) });
      guardar(); mostrarFicha();
    } catch (e) {}
  }
  /** Escreve a ficha nos campos que já estão na tela, sem refazer a coluna: quem está digitando não perde o foco. */
  function mostrarFicha() {
    lado.querySelectorAll('[data-chave]').forEach((i) => {
      if (i.value === d[i.dataset.chave]) return;
      i.value = d[i.dataset.chave]; if (i === document.activeElement) i.select();   // cursor no Nome vazio: entra selecionado, e digitar troca
    });
    const q = lado.querySelector('.pdv-ficha'); if (q) { q.innerHTML = ''; fichaEm(q); }
    contaNova();
  }
  function fichaEm(q) {
    const x = d.ficha; if (!x) return;
    if (x.aberto) q.append(el('div', { class: 'pdv-aberto', text: `⚠ Este telefone já tem o pedido #${String(x.aberto.numero).padStart(3, '0')}, feito há ${x.aberto.minutos} min ${{ whatsapp: 'pela Íaça', site: 'pelo site', pdv: 'aqui no PDV' }[x.aberto.canal] || ''}. Confira se não é o mesmo.` }));
    if (x.pedidos) q.append(el('div', { class: 'pdv-conhecido', text: `Cliente conhecido: ${x.pedidos} pedido${x.pedidos === 1 ? '' : 's'}` }));
    if (x.end && d.tipo === 'entrega' && !mesmoEndereco(d, x.end)) q.append(el('button', { type: 'button', class: 'pdv-usar', onclick: () => { d = usarEndereco(d); guardar(); pintarLado(); } }, [el('b', { text: '📍 Usar o último endereço' }), el('span', { text: `${x.end.rua}, ${x.end.numero}${x.end.compl ? ' - ' + x.end.compl : ''}${x.end.bairro ? ' - ' + x.end.bairro : ''}` })]));
  }
  function pintarLado() {
    const antes = lado.querySelector('.pdv-rola')?.scrollTop || 0, foco = lado.contains(document.activeElement) ? document.activeElement.dataset.chave : null, cursor = foco ? document.activeElement.selectionStart : null;
    lado.innerHTML = ''; dica = null;
    const cab = el('div', { class: 'pdv-cab' }, [el('b', { text: 'Pedido' }), el('button', { type: 'button', text: 'Limpar tudo', onclick: () => { const tem = d.itens.length || ['fone', 'nome', 'rua', 'obs'].some((k) => d[k].trim()); if (!enviando && (!tem || confirm('Apagar este pedido e começar outro?'))) comecarOutro(); } })]);
    const itens = el('div', { class: 'pdv-itens' });
    if (!d.itens.length) itens.append(el('p', { class: 'muted', text: 'Toque nos produtos para montar o pedido.' }));
    d.itens.forEach((i) => {
      const mudar = (n) => { i.qtd += n; if (i.qtd < 1) { semDuplo(); d.itens = d.itens.filter((x) => x !== i); } guardar(); pintarLado(); };
      itens.append(el('div', { class: 'pdv-item' }, [
        el('div', {}, [el('b', { text: i.nome }), i.prodNome && i.prodNome !== i.nome ? el('small', { text: i.prodNome }) : null, ...(i.print?.detalhes || []).map((t) => el('small', { text: t }))]),
        el('div', { class: 'pdv-qtd' }, [el('button', { type: 'button', text: i.qtd === 1 ? '🗑' : '−', 'aria-label': i.qtd === 1 ? 'Tirar' : 'Menos um', onclick: () => mudar(-1) }), el('span', { text: i.qtd }), el('button', { type: 'button', text: '+', 'aria-label': 'Mais um', onclick: () => mudar(1) })]),
        el('span', { class: 'pdv-preco', text: money(i.precoUnit * i.qtd) }),
      ]));
    });
    const fone = campo('Telefone', 'fone', { inputmode: 'tel', placeholder: '(17) 99999-9999', mascara: maskPhone, depois: procurarCliente, saiu: (i) => { const c = foneCompleto(i.value); if (c !== String(i.value).replace(/\D/g, '')) { i.value = d.fone = maskPhone(c); guardar(); } procurarCliente(); contaNova(); } });
    const ficha = el('div', { class: 'pdv-ficha' }); fichaEm(ficha);
    const entrega = d.tipo === 'entrega', rola = el('div', { class: 'pdv-rola' }, [
      cab, itens,
      el('h4', { text: 'Como é o pedido' }),
      escolha([['levar', 'Para levar'], ['loja', 'Tomar na loja'], ['entrega', 'Entrega']], 'tipo'),
      escolha([['balcao', 'No balcão'], ['telefone', 'Telefone'], ['whatsapp', 'WhatsApp']], 'origem'),
      el('h4', { text: 'Cliente' + (entrega ? '' : ' (se quiser)') }),
      el('div', { class: 'pdv-dois' }, [fone, campo('Nome', 'nome')]), ficha,
    ]);
    lado.append(rola);
    if (entrega) {
      dica = el('button', { type: 'button', class: 'pdv-dica-bairro', onclick: () => { const s = sugestaoBairro(d.bairro); if (s) { d.bairro = s.bairro; guardar(); pintarLado(); } } });
      rola.append(
        el('div', { class: 'pdv-dois pdv-rua' }, [campo('Rua', 'rua'), campo('Número', 'numero', { inputmode: 'numeric' })]),
        el('div', { class: 'pdv-dois' }, [campo('Bairro', 'bairro'), campo('Complemento', 'compl', { placeholder: 'apto, bloco' })]),
        dica,
        campo('Taxa de entrega (vazio usa a do bairro)', 'taxa', { inputmode: 'decimal', placeholder: money(taxaBairro(d.bairro)) }),
      );
    }
    const noDinheiro = () => { if (d.pag === 'dinheiro') focar(jaPago(d) ? 'recebi' : 'troco'); };
    rola.append(el('h4', { text: 'Pagamento' }), escolha([['dinheiro', 'Dinheiro'], ['cartao', 'Cartão'], ['pix', 'Pix']], 'pag', noDinheiro),
      escolha([[true, 'Já pagou'], [false, entrega ? 'Paga na entrega' : 'Paga depois']], 'pago', noDinheiro, d.pago ?? (entrega ? false : null)));
    if (d.pag === 'dinheiro' && jaPago(d)) rola.append(campo('Recebi quanto? (só para ver o troco)', 'recebi', { inputmode: 'decimal', placeholder: '50,00' }));
    else if (d.pag === 'dinheiro' && (entrega || d.pago === false)) rola.append(campo('Troco para quanto? (vazio: sem troco)', 'troco', { inputmode: 'decimal', placeholder: '100,00' }));
    rola.append(el('div', { class: 'pdv-dois' }, [campo('Desconto (R$ ou %)', 'desconto', { placeholder: '5,00 ou 10%' }), campo('Recado do pedido', 'obs', { maxlength: 280, placeholder: 'sai no papel' })]));
    resumo = el('div', { class: 'pdv-resumo' });
    botao = el('button', { type: 'button', class: 'btn btn-primary btn-block', onclick: lancar });
    lado.append(el('div', { class: 'pdv-pe' }, [resumo, botao]));
    contaNova();
    rola.scrollTop = antes;
    if (foco) { const i = lado.querySelector(`[data-chave="${foco}"]`); i?.focus({ preventScroll: true }); try { i?.setSelectionRange(cursor, cursor); } catch (e) {} }
  }

  function soltar() { enviando = false; tela.classList.remove('enviando'); }
  async function lancar() {
    if (enviando || !temImpressora() || faltando(d)) return;
    enviando = true; tela.classList.add('enviando'); contaNova();
    const antes = conta(d).total;
    await Promise.race([reler(), new Promise((r) => setTimeout(r, 4000))]);         // internet lenta não prende o balcão
    const aviso = mudou(antes) || faltando(d), esgotou = aviso ? [] : esgotadosNaSacola(d.itens);
    // esgotou depois de escolher: quem está na loja sabe se ainda tem
    if (aviso || (esgotou.length && !confirm(`Esgotou no cardápio: ${esgotou.join(', ')}.\n\nVocês ainda têm? OK lança assim mesmo.`))) { soltar(); guardar(); pintarLista(); pintarLado(); if (aviso) alert(aviso); return; }
    const s = getSettings(), r = tempoRetirada(abertos, s);
    let feito = null;
    try {
      const { data, error } = await client.rpc('pdv_lancar', { p: pedidoDoPDV(d, slug, d.tipo === 'entrega' ? tempoEntrega(abertos, s) : { min: r, max: r }) });
      if (error) throw error;
      if (!data?.id) throw new Error('sem resposta');
      feito = data;
    } catch (e) {
      console.error(e);
      // a chave é a mesma: tentar de novo não lança em dobro
      const m = String(e?.message || '');
      toast(/fetch|network|load failed|sem resposta/i.test(m) ? 'Sem internet agora. Toque de novo quando voltar: não sai em dobro' : m.replace(/^PDV: /, '') || 'Não consegui lançar. Tente de novo, não sai em dobro');
    }
    soltar();
    if (!feito) return contaNova();
    const num = '#' + String(feito.numero).padStart(3, '0');
    // a internet caiu depois de gravar, e o pedido foi mudado antes de tocar de novo: o que entrou é o de antes
    if (feito.erro === 'ja_entrou') alert(`O pedido ${num} (${money(feito.total)}) já tinha entrado antes de vocês mudarem alguma coisa agora.\n\nEle vai imprimir como estava. Se faltou algum item, lance só a diferença num pedido novo.`);
    else toast(`Pedido ${num} lançado`);
    comecarOutro();
    await aoLancar(feito);
  }

  // por último, com tudo definido: enquanto lê, a equipe já pode digitar
  await reler();
  if (!tela.isConnected) return;                                                    // já foi para outra aba
  const velhos = tirarVelhos(); if (velhos) guardar();
  achar.addEventListener('input', () => { busca = achar.value; pintarLista(); });
  achar.addEventListener('keydown', (e) => { if (e.key === 'Enter' && busca) lista.querySelector('button.pdv-prod:not([disabled])')?.click(); });
  pintarLista(); pintarLado();
  if (!document.activeElement || document.activeElement === document.body) focarBusca();
  if (d.fone && !d.ficha) procurarCliente();                                       // foi para outra aba antes de a ficha chegar
  if (velhos) alert(precoMudou(velhos));
}
