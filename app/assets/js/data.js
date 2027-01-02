// =============================================================================
// CAMADA DE DADOS
// Lê do Supabase quando configurado; senão usa o seed local (menu-data.js).
// Expõe: loja, configurações, catálogo, horário, tempo dinâmico, envio de pedido.
// =============================================================================

import { CONFIG, hasSupabase } from './config.js';
import * as SEED from './menu-data.js';
import { hmToMin, money, phoneCanon, normBairro, levenshtein } from './util.js';

// Menu/configurações hidratados do Supabase (quando conectado). Senão, usa o seed.
let MENU = null;
let SETTINGS_HYDRATED = null;
// Cache local: na 1a tela já mostra o último cardápio salvo (abre instantâneo)
const CACHE_KEY = 'ams_cache_v1';
try { const c = JSON.parse(localStorage.getItem(CACHE_KEY) || 'null'); if (c) { MENU = c.menu || null; SETTINGS_HYDRATED = c.settings || null; } } catch (e) {}

const SEED_MENU = () => ({
  RECIPIENTES: SEED.RECIPIENTES, BASES: SEED.BASES, ACOMPANHAMENTOS: SEED.ACOMPANHAMENTOS,
  COMBOS: SEED.COMBOS, DESTAQUES: SEED.DESTAQUES, FRAPE: SEED.FRAPE, MILKSHAKE: SEED.MILKSHAKE,
  SALADAS: SEED.SALADAS, SOBREMESAS: SEED.SOBREMESAS, BEBIDAS: SEED.BEBIDAS,
  CATEGORIAS: SEED.CATEGORIAS, FOTOS_SEED: SEED.FOTOS_SEED, categoriaFotos: SEED.CATEGORIA_FOTOS, esgotados: [],
  secao2: SEED.SECAO2, upsell: SEED.UPSELL, cupons: SEED.CUPONS, textos: SEED.TEXTOS,
});

// Catálogo corrente (hidratado ou seed). Os modais leem daqui.
export function menu() { return MENU || SEED_MENU(); }
export const RAW = { get RECIPIENTES() { return menu().RECIPIENTES; }, get BASES() { return menu().BASES; }, get ACOMPANHAMENTOS() { return menu().ACOMPANHAMENTOS; }, get FRAPE() { return menu().FRAPE; }, get MILKSHAKE() { return menu().MILKSHAKE; } };

// "Impressão digital" dos PREÇOS e dos itens que existem no cardápio. Muda sozinha
// quando qualquer preço muda ou algum item sai (pelo painel ou por atualização), e
// NÃO muda quando a loja só marca esgotado. Serve pra descartar carrinho e "repetir
// pedido" salvos no aparelho com preço velho: sem isso, depois de um reajuste o
// cliente repetia o pedido pagando o valor antigo, ou pedia combinado que saiu.
export function precosVersao(m = menu()) {
  try {
    const p = (a) => (a || []).map((x) => [x.id, x.preco, x.valorBase]);
    const base = JSON.stringify([
      (m.RECIPIENTES || []).map((r) => [r.id, p(r.tamanhos)]),
      p(m.COMBOS),
      (m.ACOMPANHAMENTOS || []).map((g) => [g.id, p(g.itens)]),
      p(m.FRAPE && m.FRAPE.tamanhos), p(m.MILKSHAKE && m.MILKSHAKE.tamanhos), m.MILKSHAKE && m.MILKSHAKE.precoSaborExtra,
      p(m.SALADAS), p(m.SOBREMESAS), p(m.BEBIDAS),
    ]);
    let h = 5381; for (let i = 0; i < base.length; i++) h = ((h * 33) ^ base.charCodeAt(i)) >>> 0;
    return h.toString(36);
  } catch (e) { return null; }
}

// Busca menu + settings do Supabase. Chame antes de renderizar o cardápio.
export async function hydrate() {
  if (!hasSupabase()) return;
  try {
    // Leitura DIRETA, sem a biblioteca do Supabase (que custava ~0,64s no 4G só pra isto).
    // 1) a resposta que o index.html já pediu no instante em que a página abriu (usa uma vez só)
    // 2) se não veio: pede direto agora   3) se falhar: o caminho antigo, pela biblioteca
    let data = null;
    try { const pre = window.__cardapio; window.__cardapio = null; const l = pre ? await pre : null; if (Array.isArray(l) && l[0]) data = l[0]; } catch (e) {}
    if (!data) {
      try {
        const r = await fetch(`${CONFIG.SUPABASE_URL}/rest/v1/store_config?store_slug=eq.${encodeURIComponent(CONFIG.STORE_ID)}&select=menu,settings`, { headers: { apikey: CONFIG.SUPABASE_ANON_KEY } });
        if (r.ok) { const l = await r.json(); if (Array.isArray(l) && l[0]) data = l[0]; }
      } catch (e) {}
    }
    if (!data) {
      const client = await sb();
      ({ data } = await client.from('store_config').select('menu, settings').eq('store_slug', CONFIG.STORE_ID).maybeSingle());
    }
    if (data?.menu) MENU = data.menu;
    if (data?.settings) SETTINGS_HYDRATED = data.settings;
    try { localStorage.setItem(CACHE_KEY, JSON.stringify({ menu: MENU, settings: SETTINGS_HYDRATED })); } catch (e) {}
  } catch (e) { console.warn('hydrate falhou, usando cache/seed', e); }
}

// ---- Supabase (carregado sob demanda) ----
let _sb = null;
export async function sb() {
  if (!hasSupabase()) return null;
  if (_sb) return _sb;
  const { createClient } = await import('https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm');
  _sb = createClient(CONFIG.SUPABASE_URL, CONFIG.SUPABASE_ANON_KEY);
  return _sb;
}

// ---- Loja e configurações ----
export function getStore() { return SEED.STORE; }
export function getSettings() {
  return { ...SEED.SETTINGS, ...(SETTINGS_HYDRATED || {}) };
}

// ---- Horário de funcionamento ----
// Data de hoje no fuso de São Paulo ('YYYY-MM-DD'), pra saber se o override é de hoje.
const spDate = (d = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(d);

// Override manual EFETIVO: 'aberto'/'fechado' só vale no dia em que foi ligado. No dia
// seguinte expira sozinho e volta pra 'auto' (a loja segue o horário cadastrado de novo).
export function statusManualEfetivo(settings = getSettings(), now = new Date()) {
  const st = settings.statusManual;
  if (st !== 'aberto' && st !== 'fechado') return 'auto';
  if (settings.statusManualDia && settings.statusManualDia !== spDate(now)) return 'auto';
  return st;
}

// Horário do dia: a data especial cadastrada no painel (Natal, Ano Novo, feriado) vale no lugar do dia da semana.
// Devolve null quando a loja não abre. A mesma regra está na porta dos pedidos (lia_pedido) e na Íaça.
export function horarioDoDia(settings = getSettings(), d = new Date()) {
  const lista = Array.isArray(settings.horariosEspeciais) ? settings.horariosEspeciais : [];
  const esp = lista.find((x) => x && x.data === spDate(d));
  if (esp) return esp.fechado || !esp.abre || !esp.fecha ? null : { abre: esp.abre, fecha: esp.fecha, especial: true };
  const h = settings.horarios?.[d.getDay()];
  return h && h.abre && h.fecha ? h : null;
}
// As datas especiais de hoje até N dias, em ordem: [{ data, fechado, abre, fecha }]
export function proximosEspeciais(settings = getSettings(), dias = 7, now = new Date()) {
  const ate = spDate(new Date(now.getTime() + dias * 86400000)), hoje = spDate(now);
  return (Array.isArray(settings.horariosEspeciais) ? settings.horariosEspeciais : [])
    .filter((x) => x && x.data >= hoje && x.data <= ate).sort((a, b) => a.data.localeCompare(b.data));
}

export function isOpenNow(settings = getSettings(), now = new Date()) {
  const m = statusManualEfetivo(settings, now); // abrir mais cedo / fechar emergência (só hoje)
  if (m === 'aberto') return true;
  if (m === 'fechado') return false;
  const h = horarioDoDia(settings, now);
  if (!h) return false;
  const mins = now.getHours() * 60 + now.getMinutes();
  const abre = hmToMin(h.abre), fecha = hmToMin(h.fecha);
  return fecha > abre ? mins >= abre && mins < fecha : mins >= abre || mins < fecha;
}
export function nextOpenLabel(settings = getSettings(), now = new Date()) {
  // Override manual de hoje não usa a previsão do horário (já expira sozinho amanhã).
  if (statusManualEfetivo(settings, now) !== 'auto') return null;
  const mins = now.getHours() * 60 + now.getMinutes();
  for (let i = 0; i < 15; i++) {
    const quando = new Date(now.getTime() + i * 86400000);
    const d = quando.getDay();
    const h = horarioDoDia(settings, quando);
    if (!h) continue;
    if (i === 0) {
      if (isOpenNow(settings, now)) return null;
      // ainda vai abrir hoje -> "hoje"; já passou o horário de hoje (fechou) -> pula pro próximo dia
      if (mins < hmToMin(h.abre)) return `hoje às ${h.abre}`;
      continue;
    }
    const dias = ['domingo', 'segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado'];
    if (i === 1) return `amanhã às ${h.abre}`;
    if (i > 6) return `dia ${spDate(quando).split('-').reverse().slice(0, 2).join('/')} às ${h.abre}`;
    return `${dias[d]} às ${h.abre}`;
  }
  return null;
}

// ---- Pedidos abertos (para o tempo dinâmico) ----
export async function openOrdersCount() {
  if (!hasSupabase()) return 0;
  try {
    const client = await sb();
    const { data } = await client.rpc('open_orders_count', { p_store: CONFIG.STORE_ID });
    return Number(data) || 0;
  } catch (e) { return 0; }
}

// ---- Tempo de entrega dinâmico ----
export function tempoEntrega(openOrders = 0, settings = getSettings()) {
  const extras = Math.floor(openOrders / Math.max(1, settings.tempoIncrementoCadaPedidos)) * settings.tempoIncrementoMin;
  return { min: settings.tempoBaseMin + extras, max: settings.tempoBaseMax + extras };
}

// Tempo de retirada (também dinâmico): base + incremento por pedidos abertos.
export function tempoRetirada(openOrders = 0, settings = getSettings()) {
  const cada = Math.max(1, settings.retiradaIncrementoCadaPedidos || settings.tempoIncrementoCadaPedidos || 10);
  const extras = Math.floor(openOrders / cada) * (settings.retiradaIncrementoMin || 0);
  return (settings.retiradaMinutos || 20) + extras;
}

// ---- Taxa de entrega por bairro (exceções; o resto usa a taxa padrão) ----
// Acha a EXCEÇÃO que casa com o bairro digitado, tolerante a erro de digitação
// (ex: "explanada", "bairro esplanada" -> Esplanada).
export function matchBairro(bairro, settings = getSettings()) {
  const n = normBairro(bairro);
  if (!n) return null;
  for (const e of (settings.taxasBairro || [])) {
    const en = normBairro(e.bairro);
    if (!en) continue;
    if (n === en || levenshtein(n, en) <= 2 || (n.length >= 5 && (n.includes(en) || en.includes(n)))) return e;
  }
  return null;
}
// Taxa do bairro: a da exceção se casar; senão a taxa padrão.
export function taxaBairro(bairro, settings = getSettings()) {
  const m = matchBairro(bairro, settings);
  return m ? (Number(m.taxa) || 0) : (Number(settings.taxaEntrega) || 0);
}
// Sugere o nome certo do bairro quando o cliente digita algo parecido (ou só o começo),
// pra ele clicar e confirmar. Não sugere quando já está exato.
export function sugestaoBairro(bairro, settings = getSettings()) {
  const n = normBairro(bairro);
  if (n.length < 3) return null;
  for (const e of (settings.taxasBairro || [])) {
    const en = normBairro(e.bairro);
    if (!en || en === n) continue;
    if (en.startsWith(n) || n.startsWith(en) || levenshtein(n, en) <= 2 || (n.length >= 4 && en.includes(n))) return e;
  }
  return null;
}

// ---- Preços ----
const recipMin = () => Math.min(...menu().RECIPIENTES.flatMap((r) => r.tamanhos.map((t) => t.preco)));
const comboSizes = () => menu().RECIPIENTES.filter((r) => r.id === 'copo' || r.id === 'tigela');
const comboMinSize = () => Math.min(...comboSizes().flatMap((r) => r.tamanhos.map((t) => t.preco)));

export function comboFrom(combo) { return combo.valorBase + comboMinSize(); }

// ---- Estoque (esgotados): vem do menu hidratado ----
function soldOutSet() { return new Set(menu().esgotados || []); }

// ---- Catálogo pronto para render ----
const EMOJI = { destaques: '🍧', combinados: '🍧', monte: '🍨', frapes: '🥤', saladas: '🥣', milkshakes: '🥤', sobremesas: '🍫', bebidas: '🧃' };

export function buildCatalog() {
  const src = menu();
  const out = soldOutSet();
  const fotos = src.FOTOS_SEED || {};
  const catFotos = src.categoriaFotos || {};
  const combosById = Object.fromEntries((src.COMBOS || []).map((c) => [c.id, c]));
  // Nome da categoria sempre vem do seed (fonte de verdade do rótulo, ex: "TOP 5"),
  // mesmo que o Supabase tenha um nome antigo salvo.
  const seedNomes = Object.fromEntries((SEED.CATEGORIAS || []).map((c) => [c.id, c.nome]));
  // Combinados: Ninho Trufado sempre primeiro (mais vendido)
  const combosOrdenados = [...(src.COMBOS || [])].sort((a, b) =>
    a.id === 'ninho-trufado' ? -1 : b.id === 'ninho-trufado' ? 1 : 0);
  const cats = [];

  for (const cat of (src.CATEGORIAS || SEED.CATEGORIAS)) {
    let items = [];
    if (cat.id === 'destaques') {
      items = (src.DESTAQUES || []).map((id) => combosById[id]).filter(Boolean).map((c) => ({
        id: c.id, nome: c.nome, desc: c.desc, tipo: 'combo', catId: cat.id,
        foto: fotos[c.id] || null, precoFrom: comboFrom(c), raw: c,
      }));
    } else if (cat.id === 'combinados') {
      // selo: TOP 5 e Novidades seguem a estrela e o botão NOVO do painel (nunca ficam
      // desatualizados); o resto usa a categoria (menu.TAGS_COMBO), a mesma da loja.
      const top = new Set(src.DESTAQUES || []), nov = new Set(src.NOVIDADES || []);
      const tags = src.TAGS_COMBO || {};
      items = combosOrdenados.map((c) => {
        const t = tags[c.id];
        const tag = top.has(c.id) ? 'maispedido' : nov.has(c.id) ? 'novidade' : (t && t !== 'maispedido' && t !== 'novidade' ? t : null);
        return {
          id: c.id, nome: c.nome, desc: c.desc, tipo: 'combo', catId: cat.id,
          foto: fotos[c.id] || null, precoFrom: comboFrom(c), raw: c, tag,
        };
      });
    } else if (cat.id === 'monte') {
      items = [{
        id: 'monte', nome: 'Monte Seu Açaí', tipo: 'monte', catId: cat.id,
        desc: (src.textos || {}).monteDesc || 'Escolha o recipiente, o tamanho, a base e os acompanhamentos do seu jeito',
        foto: fotos.monte || null, precoFrom: recipMin(), raw: null,
      }];
    } else if (cat.id === 'frapes') {
      const f = src.FRAPE;
      items = [{ id: f.id, nome: f.nome, desc: f.desc, tipo: 'frape', catId: cat.id,
        foto: fotos.frape || null, precoFrom: Math.min(...f.tamanhos.map((t) => t.preco)), raw: f }];
    } else if (cat.id === 'milkshakes') {
      const ms = src.MILKSHAKE;
      items = [{ id: ms.id, nome: ms.nome, desc: ms.desc, tipo: 'milkshake', catId: cat.id,
        foto: fotos[ms.id] || null, precoFrom: Math.min(...ms.tamanhos.map((t) => t.preco)), raw: ms }];
    } else if (cat.id === 'saladas') {
      items = (src.SALADAS || []).map((s) => ({ id: s.id, nome: s.nome, desc: s.desc, tipo: 'simples', catId: cat.id,
        foto: fotos[s.id] || fotos['salada-verao'] || null, precoFrom: s.preco, raw: s }));
    } else if (cat.id === 'sobremesas') {
      items = (src.SOBREMESAS || []).map((s) => ({ id: s.id, nome: s.nome, desc: s.desc || '', tipo: s.sorvete ? 'sorvete' : 'simples', catId: cat.id,
        foto: fotos[s.id] || null, precoFrom: s.preco, raw: s }));
    } else if (cat.id === 'bebidas') {
      items = (src.BEBIDAS || []).map((s) => ({ id: s.id, nome: s.nome, desc: s.desc || '', tipo: 'simples', catId: cat.id,
        foto: fotos[s.id] || null, precoFrom: s.preco, raw: s }));
    }
    items.forEach((it) => { it.esgotado = out.has(it.id); it.emoji = EMOJI[cat.id] || '🍧'; });
    cats.push({ ...cat, nome: seedNomes[cat.id] || cat.nome, foto: catFotos[cat.id] || null, items });
  }
  // FOTOS_CARD: versão padronizada (mesmo tamanho de produto, espaço pro selo) usada só
  // nos cards. A foto original (FOTOS_SEED) continua sendo a do modal, onde aparece grande.
  const fc = src.FOTOS_CARD || {};
  cats.forEach((c) => c.items.forEach((i) => { if (i.id && fc[i.id]) i.fotoCard = fc[i.id]; }));
  return cats;
}

// Seção 2 personalizável (ex: Promoção): produtos do cardápio + ofertas personalizadas
// Novidades: combinados marcados como NOVO no painel (menu.NOVIDADES). Combinado que
// saiu do cardápio some sozinho da lista; esgotado continua aparecendo (igual ao TOP 5).
export function novidades() {
  const src = menu();
  const fotos = src.FOTOS_SEED || {};
  const byId = Object.fromEntries((src.COMBOS || []).map((c) => [c.id, c]));
  const out = soldOutSet();
  return (src.NOVIDADES || []).map((id) => byId[id]).filter(Boolean).map((c) => ({
    id: c.id, nome: c.nome, desc: c.desc, tipo: 'combo', catId: 'novidades',
    foto: fotos[c.id] || null, fotoCard: (src.FOTOS_CARD || {})[c.id] || null, precoFrom: comboFrom(c), raw: c,
    esgotado: out.has(c.id),
  }));
}

export function secao2() {
  const s = menu().secao2;
  if (!s || !s.ativa) return null;
  const itens = s.itens || [];
  if (!itens.length) return null;
  const index = {};
  buildCatalog().forEach((c) => c.items.forEach((it) => { if (!index[it.id]) index[it.id] = it; }));
  const items = [];
  for (const it of itens) {
    if (it.tipo === 'custom') {
      if (!(it.nome || '').trim()) continue;
      items.push({
        id: it.id, nome: it.nome, desc: it.desc || '', tipo: 'simples', catId: 'promo',
        foto: it.foto || null, emoji: '🔥', precoFrom: Number(it.preco) || 0,
        precoDe: it.precoDe ? Number(it.precoDe) : null, raw: { preco: Number(it.preco) || 0 },
      });
    } else if (index[it.refId]) {
      const base = index[it.refId];
      const preco = Number(it.preco) > 0 ? Number(it.preco) : null;
      if (!preco) { items.push(base); continue; }   // sem preço promocional: entra como está
      // Produto do cardápio em oferta. O preço vale no tamanho de entrada (o menor),
      // e o modal trava nele. Sem "De" preenchido, risca o preço normal do produto.
      const de = Number(it.precoDe) > 0 ? Number(it.precoDe) : base.precoFrom;
      items.push({ ...base, precoFrom: preco, precoDe: de > preco ? de : null, promo: { preco, ml: menorMl(base) } });
    }
  }
  return items.length ? { titulo: s.titulo || 'Promoção', items } : null;
}

// Menor tamanho oferecido pelo produto (é nele que a promoção fica travada).
// Produto simples não tem tamanho: devolve null e o preço da oferta vale direto.
export function menorMl(item) {
  const m = menu();
  const listas = item.tipo === 'combo' ? m.RECIPIENTES.filter((r) => r.id === 'copo' || r.id === 'tigela')
    : item.tipo === 'monte' ? m.RECIPIENTES
    : item.tipo === 'frape' ? [m.FRAPE]
    : item.tipo === 'milkshake' ? [m.MILKSHAKE]
    : [];
  const mls = listas.flatMap((r) => (r.tamanhos || []).map((t) => Number(t.ml))).filter(Boolean);
  return mls.length ? Math.min(...mls) : null;
}

// Upsell da sacola (ofertas que a loja configura). Ignora linhas sem nome.
export function upsellItems() {
  const u = menu().upsell;
  if (!u || !u.ativo) return null;
  const itens = (u.itens || []).filter((i) => (i.nome || '').trim() && Number(i.preco) >= 0);
  if (!itens.length) return null;
  return { titulo: u.titulo || 'Que tal adicionar?', itens };
}

// ---- Trava do esgotado na hora de enviar ----
// Devolve o nome do que está na sacola e esgotou: produto (combinado etc.), base ou
// acompanhamento. Pega sacola salva, "repetir pedido" e quem abriu o site antes do dono
// marcar esgotado. O acompanhamento é achado pela seção impressa ("Frutas") + nome.
export function esgotadosNaSacola(items) {
  const out = soldOutSet();
  if (!out.size) return [];
  const m = menu();
  const acompOut = [];
  (m.ACOMPANHAMENTOS || []).forEach((g) => g.itens.forEach((i) => { if (out.has(i.id)) acompOut.push({ grupo: g.nome, nome: i.nome }); }));
  const baseOut = (m.BASES || []).filter((b) => out.has(b.id)).map((b) => b.nome);
  const limpa = (x) => String(x).replace(/^\d+x\s+/, '');
  const achou = [];
  (items || []).forEach((it) => {
    if (it.refId && out.has(it.refId)) { achou.push(it.prodNome || it.nome); return; }
    (it.print?.blocos || []).forEach((b) => {
      if (b.t !== 'sec') return;
      const linhas = (b.itens || []).map(limpa);
      acompOut.forEach((a) => { if (b.nome === a.grupo && linhas.some((x) => x === a.nome || x.endsWith(' ' + a.nome))) achou.push(`${a.nome} (${a.grupo})`); });
      if (/^bases?$/i.test(b.nome)) baseOut.forEach((n) => { if (linhas.includes(n)) achou.push(n); });
    });
  });
  return [...new Set(achou)];
}

// ---- Cupons de desconto ----
export function cupons() {
  return (menu().cupons || []).filter((c) => c.ativo && (c.codigo || '').trim());
}
// Valida o código contra o subtotal. Retorna { ok, ... } pronto pro checkout usar.
export function validarCupom(codigo, subtotal) {
  const code = (codigo || '').trim().toUpperCase();
  if (!code) return { ok: false, msg: 'Digite um cupom' };
  const c = cupons().find((x) => (x.codigo || '').trim().toUpperCase() === code);
  if (!c) return { ok: false, msg: 'Cupom inválido ou expirado' };
  const min = Number(c.minimo) || 0;
  if (subtotal < min) return { ok: false, msg: `Cupom válido a partir de ${money(min)}` };
  const bruto = c.tipo === 'percent' ? subtotal * (Number(c.valor) || 0) / 100 : (Number(c.valor) || 0);
  const desconto = Math.round(Math.min(bruto, subtotal) * 100) / 100; // nunca passa do subtotal
  return { ok: true, codigo: code, tipo: c.tipo, valor: Number(c.valor) || 0, desconto, primeiraCompra: !!c.primeiraCompra, msg: `Cupom ${code} aplicado` };
}

// Valida o cupom NO SERVIDOR (migração 0024). É a mesma função que o place_order
// usa pra decidir, então o que a tela mostra é exatamente o que vai ser cobrado:
// não dá pra tela aprovar e o pedido ser recusado depois (nem o contrário).
// Sem Supabase (modo seed), cai na conta local do validarCupom().
export async function validarCupomServidor(codigo, subtotal, telefone) {
  const code = (codigo || '').trim().toUpperCase();
  if (!code) return { ok: false, msg: 'Digite um cupom' };
  if (!hasSupabase()) return validarCupom(codigo, subtotal);
  const semResposta = { ok: false, msg: 'Não consegui conferir o cupom agora. Tente de novo' };
  try {
    const client = await sb();
    const { data, error } = await client.rpc('cupom_validar', {
      p: { store_slug: CONFIG.STORE_ID, codigo: code, subtotal, phone: telefone || null },
    });
    if (error) return semResposta;   // os códigos não ficam mais no cardápio público: só o banco sabe (01/01/2027)
    const row = Array.isArray(data) ? data[0] : data;
    if (!row) return { ok: false, msg: 'Cupom inválido ou expirado' };
    if (!row.ok) return { ok: false, msg: row.motivo || 'Cupom inválido ou expirado' };
    const desconto = Number(row.desconto) || 0;
    return { ok: true, codigo: code, desconto, msg: `Cupom ${code} aplicado` };
  } catch (e) { return semResposta; }
}

// ---- Acompanhamento de pedido (cliente) ----
// Recebe o id (uuid) devolvido no envio e busca o status atual via RPC pública.
export async function orderStatus(id) {
  if (!id || !hasSupabase()) return null;
  try {
    const client = await sb();
    const { data, error } = await client.rpc('order_status', { p_id: id });
    if (error) return null;
    const row = Array.isArray(data) ? data[0] : data;
    return row || null;
  } catch (e) { return null; }
}

// ---- Carrinho abandonado (lead) ----
// Grava/atualiza o lead quando o cliente preenche nome+telefone. Best-effort:
// NUNCA trava o checkout; falha silenciosa. O place_order marca como convertido depois.
export async function captureLead({ telefone, nome, items = [], cartValue = 0, step = 1 }) {
  if (!hasSupabase()) return { ok: false };
  const phone = phoneCanon(telefone);
  if (!phone || phone.length < 12) return { ok: false };
  try {
    const client = await sb();
    await client.rpc('capture_lead', {
      p: {
        store_slug: CONFIG.STORE_ID, phone, name: (nome || '').trim(), step, cart_value: cartValue,
        items: (items || []).map((i) => ({ nome: i.print?.titulo || i.nome, qtd: i.qtd, precoUnit: i.precoUnit })),
      },
    });
    return { ok: true };
  } catch (e) { return { ok: false }; }
}

// ---- Login do cliente por telefone (sem senha; exige telefone + 1º nome) ----
// Retorna { found:true, name, last_address, orders_count, total_spent, last_order_at } ou { found:false }.
export async function customerLogin(telefone, nome) {
  if (!hasSupabase()) return { found: false };
  try {
    const client = await sb();
    const { data, error } = await client.rpc('customer_login', { p: { store_slug: CONFIG.STORE_ID, phone: phoneCanon(telefone), name: (nome || '').trim() } });
    if (error) return { found: false };
    const row = Array.isArray(data) ? data[0] : data;
    return row && row.found ? row : { found: false };
  } catch (e) { return { found: false }; }
}

// Histórico de pedidos do cliente (mesma checagem telefone + 1º nome).
export async function customerOrders(telefone, nome) {
  if (!hasSupabase()) return [];
  try {
    const client = await sb();
    const { data, error } = await client.rpc('customer_orders', { p: { store_slug: CONFIG.STORE_ID, phone: phoneCanon(telefone), name: (nome || '').trim() } });
    if (error || !data) return [];
    return Array.isArray(data) ? data : [];
  } catch (e) { return []; }
}

// ---- Envio de pedido ----
// order: { customer, items, totals, payment, delivery, whatsappText, coupon }
export async function submitOrder(order) {
  if (hasSupabase()) {
    const client = await sb();
    const p = {
      store_slug: CONFIG.STORE_ID,
      customer_name: order.customer.nome,
      customer_phone: order.customer.telefone,
      delivery_type: order.delivery.tipo,
      address: order.delivery.endereco || null,
      payment_method: order.payment.metodo,
      change_for: order.payment.trocoPara || null,
      subtotal: order.totals.subtotal,
      delivery_fee: order.totals.taxa,
      discount: order.totals.desconto || 0,
      total: order.totals.total,
      coupon: order.coupon || null,
      items: order.items,
      eta_min: order.delivery.etaMin,
      eta_max: order.delivery.etaMax,
      atribuicao: order.atribuicao || null,
    };
    const { data, error } = await client.rpc('place_order', { p });
    if (error) throw error;
    const row = Array.isArray(data) ? data[0] : data;
    return { ok: true, via: 'supabase', id: row.id, numero: row.daily_number };
  }
  // Fallback: envia por WhatsApp
  const url = `https://wa.me/${CONFIG.WHATSAPP_FALLBACK}?text=${encodeURIComponent(order.whatsappText)}`;
  window.open(url, '_blank');
  return { ok: true, via: 'whatsapp' };
}

// ---- Realtime (reflete mudanças do painel no cardápio) ----
export async function subscribe(table, cb) {
  const client = await sb();
  if (!client) return null;
  return client.channel(`rt-${table}`)
    .on('postgres_changes', { event: '*', schema: 'public', table }, cb)
    .subscribe();
}
