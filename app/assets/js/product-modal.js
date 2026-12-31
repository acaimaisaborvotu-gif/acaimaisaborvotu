// =============================================================================
// MODAL DE PRODUTO — montagem com preço dinâmico
// Tipos: monte | combo | frape | milkshake | sorvete (petit/brownie) | simples
// Lê o cardápio corrente (hidratado do painel/Supabase ou seed) via menu().
// =============================================================================

import { el, money, imgUrl } from './util.js';
import { menu } from './data.js';

let M;                                   // catálogo corrente (setado ao abrir)
const comboRecips = () => M.RECIPIENTES.filter((r) => r.id === 'copo' || r.id === 'tigela');
const acompName = (id) => { for (const g of M.ACOMPANHAMENTOS) { const f = g.itens.find((i) => i.id === id); if (f) return f; } return null; };

// Ordem dos grupos de acompanhamento (Diversos vem antes dos Chocolates)
const ACOMP_ORDER = ['frutas', 'cremes', 'mousses', 'diversos', 'chocolates', 'sorvetes', 'coberturas'];
const acompGroupsOrdered = () => [...M.ACOMPANHAMENTOS].sort((a, b) => {
  const ia = ACOMP_ORDER.indexOf(a.id), ib = ACOMP_ORDER.indexOf(b.id);
  return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
});

// Nomes que existem em mais de um grupo (ex.: "Morango" está em Frutas, Mousses,
// Sorvetes e Coberturas). Na comanda o item sai dentro da seção do grupo, mas um
// "Morango" solto já fez a produção mandar a fruta no lugar da mousse: esses ganham
// a categoria colada no nome. Lê o cardápio corrente, então acompanha edição no painel.
const acompAmbiguos = () => {
  const vezes = new Map();
  M.ACOMPANHAMENTOS.forEach((g) => g.itens.forEach((i) => vezes.set(i.nome, (vezes.get(i.nome) || 0) + 1)));
  return new Set([...vezes].filter(([, n]) => n > 1).map(([n]) => n));
};

// "Mousses" -> "Mousse", "Coberturas" -> "Cobertura", "Adicionais" -> "Adicional"
const singularGrupo = (s) => (/is$/i.test(s) ? s.replace(/is$/i, 'l') : s.replace(/s$/i, ''));

// "Morango" no grupo Mousses -> "Mousse Morango". Se o nome já traz a palavra
// ("Creme de Avelã" em Cremes), fica como está pra não virar "Creme Creme de Avelã".
const rotuloAcomp = (grupo, nome, ambiguos) => {
  if (!ambiguos.has(nome)) return nome;
  const pre = singularGrupo(grupo);
  const jaTem = new RegExp('\\b' + pre.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i').test(nome);
  return jaTem ? nome : pre + ' ' + nome;
};

// Acompanhamentos escolhidos, agrupados por categoria (na ordem).
// [{grupo, itens:[{nome, rotulo, qtd}]}] — `nome` é o cru (relatório), `rotulo` é o que sai impresso.
function acompGrouped(state) {
  const out = [];
  const ambiguos = acompAmbiguos();
  acompGroupsOrdered().forEach((g) => {
    const itens = g.itens.filter((it) => (state.acomp.get(it.id) || 0) > 0)
      .map((it) => ({ nome: it.nome, rotulo: rotuloAcomp(g.nome, it.nome, ambiguos), qtd: state.acomp.get(it.id), ...(state.sep?.has(it.id) ? { sep: true } : {}) }));
    if (itens.length) out.push({ grupo: g.nome, itens });
  });
  return out;
}

// Seção "Base:/Bases:" com cada base em "1x Nome" (padrão igual os acompanhamentos).
function baseBloco(state) {
  const ns = M.BASES.filter((b) => state.bases.has(b.id)).map((b) => b.nome);
  const lista = ns.length ? ns : ['Açaí'];
  return { t: 'sec', nome: lista.length > 1 ? 'Bases' : 'Base', itens: lista.map((n) => `1x ${n}`) };
}

function overlayShell(item) {
  const overlay = el('div', { class: 'overlay' });
  const sheet = el('div', { class: 'sheet' });
  const hero = el('div', { class: 'sheet-hero' },
    item.foto ? el('img', { src: imgUrl(item.foto, 900, 78), alt: item.nome, decoding: 'async', onerror: function () { if (this.dataset.orig) this.replaceWith(el('span', { class: 'emoji', text: item.emoji || '🍧' })); else { this.dataset.orig = '1'; this.src = item.foto; } } })
              : el('span', { class: 'emoji', text: item.emoji || '🍧' }));
  const close = el('button', { class: 'close', 'aria-label': 'Fechar', html: '&times;' });
  const body = el('div', { class: 'sheet-body' });
  const foot = el('div', { class: 'sheet-foot' });
  // A foto ROLA JUNTO com as opções (sobe e libera a tela pra escolher); o × fica preso no
  // canto do modal e o botão Adicionar fica preso embaixo. Só neste modal: sacola, checkout
  // e "meus pedidos" usam o .sheet-body sozinho e continuam como sempre.
  const rolagem = el('div', { class: 'sheet-rolagem' });
  rolagem.append(hero, body);
  sheet.classList.add('sheet-produto');
  sheet.append(rolagem, foot, close);
  overlay.append(sheet);
  document.body.append(overlay);
  document.body.style.overflow = 'hidden';
  requestAnimationFrame(() => overlay.classList.add('show'));

  const onEsc = (e) => { if (e.key === 'Escape') destroy(); };
  const destroy = () => {
    overlay.classList.remove('show');
    document.removeEventListener('keydown', onEsc);
    // só libera o scroll do body se não houver outro modal aberto por baixo (ex: a sacola)
    document.body.style.overflow = document.querySelectorAll('.overlay').length > 1 ? 'hidden' : '';
    setTimeout(() => overlay.remove(), 280);
  };
  close.addEventListener('click', destroy);
  overlay.addEventListener('click', (e) => { if (e.target === overlay) destroy(); });
  document.addEventListener('keydown', onEsc);
  return { overlay, sheet, body, foot, destroy };
}

function groupHead(title, sub, tag) {
  return el('div', { class: 'opt-head' }, [
    el('div', { class: 't' }, [title, sub ? el('small', { text: sub }) : null]),
    tag === 'req' ? el('span', { class: 'opt-req', text: 'Escolha 1' })
      : tag === 'req+' ? el('span', { class: 'opt-req', text: 'Pelo menos 1' })
      : tag === 'opt' ? el('span', { class: 'opt-opt', text: 'Opcional' }) : null,
  ]);
}

// Seletor recipiente (segmentado) + tamanhos. NADA pré-selecionado: a pessoa escolhe.
// soMl (opcional): oferta travada num tamanho (ex: promoção só no 300ml). Só esse
// tamanho aparece, e já vem marcado, porque não há o que escolher.
function sizePicker(recipientes, state, recompute, soMl) {
  const wrap = el('div');
  const single = recipientes.length === 1;
  if (single) state.recipienteId = recipientes[0].id;
  const seg = el('div', { class: 'seg-recip' });
  const sizesBox = el('div');
  function renderSizes() {
    sizesBox.innerHTML = '';
    const r = recipientes.find((x) => x.id === state.recipienteId);
    if (!r) { sizesBox.append(el('div', { class: 'opt-hint', text: 'Primeiro escolha copo ou tigela' })); return; }
    const tams = soMl ? r.tamanhos.filter((t) => Number(t.ml) === Number(soMl)) : r.tamanhos;
    if (soMl && tams.length === 1 && state.tamanhoId !== tams[0].id) state.tamanhoId = tams[0].id;
    tams.forEach((t) => {
      const sel = state.tamanhoId === t.id;
      const row = el('button', { class: 'opt' + (sel ? ' sel' : ''), type: 'button' }, [
        el('span', { class: 'oname', text: `${t.ml}ml` }),
        el('span', { class: 'oprice', text: money(t.preco) }),
        el('span', { class: 'mark', html: sel ? '&#10003;' : '' }),
      ]);
      row.addEventListener('click', () => { state.tamanhoId = t.id; renderSizes(); recompute(); });
      sizesBox.append(row);
    });
  }
  if (!single) {
    recipientes.forEach((r) => {
      const b = el('button', { class: 'btn btn-ghost', type: 'button', style: 'flex:1;padding:9px', text: r.nome });
      b.addEventListener('click', () => {
        state.recipienteId = r.id; state.tamanhoId = null;
        [...seg.children].forEach((c, i) => c.className = 'btn ' + (recipientes[i].id === state.recipienteId ? 'btn-primary' : 'btn-ghost'));
        renderSizes(); recompute();
      });
      seg.append(b);
    });
    if (state.recipienteId) [...seg.children].forEach((c, i) => { if (recipientes[i].id === state.recipienteId) c.className = 'btn btn-primary'; });   // editar no PDV: já vem escolhido
  }
  renderSizes();
  wrap.append(single ? el('div') : seg, sizesBox);
  return wrap;
}

// Grupo de Base (req+). Açaí em primeiro, mas NADA pré-marcado.
function baseGroup(state) {
  const gb = el('div', { class: 'opt-group' });
  gb.append(groupHead('Base', (M.textos || {}).baseDesc || 'Escolha pelo menos 1. Pode trocar o Açaí ou combinar mais de uma base.', 'req+'));
  const out = new Set(M.esgotados || []);
  M.BASES.forEach((b) => {
    if (out.has(b.id)) {  // base esgotada: aparece marcada, NÃO é opção de compra
      state.bases.delete(b.id);
      gb.append(el('div', { class: 'opt out' }, [
        el('span', { class: 'oname', text: b.nome }),
        el('span', { class: 'out-tag', text: 'Esgotado' }),
      ]));
      return;
    }
    const mark = el('span', { class: 'mark sq', html: state.bases.has(b.id) ? '&#10003;' : '' });
    const row = el('div', { class: 'opt' + (state.bases.has(b.id) ? ' sel' : '') }, [
      el('span', { class: 'oname', text: b.nome }),
      el('span', { class: 'oprice free', text: 'Grátis' }),
      mark,
    ]);
    row.addEventListener('click', () => {
      state.bases.has(b.id) ? state.bases.delete(b.id) : state.bases.add(b.id);
      row.classList.toggle('sel', state.bases.has(b.id));
      mark.innerHTML = state.bases.has(b.id) ? '&#10003;' : '';
      state._recompute && state._recompute();
    });
    gb.append(row);
  });
  return gb;
}

// Grupo de acompanhamentos com stepper (+/-) -> escreve em state.acomp
function acompGroup(group, state) {
  const box = el('div', { class: 'opt-group' });
  box.append(groupHead(group.nome, null, 'opt'));
  const out = new Set(M.esgotados || []);
  group.itens.forEach((it) => {
    if (out.has(it.id)) {  // esgotado no painel: aparece marcado, NÃO é opção (antes dava pra escolher, 13/10/2026)
      state.acomp.delete(it.id);
      box.append(el('div', { class: 'opt out' }, [el('span', { class: 'oname', text: it.nome }), el('span', { class: 'out-tag', text: 'Esgotado' })]));
      return;
    }
    const nEl = el('span', { class: 'n', text: '0' });
    const minus = el('button', { type: 'button', html: '&minus;', disabled: true });
    const plus = el('button', { type: 'button', html: '+' });
    const row = el('div', { class: 'opt' }, [
      el('span', { class: 'oname', text: it.nome }),
      el('span', { class: 'oprice', text: '+ ' + money(it.preco) }),
      el('div', { class: 'stepper' }, [minus, nEl, plus]),
    ]);
    const sync = () => { const q = state.acomp.get(it.id) || 0; nEl.textContent = q; minus.disabled = q === 0; row.classList.toggle('sel', q > 0); };
    minus.addEventListener('click', () => { const q = Math.max(0, (state.acomp.get(it.id) || 0) - 1); q ? state.acomp.set(it.id, q) : state.acomp.delete(it.id); sync(); state._recompute(); });
    plus.addEventListener('click', () => { state.acomp.set(it.id, (state.acomp.get(it.id) || 0) + 1); sync(); state._recompute(); });
    if (state.acomp.get(it.id)) sync();
    box.append(row);
  });
  return box;
}

// Em que vai (só no PDV, item sem açaí): opcional e sem custo; tocar de novo desmarca
function embalagemGroup(nomes, state) {
  const box = el('div', { class: 'opt-group' }, [groupHead('Embalagem', 'Sem custo', 'opt')]);
  const linhas = nomes.map((nome) => {
    const mark = el('span', { class: 'mark' }), row = el('div', { class: 'opt' }, [el('span', { class: 'oname', text: nome }), mark]);
    row.addEventListener('click', () => { state.tipo = state.tipo === nome ? null : nome; pintar(); });
    return { nome, mark, row };
  });
  const pintar = () => linhas.forEach((l) => { l.row.classList.toggle('sel', l.nome === state.tipo); l.mark.innerHTML = l.nome === state.tipo ? '&#10003;' : ''; });
  pintar(); box.append(...linhas.map((l) => l.row));
  return box;
}

// Grupo de bolas de sorvete com stepper (+/-) -> escreve em state.bolas
function bolasGroup(group, state) {
  const box = el('div', { class: 'opt-group' });
  (group.itens || []).forEach((it) => {
    const nEl = el('span', { class: 'n', text: '0' });
    const minus = el('button', { type: 'button', html: '&minus;', disabled: true });
    const plus = el('button', { type: 'button', html: '+' });
    const row = el('div', { class: 'opt' }, [
      el('span', { class: 'oname', text: it.nome }),
      el('div', { class: 'stepper' }, [minus, nEl, plus]),
    ]);
    const sync = () => { const q = state.bolas.get(it.id) || 0; nEl.textContent = q; minus.disabled = q === 0; row.classList.toggle('sel', q > 0); };
    minus.addEventListener('click', () => { const q = Math.max(0, (state.bolas.get(it.id) || 0) - 1); q ? state.bolas.set(it.id, q) : state.bolas.delete(it.id); sync(); state._recompute(); });
    plus.addEventListener('click', () => { state.bolas.set(it.id, (state.bolas.get(it.id) || 0) + 1); sync(); state._recompute(); });
    if (state.bolas.get(it.id)) sync();
    box.append(row);
  });
  return box;
}

const totalBolas = (state) => [...state.bolas.values()].reduce((a, b) => a + b, 0);

// priceOverride (opcional): preço vindo de uma oferta. Aceita dois formatos:
//   número            -> preço-base do item simples (ex: água a R$3 no upsell)
//   {preco, ml}       -> promoção de produto montável, TRAVADA num tamanho (ex: combinado
//                        a R$17,90 só no 300ml). O preço já cobre base + tamanho; extras
//                        (acompanhamentos, sabor a mais) somam por cima.
// separar (opcional, só o PDV usa): mostra a faixa que manda um acompanhamento em porção separada (Nathan e Tauany, 30/12/2026).
// inicio (opcional, só o PDV usa): as escolhas de um item já montado, para editar ou duplicar. onAdd devolve essas escolhas no segundo argumento.
export function openProduct(item, onAdd, priceOverride, inicio, separar) {
  M = menu();
  const promo = priceOverride && typeof priceOverride === 'object' ? priceOverride : null;
  const promoMl = promo ? Number(promo.ml) || null : null;
  const { body, foot, sheet, destroy } = overlayShell(item);
  const state = { recipienteId: null, tamanhoId: null, bases: new Set(), acomp: new Map(), sabores: new Set(), bolas: new Map(), tipo: null, obs: '', qtd: 1 };
  if (inicio) {   // só entra o que ainda existe no cardápio: um tamanho que saiu deixaria o copo de graça
    const recs = { monte: item.recipientes || M.RECIPIENTES, combo: comboRecips(), frape: [{ id: 'frape', tamanhos: M.FRAPE.tamanhos }], milkshake: [{ id: 'milk', tamanhos: M.MILKSHAKE.tamanhos }] }[item.tipo] || [];
    const r = recs.find((x) => x.id === inicio.recipienteId), t = r?.tamanhos.find((x) => x.id === inicio.tamanhoId);
    Object.assign(state, { recipienteId: r?.id ?? null, tamanhoId: t?.id ?? null, tipo: [...(item.raw?.tipos || []), ...(item.raw?.embalagens || [])].includes(inicio.tipo) ? inicio.tipo : null, obs: inicio.obs || '', qtd: inicio.qtd || 1,
    bases: new Set((inicio.bases || []).filter((id) => M.BASES.some((b) => b.id === id))), sabores: new Set((inicio.sabores || []).filter((id) => M.MILKSHAKE.sabores.some((s) => s.id === id))), acomp: new Map((inicio.acomp || []).filter(([id]) => acompName(id))), bolas: new Map((inicio.bolas || []).filter(([id]) => acompName(id))) });
  }
  const temAcomp = item.tipo === 'simples' && item.raw && item.raw.acomp;
  const tipos = (item.tipo === 'simples' && item.raw && Array.isArray(item.raw.tipos)) ? item.raw.tipos.filter(Boolean) : [];
  const temTipos = tipos.length > 0;

  body.append(el('div', { class: 'sheet-title', text: item.tipo === 'combo' ? `Combinado ${item.nome}` : item.nome }));
  if (item.desc) body.append(el('div', { class: 'sheet-desc', text: item.desc }));

  if (item.tipo === 'monte') {
    const g1 = el('div', { class: 'opt-group' }); g1.append(groupHead('Tamanho', promoMl ? `Promoção no ${promoMl}ml` : null, 'req'), sizePicker(item.recipientes || M.RECIPIENTES, state, () => recompute(), promoMl));
    body.append(g1);
    body.append(baseGroup(state));
    acompGroupsOrdered().forEach((g) => body.append(acompGroup(g, state)));
  } else if (item.tipo === 'combo') {
    const recs = comboRecips();
    const g1 = el('div', { class: 'opt-group' }); g1.append(groupHead('Tamanho', promoMl ? `Promoção no ${promoMl}ml` : 'Copo ou tigela', 'req'), sizePicker(recs, state, () => recompute(), promoMl));
    body.append(g1);
    body.append(baseGroup(state));
    const extras = el('div', { class: 'opt-group' });
    extras.append(groupHead('Turbine com acompanhamentos', (M.textos || {}).turbineDesc || 'Opcional, soma ao preço', 'opt'));
    body.append(extras);
    acompGroupsOrdered().forEach((g) => body.append(acompGroup(g, state)));
  } else if (item.tipo === 'frape') {
    const g1 = el('div', { class: 'opt-group' }); g1.append(groupHead('Tamanho', promoMl ? `Promoção no ${promoMl}ml` : null, 'req'), sizePicker([{ id: 'frape', nome: 'Frapê', tamanhos: M.FRAPE.tamanhos }], state, () => recompute(), promoMl));
    body.append(g1);
    body.append(baseGroup(state));
    acompGroupsOrdered().forEach((g) => body.append(acompGroup(g, state)));
  } else if (item.tipo === 'milkshake') {
    const g1 = el('div', { class: 'opt-group' }); g1.append(groupHead('Tamanho', promoMl ? `Promoção no ${promoMl}ml` : null, 'req'), sizePicker([{ id: 'milk', nome: 'Milk-shake', tamanhos: M.MILKSHAKE.tamanhos }], state, () => recompute(), promoMl));
    body.append(g1);
    const gs = el('div', { class: 'opt-group' });
    const msSub = ((M.textos || {}).msSaboresDesc || '1º incluso. Cada sabor a mais: + {valor}').replace('{valor}', money(M.MILKSHAKE.precoSaborExtra ?? 5));
    gs.append(groupHead('Sabores', msSub, 'req+'));
    M.MILKSHAKE.sabores.forEach((s) => {
      const mark = el('span', { class: 'mark sq', html: state.sabores.has(s.id) ? '&#10003;' : '' });
      const row = el('div', { class: 'opt' + (state.sabores.has(s.id) ? ' sel' : '') }, [el('span', { class: 'oname', text: s.nome }), mark]);
      row.addEventListener('click', () => {
        state.sabores.has(s.id) ? state.sabores.delete(s.id) : state.sabores.add(s.id);
        const on = state.sabores.has(s.id); row.classList.toggle('sel', on); mark.innerHTML = on ? '&#10003;' : '';
        recompute();
      });
      gs.append(row);
    });
    body.append(gs);
  } else if (item.tipo === 'sorvete') {
    // Petit Gateau / Brownie: 1 bola inclusa, cada bola a mais soma; + acompanhamentos opcionais
    const sorveteGroup = M.ACOMPANHAMENTOS.find((g) => g.id === 'sorvetes');
    const extra = item.raw.precoBolaExtra ?? 3.5;
    const gs = bolasGroup(sorveteGroup || { itens: [] }, state);
    const bolasSub = ((M.textos || {}).bolasDesc || '1 bola já inclusa. Cada bola a mais: + {valor}').replace('{valor}', money(extra));
    gs.prepend(groupHead('Bolas de sorvete', bolasSub, 'req+'));
    body.append(gs);
    const extras = el('div', { class: 'opt-group' });
    extras.append(groupHead('Turbine com acompanhamentos', (M.textos || {}).turbineDesc || 'Opcional, soma ao preço', 'opt'));
    body.append(extras);
    acompGroupsOrdered().filter((g) => g.id !== 'sorvetes').forEach((g) => body.append(acompGroup(g, state)));
  } else if (temAcomp) {
    // Salada de frutas, Fondue: produto com preço base + acompanhamentos opcionais (sem base/tamanho)
    const extras = el('div', { class: 'opt-group' });
    if (item.raw.embalagens) body.append(embalagemGroup(item.raw.embalagens, state));
    else extras.append(groupHead('Adicione acompanhamentos', (M.textos || {}).turbineDesc || 'Opcional, soma ao preço', 'opt'));
    body.append(extras);
    acompGroupsOrdered().forEach((g) => body.append(acompGroup(g, state)));
  }

  if (temTipos) {
    const gt = el('div', { class: 'opt-group' });
    gt.append(groupHead('Sabor', 'Escolha o sabor', 'req'));
    tipos.forEach((nome) => {
      const mark = el('span', { class: 'mark', html: state.tipo === nome ? '&#10003;' : '' });
      const row = el('div', { class: 'opt' + (state.tipo === nome ? ' sel' : '') }, [el('span', { class: 'oname', text: nome }), mark]);
      row.addEventListener('click', () => {
        state.tipo = nome;
        [...gt.querySelectorAll('.opt')].forEach((o) => o.classList.remove('sel'));
        [...gt.querySelectorAll('.mark')].forEach((m) => m.innerHTML = '');
        row.classList.add('sel'); mark.innerHTML = '&#10003;';
        recompute();
      });
      gt.append(row);
    });
    body.append(gt);
  }

  const gobs = el('div', { class: 'opt-group' });
  gobs.append(groupHead('Observação', (M.textos || {}).obsExemplo || 'Ex: sem granola', 'opt'));
  const ta = el('textarea', { class: 'obs', placeholder: (M.textos || {}).obsPlaceholder || 'Alguma observação?', maxlength: '200' });
  if (state.obs) ta.value = state.obs;
  ta.addEventListener('input', () => { state.obs = ta.value.trim(); });
  gobs.append(ta); body.append(gobs);

  const qn = el('span', { class: 'n', text: String(state.qtd) });
  const qminus = el('button', { type: 'button', html: '&minus;', disabled: state.qtd === 1 });
  const qplus = el('button', { type: 'button', html: '+' });
  const addBtn = el('button', { class: 'btn btn-primary btn-block', type: 'button' });
  qminus.addEventListener('click', () => { state.qtd = Math.max(1, state.qtd - 1); qn.textContent = state.qtd; qminus.disabled = state.qtd === 1; recompute(); });
  qplus.addEventListener('click', () => { state.qtd += 1; qn.textContent = state.qtd; qminus.disabled = false; recompute(); });
  foot.append(el('div', { class: 'stepper' }, [qminus, qn, qplus]), addBtn);

  const acompSum = () => { let p = 0; for (const [id, q] of state.acomp) { const a = acompName(id); if (a) p += a.preco * q; } return p; };

  // só adicionais, sem açaí (só no PDV): o preço é a soma deles, e sem nenhum sairia de graça
  const semNada = () => !!item.raw?.embalagens && acompSum() <= 0;
  function precoUnit() {
    let p = 0;
    // oferta de produto simples com opções (fondue, lata): o preço é o que está no cartão
    if (item.tipo === 'simples') { p = Number.isFinite(priceOverride) ? priceOverride : Number(promo?.preco) > 0 ? Number(promo.preco) : item.raw.preco; if (temAcomp) p += acompSum(); return p; }
    // Promoção de montável: o preço da oferta substitui base + tamanho (que está travado).
    // O que a pessoa acrescenta depois (acompanhamento, sabor extra, bola extra) soma por cima.
    if (promo) {
      p = Number(promo.preco) || 0;
      if (item.tipo === 'milkshake') p += Math.max(0, state.sabores.size - 1) * (M.MILKSHAKE.precoSaborExtra ?? 5);
      else if (item.tipo === 'sorvete') p += Math.max(0, totalBolas(state) - 1) * (item.raw.precoBolaExtra ?? 3.5) + acompSum();
      else p += acompSum();
      return p;
    }
    if (item.tipo === 'combo') p += item.raw.valorBase;
    if (item.tipo === 'monte' || item.tipo === 'combo' || item.tipo === 'frape') {
      const recs = item.tipo === 'combo' ? comboRecips() : item.tipo === 'frape' ? [{ tamanhos: M.FRAPE.tamanhos }] : item.recipientes || M.RECIPIENTES;   // recipientes: a barca, só no PDV
      const t = recs.flatMap((r) => r.tamanhos).find((x) => x.id === state.tamanhoId);
      if (t) p += t.preco;
      p += acompSum();
    }
    if (item.tipo === 'milkshake') {
      const t = M.MILKSHAKE.tamanhos.find((x) => x.id === state.tamanhoId); if (t) p += t.preco;
      p += Math.max(0, state.sabores.size - 1) * (M.MILKSHAKE.precoSaborExtra ?? 5);
    }
    if (item.tipo === 'sorvete') {
      p += item.raw.preco;
      p += Math.max(0, totalBolas(state) - 1) * (item.raw.precoBolaExtra ?? 3.5);
      p += acompSum();
    }
    return p;
  }
  function valido() {
    if (semNada()) return false;
    if (item.tipo === 'simples') return temTipos ? !!state.tipo : true;
    if (item.tipo === 'monte' || item.tipo === 'combo' || item.tipo === 'frape') return !!state.tamanhoId && state.bases.size >= 1;
    if (item.tipo === 'milkshake') return !!state.tamanhoId && state.sabores.size >= 1;
    if (item.tipo === 'sorvete') return totalBolas(state) >= 1;
    return !!state.tamanhoId;
  }
  function faltando() {
    if (semNada()) return 'Escolha pelo menos 1 adicional';
    if (item.tipo === 'simples' && temTipos && !state.tipo) return 'Escolha o sabor';
    if (item.tipo === 'sorvete') return totalBolas(state) < 1 ? 'Escolha pelo menos 1 bola' : '';
    if (!state.tamanhoId && item.tipo !== 'simples') return 'Escolha o tamanho';
    if ((item.tipo === 'monte' || item.tipo === 'combo' || item.tipo === 'frape') && state.bases.size < 1) return 'Escolha pelo menos 1 base';
    if (item.tipo === 'milkshake' && state.sabores.size < 1) return 'Escolha pelo menos 1 sabor';
    return '';
  }
  // tocar na ficha manda aquele acompanhamento em porção separada; tocar de novo volta para o copo. O preço é o mesmo.
  const faixa = separar && !item.raw?.embalagens && (['monte', 'combo', 'frape', 'sorvete'].includes(item.tipo) || temAcomp) ? el('div', { class: 'sheet-separa' }) : null;
  if (faixa) { state.sep = new Set((inicio?.sep || []).filter((id) => state.acomp.has(id))); sheet.insertBefore(faixa, foot); }
  function pintarFaixa() {
    if (!faixa) return;
    [...state.sep].forEach((id) => { if (!state.acomp.get(id)) state.sep.delete(id); });
    const ambiguos = acompAmbiguos(), fichas = acompGroupsOrdered().flatMap((g) => g.itens.filter((i) => state.acomp.get(i.id)).map((i) => {
      const fora = state.sep.has(i.id);
      return el('button', { type: 'button', class: fora ? 'on' : '', 'aria-pressed': String(fora), text: rotuloAcomp(g.nome, i.nome, ambiguos) + (fora ? ': porção separada' : ''), onclick: () => { fora ? state.sep.delete(i.id) : state.sep.add(i.id); pintarFaixa(); } });
    }));
    faixa.innerHTML = ''; faixa.append(el('span', { text: fichas.length ? 'Vai em porção separada? Toque:' : 'Para mandar um acompanhamento em porção separada, escolha ele e toque aqui.' }), ...fichas);
  }
  state._recompute = recompute;
  function recompute() {
    pintarFaixa();
    const unit = precoUnit(); const ok = valido();
    addBtn.disabled = !ok;
    addBtn.innerHTML = ok ? `${inicio?.botao || 'Adicionar'} &bull; ${money(unit * state.qtd)}` : faltando();
  }
  recompute();

  addBtn.addEventListener('click', () => {
    if (!valido()) return;
    onAdd(buildLine(item, state, precoUnit(), temAcomp), { recipienteId: state.recipienteId, tamanhoId: state.tamanhoId, bases: [...state.bases], acomp: [...state.acomp], sep: [...(state.sep || [])], sabores: [...state.sabores], bolas: [...state.bolas], tipo: state.tipo, obs: state.obs });
    destroy();
  });
}

function buildLine(item, state, unit, temAcomp) {
  // acompanhamentos como seções "Grupo:" + "1x Item" (padrão da impressão)
  const grouped = acompGrouped(state);
  const aparte = grouped.flatMap((g) => g.itens.filter((i) => i.sep).map((i) => `${i.qtd}x ${/^(mousses|sorvetes|coberturas)$/i.test(g.grupo) ? rotuloAcomp(g.grupo, i.nome, new Set([i.nome])) : i.rotulo}`));   // fora do grupo dele, diz o que é: "Mousse Leite Ninho"
  const acompBlocos = grouped.map((g) => ({ t: 'sec', nome: g.grupo, itens: g.itens.filter((i) => !i.sep).map((i) => `${i.qtd}x ${i.rotulo}`) })).filter((b) => b.itens.length);
  if (aparte.length) acompBlocos.push({ t: 'sec', nome: 'PORÇÃO SEPARADA', itens: aparte });
  const acomps = grouped.flatMap((g) => g.itens.map((i) => ({ nome: i.nome, qtd: i.qtd })));  // estruturado p/ relatório
  const blocos = [];          // lista ordenada: {t:'sec',nome,itens} ou {t:'txt',txt}
  let titulo = item.nome;
  let tamanho = null;         // tamanho do copo/produto, p/ relatório (vendas por tamanho)

  if (item.tipo === 'monte') {
    const recs = item.recipientes || M.RECIPIENTES;
    const t = recs.flatMap((r) => r.tamanhos).find((x) => x.id === state.tamanhoId);
    const recip = recs.find((r) => r.tamanhos.some((x) => x.id === state.tamanhoId));
    titulo = `${recip.nome} ${t.ml}ml`;
    blocos.push(baseBloco(state));
    if (!acompBlocos.length) blocos.push({ t: 'txt', txt: 'Sem acompanhamento' });
    blocos.push(...acompBlocos);
  } else if (item.tipo === 'combo') {
    const recs = comboRecips();
    const t = recs.flatMap((r) => r.tamanhos).find((x) => x.id === state.tamanhoId);
    const recip = recs.find((r) => r.tamanhos.some((x) => x.id === state.tamanhoId));
    titulo = `${recip.nome} ${t.ml}ml`;
    blocos.push(baseBloco(state), { t: 'combo', nome: item.nome, desc: item.desc || '' });
    blocos.push(...acompBlocos);
  } else if (item.tipo === 'frape') {
    const t = M.FRAPE.tamanhos.find((x) => x.id === state.tamanhoId);
    titulo = `Frapê ${t.ml}ml`;
    blocos.push(baseBloco(state), ...acompBlocos);
  } else if (item.tipo === 'milkshake') {
    const t = M.MILKSHAKE.tamanhos.find((x) => x.id === state.tamanhoId);
    const nomes = M.MILKSHAKE.sabores.filter((s) => state.sabores.has(s.id)).map((s) => s.nome);
    titulo = `Milk-shake ${t.ml}ml`;
    blocos.push({ t: 'sec', nome: 'Sabores', itens: nomes.map((n) => `1x ${n}`) });
  } else if (item.tipo === 'sorvete') {
    const svGroup = M.ACOMPANHAMENTOS.find((g) => g.id === 'sorvetes');
    const bolas = [...state.bolas.entries()].map(([id, q]) => { const s = svGroup?.itens.find((x) => x.id === id); return s ? `${q}x ${s.nome}` : null; }).filter(Boolean);
    titulo = item.nome;
    blocos.push({ t: 'sec', nome: 'Sorvete', itens: bolas }, ...acompBlocos);
  } else {
    // simples (salada/fondue com acomp, ou bebida/chocolate quente sem nada)
    titulo = item.nome;
    if (state.tipo) blocos.push({ t: 'sec', nome: item.raw.embalagens ? 'Embalagem' : 'Sabor', itens: [`1x ${state.tipo}`] });
    // salada de frutas: imprime a composição (frutas) p/ a produção, igual os combinados
    if (item.catId === 'saladas' && item.desc) blocos.push({ t: 'txt', txt: item.desc });
    blocos.push(...acompBlocos);
  }
  if (['monte', 'combo', 'frape', 'milkshake'].includes(item.tipo)) tamanho = titulo;
  if (state.obs) blocos.push({ t: 'obs', txt: state.obs });

  // versão compacta em strings (sacola / checkout / WhatsApp)
  const detalhes = blocos.map((b) =>
    b.t === 'sec' ? `${b.nome}: ${b.itens.join(', ')}`
    : b.t === 'combo' ? `Combinado ${b.nome}${b.desc ? ' - ' + b.desc : ''}`
    : b.t === 'obs' ? `Obs: ${b.txt}`
    : b.txt);

  return {
    tipo: item.tipo, refId: item.id, catId: item.catId, nome: titulo, prodNome: item.nome,
    precoUnit: Number(unit.toFixed(2)), qtd: state.qtd, tamanho, acomps,
    print: { titulo, blocos, detalhes }, obs: state.obs,
  };
}
