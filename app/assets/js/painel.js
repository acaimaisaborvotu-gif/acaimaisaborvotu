// =============================================================================
// PAINEL DE GESTÃO — Açaí Mais Sabor
// Pedidos em tempo real + som, aceite que imprime, fluxo de status,
// editor de cardápio, configurações e impressora.
// =============================================================================

import { CONFIG, hasSupabase } from './config.js';
import { sb, statusManualEfetivo } from './data.js';
import { printer, pagamentoSeparado, pixAntes, pagaNoBalcao, foneLegivel, ondeEh } from './printing.js';
import { pedidoComValorLoja } from './ifood-valores.js';
import { conferePreco } from './confere-preco.js';
import { vigiarVersao, voltouDeAtualizacao } from './painel-versao.js';
import { renderPDV, pdvAberto, pdvAvisos, pdvNaoImprimiu } from './pdv.js';
import * as SEED from './menu-data.js';
import { el, money, toast, escapeHtml, imgUrl } from './util.js';
import { renderClientes } from './crm.js';
import { renderDashboard } from './dashboard.js';
import { renderAttribution } from './attribution-panel.js';

const app = document.getElementById('app');
const STORE_SLUG = CONFIG.STORE_ID;

let client = null;
let session = null;
let profile = null;
let store = { nome: SEED.STORE.nome };
let cfg = { menu: null, settings: null };
let cupons = null, cuponsSalvos = 'null';   // null = não deu para ler: a tela avisa e nada é gravado por cima
let orders = [];
let tab = 'pedidos';
let filter = 'ativos';
let channel = null;

const STATUS = {
  novo: { label: 'Novo', next: 'aceito', action: 'Aceitar e imprimir' },
  aceito: { label: 'Aceito', next: 'producao', action: 'Em produção' },
  producao: { label: 'Em produção', next: 'pronto', action: 'Pronto' },
  pronto: { label: 'Pronto', next: 'saiu', action: 'Saiu para entrega' },
  saiu: { label: 'Saiu para entrega', next: 'entregue', action: 'Marcar entregue' },
  entregue: { label: 'Entregue', next: null, action: null },
  cancelado: { label: 'Cancelado', next: null, action: null },
};
const STATUS_COLOR = { novo: 'var(--magenta)', aceito: 'var(--warn)', producao: '#c98a00', pronto: 'var(--ok)', saiu: 'var(--roxo-600)', entregue: 'var(--ink-mute)', cancelado: 'var(--danger)' };

// Próximo passo do pedido. Retirada pula "saiu para entrega" (vai de Pronto direto pra Retirado).
function nextStep(o) {
  const s = STATUS[o.status]; if (!s || !s.next) return null;
  // balcão: entregou na mão, um toque tira da lista
  if (o.canal === 'pdv' && o.delivery_type === 'retirada') return { next: 'entregue', action: 'Entregue' };
  if (o.delivery_type === 'retirada' && o.status === 'pronto') return { next: 'entregue', action: 'Marcar retirada' };
  return { next: s.next, action: s.action };
}

// ---------------------------------------------------------------- boot
(async function boot() {
  try {
    if (!hasSupabase()) return renderNoBackend();
    client = await sb();
    const { data } = await client.auth.getSession();
    session = data.session;
    if (!session) return renderLogin();
    await loadAll();
  } catch (e) {
    console.error(e);
    app.innerHTML = '';
    app.append(
      el('div', { class: 'notice', html: `<h3>Não consegui abrir o painel</h3><p>${escapeHtml(String(e.message || e))}</p>` }),
      el('div', { style: 'text-align:center;margin-top:10px' }, el('button', { class: 'btn btn-ghost', text: 'Tentar de novo', onclick: () => location.reload() })),
    );
  }
})();

async function loadAll() {
  const { data: prof } = await client.from('profiles').select('*').eq('id', session.user.id).maybeSingle();
  if (!prof) return renderNoProfile();
  profile = prof;
  const { data: st } = await client.from('stores').select('*').eq('slug', STORE_SLUG).maybeSingle();
  if (st) store = st;
  // os cupons ficam fora do cardápio, que é público: só a equipe logada lê (0065, 01/01/2027)
  const [{ data: conf }, { data: cup, error: semCupons }] = await Promise.all([
    client.from('store_config').select('*').eq('store_slug', STORE_SLUG).maybeSingle(),
    client.from('store_cupons').select('cupons').eq('store_slug', STORE_SLUG).maybeSingle(),
  ]);
  cfg = conf || cfg;
  cupons = semCupons ? null : (Array.isArray(cup?.cupons) ? cup.cupons : []);
  cuponsSalvos = JSON.stringify(cupons);
  await loadOrders();
  if (printer.config().method === 'serial') printer.reconnectSerial().catch(() => {});
  renderApp();
  subscribeOrders();
  startAutoRefresh();
  document.addEventListener('click', unlockAudio, { once: true });
  if (voltouDeAtualizacao()) avisoSomDepoisDeAtualizar();
  vigiarVersao(podeRecarregar);
}

// Recarga automática (painel-versao.js) só quando não atrapalha ninguém.
let imprimindo = false;
function podeRecarregar() {
  if (!['pedidos', 'pdv'].includes(tab) || imprimindo || !session || pdvAberto()) return false;   // no meio de um lançamento não recarrega
  const foco = document.activeElement;
  if (foco && !foco.closest('.pdv') && /^(INPUT|TEXTAREA|SELECT)$/.test(foco.tagName)) return false;   // a busca do PDV parado fica com o foco a noite toda
  return !orders.some((o) => o.status === 'novo' && !ehTeste(o));   // pedido esperando aceite: espera aceitarem
}
// Depois da recarga o navegador pode bloquear o som até alguém tocar na tela.
function avisoSomDepoisDeAtualizar() {
  let ctx;
  try { ctx = audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)(); } catch { return; }
  if (ctx.state === 'running') { toast('Painel atualizado ✓'); return; }
  const faixa = el('div', { style: 'position:fixed;left:0;right:0;top:0;z-index:100;background:#c0392b;color:#fff;font-weight:800;text-align:center;padding:14px 12px;cursor:pointer;font-size:1rem',
    text: '🔔 Painel atualizado. TOQUE AQUI para ligar o som dos pedidos' });
  const ligar = () => { unlockAudio(); faixa.remove(); document.removeEventListener('click', ligar, true); };
  document.addEventListener('click', ligar, true);
  document.body.append(faixa);
}

// De minuto em minuto o painel baixava TODOS os pedidos de 24 horas, em cada tela aberta: uns 400 MB por dia (30/12/2026). Agora a lista inteira
// só ao abrir e a cada 15 minutos; no meio, só o que mudou. Os 2 minutos de folga pegam o pedido que terminou de gravar depois da última leitura.
const LISTA_INTEIRA_MS = 15 * 60000, FOLGA_MS = 2 * 60000;
let lidoAte = 0, inteiraEm = 0;
async function loadOrders(soNovidade = false) {
  const desde = new Date(Date.now() - 86400000).toISOString();
  const leve = soNovidade && lidoAte > 0 && Date.now() - inteiraEm < LISTA_INTEIRA_MS;
  let busca = client.from('orders').select('*').eq('store_slug', STORE_SLUG).gte('created_at', desde);
  if (leve) busca = busca.gte('updated_at', new Date(lidoAte - FOLGA_MS).toISOString());
  const { data, error } = await busca.order('created_at', { ascending: false });
  if (error || !data) { if (!soNovidade) orders = []; return; }   // sem internet na releitura: a lista fica como está
  if (leve) {
    const novos = new Map(data.map((o) => [o.id, o]));
    const marca = new Map(orders.map((o) => [o.id, o._pedidosDoCliente]));
    data.forEach((o) => { if (marca.get(o.id) !== undefined) o._pedidosDoCliente = marca.get(o.id); });
    orders = [...data, ...orders.filter((o) => !novos.has(o.id))]
      .filter((o) => new Date(o.created_at) >= new Date(desde)).sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
  } else { orders = data; inteiraEm = Date.now(); }
  lidoAte = Math.max(lidoAte, ...data.map((o) => new Date(o.updated_at || o.created_at).getTime()));
  if (!lidoAte) lidoAte = Date.now() - FOLGA_MS;                  // loja que ainda não teve pedido hoje
  await marcarClientesNovos(leve ? orders.filter((o) => o._pedidosDoCliente === undefined) : orders);
  await checarIfood();
}

// Marca os pedidos que são o PRIMEIRO daquele telefone. Serve de alerta antes de
// despachar entrega: foi assim que um trote levou o entregador até uma clínica
// (26/08/2026). Uma chamada só pra todos os telefones da tela.
// Batimento do robô do iFood (migração 0028). Só alerta se ele já rodou alguma vez
// e parou: antes de ligar a integração, ultimo_polling é nulo e não aparece nada.
let ifoodParado = false;
async function checarIfood() {
  try {
    const { data, error } = await client.rpc('ifood_saude', { p_store: STORE_SLUG });
    if (error) return;                       // migração 0028 ainda não rodou
    const r = (Array.isArray(data) ? data[0] : data) || {};
    ifoodParado = !!r.ultimo_polling && (Date.now() - new Date(r.ultimo_polling).getTime() > 3 * 60000);
  } catch (e) {}
}

async function marcarClientesNovos(lista) {
  const phones = [...new Set((lista || []).map((o) => o.customer_phone).filter(Boolean))];
  if (!phones.length) return;
  try {
    const { data, error } = await client.rpc('orders_pedidos_por_telefone', { p_store: STORE_SLUG, p_phones: phones });
    if (error) return;                       // migração 0026 ainda não rodou: segue sem o selo
    const so = (t) => String(t || '').replace(/\D/g, '').replace(/^55/, '');
    const mapa = new Map((data || []).map((r) => [so(r.phone), Number(r.pedidos) || 0]));
    orders.forEach((o) => { const t = so(o.customer_phone); if (mapa.has(t)) o._pedidosDoCliente = mapa.get(t); });
  } catch (e) {}
}

function subscribeOrders() {
  channel?.unsubscribe();
  channel = client.channel('painel-orders')
    .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'orders', filter: `store_slug=eq.${STORE_SLUG}` }, (p) => {
      if (!orders.some((o) => o.id === p.new.id)) orders.unshift(p.new); if (!ehTeste(p.new) && p.new.status !== 'cancelado' && p.new.canal !== 'pdv') alertNew(); renderOrders();   // pedido da loja de TESTE do iFood não toca alarme; pedido que já chega cancelado também não
    })
    .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'orders', filter: `store_slug=eq.${STORE_SLUG}` }, (p) => {
      const i = orders.findIndex((o) => o.id === p.new.id); if (i >= 0) orders[i] = p.new; const k = (anterior || []).findIndex((o) => o.id === p.new.id); if (k >= 0) anterior[k] = p.new; renderOrders();
    })
    .subscribe();
}

// Rede de segurança: se a conexão ao vivo cair (internet oscilou, PC dormiu),
// recarrega os pedidos ao focar a aba e a cada 1 min, e reassina se preciso.
let autoRefreshOn = false;
function startAutoRefresh() {
  if (autoRefreshOn) return; autoRefreshOn = true;
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') safeRefresh(); });
  window.addEventListener('focus', safeRefresh);
  setInterval(safeRefresh, 60000);
}
async function safeRefresh() {
  if (document.visibilityState !== 'visible' || !session) return;
  try {
    const before = new Set(orders.map((o) => o.id));
    await loadOrders(true);
    if (!channel || channel.state !== 'joined') subscribeOrders();
    const temNovo = orders.some((o) => o.status === 'novo' && !before.has(o.id));
    renderOrders();
    if (temNovo) alertNew();
  } catch (e) {}
}

// Garante que o som toca (libera o áudio numa interação do usuário)
function unlockAudio() {
  try {
    audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
    if (audioCtx.state === 'suspended') audioCtx.resume();
  } catch (e) {}
}

// ---------------------------------------------------------------- views
function renderNoBackend() {
  app.innerHTML = '';
  app.append(el('div', { class: 'notice', html: `
    <h3>Conecte o Supabase primeiro</h3>
    <p>O painel precisa do Supabase pra receber pedidos em tempo real. Abra <code>app/assets/js/config.js</code> e preencha <code>SUPABASE_URL</code> e <code>SUPABASE_ANON_KEY</code>.</p>
    <p style="margin-top:8px">Passo a passo completo em <code>docs/GUIA-SUPABASE.md</code>.</p>` }));
}

function renderNoProfile() {
  app.innerHTML = '';
  app.append(el('div', { class: 'notice', html: `
    <h3>Usuário sem permissão</h3>
    <p>Seu login existe, mas não está vinculado à loja. No Supabase, rode o bloco final de <code>0002_seed.sql</code> com o seu e-mail pra virar dono.</p>` }),
    el('div', { style: 'text-align:center' }, el('button', { class: 'btn btn-ghost', text: 'Sair', onclick: logout })));
}

function renderLogin() {
  app.innerHTML = '';
  const email = el('input', { type: 'email', placeholder: 'E-mail', autocomplete: 'username' });
  const pass = el('input', { type: 'password', placeholder: 'Senha', autocomplete: 'current-password' });
  const btn = el('button', { class: 'btn btn-primary btn-block', style: 'margin-top:16px', text: 'Entrar' });
  const form = el('form', { class: 'login-card' }, [
    el('img', { src: '../assets/img/logo.png', alt: 'Açaí Mais Sabor', style: 'height:58px;display:block;margin:0 auto 8px' }),
    el('div', { class: 'center muted', style: 'margin-bottom:10px', text: 'Painel de gestão' }),
    email, pass, btn,
  ]);
  form.addEventListener('submit', async (e) => {
    e.preventDefault(); btn.disabled = true; btn.textContent = 'Entrando...';
    const { data, error } = await client.auth.signInWithPassword({ email: email.value.trim(), password: pass.value });
    if (error) { toast('E-mail ou senha inválidos'); btn.disabled = false; btn.textContent = 'Entrar'; return; }
    session = data.session; unlockAudio(); await loadAll();
  });
  app.append(el('div', { class: 'login-wrap' }, form));
}

async function logout() { await client.auth.signOut(); location.reload(); }

function renderApp() {
  app.innerHTML = '';
  const isOwner = profile.role === 'owner';
  const isAgencia = !!profile.agencia; // acesso "agência" (só Nathan) — independe de ser dono
  const tabs = [['pedidos', 'Pedidos'], currentSettings().pdv ? ['pdv', 'PDV'] : null, ['clientes', 'Clientes'], isOwner ? ['dashboard', 'Dashboard'] : null, isAgencia ? ['atribuicao', 'Atribuição'] : null, ['cardapio', 'Cardápio'], isOwner ? ['config', 'Configurações'] : null, isOwner ? ['acessos', 'Acessos'] : null, ['impressora', 'Impressora']].filter(Boolean);
  const tabNav = el('div', { class: 'pn-tabs' }, tabs.map(([id, label]) => {
    const b = el('button', { class: id === tab ? 'active' : '', 'data-tab': id, text: label });
    b.addEventListener('click', () => { if (document.querySelector('.pdv.enviando')) return; tab = id; renderApp(); });   // no meio de um lançamento, termina antes de sair
    return b;
  }));
  document.body.classList.toggle('com-pdv', tab === 'pdv');
  app.append(
    el('div', { class: 'pn-topbar' }, [
      el('img', { class: 'logo-img', src: '../assets/img/logo.png', alt: 'Açaí Mais Sabor', style: 'height:30px' }),
      el('b', { text: store.nome }),
      el('div', { class: 'who' }, [el('span', { class: 'role', text: profile.role === 'owner' ? 'Dono' : 'Operação' }), el('span', { text: profile.nome || session.user.email }), el('button', { class: 'pn-logout', text: 'Sair', onclick: logout })]),
    ]),
    tabNav,
    el('div', { class: 'pn-main', id: 'tabContent' }),
  );
  ({
    pedidos: renderOrders,
    clientes: () => renderClientes(document.getElementById('tabContent'), client, STORE_SLUG, store.nome, (currentMenu() || {}).textos, profile.role === 'owner'),
    dashboard: () => renderDashboard(document.getElementById('tabContent'), client, STORE_SLUG),
    atribuicao: () => renderAttribution(document.getElementById('tabContent'), client, STORE_SLUG),
    cardapio: renderCardapio, config: renderConfig, acessos: renderAcessos, impressora: renderImpressora,
    pdv: () => renderPDV(document.getElementById('tabContent'), { client, slug: STORE_SLUG, aoLancar: pdvLancado, temImpressora, salvarAjuste: salvarAjustePDV, irAosPedidos: () => { tab = 'pedidos'; filter = 'ativos'; renderApp(); } }),
  }[tab])();
  avisosDoTopo();
}

// Controle de status da loja (abrir/fechar/automático). Fica no topo da aba Pedidos,
// então DONO e OPERADOR conseguem usar (a RLS de store_config já é is_staff). Salva na hora.
function lojaStatusControl() {
  const card = el('div', { class: 'panel-card' }, [
    el('h3', { text: 'Status da loja agora' }),
    el('p', { class: 'hint', text: 'Abrir mais cedo ou fechar numa emergência. Vale só por HOJE: amanhã volta pro horário normal sozinha. Salva ao tocar.' }),
  ]);
  const box = el('div'); card.append(box);
  const setStatus = async (val) => {
    const hojeSP = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date());
    // parte do que está salvo AGORA: a cópia deste computador pode ser velha e apagaria uma mudança feita em outro
    const { data: agora } = await client.from('store_config').select('settings').eq('store_slug', STORE_SLUG).maybeSingle();
    const saved = { ...(agora?.settings || currentSettings()), statusManual: val, statusManualDia: val === 'auto' ? null : hojeSP };
    const { error } = await client.from('store_config').upsert({ store_slug: STORE_SLUG, settings: saved, updated_at: new Date().toISOString() });
    if (error) { toast('Erro ao salvar status'); return; }
    cfg.settings = saved;
    toast(val === 'auto' ? 'Modo automático: segue o horário.' : val === 'aberto' ? 'Loja ABERTA só por hoje.' : 'Loja FECHADA só por hoje.');
    render();
  };
  const render = () => {
    box.innerHTML = '';
    const cur = statusManualEfetivo(currentSettings());
    const opts = [
      ['auto', '🕒 Automático', 'Segue o horário cadastrado.'],
      ['aberto', '🟢 Abrir agora', 'Força ABERTA só hoje.'],
      ['fechado', '🔴 Fechar agora', 'Força FECHADA só hoje.'],
    ];
    box.append(el('div', { class: 'status-opts' }, opts.map(([val, label, desc]) =>
      el('button', { class: 'status-opt' + (cur === val ? ' active' : ''), type: 'button', onclick: () => setStatus(val) }, [
        el('div', { class: 'so-label', text: label }),
        el('div', { class: 'so-desc', text: desc }),
      ]))));
    if (cur !== 'auto') box.append(el('div', { class: 'status-warn', text: cur === 'aberto'
      ? '⚠️ Aberta no manual só por HOJE. Amanhã volta ao normal sozinha (ou toque em Automático).'
      : '⚠️ Fechada no manual só por HOJE. Amanhã volta ao normal sozinha (ou toque em Automático).' }));
  };
  render();
  return card;
}

// Relatório de vendas do dia: monta os números a partir dos pedidos de HOJE (fuso SP).
// Zera sozinho a cada dia porque só conta os pedidos do dia atual.
function buildReportData() {
  const fmt = (dt) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(dt);
  const hoje = fmt(new Date());
  const doDia = orders.filter((o) => !ehTeste(o)).filter((o) => { try { return fmt(new Date(o.created_at)) === hoje; } catch (e) { return false; } });
  const vendas = doDia.filter((o) => o.status !== 'cancelado').map(valorLoja);   // iFood entra com o valor do cardápio da loja
  const cancelados = doDia.filter((o) => o.status === 'cancelado').map(valorLoja);
  const vendaComTaxa = vendas.reduce((s, o) => s + Number(o.total || 0), 0);
  const taxaTotal = vendas.reduce((s, o) => s + Number(o.delivery_fee || 0), 0);
  const hora = (o) => { try { return new Date(o.created_at).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }); } catch (e) { return ''; } };
  const mapO = (o) => ({ num: o.daily_number || 0, hora: hora(o), total: Number(o.total || 0) });
  return {
    dataLabel: new Date().toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' }),
    vendas: vendas.map(mapO), cancelados: cancelados.map(mapO),
    vendaSemTaxa: vendaComTaxa - taxaTotal, vendaComTaxa, taxaTotal,
  };
}

function renderReport(host) {
  const r = buildReportData();
  const kpi = (lbl, val, mod) => el('div', { class: 'kpi' + (mod ? ' kpi-' + mod : '') }, [el('div', { class: 'kpi-val', text: val }), el('div', { class: 'kpi-lbl', text: lbl })]);
  const card = el('div', { class: 'panel-card' });
  card.append(el('div', { style: 'display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap' }, [
    el('h3', { text: 'Relatório do dia · ' + r.dataLabel, style: 'margin:0' }),
    el('button', { class: 'btn btn-primary mini', html: '🖨 Imprimir', onclick: async (e) => {
      e.target.disabled = true;
      try { await printer.printReport(buildReportData(), store); toast('Relatório enviado pra impressora'); }
      catch (err) { toast('Falha ao imprimir: ' + (err.message || '')); }
      e.target.disabled = false;
    } }),
  ]));
  const cancVal = r.cancelados.reduce((s, o) => s + Number(o.total || 0), 0);
  card.append(el('div', { class: 'kpi-grid', style: 'margin-top:12px' }, [
    kpi('Venda (produtos)', money(r.vendaSemTaxa), 'principal'),
    kpi('Taxa de entrega', money(r.taxaTotal)),
    kpi('Total recebido', money(r.vendaComTaxa)),
    kpi('Vendas', String(r.vendas.length)),
    kpi('Cancelados' + (r.cancelados.length ? ' · ' + money(cancVal) : ''), String(r.cancelados.length), r.cancelados.length ? 'alerta' : ''),
  ]));
  const lista = el('div', { class: 'rank', style: 'margin-top:14px' });
  if (!r.vendas.length) lista.append(el('p', { class: 'hint', text: 'Nenhum pedido hoje ainda.' }));
  r.vendas.forEach((o) => lista.append(el('div', { class: 'rank-item' }, el('div', { class: 'rank-head' }, [
    el('span', { text: '#' + String(o.num).padStart(3, '0') + ' · ' + o.hora }), el('b', { text: money(o.total) }),
  ]))));
  card.append(lista);
  if (r.cancelados.length) {
    const cancVal = r.cancelados.reduce((s, o) => s + o.total, 0);
    card.append(el('h3', { text: 'Cancelados (' + r.cancelados.length + ') · ' + money(cancVal), style: 'margin-top:16px;color:var(--danger)' }));
    const cl = el('div', { class: 'rank' });
    r.cancelados.forEach((o) => cl.append(el('div', { class: 'rank-item', style: 'opacity:.6' }, el('div', { class: 'rank-head' }, [
      el('span', { text: '#' + String(o.num).padStart(3, '0') + ' · ' + o.hora }), el('b', { text: money(o.total) }),
    ]))));
    card.append(cl);
  }
  host.append(card);
}

// ---------------------------------------------------------------- Pedidos
// O número na aba Pedidos e, no PDV, a faixa com o que está esperando a equipe: valem em qualquer aba.
function avisosDoTopo() {
  const aba = document.querySelector('.pn-tabs button[data-tab=pedidos]'); if (!aba) return;
  const andando = orders.filter((o) => !ehTeste(o) && !['entregue', 'cancelado'].includes(o.status)), quantos = (f) => andando.filter(f).length;
  const novos = quantos((o) => o.status === 'novo'), semPapel = document.querySelector('.pdv-falhou') ? 0 : quantos(pdvSemPapel), pix = quantos((o) => pixAntes(o) && pixAntes(o).caiu === null);
  aba.querySelector('.badge')?.remove(); if (novos) aba.append(el('span', { class: 'badge', text: novos }));
  pdvAvisos([novos ? `🔔 ${novos === 1 ? '1 pedido novo' : novos + ' pedidos novos'} para aceitar` : '', semPapel ? `⚠ ${semPapel} sem papel` : '', pix ? `💸 ${pix} Pix para conferir` : '', quantos((o) => o.ifood_extra?.disputa?.situacao === 'aguardando') ? '⚠ reclamação no iFood, com prazo' : '', ifoodParado ? '⚠ o iFood parou de responder' : ''].filter(Boolean));
}
// lançado no PDV e ainda sem papel, passado o tempo de imprimir
const pdvSemPapel = (o) => o.canal === 'pdv' && o.status === 'aceito' && !o.printed && Date.now() - new Date(o.created_at) > 15000;

// "ontem 20:58" ou "29/12 20:58" quando o pedido não é de hoje: a lista traz 24 horas, e o #133 de ontem não é o #133 de hoje.
const diaSP = (dt) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date(dt));
const deHoje = (o) => diaSP(o.created_at) === diaSP(Date.now());
const diaCurto = (o) => diaSP(o.created_at).split('-').reverse().slice(0, 2).join('/');
const horaDe = (o) => new Date(o.created_at).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });

// Dia anterior: o último dia com pedido antes de hoje (a loja pode ter ficado fechada ontem). Só busca quando a equipe toca, para não pesar
// o painel. Serve para reimprimir e para cancelar o que ficou errado (pedido da loja, 30/12/2026).
let anterior = null;   // a lista já buscada: pedido novo entrando redesenha a aba, sem buscar de novo nem piscar
async function renderDiaAnterior(host) {
  const lugar = el('div', {}, [el('div', { class: 'spin', style: 'margin:40px auto' })]); host.append(lugar);
  const mostrar = () => { lugar.innerHTML = ''; lugar.append(el('h3', { text: `Pedidos de ${diaCurto(anterior[0])}`, style: 'margin:0 0 10px' }), el('div', { class: 'orders' }, anterior.map(cardSeguro))); };
  if (anterior?.length) return mostrar();
  const dizer = (t) => { lugar.innerHTML = ''; lugar.append(el('div', { class: 'empty' }, [el('p', { text: t })])); };
  const pedidos = () => client.from('orders').select('*').eq('store_slug', STORE_SLUG), inicio = (dia) => new Date(dia + 'T00:00:00-03:00').toISOString();
  const { data: ultimo, error } = await pedidos().lt('created_at', inicio(diaSP(Date.now()))).order('created_at', { ascending: false }).limit(1);
  if (error) return dizer('Não deu para buscar agora. Confira a internet e toque de novo.');
  if (!ultimo?.length) return dizer('Nenhum pedido antes de hoje.');
  const dia = diaSP(ultimo[0].created_at);
  const { data, error: erro } = await pedidos().gte('created_at', inicio(dia)).lt('created_at', inicio(diaSP(Date.now()))).order('created_at', { ascending: false });
  if (erro) return dizer('Não deu para buscar agora. Confira a internet e toque de novo.');
  anterior = (data || []).filter((o) => !ehTeste(o));
  if (!anterior.length) return dizer('Nenhum pedido antes de hoje.');
  mostrar();
}

function renderOrders() {
  avisosDoTopo();
  if (tab !== 'pedidos') return;
  const host = document.getElementById('tabContent'); if (!host) return;
  host.innerHTML = '';
  host.append(lojaStatusControl());
  if (ifoodParado) host.append(el('div', { style: 'background:#fdecea;color:#b4231c;border-radius:10px;padding:10px 12px;font-weight:800;margin:8px 0', text: '⚠ A conexão com o iFood parou de responder. Pedidos do iFood podem não estar chegando: confira o tablet do iFood e avise o suporte.' }));
  const filters = [['ativos', 'Em andamento'], ['novo', 'Novos'], ['producao', 'Em produção'], ['pronto', 'Prontos'], ['saiu', 'Saíram'], ['entregue', 'Entregues'], ['todos', 'Todos'], ['anterior', 'Dia anterior'], ['relatorio', 'Relatório do dia']];
  // Aba dos pedidos da LOJA DE TESTE do iFood (homologação): só aparece se houver algum.
  if (orders.some((o) => o.ifood_teste)) filters.push(['ifood_teste', '🧪 iFood teste']);
  // Aba dos pedidos de TESTE da Lia (IA do WhatsApp): só aparece se houver algum.
  if (orders.some((o) => o.lia_teste)) filters.push(['lia_teste', '🧪 WhatsApp teste']);
  host.append(el('div', { class: 'pn-filters' }, filters.map(([id, label]) => {
    const b = el('button', { class: id === filter ? 'active' : '', text: label });
    b.addEventListener('click', () => { filter = id; anterior = null; renderOrders(); });
    return b;
  })));
  const reais = orders.filter((o) => !ehTeste(o));
  const testes = orders.filter((o) => o.ifood_teste);
  const testesLia = orders.filter((o) => o.lia_teste);
  if (filter === 'relatorio') { renderReport(host); return; }
  if (filter === 'anterior') { renderDiaAnterior(host); return; }
  let list = reais;
  if (filter === 'ifood_teste') { list = testes; host.append(painelTesteIfood(testes)); }
  else if (filter === 'lia_teste') { list = testesLia; host.append(painelTesteLia(testesLia)); }
  else if (filter === 'ativos') list = reais.filter((o) => !['entregue', 'cancelado'].includes(o.status));
  else if (filter !== 'todos') list = reais.filter((o) => o.status === filter);
  if (!list.length) { host.append(el('div', { class: 'empty' }, [el('div', { class: 'big', text: '🍧' }), el('p', { text: 'Nenhum pedido aqui.' })])); return; }
  host.append(el('div', { class: 'orders' }, list.map(cardSeguro)));
}

// Um pedido com dados quebrados (mandado de propósito, por fora do site) não pode apagar a lista dos outros (01/01/2027).
function cardSeguro(o) {
  try { return orderCard(o); } catch (e) {
    console.error('pedido com dados quebrados', o?.id, e);
    return el('div', { class: 'order s-novo' }, [
      el('div', { class: 'ohead' }, [el('span', { class: 'onum', text: '#' + String(o?.daily_number || 0).padStart(3, '0') }), el('span', { class: 'ostatus', text: STATUS[o?.status]?.label || '' })]),
      el('div', { class: 'obody' }, [
        el('div', { class: 'ocust', text: String(o?.customer_name || '') }), el('div', { class: 'oinfo', text: String(o?.customer_phone || '') }),
        el('div', { style: 'background:#c62828;color:#fff;border-radius:10px;padding:10px 12px;font-weight:800;margin:6px 0;text-align:center;line-height:1.35', text: '⚠ PEDIDO COM DADOS QUEBRADOS. Pode ser falso: ligue antes de fazer' }),
      ]),
      profile?.role === 'owner' && !['cancelado', 'entregue'].includes(o?.status) ? el('div', { class: 'oactions' }, [el('button', { class: 'btn btn-ghost mini', style: 'color:var(--danger)', text: 'Cancelar', onclick: () => cancelOrder(o) })]) : null,
    ]);
  }
}

function orderCard(o) {
  const s = STATUS[o.status] || STATUS.novo;
  const card = el('div', { class: 'order s-' + o.status }, [
    el('div', { class: 'ohead' }, [
      el('span', { class: 'onum', text: '#' + String(o.daily_number || 0).padStart(3, '0') }),
      o.canal === 'ifood'
        ? el('span', { style: 'background:#ea1d2c;color:#fff;border-radius:6px;padding:2px 7px;font-weight:800;font-size:.72rem', text: (o.ifood_teste ? '🧪 TESTE iFood' : 'iFood') + (o.ifood_display_id ? ' #' + o.ifood_display_id : '') })
        : o.canal === 'whatsapp'
          ? el('span', { style: 'background:#1fa855;color:#fff;border-radius:6px;padding:2px 7px;font-weight:800;font-size:.72rem', text: o.lia_teste ? '🧪 TESTE WhatsApp (Íaça)' : 'WhatsApp (Íaça)' })
          : o.canal === 'pdv'
            ? el('span', { style: 'background:#4a1052;color:#fff;border-radius:6px;padding:2px 7px;font-weight:800;font-size:.72rem', title: o.atribuicao?.lancado_por ? 'Lançado por ' + o.atribuicao.lancado_por : '', text: 'PDV · ' + ({ telefone: 'telefone', whatsapp: 'WhatsApp' }[o.atribuicao?.pdv_origem] || 'balcão') })
          : null,
      el('span', { class: 'otime', text: (deHoje(o) ? '' : diaCurto(o) + ' ') + horaDe(o) }),
      el('span', { class: 'ostatus', style: `background:${STATUS_COLOR[o.status]}22;color:${STATUS_COLOR[o.status]}`, text: s.label }),
    ]),
    el('div', { class: 'obody' }, [
      el('div', { class: 'ocust', text: o.customer_name }),
      el('div', { class: 'oinfo', text: `${foneLegivel(o.customer_phone)} · ${{ 'Tomar na loja': '🍨 TOMAR NA LOJA', Viagem: '🛍 VIAGEM', 'Loja e viagem': '🍨 LOJA E 🛍 VIAGEM' }[ondeEh(o)] || ondeEh(o)}` }),
      o.canal === 'ifood' ? ifoodCancelRecusado(o) : null,
      o.canal === 'ifood' ? ifoodDisputa(o) : null,
      o.canal === 'ifood' ? ifoodInfo(o) : null,
      // o número que a pessoa digitou no site não existe no WhatsApp (pedido falso de 30/12/2026): ligar antes de fazer
      o.atribuicao?.sem_whatsapp === true && !['entregue', 'cancelado'].includes(o.status)
        ? el('div', { class: 'osemwhats', style: 'background:#c62828;color:#fff;border-radius:10px;padding:10px 12px;font-weight:800;margin:6px 0;text-align:center;line-height:1.3', html: '📵 NÚMERO SEM WHATSAPP<br><span style="font-weight:600;font-size:.85rem">Pode ser pedido falso: ligue antes de fazer</span>' }) : null,
      avisoPreco(o),
      // 1º pedido desse telefone: confira antes de mandar o entregador.
      o._pedidosDoCliente === 1
        ? el('div', { class: 'oinfo', style: 'background:rgba(232,150,0,.14);color:#a06400;border-radius:8px;padding:5px 8px;font-weight:700;margin:4px 0',
            text: o.delivery_type === 'retirada' ? '⚠ 1º pedido desse número' : '⚠ 1º pedido desse número, confirme antes de sair' })
        : null,
      o.address ? el('div', { class: 'oinfo', text: '📍 ' + o.address }) : null,
      ['whatsapp', 'pdv'].includes(o.canal) && o.atribuicao?.observacao ? el('div', { class: 'oinfo', text: '📝 ' + o.atribuicao.observacao }) : null,
      // Pix pelo WhatsApp (Lia): pago antes pela chave; a equipe confere o comprovante antes de mandar.
      faixaPagamentoSeparado(o),
      // lançado no PDV e ainda sem papel: aparece em todos os computadores até alguém imprimir
      pdvSemPapel(o)
        ? el('div', { style: 'background:#c62828;color:#fff;border-radius:10px;padding:10px 12px;font-weight:800;margin:6px 0;text-align:center', text: '⚠ NÃO IMPRIMIU. Toque em 🖨 aqui embaixo' }) : null,
      faixaPixAntes(o),
      o.canal === 'whatsapp' && o.payment_method === 'pix' && !pagamentoSeparado(o) && !pixAntes(o) && !['entregue', 'cancelado'].includes(o.status)
        ? el('div', { style: 'background:#c62828;color:#fff;border-radius:10px;padding:10px 12px;font-weight:800;font-size:1.05rem;margin:6px 0;text-align:center;line-height:1.25',
            html: '💸 PAGAMENTO EM PIX<br>CONFIRMAR O RECEBIMENTO<br><span style="font-weight:600;font-size:.8rem">Confira o comprovante na conversa do WhatsApp</span>' })
        : null,
      (() => {
        const tempo = o.eta_max || o.eta_min;
        if (!tempo || ['entregue', 'cancelado'].includes(o.status)) return null;
        const lim = new Date(new Date(o.created_at).getTime() + Number(tempo) * 60000);
        const hhmm = String(lim.getHours()).padStart(2, '0') + 'h' + String(lim.getMinutes()).padStart(2, '0');
        return el('div', { class: 'oeta', text: (o.delivery_type === 'retirada' ? '⏱ Pronto até ' : '⏱ Entrega até ') + hhmm });
      })(),
      el('div', { class: 'oitems' }, (o.items || []).map((it) => el('div', { class: 'it', html: `<b>${Number(it.qtd) || 1}x ${escapeHtml(it.nome)}${ondeEh(o, it) ? ' (' + ondeEh(o, it).toLowerCase() + ')' : ''}</b>${it.detalhes?.length ? `<small>${escapeHtml(it.detalhes.join(', '))}</small>` : ''}` }))),
      el('div', { style: 'display:flex;gap:8px;align-items:center;flex-wrap:wrap' }, [
        el('span', { class: 'tag-pay', text: (pagaNoBalcao(o) ? 'Paga no balcão' : { pix: 'PIX', cartao: 'Cartão', dinheiro: 'Dinheiro' }[o.payment_method] || o.payment_method || '') + (o.payment_method === 'dinheiro' && o.change_for ? ` (troco p/ R$ ${o.change_for})` : '') }),
        o.printed ? el('span', { class: 'tag-pay', style: 'background:rgba(43,174,102,.12);color:var(--ok)', text: '🖨 impresso' }) : null,
      ]),
      Number(o.discount) > 0 ? el('div', { class: 'oinfo', style: 'color:var(--ok)', text: `Desconto${o.coupon ? ' (' + o.coupon + ')' : ''}: -${money(o.discount)}` }) : null,
      ...totalCard(o),
    ]),
    el('div', { class: 'oactions' }, [
      el('button', { class: 'btn btn-ghost mini', style: 'flex:0 0 auto', html: '🖨', title: 'Reimprimir', onclick: () => doPrint(o) }),
      (profile.role === 'owner' && o.status !== 'cancelado' && !(o.status === 'entregue' && o.canal === 'ifood'))   // finalizado também cancela, menos no iFood
        ? el('button', { class: 'btn btn-ghost mini', style: 'flex:0 0 auto;color:var(--danger)', text: 'Cancelar', title: 'Cancelar pedido', onclick: () => cancelOrder(o) }) : null,
      nextStep(o) ? el('button', { class: 'btn btn-primary', text: nextStep(o).action, onclick: () => advance(o) }) : el('span', { class: 'muted', style: 'flex:1;text-align:center', text: o.status === 'cancelado' ? 'Pedido cancelado' : 'Pedido finalizado' }),
    ]),
  ]);
  return card;
}

// O pedido do site veio com preço menor que o do cardápio (confere-preco.js, 01/01/2027). Só avisa: aceitar, imprimir e mandar continuam iguais.
function avisoPreco(o) {
  if (['entregue', 'cancelado'].includes(o.status)) return null;
  const r = conferePreco(o, { menu: cfg.menu, settings: cfg.settings });
  if (!r) return null;
  const menor = r.itens.filter((i) => i.motivo === 'preco'), fora = r.itens.filter((i) => i.motivo === 'fora');
  const pequena = (text) => el('div', { style: 'font-weight:600;font-size:.85rem', text });
  return el('div', { class: 'opreco', style: `background:${menor.length ? '#c62828' : '#a06400'};color:#fff;border-radius:10px;padding:10px 12px;font-weight:800;margin:6px 0;text-align:center;line-height:1.35` }, [
    el('div', { text: menor.length ? '⚠ PREÇO MENOR QUE O DO CARDÁPIO' : '⚠ ITEM FORA DO CARDÁPIO DE HOJE' }),
    ...menor.map((i) => pequena(`${i.nome}: veio ${money(i.cobrado)}, o certo é ${money(i.devia)}`)),
    ...fora.map((i) => pequena(`Confira o valor: ${i.nome}`)),
    pequena(menor.length ? `Total certo: ${money(r.certo)}. Fale com o cliente antes de fazer` : 'Pode ser oferta que já acabou'),
  ]);
}

// Total do card. iFood: o valor do cardápio da loja (o que vai pro fechamento) e, embaixo, o que o cliente pagou no iFood.
function totalCard(o) {
  if (o.canal !== 'ifood') return [el('div', { class: 'ototal' }, [el('span', { text: 'Total' }), el('span', { text: money(o.total) })])];
  const v = valorLoja(o)._valoresLoja;
  return [
    el('div', { class: 'ototal' }, [el('span', { text: 'Total (cardápio da loja)' }), el('span', { text: money(v.total) })]),
    el('div', { class: 'oinfo', style: 'text-align:right', text: `Produtos ${money(v.subtotal)} + entrega ${money(v.entrega)} · no iFood: ${money(v.ifoodTotal)}` }),
    v.confira.length ? el('div', { class: 'oinfo', style: 'background:#fdecea;color:#b4231c;border-radius:8px;padding:5px 8px;font-weight:700', text: '⚠ Confira o valor no cardápio: ' + v.confira.join(', ') }) : null,
  ];
}

// Um ajuste do PDV (o prazo do balcão), em cima do que está salvo AGORA: a cópia deste computador pode ser velha.
async function salvarAjustePDV(x) {
  const { data: agora } = await client.from('store_config').select('settings').eq('store_slug', STORE_SLUG).maybeSingle();
  if (!agora?.settings) return toast('Não consegui guardar o tempo');
  const settings = { ...agora.settings, ...x };
  const { error } = await client.from('store_config').upsert({ store_slug: STORE_SLUG, settings, updated_at: new Date().toISOString() });
  if (error) return toast('Não consegui guardar o tempo'); cfg.settings = settings;
}
// Lançado no PDV: já entra aceito. Mostra na lista na hora e imprime como no aceite.
async function pdvLancado({ id }) {
  let data = null;
  for (let i = 0; i < 4 && !data; i++) { if (i) await new Promise((r) => setTimeout(r, 1200)); ({ data } = await client.from('orders').select('*').eq('id', id).maybeSingle()); }
  if (!data) return pdvNaoImprimiu('O pedido foi lançado, mas não consegui ler para imprimir. Toque para tentar de novo', () => pdvLancado({ id }));
  const i = orders.findIndex((o) => o.id === id); if (i >= 0) orders[i] = data; else orders.unshift(data);
  renderOrders();
  if (data.printed) return;
  if (!(await doPrint(orders.find((o) => o.id === id)))) pdvNaoImprimiu(`O pedido #${String(data.daily_number).padStart(3, '0')} NÃO IMPRIMIU. Toque para tentar de novo`, () => pdvLancado({ id }));
}
// O papel da cozinha sai na hora em que lança, neste computador: sem impressora aqui, o PDV mostra tudo e não lança.
const temImpressora = () => { const c = printer.config(); return c.method === 'serial' ? printer.connected() : !!c.printer; };

async function advance(o) {
  const ns = nextStep(o); if (!ns) return;
  if (o.status === 'novo' && !ehTeste(o)) { await doPrint(o); } // aceite imprime (pedido de teste do iFood não: não vai papel pra cozinha)
  const patch = { status: ns.next };
  if (ns.next === 'aceito') patch.accepted_at = new Date().toISOString();
  const { error } = await client.from('orders').update(patch).eq('id', o.id);
  if (error) return toast('Erro ao atualizar');
  o.status = ns.next; renderOrders();
}

// Cancela o pedido (erro no pedido ou cliente desistiu). Pede confirmação porque
// o cliente passa a ver "cancelado" no acompanhamento e sai do faturamento.
// Faixa da aba de teste: explica e deixa o dono apagar tudo depois da homologação.
// Pedido de teste (loja de teste do iFood ou Lia em teste): não toca alarme, não imprime, fica fora das contas.
function ehTeste(o) { return !!(o && (o.ifood_teste || o.lia_teste)); }

function painelTesteIfood(testes) {
  const box = el('div', { style: 'background:#eef4ff;border-radius:10px;padding:10px 12px;margin:8px 0;display:flex;gap:10px;align-items:center;flex-wrap:wrap' }, [
    el('div', { style: 'flex:1;min-width:220px', text: `🧪 Pedidos da loja de TESTE do iFood (${testes.length}). Não tocam alarme, não imprimem sozinhos e não são pedidos de verdade.` }),
  ]);
  if (profile.role === 'owner') box.append(el('button', { class: 'btn btn-ghost mini', text: 'Apagar pedidos de teste', onclick: async () => {
    if (!confirm('Apagar TODOS os pedidos de teste do iFood? Pedidos de verdade não são afetados.')) return;
    const { data, error } = await client.rpc('ifood_limpar_testes', { p_store: STORE_SLUG });
    if (error) return toast('Erro: ' + error.message);
    orders = orders.filter((o) => !o.ifood_teste); filter = 'ativos'; renderOrders();
    toast(`${data || 0} pedido(s) de teste apagado(s)`);
  } }));
  return box;
}

// Faixa da aba de teste da Lia (IA do WhatsApp): mesma ideia do iFood teste.
function painelTesteLia(testes) {
  const box = el('div', { style: 'background:#e9f8ef;border-radius:10px;padding:10px 12px;margin:8px 0;display:flex;gap:10px;align-items:center;flex-wrap:wrap' }, [
    el('div', { style: 'flex:1;min-width:220px', text: `🧪 Pedidos de TESTE da Íaça, a IA do WhatsApp (${testes.length}). Não tocam alarme, não imprimem sozinhos e não são pedidos de verdade.` }),
  ]);
  if (profile.role === 'owner') box.append(el('button', { class: 'btn btn-ghost mini', text: 'Apagar pedidos de teste', onclick: async () => {
    if (!confirm('Apagar TODOS os pedidos de teste da Íaça? Pedidos de verdade não são afetados.')) return;
    const { data, error } = await client.rpc('lia_limpar_testes', { p_store: STORE_SLUG });
    if (error) return toast('Erro: ' + error.message);
    orders = orders.filter((o) => !o.lia_teste); filter = 'ativos'; renderOrders();
    toast(`${data || 0} pedido(s) de teste apagado(s)`);
  } }));
  return box;
}

// O dono mandou cancelar e o iFood NÃO aceitou (prazo estourado, motivo que não vale pra esse
// pedido...). O pedido continua valendo no iFood, então volta pro status de antes com este aviso.
function ifoodCancelRecusado(o) {
  const r = o.ifood_extra?.cancelamento_recusado;
  if (!r) return null;
  const hora = r.em ? new Date(r.em).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }) : '';
  return el('div', { class: 'oinfo', style: 'background:#fdecea;color:#7a1c14;border:1px solid #f1b5ae;border-radius:8px;padding:6px 8px;margin:4px 0;display:grid;gap:2px' }, [
    el('div', { style: 'font-weight:800', text: '⚠ O iFood NÃO cancelou este pedido. Ele continua valendo.' }),
    el('div', { text: (r.motivo || 'O iFood recusou o cancelamento') + (hora ? ` (${hora})` : '') }),
    el('div', { text: 'Entregue normalmente ou fale com o suporte do iFood.' }),
  ]);
}

// Reclamação do cliente no iFood (plataforma de negociação). Tem prazo: sem resposta,
// o iFood decide sozinho. Só o dono responde.
function ifoodDisputa(o) {
  const d = o.ifood_extra?.disputa;
  if (!d) return null;
  const ACAO = { CANCELLATION: 'cancelar o pedido', PARTIAL_CANCELLATION: 'cancelar parte do pedido', PROPOSED_AMOUNT_REFUND: 'reembolso de um valor' };
  const linhas = [el('div', { style: 'font-weight:800', text: `⚠ Reclamação do cliente: quer ${ACAO[d.acao] || d.acao || 'negociar'}` })];
  if (d.mensagem) linhas.push(el('div', { text: '“' + d.mensagem + '”' }));
  if (d.situacao === 'aguardando') {
    if (d.expira_em) linhas.push(el('div', { style: 'font-weight:700', text: `Responder até ${new Date(d.expira_em).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}. Sem resposta, o iFood decide sozinho.` }));
    if (profile.role === 'owner') {
      const responder = async (acao, motivo, alt) => {
        const { error } = await client.rpc('ifood_responder_disputa', { p_order_id: o.id, p_acao: acao, p_motivo: motivo || null, p_alternativa: alt || null });
        if (error) return toast('Erro: ' + error.message);
        toast('Resposta enviada ao iFood');
      };
      const botoes = [
        el('button', { class: 'btn btn-ghost mini', text: 'Aceitar', onclick: () => confirm('Aceitar o pedido do cliente?') && responder('aceitar') }),
        el('button', { class: 'btn btn-ghost mini', text: 'Recusar', onclick: () => { const m = prompt('Motivo da recusa (o cliente vê):'); if (m && m.trim()) responder('recusar', m.trim()); } }),
      ];
      (d.alternativas || []).forEach((a) => botoes.push(el('button', { class: 'btn btn-ghost mini', text: 'Propor: ' + (a.type === 'REFUND' ? 'reembolso' : a.type === 'ADDITIONAL_TIME' ? 'mais tempo' : a.type === 'BENEFIT' ? 'cupom' : a.type), onclick: () => confirm('Enviar essa proposta ao cliente?') && responder('alternativa', null, a.id) })));
      linhas.push(el('div', { style: 'display:flex;gap:6px;flex-wrap:wrap;margin-top:4px' }, botoes));
    } else linhas.push(el('div', { text: 'Chame o dono para responder.' }));
  } else if (d.situacao === 'respondida') linhas.push(el('div', { text: `Respondido: ${d.resposta}${d.motivo ? ' (' + d.motivo + ')' : ''}. Aguardando o iFood.` }));
  else linhas.push(el('div', { text: 'Reclamação encerrada pelo iFood.' }));
  return el('div', { class: 'oinfo', style: 'background:#fdecea;color:#7a1c14;border-radius:8px;padding:6px 8px;margin:4px 0;display:grid;gap:2px' }, linhas);
}

// Pedido do iFood: o que o entregador/atendente precisa ver (exigência da homologação:
// pagamento com bandeira e troco, cupom e quem paga, CPF, código de coleta).
// Pedido da Lia com cada um pagando o seu: vermelho para o Pix que a equipe confere, e abaixo o que o entregador
// cobra. O nome vem do cliente: sempre como texto, nunca como html.
function faixaPagamentoSeparado(o) {
  if (['entregue', 'cancelado'].includes(o.status)) return null;
  const ps = pagamentoSeparado(o);
  if (!ps) return null;
  const linha = (x, peso) => el('div', { style: 'display:flex;justify-content:space-between;gap:10px;font-weight:' + peso }, [
    el('span', { text: x.nome + (x.rotulo ? ' (' + x.rotulo + ')' : '') }), el('span', { text: money(x.valor) }),
  ]);
  return el('div', { style: 'margin:6px 0' }, [
    ps.pix.length ? el('div', { style: 'background:#c62828;color:#fff;border-radius:10px;padding:10px 12px;line-height:1.35' }, [
      el('div', { style: 'font-weight:800;font-size:1.05rem;text-align:center;margin-bottom:4px', text: '💸 CONFERIR SE O PIX CAIU' }),
      ...ps.pix.map((x) => linha({ ...x, rotulo: 'pagou no Pix' }, 800)),
      el('div', { style: 'font-weight:600;font-size:.8rem;text-align:center;margin-top:4px', text: 'Confira o comprovante na conversa do WhatsApp' }),
    ]) : null,
    ps.cobrar.length ? el('div', { style: 'border:2px solid #c62828;border-radius:10px;padding:8px 12px;margin-top:6px;line-height:1.35' }, [
      el('div', { style: 'font-weight:800;margin-bottom:2px', text: o.delivery_type === 'retirada' ? 'Cobrar na retirada' : 'Cobrar na entrega' }),
      ...ps.cobrar.map((x) => linha({ ...x, rotulo: x.forma }, 600)),
      linha({ nome: 'Total a cobrar', valor: ps.totalACobrar }, 800),
    ]) : null,
  ]);
}

// O cliente mandou o Pix antes e o papel manda cobrar: a loja confere no banco e responde aqui. "Caiu" já imprime a via certa.
function faixaPixAntes(o) {
  const p = pixAntes(o);
  if (['entregue', 'cancelado'].includes(o.status)) return null;
  // lançado sem pagar (telefone, WhatsApp, entrega) e a pessoa pagou antes de sair: marca aqui, e a via certa imprime
  if (!p) return o.canal === 'pdv' ? el('button', { class: 'btn btn-ghost mini', type: 'button', style: 'margin:6px 0', text: 'Ainda não pagou. Pagou antes? Toque aqui', onclick: () => responderPix(o, true) }) : null;
  const caixa = 'border-radius:10px;padding:10px 12px;font-weight:800;margin:6px 0;text-align:center;line-height:1.3;';
  const mudar = (txt, v) => el('button', { class: 'btn btn-ghost mini', type: 'button', style: 'margin-top:8px;background:#fff', text: txt, onclick: () => responderPix(o, v) });   // toque errado, ou caiu depois
  if (o.canal === 'pdv' && p.caiu === true && !p.falta) return el('div', { style: caixa + 'background:#1e8e4e;color:#fff;font-size:1.05rem' }, [el('div', { text: '✅ JÁ PAGO: NÃO COBRAR' }), mudar('Foi engano, falta cobrar', false)]);
  if (o.canal === 'pdv' && p.caiu === false) return el('div', { style: caixa + 'border:2px solid #c62828;color:#c62828' }, [el('div', { text: 'Ainda não pagou: cobrar' }), mudar('✅ Pagou, imprimir de novo', true)]);
  if (p.caiu === true) return el('div', { style: caixa + 'background:#1e8e4e;color:#fff;font-size:1.05rem' }, [el('div', { text: p.falta ? `✅ PIX DE ${money(p.valor)} CAIU: COBRAR SÓ ${money(p.falta)}` : '✅ JÁ PAGO NO PIX: NÃO COBRAR' }), mudar('Foi engano, não caiu', false)]);
  if (p.caiu === false) return el('div', { style: caixa + 'border:2px solid #c62828;color:#c62828' }, [el('div', { text: 'O Pix não caiu: cobrar normalmente' }), mudar('✅ Caiu depois, imprimir de novo', true)]);
  return el('div', { style: caixa + 'background:#c62828;color:#fff' }, [
    el('div', { style: 'font-size:1.05rem', text: `💸 O CLIENTE MANDOU O PIX${p.valor > 0 ? ': ' + money(p.valor) : ''}` }),
    p.confere || !p.valor ? null : el('div', { style: 'font-size:.85rem', text: p.falta ? `⚠ O total é ${money(o.total)}: faltam ${money(p.falta)}` : `⚠ Diferente do total (${money(o.total)})` }),
    el('div', { style: 'font-weight:600;font-size:.8rem;margin-top:2px', text: (o.canal === 'whatsapp' && o.payment_method === 'pix' ? 'Confira se caiu' : 'O papel ainda manda cobrar. Confira se caiu') + ' e responda aqui:' }),
    el('div', { style: 'display:flex;gap:8px;margin-top:8px' }, [
      el('button', { class: 'btn mini', type: 'button', style: 'flex:1 1 0;min-width:0;padding:10px 8px;white-space:normal;line-height:1.15;background:#fff;color:#1e8e4e;font-weight:800', text: p.falta ? '✅ Caiu, imprimir de novo' : '✅ Caiu, imprimir JÁ PAGO', onclick: () => responderPix(o, true) }),
      el('button', { class: 'btn mini', type: 'button', style: 'flex:0 1 auto;padding:10px 12px;background:rgba(255,255,255,.2);color:#fff;font-weight:700', text: 'Não caiu', onclick: () => responderPix(o, false) }),
    ]),
  ]);
}
let respondendoPix = false;   // dois toques em "Caiu" não imprimem duas vias
async function responderPix(o, caiu) {
  if (respondendoPix) return; respondendoPix = true;
  try { await gravarRespostaDoPix(o, caiu); } finally { respondendoPix = false; }
}
async function gravarRespostaDoPix(o, caiu) {
  const tinhaCaido = o.atribuicao?.pago?.caiu === true;
  const atribuicao = { ...(o.atribuicao || {}), pago: { ...(o.atribuicao?.pago || {}), caiu, conferido_em: new Date().toISOString() } };
  const { error } = await client.from('orders').update({ atribuicao }).eq('id', o.id);
  if (error) return toast('Não consegui salvar. Tente de novo.');
  o.atribuicao = atribuicao; renderOrders();
  if (!caiu && !tinhaCaido) return toast('Certo: o entregador cobra normalmente');
  // a via que está na sacola ficou errada nos dois casos: pagou, ou foi engano e falta cobrar
  try { await printer.printEntrega(valorLoja(o), store); toast(caiu ? 'Impressa: troque a via que está na sacola' : 'Impressa: é para COBRAR. Troque a via que está na sacola'); }
  catch (e) { toast(caiu ? 'Marcado como pago. Não consegui imprimir: avise o entregador para não cobrar' : 'Marcado. Não consegui imprimir: avise o entregador que é para COBRAR'); }
}

function ifoodInfo(o) {
  const x = o.ifood_extra || {};
  const linhas = [];
  const receber = Number(x.a_receber) || 0;
  linhas.push(receber > 0
    ? el('div', { style: 'font-weight:800;color:#a06400', text: `💵 Receber na entrega: ${money(receber)}` })
    : el('div', { style: 'font-weight:800;color:var(--ok)', text: '✅ Já pago no iFood, não cobrar' }));
  (x.pagamentos || []).forEach((pg) => linhas.push(el('div', { text: `${pg.rotulo}: ${money(pg.valor)}${pg.troco_para ? ` (troco p/ ${money(pg.troco_para)})` : ''}` })));
  (x.cupons || []).forEach((c) => linhas.push(el('div', { text: `🎟 Cupom ${money(c.valor)}${(c.patrocinio || []).length ? ' · pago por ' + c.patrocinio.map((pp) => (pp.quem === 'IFOOD' ? 'iFood' : pp.quem === 'MERCHANT' ? 'loja' : pp.quem) + ' ' + money(pp.valor)).join(' + ') : ''}` })));
  if (x.codigo_coleta) linhas.push(el('div', { text: `🔑 Código de coleta: ${x.codigo_coleta}` }));
  if (x.cpf_cnpj) linhas.push(el('div', { text: `CPF/CNPJ na nota: ${x.cpf_cnpj}` }));
  if (x.agendado_para) linhas.push(el('div', { style: 'font-weight:800', text: `📅 Agendado para ${new Date(x.agendado_para).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}` }));
  return el('div', { class: 'oinfo', style: 'background:rgba(234,29,44,.07);border-radius:8px;padding:6px 8px;margin:4px 0;display:grid;gap:2px' }, linhas);
}

async function cancelOrder(o) {
  if (profile.role !== 'owner') return toast('Só o dono pode cancelar pedido.');
  const num = '#' + String(o.daily_number || 0).padStart(3, '0');
  const upd = { status: 'cancelado' };
  if (o.canal === 'ifood') {
    // O iFood exige um motivo da lista oficial deles (veio junto com o pedido).
    const motivos = (o.ifood_extra?.motivos_cancelamento || []).filter((m) => m.codigo);
    const lista = motivos.length ? motivos : [{ codigo: '501', descricao: 'Problemas de sistema na loja' }];
    const resp = prompt(`Cancelar o pedido ${num} no iFood?\nO iFood cobra multa/penalidade por cancelamento em excesso.\n\nDigite o número do motivo:\n` +
      lista.map((m, i) => `${i + 1} - ${m.descricao}`).join('\n'));
    if (resp === null) return;
    const m = lista[Number(resp) - 1];
    if (!m) return toast('Motivo inválido. Nada foi cancelado.');
    upd.ifood_motivo_cancel = m.codigo;
  } else if (o.status === 'entregue' || !deHoje(o)) {
    if (!confirm(`${o.status === 'entregue' ? 'ATENÇÃO: este pedido JÁ FOI FINALIZADO.' : 'ATENÇÃO: este pedido não é de hoje.'}\n\nPedido ${num} de ${deHoje(o) ? 'hoje' : diaCurto(o)}, às ${horaDe(o)}\n${o.customer_name || 'Sem nome'} • ${money(o.total)}\n\nCancelar mesmo assim? Ele sai das vendas desse dia e não dá para voltar atrás.`)) return;
  } else if (!confirm(`Cancelar o pedido ${num}? O cliente vai ver como cancelado e ele sai do faturamento.`)) return;
  const { error } = await client.from('orders').update(upd).eq('id', o.id);
  if (error) return toast('Erro ao cancelar');
  o.status = 'cancelado'; orders.forEach((x) => { if (x.id === o.id) x.status = 'cancelado'; }); renderOrders();
  toast(`Pedido ${num} cancelado`);
}

async function doPrint(o) {
  imprimindo = true;
  try {
    await printer.printOrder(valorLoja(o), store);
    await client.from('orders').update({ printed: true }).eq('id', o.id);
    o.printed = true; renderOrders();
    toast('Enviado pra impressora');
    return true;
  } catch (e) {
    console.error(e);
    const m = String(e.message || '');
    if (/impressora|qz|conectad|escolha|carregar/i.test(m)) toast('Configure a impressora na aba Impressora');
    else toast('Falha ao imprimir: ' + m);
    return false;
  } finally { imprimindo = false; }
}

let audioCtx;
function alertNew() {
  try {
    audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
    if (audioCtx.state === 'suspended') audioCtx.resume();
    [0, 0.3, 0.6].forEach((delay) => {
      const o = audioCtx.createOscillator(), g = audioCtx.createGain();
      o.connect(g); g.connect(audioCtx.destination);
      o.type = 'sine'; o.frequency.value = 880;
      g.gain.setValueAtTime(0.0001, audioCtx.currentTime + delay);
      g.gain.exponentialRampToValueAtTime(0.3, audioCtx.currentTime + delay + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, audioCtx.currentTime + delay + 0.18);
      o.start(audioCtx.currentTime + delay); o.stop(audioCtx.currentTime + delay + 0.2);
    });
  } catch {}
  if (window.Notification?.permission === 'granted') new Notification('Novo pedido!', { body: 'Chegou um pedido novo no painel.' });
  toast('🔔 Novo pedido!');
}

// ---------------------------------------------------------------- Cardápio (editor)
function currentMenu() { return cfg.menu || seedMenu(); }
// Pedido do iFood com o valor do cardápio da LOJA (fechamento, sangria e comanda). Pedido do site volta igual.
const valorLoja = (o) => pedidoComValorLoja(o, { menu: currentMenu(), settings: currentSettings() });
function seedMenu() {
  const c = (x) => structuredClone(x); // cópia profunda: mergedSeed muta o resultado, então não pode tocar o módulo SEED
  return { RECIPIENTES: c(SEED.RECIPIENTES), BASES: c(SEED.BASES), ACOMPANHAMENTOS: c(SEED.ACOMPANHAMENTOS), COMBOS: c(SEED.COMBOS), DESTAQUES: c(SEED.DESTAQUES), FRAPE: c(SEED.FRAPE), MILKSHAKE: c(SEED.MILKSHAKE), SALADAS: c(SEED.SALADAS), SOBREMESAS: c(SEED.SOBREMESAS), BEBIDAS: c(SEED.BEBIDAS), CATEGORIAS: c(SEED.CATEGORIAS), FOTOS_SEED: { ...SEED.FOTOS_SEED }, categoriaFotos: { ...SEED.CATEGORIA_FOTOS }, esgotados: [], secao2: { ...SEED.SECAO2, itens: [] }, upsell: { ...SEED.UPSELL, itens: [] }, cupons: [...(SEED.CUPONS || [])], textos: { ...SEED.TEXTOS }, removidos: [] };
}
// Aplica a estrutura nova do código preservando o que a loja já editou
// (fotos, esgotados, destaques, seções E PREÇOS alterados no painel)
function mergedSeed() {
  const seed = seedMenu();
  const old = cfg.menu;
  if (old) {
    // tombstones: remove do seed os itens-padrão que a loja apagou de propósito (senão o "Atualizar" os ressuscitaria)
    const rem = new Set(old.removidos || []);
    if (rem.size) {
      seed.COMBOS = seed.COMBOS.filter((c) => !rem.has(c.id));
      seed.BASES = seed.BASES.filter((b) => !rem.has(b.id));
      seed.ACOMPANHAMENTOS.forEach((g) => { g.itens = g.itens.filter((i) => !rem.has(i.id)); });
      ['SALADAS', 'SOBREMESAS', 'BEBIDAS'].forEach((k) => { seed[k] = seed[k].filter((p) => !rem.has(p.id)); });
    }
    seed.removidos = old.removidos || [];
    seed.FOTOS_SEED = { ...seed.FOTOS_SEED, ...(old.FOTOS_SEED || {}) };
    seed.categoriaFotos = { ...seed.categoriaFotos, ...(old.categoriaFotos || {}) };
    seed.esgotados = old.esgotados || [];
    if (old.DESTAQUES) seed.DESTAQUES = old.DESTAQUES;
    if (old.NOVIDADES) seed.NOVIDADES = old.NOVIDADES;
    if (old.TAGS_COMBO) seed.TAGS_COMBO = old.TAGS_COMBO;
    if (old.FOTOS_CARD) seed.FOTOS_CARD = old.FOTOS_CARD;
    // preserva os RECIPIENTES da loja (nomes, tamanhos em ml, preços, e adições/remoções de copo/tigela).
    // Mantém recipientes novos que venham do código; o que a loja apagou continua apagado.
    if (Array.isArray(old.RECIPIENTES) && old.RECIPIENTES.length) {
      const novos = seed.RECIPIENTES.filter((sr) => !old.RECIPIENTES.some((or) => or.id === sr.id));
      seed.RECIPIENTES = [...old.RECIPIENTES.map((r) => ({ ...r, tamanhos: (r.tamanhos || []).map((t) => ({ ...t })) })), ...novos];
    }
    // preserva as BASES da loja (nomes, adições/remoções). Esgotado vem da lista esgotados.
    if (Array.isArray(old.BASES) && old.BASES.length) {
      const novas = seed.BASES.filter((sb) => !old.BASES.some((ob) => ob.id === sb.id) && !rem.has(sb.id));
      seed.BASES = [...old.BASES.map((b) => ({ ...b })), ...novas];
    }
    if (old.secao2) seed.secao2 = old.secao2;
    if (old.upsell) seed.upsell = old.upsell;
    if (old.textos) seed.textos = { ...seed.textos, ...old.textos };
    // preserva preços editados (casa por id; itens removidos do seed somem naturalmente)
    const priceMap = {};
    (old.RECIPIENTES || []).forEach((r) => (r.tamanhos || []).forEach((t) => priceMap[t.id] = t.preco));
    (old.FRAPE?.tamanhos || []).forEach((t) => priceMap[t.id] = t.preco);
    (old.MILKSHAKE?.tamanhos || []).forEach((t) => priceMap[t.id] = t.preco);
    (old.ACOMPANHAMENTOS || []).forEach((g) => (g.itens || []).forEach((i) => priceMap[i.id] = i.preco));
    [...(old.SALADAS || []), ...(old.SOBREMESAS || []), ...(old.BEBIDAS || [])].forEach((p) => priceMap[p.id] = p.preco);
    const comboBase = {}; (old.COMBOS || []).forEach((c) => comboBase[c.id] = c.valorBase);
    seed.RECIPIENTES.forEach((r) => r.tamanhos.forEach((t) => { if (priceMap[t.id] != null) t.preco = priceMap[t.id]; }));
    seed.FRAPE.tamanhos.forEach((t) => { if (priceMap[t.id] != null) t.preco = priceMap[t.id]; });
    seed.MILKSHAKE.tamanhos.forEach((t) => { if (priceMap[t.id] != null) t.preco = priceMap[t.id]; });
    if (old.MILKSHAKE?.precoSaborExtra != null) seed.MILKSHAKE.precoSaborExtra = old.MILKSHAKE.precoSaborExtra;
    (old.SOBREMESAS || []).forEach((s) => { const ns = seed.SOBREMESAS.find((x) => x.id === s.id); if (ns && s.precoBolaExtra != null) ns.precoBolaExtra = s.precoBolaExtra; });
    seed.ACOMPANHAMENTOS.forEach((g) => g.itens.forEach((i) => { if (priceMap[i.id] != null) i.preco = priceMap[i.id]; }));
    [...seed.SALADAS, ...seed.SOBREMESAS, ...seed.BEBIDAS].forEach((p) => { if (priceMap[p.id] != null) p.preco = priceMap[p.id]; });
    seed.COMBOS.forEach((c) => { if (comboBase[c.id] != null) c.valorBase = comboBase[c.id]; });
    // preserva NOMES e DESCRICOES editados (por id)
    const nameMap = {}, descMap = {};
    (old.COMBOS || []).forEach((c) => { nameMap[c.id] = c.nome; descMap[c.id] = c.desc; });
    (old.ACOMPANHAMENTOS || []).forEach((g) => (g.itens || []).forEach((i) => { nameMap[i.id] = i.nome; }));
    [...(old.SALADAS || []), ...(old.SOBREMESAS || []), ...(old.BEBIDAS || [])].forEach((p) => { nameMap[p.id] = p.nome; descMap[p.id] = p.desc; });
    seed.COMBOS.forEach((c) => { if (nameMap[c.id] != null) c.nome = nameMap[c.id]; if (descMap[c.id] != null) c.desc = descMap[c.id]; });
    seed.ACOMPANHAMENTOS.forEach((g) => g.itens.forEach((i) => { if (nameMap[i.id] != null) i.nome = nameMap[i.id]; }));
    [...seed.SALADAS, ...seed.SOBREMESAS, ...seed.BEBIDAS].forEach((p) => { if (nameMap[p.id] != null) p.nome = nameMap[p.id]; if (descMap[p.id] != null) p.desc = descMap[p.id]; });
    // preserva os SABORES (tipos) que a loja editou nas bebidas
    const tiposMap = {}; (old.BEBIDAS || []).forEach((p) => { if (Array.isArray(p.tipos)) tiposMap[p.id] = p.tipos; });
    seed.BEBIDAS.forEach((p) => { if (tiposMap[p.id]) p.tipos = tiposMap[p.id]; });
    ['FRAPE', 'MILKSHAKE'].forEach((k) => { if (old[k] && old[k].nome) seed[k].nome = old[k].nome; if (old[k] && old[k].desc) seed[k].desc = old[k].desc; });
    // itens CRIADOS pela loja (nao existem no seed do codigo) -> mantem
    const sCombo = new Set(seed.COMBOS.map((c) => c.id));
    (old.COMBOS || []).forEach((c) => { if (!sCombo.has(c.id)) seed.COMBOS.push(c); });
    seed.ACOMPANHAMENTOS.forEach((sg) => { const og = (old.ACOMPANHAMENTOS || []).find((g) => g.id === sg.id); if (og) { const ids = new Set(sg.itens.map((i) => i.id)); (og.itens || []).forEach((i) => { if (!ids.has(i.id)) sg.itens.push(i); }); } });
    ['SALADAS', 'SOBREMESAS', 'BEBIDAS'].forEach((k) => { const ids = new Set(seed[k].map((p) => p.id)); (old[k] || []).forEach((p) => { if (!ids.has(p.id)) seed[k].push(p); }); });
  }
  return seed;
}
// Lista de produtos selecionáveis (com preço "a partir de", pro auto-preencher)
function allProductsList(menu) {
  const out = [];
  const minTam = (tamanhos) => Math.min(...(tamanhos || []).map((t) => t.preco));
  const comboMin = minTam((menu.RECIPIENTES || []).flatMap((r) => (r.id === 'copo' || r.id === 'tigela') ? r.tamanhos : []));
  (menu.COMBOS || []).forEach((c) => out.push({ id: c.id, nome: 'Combinado ' + c.nome, preco: c.valorBase + comboMin }));
  out.push({ id: 'monte', nome: 'Monte Seu Açaí', preco: minTam((menu.RECIPIENTES || []).flatMap((r) => r.tamanhos)) });
  out.push({ id: 'frape', nome: 'Frapê', preco: minTam(menu.FRAPE?.tamanhos) });
  out.push({ id: 'milkshake', nome: 'Milk Shake', preco: minTam(menu.MILKSHAKE?.tamanhos) });
  (menu.SALADAS || []).forEach((s) => out.push({ id: s.id, nome: s.nome, preco: s.preco }));
  (menu.SOBREMESAS || []).forEach((s) => out.push({ id: s.id, nome: s.nome, preco: s.preco }));
  (menu.BEBIDAS || []).forEach((s) => out.push({ id: s.id, nome: s.nome, preco: s.preco }));
  return out;
}

async function saveCupons() {
  const agora = JSON.stringify(cupons);
  if (!cupons || agora === cuponsSalvos) return true;
  const { error } = await client.from('store_cupons').upsert({ store_slug: STORE_SLUG, cupons, updated_at: new Date().toISOString() });
  if (error) { toast('Erro ao salvar os cupons'); console.error(error); return false; }
  cuponsSalvos = agora; return true;
}

async function saveMenu(menu) {
  if (!(await saveCupons())) return false;
  delete menu.cupons;   // nunca volta para o cardápio público
  menu.updated = Date.now();
  const { error } = await client.from('store_config').upsert({ store_slug: STORE_SLUG, menu, updated_at: new Date().toISOString() });
  if (error) { toast('Erro ao salvar'); console.error(error); return false; }
  cfg.menu = menu; toast('Salvo. Já apareceu pro cliente.'); return true;
}

function renderCardapio() {
  const host = document.getElementById('tabContent'); host.innerHTML = '';
  const menu = currentMenu();
  const esgot = new Set(menu.esgotados || []);

  if (!cfg.menu) {
    host.append(el('div', { class: 'panel-card' }, [
      el('h3', { text: 'Publicar o cardápio' }),
      el('p', { class: 'hint', text: 'Seu cardápio ainda não foi publicado no banco. Clique pra publicar o cardápio completo (recipientes, combos, acompanhamentos, preços). Depois é só editar aqui.' }),
      el('button', { class: 'btn btn-primary', text: 'Publicar cardápio agora', onclick: async (e) => { e.target.disabled = true; if (await saveMenu(seedMenu())) renderCardapio(); } }),
    ]));
    return;
  }

  // Atualizar estrutura nova (preserva fotos/esgotados/destaques)
  host.append(el('div', { class: 'panel-card' }, [
    el('h3', { text: 'Atualizar cardápio' }),
    el('p', { class: 'hint', text: 'Aplica melhorias de estrutura do sistema. Seus preços, nomes, descrições, fotos, esgotados, destaques e os itens que você criou ou removeu são mantidos.' }),
    el('button', { class: 'btn btn-ghost', text: 'Atualizar para a versão mais nova', onclick: async (e) => { e.target.disabled = true; if (await saveMenu(mergedSeed())) renderCardapio(); else e.target.disabled = false; } }),
  ]));

  // Fotos das Categorias (tiles)
  menu.categoriaFotos = menu.categoriaFotos || {};
  const catCard = el('div', { class: 'panel-card' }, [el('h3', { text: 'Fotos das Categorias' }), el('p', { class: 'hint', text: 'Imagem do tile de cada categoria (seção Categorias). Aparece na hora pro cliente.' })]);
  (menu.CATEGORIAS || []).filter((c) => c.id !== 'destaques').forEach((c) => {
    catCard.append(menuRow({ id: c.id, nome: c.nome, foto: menu.categoriaFotos[c.id], price: null, noStar: true, onFoto: (url) => { menu.categoriaFotos[c.id] = url; } }));
  });
  catCard.append(saveBtn(menu));
  host.append(catCard);

  // Fotos: Monte, Frapê, Milk Shake
  menu.FOTOS_SEED = menu.FOTOS_SEED || {};
  const espCard = el('div', { class: 'panel-card' }, [el('h3', { text: 'Fotos: Monte, Frapê, Milk Shake' }), el('p', { class: 'hint', text: 'Foto desses produtos especiais (salada e diversos têm foto nas seções abaixo).' })]);
  [['monte', 'Monte Seu Açaí'], ['frape', 'Frapê'], ['milkshake', 'Milk Shake']].forEach(([key, nome]) => {
    espCard.append(menuRow({ id: key, nome, foto: menu.FOTOS_SEED[key], price: null, noStar: true, onFoto: (url) => { menu.FOTOS_SEED[key] = url; if (menu.FOTOS_CARD) delete menu.FOTOS_CARD[key]; } }));
  });
  espCard.append(saveBtn(menu));
  host.append(espCard);

  // Valores especiais: sabor extra do Milk Shake + bola extra do Petit/Brownie
  menu.MILKSHAKE = menu.MILKSHAKE || {};
  const valCard = el('div', { class: 'panel-card' }, [el('h3', { text: 'Valores especiais' }), el('p', { class: 'hint', text: 'Quanto soma cada extra. Reajuste quando mudar os preços.' })]);
  const msInput = el('input', { type: 'number', step: '0.50', value: Number(menu.MILKSHAKE.precoSaborExtra ?? 5).toFixed(2), style: 'width:100px;text-align:right' });
  msInput.addEventListener('input', () => menu.MILKSHAKE.precoSaborExtra = parseFloat(msInput.value) || 0);
  valCard.append(el('div', { class: 'frow' }, [el('label', { text: 'Milk Shake: cada sabor a mais (R$)' }), msInput]));
  (menu.SOBREMESAS || []).filter((s) => s.sorvete).forEach((s) => {
    const inp = el('input', { type: 'number', step: '0.50', value: Number(s.precoBolaExtra ?? 3.5).toFixed(2), style: 'width:100px;text-align:right' });
    inp.addEventListener('input', () => { s.precoBolaExtra = parseFloat(inp.value) || 0; });
    valCard.append(el('div', { class: 'frow' }, [el('label', { text: s.nome + ': cada bola a mais (R$)' }), inp]));
  });
  valCard.append(saveBtn(menu));
  host.append(valCard);

  // Seção extra (Promoção) abaixo do TOP 5 — lista compacta + seletor
  menu.secao2 = menu.secao2 || { titulo: 'Promoção da semana', ativa: false, itens: [] };
  const s2 = menu.secao2;
  if (!s2.itens) s2.itens = (s2.ids || []).map((id) => ({ tipo: 'ref', refId: id })); // formato antigo
  const produtos = allProductsList(menu);
  const nomeProduto = (id) => produtos.find((p) => p.id === id)?.nome || id;
  const prodSelect = (selId) => el('select', { style: 'border:1.5px solid var(--line);border-radius:10px;padding:9px;flex:1;min-width:0' },
    [el('option', { value: '', text: 'Escolha um produto do cardápio...' }), ...produtos.map((p) => el('option', { value: p.id, text: `${p.nome} (${money(p.preco)})`, selected: p.id === selId }))]);

  const s2card = el('div', { class: 'panel-card' }, [el('h3', { text: 'Seção extra (abaixo do TOP 5)' }), el('p', { class: 'hint', text: 'Ex: Promoção, Baratos da semana. Adicione produtos do cardápio ou crie uma oferta personalizada com preço promocional.' })]);
  const s2ativa = el('input', { type: 'checkbox' }); s2ativa.checked = !!s2.ativa; s2ativa.addEventListener('change', () => s2.ativa = s2ativa.checked);
  const s2tit = el('input', { type: 'text', value: s2.titulo || '', style: 'width:100%;text-align:left' }); s2tit.addEventListener('input', () => s2.titulo = s2tit.value);
  s2card.append(el('div', { class: 'frow' }, [el('label', { text: 'Mostrar a seção' }), el('label', { class: 'switch' }, [s2ativa, el('span')])]));
  s2card.append(el('div', { class: 'frow' }, [el('label', { text: 'Título' }), s2tit]));

  const s2box = el('div');
  const renderS2 = () => {
    s2box.innerHTML = '';
    if (!s2.itens.length) s2box.append(el('p', { class: 'hint', text: 'Nenhum item ainda. Adicione abaixo.' }));
    s2.itens.forEach((it, idx) => {
      const rm = el('button', { class: 'btn btn-ghost mini', text: '✕', onclick: () => { s2.itens.splice(idx, 1); renderS2(); } });
      if (it.tipo === 'custom') {
        const nome = el('input', { type: 'text', value: it.nome || '', placeholder: 'Nome da oferta (ex: Copo 500ml Morango + Ninho)', style: 'flex:1;text-align:left' }); nome.addEventListener('input', () => it.nome = nome.value);
        const desc = el('input', { type: 'text', value: it.desc || '', placeholder: 'O que vem (descrição curta)', style: 'width:100%;text-align:left' }); desc.addEventListener('input', () => it.desc = desc.value);
        const de = el('input', { type: 'number', step: '0.50', value: it.precoDe != null ? Number(it.precoDe).toFixed(2) : '', placeholder: 'De (opc.)', style: 'width:100px;text-align:right' }); de.addEventListener('input', () => it.precoDe = de.value === '' ? null : (parseFloat(de.value) || 0));
        const por = el('input', { type: 'number', step: '0.50', value: Number(it.preco || 0).toFixed(2), style: 'width:100px;text-align:right' }); por.addEventListener('input', () => it.preco = parseFloat(por.value) || 0);
        s2box.append(el('div', { style: 'border:1.5px solid var(--line);border-radius:12px;padding:10px;margin:8px 0' }, [
          el('div', { style: 'display:flex;gap:8px;align-items:center' }, [el('span', { class: 'pill', text: '🔥 Oferta' }), nome, fotoBtn((url) => { it.foto = url; }), rm]),
          el('div', { style: 'margin-top:8px' }, desc),
          el('div', { style: 'display:flex;gap:8px;align-items:center;margin-top:8px' }, [el('label', { style: 'font-size:.82rem;font-weight:700', text: 'De R$' }), de, el('label', { style: 'font-size:.82rem;font-weight:700', text: 'Por R$' }), por]),
        ]));
      } else {
        // Produto do cardápio em oferta: "Por" vazio = preço normal. Preenchido = promoção,
        // e o cardápio trava no menor tamanho (é sobre ele que o preço vale).
        const p = produtos.find((x) => x.id === it.refId);
        const normal = p ? Number(p.preco) : 0;
        const de = el('input', { type: 'number', step: '0.50', value: it.precoDe != null ? Number(it.precoDe).toFixed(2) : '', placeholder: money(normal), style: 'width:100px;text-align:right' });
        de.addEventListener('input', () => it.precoDe = de.value === '' ? null : (parseFloat(de.value) || 0));
        const por = el('input', { type: 'number', step: '0.50', value: it.preco != null ? Number(it.preco).toFixed(2) : '', placeholder: 'sem promo', style: 'width:100px;text-align:right' });
        por.addEventListener('input', () => it.preco = por.value === '' ? null : (parseFloat(por.value) || 0));
        s2box.append(el('div', { style: 'border:1.5px solid var(--line);border-radius:12px;padding:10px;margin:8px 0' }, [
          el('div', { style: 'display:flex;gap:8px;align-items:center' }, [el('span', { class: 'pill', text: 'do cardápio' }), el('span', { class: 'mi-name', style: 'flex:1', text: nomeProduto(it.refId) }), rm]),
          el('div', { style: 'display:flex;gap:8px;align-items:center;margin-top:8px;flex-wrap:wrap' }, [
            el('label', { style: 'font-size:.82rem;font-weight:700', text: 'De R$' }), de,
            el('label', { style: 'font-size:.82rem;font-weight:700', text: 'Por R$' }), por,
          ]),
          el('p', { class: 'hint', style: 'margin:6px 0 0', text: 'Deixe "Por" vazio pra mostrar o preço normal. Com promoção, vale no menor tamanho e o cliente não troca de tamanho.' }),
        ]));
      }
    });
  };
  renderS2();
  const s2sel = prodSelect('');
  s2card.append(s2box,
    el('div', { style: 'display:flex;gap:8px;margin-top:10px;flex-wrap:wrap' }, [
      s2sel,
      el('button', { class: 'btn btn-ghost mini', text: '+ Adicionar', onclick: () => { if (s2sel.value) { s2.itens.push({ tipo: 'ref', refId: s2sel.value }); s2sel.value = ''; renderS2(); } } }),
      el('button', { class: 'btn btn-ghost mini', text: '🔥 Criar oferta personalizada', onclick: () => { s2.itens.push({ tipo: 'custom', id: 'promo-' + Date.now(), nome: '', desc: '', preco: 0, precoDe: null }); renderS2(); } }),
    ]),
    saveBtn(menu));
  host.append(s2card);

  // Upsell na sacola — escolhe do cardápio (com desconto) ou oferta livre
  menu.upsell = menu.upsell || { ativo: false, titulo: 'Que tal adicionar?', itens: [] };
  const up = menu.upsell; up.itens = up.itens || [];
  const upcard = el('div', { class: 'panel-card' }, [el('h3', { text: 'Upsell (oferta na sacola)' }), el('p', { class: 'hint', text: 'Aparece na sacola antes de enviar, com 1 clique pra adicionar. Puxe um produto do cardápio (e mude o preço pra dar desconto) ou crie uma oferta livre. Ex: Água R$3, Aumentar p/ 500ml +R$5.' })]);
  const upativo = el('input', { type: 'checkbox' }); upativo.checked = !!up.ativo; upativo.addEventListener('change', () => up.ativo = upativo.checked);
  const uptit = el('input', { type: 'text', value: up.titulo || '', style: 'width:100%;text-align:left' }); uptit.addEventListener('input', () => up.titulo = uptit.value);
  upcard.append(el('div', { class: 'frow' }, [el('label', { text: 'Mostrar o upsell' }), el('label', { class: 'switch' }, [upativo, el('span')])]));
  upcard.append(el('div', { class: 'frow' }, [el('label', { text: 'Título' }), uptit]));
  const upBox = el('div');
  const renderUp = () => {
    upBox.innerHTML = '';
    if (!up.itens.length) upBox.append(el('p', { class: 'hint', text: 'Nenhuma oferta ainda. Adicione abaixo.' }));
    up.itens.forEach((it, idx) => {
      const thumb = it.foto ? el('img', { class: 'mi-thumb', src: imgUrl(it.foto, 120, 72), loading: 'lazy', decoding: 'async', onerror: function () { if (this.dataset.orig) this.replaceWith(el('div', { class: 'mi-thumb', html: '<span>🍧</span>' })); else { this.dataset.orig = '1'; this.src = it.foto; } } }) : el('div', { class: 'mi-thumb', html: '<span>🍧</span>' });
      const nome = el('input', { type: 'text', value: it.nome || '', placeholder: 'Nome da oferta', style: 'flex:1;text-align:left' }); nome.addEventListener('input', () => it.nome = nome.value);
      const preco = el('input', { type: 'number', step: '0.50', value: Number(it.preco || 0).toFixed(2), style: 'width:90px;text-align:right' }); preco.addEventListener('input', () => it.preco = parseFloat(preco.value) || 0);
      // "De" opcional: só pra riscar o preço antigo na sacola. Quem cobra é o "Por".
      const de = el('input', { type: 'number', step: '0.50', value: it.precoDe != null ? Number(it.precoDe).toFixed(2) : '', placeholder: 'De (opc.)', style: 'width:90px;text-align:right' });
      de.addEventListener('input', () => it.precoDe = de.value === '' ? null : (parseFloat(de.value) || 0));
      const rm = el('button', { class: 'btn btn-ghost mini', text: '✕', onclick: () => { up.itens.splice(idx, 1); renderUp(); } });
      upBox.append(el('div', { class: 'menu-item' }, [thumb, nome, de, preco, fotoBtn((url) => { it.foto = url; renderUp(); }), rm]));
    });
  };
  renderUp();
  const upSel = prodSelect('');
  upcard.append(upBox,
    el('div', { style: 'display:flex;gap:8px;margin-top:10px;flex-wrap:wrap' }, [
      upSel,
      el('button', { class: 'btn btn-ghost mini', text: '+ Usar do cardápio', onclick: () => {
        const p = produtos.find((x) => x.id === upSel.value);
        if (p) { up.itens.push({ id: 'up-' + Date.now(), refId: p.id, nome: p.nome, preco: p.preco, foto: (menu.FOTOS_SEED || {})[p.id] || null }); upSel.value = ''; renderUp(); }
      } }),
      el('button', { class: 'btn btn-ghost mini', text: '+ Oferta livre', onclick: () => { up.itens.push({ id: 'up-' + Date.now(), nome: '', preco: 0 }); renderUp(); } }),
    ]),
    saveBtn(menu));
  host.append(upcard);

  // Cupons de desconto
  const cupCard = el('div', { class: 'panel-card' }, [el('h3', { text: 'Cupons de desconto' }), el('p', { class: 'hint', text: 'O cliente digita o código no checkout. % desconta sobre o subtotal; R$ desconta um valor fixo. Mínimo = subtotal mínimo pra valer (0 = sem mínimo). "1ª compra": só quem nunca pediu. "1x por pessoa": qualquer cliente, mas uma vez só. Desmarque pra desativar sem apagar.' })]);
  const cupBox = el('div');
  const renderCup = () => {
    cupBox.innerHTML = '';
    if (!cupons) { cupBox.append(el('p', { class: 'hint', style: 'color:#b4231c;font-weight:700', text: 'Não consegui carregar os cupons. Atualize a página para editar.' })); return; }
    if (!cupons.length) cupBox.append(el('p', { class: 'hint', text: 'Nenhum cupom ainda. Crie abaixo.' }));
    cupons.forEach((c, idx) => {
      const cod = el('input', { type: 'text', value: c.codigo || '', placeholder: 'EX: ACAI10', style: 'flex:1;min-width:90px;text-align:left;text-transform:uppercase' });
      cod.addEventListener('input', () => c.codigo = cod.value.toUpperCase().replace(/\s/g, ''));
      const tipo = el('select', { style: 'border:1.5px solid var(--line);border-radius:10px;padding:9px' });
      [['percent', '%'], ['fixo', 'R$']].forEach(([v, t]) => { const o = el('option', { value: v, text: t }); if ((c.tipo || 'percent') === v) o.selected = true; tipo.append(o); });
      tipo.addEventListener('change', () => c.tipo = tipo.value);
      const valor = el('input', { type: 'number', step: '0.5', value: Number(c.valor || 0), placeholder: 'Valor', style: 'width:74px;text-align:right' }); valor.addEventListener('input', () => c.valor = parseFloat(valor.value) || 0);
      const minimo = el('input', { type: 'number', step: '1', value: Number(c.minimo || 0), placeholder: 'Mín', style: 'width:64px;text-align:right' }); minimo.addEventListener('input', () => c.minimo = parseFloat(minimo.value) || 0);
      const ativo = el('input', { type: 'checkbox' }); ativo.checked = c.ativo !== false; ativo.addEventListener('change', () => c.ativo = ativo.checked);
      const primeira = el('input', { type: 'checkbox' }); primeira.checked = !!c.primeiraCompra; primeira.addEventListener('change', () => c.primeiraCompra = primeira.checked);
      // "1x por pessoa" é diferente de "1ª compra": aqui o cliente antigo PODE usar,
      // mas só uma vez. Quem valida de verdade é o banco (migração 0024).
      const unico = el('input', { type: 'checkbox' }); unico.checked = !!c.usoUnico; unico.addEventListener('change', () => c.usoUnico = unico.checked);
      const rm = el('button', { class: 'btn btn-ghost mini', text: '✕', onclick: () => { cupons.splice(idx, 1); renderCup(); } });
      cupBox.append(el('div', { class: 'menu-item', style: 'flex-wrap:wrap;gap:6px' }, [
        cod, tipo, valor, el('span', { class: 'hint', style: 'margin:0', text: 'mín' }), minimo,
        el('label', { style: 'display:flex;align-items:center;gap:4px;flex:0 0 auto', title: 'Vale só na primeira compra do cliente' }, [primeira, el('span', { class: 'hint', style: 'margin:0', text: '1ª compra' })]),
        el('label', { style: 'display:flex;align-items:center;gap:4px;flex:0 0 auto', title: 'Cada cliente só pode usar esse cupom uma vez (mesmo quem já compra há tempos)' }, [unico, el('span', { class: 'hint', style: 'margin:0', text: '1x por pessoa' })]),
        el('label', { class: 'switch', style: 'flex:0 0 auto' }, [ativo, el('span')]), rm,
      ]));
    });
  };
  renderCup();
  cupCard.append(cupBox,
    el('button', { class: 'btn btn-ghost mini', style: 'margin-top:10px', text: '+ Novo cupom', onclick: () => { if (!cupons) return toast('Atualize a página para editar os cupons'); cupons.push({ codigo: '', tipo: 'percent', valor: 10, minimo: 0, ativo: true }); renderCup(); } }),
    saveBtn(menu));
  host.append(cupCard);

  // Combinados: nome, ingredientes, preço, destaque, esgotado, foto, adicionar/remover
  const combosCard = el('div', { class: 'panel-card' }, [el('h3', { text: 'Combinados' }), el('p', { class: 'hint', text: 'Edite nome e ingredientes. Estrela = TOP 5. NOVO = aparece na seção Novidades. Chave = esgotado. Valor = preço base (o tamanho soma por cima). "+ Novo" cria um combinado.' })]);
  menu.COMBOS.forEach((c) => combosCard.append(menuRow({
    id: c.id, nome: c.nome, sub: c.desc, price: c.valorBase, foto: menu.FOTOS_SEED?.[c.id],
    isDestaque: (menu.DESTAQUES || []).includes(c.id), isNovidade: (menu.NOVIDADES || []).includes(c.id), esgotado: esgot.has(c.id),
    onName: (v) => { c.nome = v; }, onDesc: (v) => { c.desc = v; },
    onPrice: (v) => { c.valorBase = v; }, onStar: () => toggleDestaque(menu, c.id), onNov: () => toggleNovidade(menu, c.id),
    onEsg: () => toggleEsg(menu, c.id), onFoto: (url) => { (menu.FOTOS_SEED = menu.FOTOS_SEED || {})[c.id] = url; if (menu.FOTOS_CARD) delete menu.FOTOS_CARD[c.id]; },
    onRemove: () => { if (confirm(`Remover "${c.nome}"?`)) { (menu.removidos = menu.removidos || []).push(c.id); menu.COMBOS = menu.COMBOS.filter((x) => x.id !== c.id); renderCardapio(); } },
  })));
  combosCard.append(el('button', { class: 'btn btn-ghost mini', style: 'margin-top:8px', text: '+ Novo combinado', onclick: () => { menu.COMBOS.push({ id: 'combo-' + Date.now(), nome: 'Novo combinado', desc: '', valorBase: 10 }); renderCardapio(); } }));
  combosCard.append(saveBtn(menu));
  host.append(combosCard);

  // Recipientes (tamanhos): nome do recipiente + ml + preço, adicionar/remover tamanho
  const recCard = el('div', { class: 'panel-card' }, [el('h3', { text: 'Tamanhos (Monte e Combinados)' }), el('p', { class: 'hint', text: 'Nome do recipiente, e o ml + preço de cada tamanho. Mudar o ml muda o nome que o cliente vê (ex: "Copo 500ml"). "+ Adicionar tamanho" cria; ✕ remove. Deixe ao menos 1 tamanho.' })]);
  menu.RECIPIENTES.forEach((r) => {
    const nomeInp = el('input', { class: 'mi-edit', type: 'text', value: r.nome || '', placeholder: 'Nome (ex: Copo)', style: 'font-weight:800;max-width:170px;margin-top:12px' });
    nomeInp.addEventListener('input', () => { r.nome = nomeInp.value; });
    recCard.append(nomeInp);
    r.tamanhos.forEach((t) => {
      const ml = el('input', { type: 'number', step: '50', min: '0', value: t.ml, style: 'width:84px;text-align:right' });
      ml.addEventListener('input', () => { t.ml = parseInt(ml.value, 10) || 0; });
      const preco = el('input', { class: 'price', type: 'number', step: '0.50', value: Number(t.preco).toFixed(2) });
      preco.addEventListener('input', () => { t.preco = parseFloat(preco.value) || 0; });
      const rm = el('button', { class: 'btn btn-ghost mini', title: 'Remover tamanho', text: '✕', onclick: () => {
        if (r.tamanhos.length <= 1) return toast('Deixe pelo menos 1 tamanho.');
        if (confirm(`Remover ${r.nome} ${t.ml}ml?`)) { r.tamanhos = r.tamanhos.filter((x) => x.id !== t.id); renderCardapio(); }
      } });
      recCard.append(el('div', { class: 'menu-item' }, [
        el('div', { class: 'mi-name' }, el('span', { text: 'Tamanho' })),
        ml, el('span', { class: 'hint', style: 'margin:0', text: 'ml' }), preco, rm,
      ]));
    });
    recCard.append(el('button', { class: 'btn btn-ghost mini', style: 'margin:4px 0 6px', text: '+ Adicionar tamanho em ' + (r.nome || 'recipiente'), onclick: () => { r.tamanhos.push({ id: r.id + '-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6), ml: 300, preco: 15 }); renderCardapio(); } }));
  });
  recCard.append(saveBtn(menu));
  host.append(recCard);

  // Bases do açaí: nome + esgotado (some do cardápio) + adicionar/remover
  const basesCard = el('div', { class: 'panel-card' }, [el('h3', { text: 'Bases do açaí' }), el('p', { class: 'hint', text: 'As bases que o cliente escolhe (inclusas no preço). A chave 🔑 marca como ESGOTADA e some do cardápio. "+ Adicionar base" cria uma nova. A base padrão (Açaí) não pode ser removida.' })]);
  (menu.BASES || []).forEach((b) => basesCard.append(menuRow({
    id: b.id, nome: b.nome, esgotado: esgot.has(b.id), simple: true, noStar: true,
    onName: (v) => { b.nome = v; },
    onEsg: () => toggleEsg(menu, b.id),
    onRemove: b.padrao ? null : () => { if (confirm(`Remover a base "${b.nome}"?`)) { (menu.removidos = menu.removidos || []).push(b.id); menu.BASES = menu.BASES.filter((x) => x.id !== b.id); renderCardapio(); } },
  })));
  basesCard.append(el('button', { class: 'btn btn-ghost mini', style: 'margin-top:8px', text: '+ Adicionar base', onclick: () => { (menu.BASES = menu.BASES || []).push({ id: 'base-' + Date.now(), nome: 'Nova base' }); renderCardapio(); } }));
  basesCard.append(saveBtn(menu));
  host.append(basesCard);

  // Acompanhamentos: nome, preço, esgotado, adicionar/remover por grupo
  const acCard = el('div', { class: 'panel-card' }, [el('h3', { text: 'Acompanhamentos' }), el('p', { class: 'hint', text: 'Edite nome e preço de cada acompanhamento. "+ Adicionar" cria um novo no grupo.' })]);
  menu.ACOMPANHAMENTOS.forEach((g) => {
    acCard.append(el('div', { style: 'font-weight:800;margin-top:10px', text: g.nome }));
    g.itens.forEach((it) => acCard.append(menuRow({ id: it.id, nome: it.nome, price: it.preco, esgotado: esgot.has(it.id), onName: (v) => { it.nome = v; }, onPrice: (v) => { it.preco = v; }, onEsg: () => toggleEsg(menu, it.id), noStar: true, onRemove: () => { if (confirm(`Remover "${it.nome}"?`)) { (menu.removidos = menu.removidos || []).push(it.id); g.itens = g.itens.filter((x) => x.id !== it.id); renderCardapio(); } } })));
    acCard.append(el('button', { class: 'btn btn-ghost mini', style: 'margin:4px 0 6px', text: '+ Adicionar em ' + g.nome, onclick: () => { g.itens.push({ id: g.id + '-' + Date.now(), nome: 'Novo item', preco: 3 }); renderCardapio(); } }));
  });
  acCard.append(saveBtn(menu));
  host.append(acCard);

  // Frapê e Milk Shake: nome e descrição editáveis (ex: "Cremoso, escolha o sabor")
  menu.FRAPE = menu.FRAPE || {}; menu.MILKSHAKE = menu.MILKSHAKE || {};
  const espNomeCard = el('div', { class: 'panel-card' }, [el('h3', { text: 'Frapê e Milk Shake' }), el('p', { class: 'hint', text: 'Nome e descrição que aparecem no cardápio.' })]);
  [['FRAPE', 'Frapê'], ['MILKSHAKE', 'Milk Shake']].forEach(([k]) => espNomeCard.append(menuRow({ id: k, nome: menu[k].nome, sub: menu[k].desc, onName: (v) => { menu[k].nome = v; }, onDesc: (v) => { menu[k].desc = v; }, noStar: true, simple: true })));
  espNomeCard.append(saveBtn(menu));
  host.append(espNomeCard);

  // Textos e exemplos que aparecem nos modais do cliente
  menu.textos = menu.textos || {};
  const txtCard = el('div', { class: 'panel-card' }, [el('h3', { text: 'Textos do cardápio' }), el('p', { class: 'hint', text: 'As mensagens e exemplos que o cliente vê nos modais. Edite do jeito que preferir.' })]);
  const txtRow = (label, key, ph) => { const i = el('input', { type: 'text', value: menu.textos[key] || '', placeholder: ph || '', style: 'width:100%;text-align:left' }); i.addEventListener('input', () => menu.textos[key] = i.value); return el('div', { class: 'frow', style: 'flex-direction:column;align-items:stretch;gap:4px' }, [el('label', { text: label }), i]); };
  txtCard.append(
    txtRow('Embaixo do "Monte Seu Açaí"', 'monteDesc', SEED.TEXTOS.monteDesc),
    txtRow('Embaixo de "Base"', 'baseDesc', SEED.TEXTOS.baseDesc),
    txtRow('Embaixo de "Turbine / Adicione acompanhamentos"', 'turbineDesc', SEED.TEXTOS.turbineDesc),
    txtRow('Embaixo de "Sabores" (Milk Shake) — use {valor} pro preço do sabor extra', 'msSaboresDesc', SEED.TEXTOS.msSaboresDesc),
    txtRow('Embaixo de "Bolas de sorvete" (Petit/Brownie) — use {valor} pro preço da bola extra', 'bolasDesc', SEED.TEXTOS.bolasDesc),
    txtRow('Exemplo embaixo de "Observação"', 'obsExemplo', SEED.TEXTOS.obsExemplo),
    txtRow('Texto cinza dentro do campo de observação', 'obsPlaceholder', SEED.TEXTOS.obsPlaceholder),
    saveBtn(menu),
  );
  host.append(txtCard);

  // Mensagens de WhatsApp usadas na aba Clientes (CRM)
  const waCard = el('div', { class: 'panel-card' }, [
    el('h3', { text: 'Mensagens de WhatsApp (Clientes)' }),
    el('p', { class: 'hint', text: 'O texto que já vem pronto ao clicar no WhatsApp na aba Clientes. Use {nome} pro primeiro nome do cliente e {loja} pro nome da loja.' }),
  ]);
  const waRow = (label, key, def) => {
    const t = el('textarea', { rows: 3, style: 'width:100%;text-align:left;resize:vertical' });
    t.value = menu.textos[key] || def || '';
    t.addEventListener('input', () => menu.textos[key] = t.value);
    return el('div', { class: 'frow', style: 'flex-direction:column;align-items:stretch;gap:4px' }, [el('label', { text: label }), t]);
  };
  waCard.append(
    waRow('Cliente sumido (sem pedir há um tempo)', 'waInativo', SEED.TEXTOS.waInativo),
    waRow('Abandonou o carrinho (entrou no checkout e não finalizou)', 'waAbandono', SEED.TEXTOS.waAbandono),
    saveBtn(menu),
  );
  host.append(waCard);

  // Simples (saladas, diversos, bebidas): nome, descrição, preço, foto, adicionar/remover
  [['SALADAS', 'Saladas'], ['SOBREMESAS', 'Diversos'], ['BEBIDAS', 'Bebidas']].forEach(([k, label]) => {
    const card = el('div', { class: 'panel-card' }, [el('h3', { text: label }), el('p', { class: 'hint', text: 'Edite nome, descrição e preço. "+ Adicionar" cria um item.' })]);
    menu[k].forEach((p) => {
      card.append(menuRow({ id: p.id, nome: p.nome, sub: p.desc, price: p.preco, foto: menu.FOTOS_SEED?.[p.id], esgotado: esgot.has(p.id), onName: (v) => { p.nome = v; }, onDesc: (v) => { p.desc = v; }, onPrice: (v) => { p.preco = v; }, onFoto: (url) => { (menu.FOTOS_SEED = menu.FOTOS_SEED || {})[p.id] = url; if (menu.FOTOS_CARD) delete menu.FOTOS_CARD[p.id]; }, onEsg: () => toggleEsg(menu, p.id), noStar: true, onRemove: () => { if (confirm(`Remover "${p.nome}"?`)) { (menu.removidos = menu.removidos || []).push(p.id); menu[k] = menu[k].filter((x) => x.id !== p.id); renderCardapio(); } } }));
      if (k === 'BEBIDAS') card.append(tiposEditor(p));
    });
    card.append(el('button', { class: 'btn btn-ghost mini', style: 'margin-top:8px', text: '+ Adicionar', onclick: () => { menu[k].push({ id: k.toLowerCase() + '-' + Date.now(), nome: 'Novo item', desc: '', preco: 5, ...(k === 'SALADAS' ? { acomp: true } : {}) }); renderCardapio(); } }));
    card.append(saveBtn(menu));
    host.append(card);
  });
}

function menuRow({ id, nome, sub, price, foto, isDestaque, isNovidade, onNov, esgotado, onPrice, onStar, onEsg, onFoto, onName, onDesc, onRemove, simple, noStar }) {
  const priceInput = price == null ? null : el('input', { class: 'price', type: 'number', step: '0.50', value: Number(price).toFixed(2) });
  if (priceInput) priceInput.addEventListener('input', () => onPrice(parseFloat(priceInput.value) || 0));
  // Nome: editável quando onName é passado; senão texto.
  let nameEl;
  if (onName) { const i = el('input', { class: 'mi-edit', type: 'text', value: nome || '', placeholder: 'Nome do item' }); i.addEventListener('input', () => onName(i.value)); nameEl = i; }
  else nameEl = el('span', { text: nome });
  // Descrição: editável quando onDesc é passado; senão small (se houver).
  let descEl = null;
  if (onDesc) { const d = el('input', { class: 'mi-edit mi-desc', type: 'text', value: sub || '', placeholder: 'Descrição / ingredientes' }); d.addEventListener('input', () => onDesc(d.value)); descEl = d; }
  else if (sub) descEl = el('small', { text: sub });
  const row = el('div', { class: 'menu-item' + (onName ? ' mi-editavel' : '') }, [
    !simple ? (foto ? el('img', { class: 'mi-thumb', src: imgUrl(foto, 120, 72), loading: 'lazy', decoding: 'async', onerror: function () { if (this.dataset.orig) this.replaceWith(el('div', { class: 'mi-thumb', html: '<span>🍧</span>' })); else { this.dataset.orig = '1'; this.src = foto; } } }) : el('div', { class: 'mi-thumb', html: '<span>🍧</span>' })) : null,
    el('div', { class: 'mi-name' }, [nameEl, descEl]),
    !noStar && !simple ? starEl(isDestaque, onStar) : null,
    onNov ? novEl(isNovidade, onNov) : null,
    priceInput,
    onFoto ? fotoBtn(onFoto) : null,
    onEsg ? esgSwitch(esgotado, onEsg) : null,
    onRemove ? el('button', { class: 'btn btn-ghost mini', title: 'Remover', text: '✕', onclick: () => onRemove() }) : null,
  ]);
  return row;
}
// Editor de sabores de uma bebida (ex: Coca, Guaraná). O cliente escolhe 1 ao adicionar.
function tiposEditor(p) {
  const wrap = el('div', { class: 'tipos-editor' });
  const render = () => {
    wrap.innerHTML = '';
    p.tipos = p.tipos || [];
    const chips = el('div', { class: 'tipos-chips' }, p.tipos.map((nome, i) => el('span', { class: 'tipo-chip' }, [
      el('span', { text: nome }),
      el('button', { class: 'tipo-x', type: 'button', text: '✕', title: 'Remover sabor', onclick: () => { p.tipos.splice(i, 1); render(); } }),
    ])));
    const inp = el('input', { class: 'mi-edit', type: 'text', placeholder: 'Ex: Coca-Cola, Guaraná...' });
    const addTipo = () => { const v = inp.value.trim(); if (!v) return; (p.tipos = p.tipos || []).push(v); inp.value = ''; render(); inp.focus(); };
    inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); addTipo(); } });
    wrap.append(
      el('div', { class: 'hint', style: 'margin:2px 0', text: p.tipos.length ? 'Sabores (o cliente escolhe 1):' : 'Sem sabores. Adicione p/ o cliente escolher (ex: Coca, Guaraná).' }),
      chips,
      el('div', { class: 'tipos-add' }, [inp, el('button', { class: 'btn btn-ghost mini', type: 'button', text: '+ Sabor', onclick: addTipo })]),
    );
  };
  render();
  return wrap;
}
function novEl(on, cb) { const s = el('span', { class: 'nov' + (on ? ' on' : ''), text: 'NOVO', title: 'Mostrar na seção Novidades' }); s.addEventListener('click', () => { const nowOn = cb(); s.classList.toggle('on', nowOn); }); return s; }
function starEl(on, cb) { const s = el('span', { class: 'star' + (on ? ' on' : ''), text: '★' }); s.addEventListener('click', () => { const nowOn = cb(); s.classList.toggle('on', nowOn); }); return s; }
function esgSwitch(on, cb) { const inp = el('input', { type: 'checkbox' }); inp.checked = !on; const lbl = el('label', { class: 'switch', title: 'Disponível' }, [inp, el('span')]); inp.addEventListener('change', () => cb()); return lbl; }
// Comprime/redimensiona no navegador antes de subir (sem perda visível, deixa o site leve)
async function compressImage(file, maxDim = 1080, quality = 0.85) {
  if (!file.type || !file.type.startsWith('image/')) return { blob: file, jpg: false };
  try {
    const bmp = await loadBitmap(file);
    let width = bmp.naturalWidth || bmp.width, height = bmp.naturalHeight || bmp.height;
    if (!width || !height) throw new Error('sem dimensao');
    if (Math.max(width, height) > maxDim) { const s = maxDim / Math.max(width, height); width = Math.round(width * s); height = Math.round(height * s); }
    const c = document.createElement('canvas'); c.width = width; c.height = height;
    c.getContext('2d').drawImage(bmp, 0, 0, width, height);
    const blob = await new Promise((res) => c.toBlob(res, 'image/jpeg', quality));
    return blob && blob.size < file.size ? { blob, jpg: true } : { blob: file, jpg: false };
  } catch { return { blob: file, jpg: false }; }
}
// Decodifica o arquivo via createImageBitmap; se falhar (alguns PNG/HEIC), cai pro <img>.
function loadBitmap(file) {
  if (window.createImageBitmap) return createImageBitmap(file).catch(() => imgDecode(file));
  return imgDecode(file);
}
function imgDecode(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const im = new Image();
    im.onload = () => { URL.revokeObjectURL(url); resolve(im); };
    im.onerror = () => { URL.revokeObjectURL(url); reject(new Error('decode')); };
    im.src = url;
  });
}

function fotoBtn(cb) {
  const file = el('input', { type: 'file', accept: 'image/*', style: 'display:none' });
  const b = el('button', { class: 'btn btn-ghost mini', text: '📷' });
  b.addEventListener('click', () => file.click());
  file.addEventListener('change', async () => {
    const f = file.files[0]; if (!f) return; b.textContent = '...';
    try {
      const { blob, jpg } = await compressImage(f);
      const base = (f.name.replace(/\.[^.]+$/, '') || 'foto').replace(/[^\w]/g, '').slice(0, 30) || 'foto';
      const ext = jpg ? 'jpg' : (f.name.split('.').pop() || 'jpg');
      const path = `${STORE_SLUG}/${Date.now()}-${base}.${ext}`;
      const { error } = await client.storage.from('fotos').upload(path, blob, { upsert: true, cacheControl: '31536000', contentType: jpg ? 'image/jpeg' : f.type });
      if (error) throw error;
      const { data } = client.storage.from('fotos').getPublicUrl(path);
      cb(data.publicUrl); b.textContent = '✓';
    } catch (e) { toast('Erro no upload'); b.textContent = '📷'; }
  });
  b.append(file); return b;
}
function toggleNovidade(menu, id) { menu.NOVIDADES = menu.NOVIDADES || []; const i = menu.NOVIDADES.indexOf(id); if (i >= 0) menu.NOVIDADES.splice(i, 1); else menu.NOVIDADES.push(id); return menu.NOVIDADES.includes(id); }
function toggleDestaque(menu, id) { menu.DESTAQUES = menu.DESTAQUES || []; const i = menu.DESTAQUES.indexOf(id); if (i >= 0) menu.DESTAQUES.splice(i, 1); else menu.DESTAQUES.push(id); return menu.DESTAQUES.includes(id); }
function toggleEsg(menu, id) { menu.esgotados = menu.esgotados || []; const i = menu.esgotados.indexOf(id); if (i >= 0) menu.esgotados.splice(i, 1); else menu.esgotados.push(id); return menu.esgotados.includes(id); }
function saveBtn(menu) { return el('button', { class: 'btn btn-primary', style: 'margin-top:14px', text: 'Salvar alterações', onclick: (e) => { e.target.disabled = true; saveMenu(menu).then(() => { e.target.disabled = false; }); } }); }

// ---------------------------------------------------------------- Configurações
function currentSettings() { return cfg.settings || SEED.SETTINGS; }
function renderConfig() {
  const host = document.getElementById('tabContent'); host.innerHTML = '';
  const s = JSON.parse(JSON.stringify(currentSettings()));
  const numRow = (label, val, on, step = '1') => { const i = el('input', { type: 'number', step, value: val }); i.addEventListener('input', () => on(parseFloat(i.value) || 0)); return el('div', { class: 'frow' }, [el('label', { text: label }), i]); };

  const ops = el('div', { class: 'panel-card' }, [el('h3', { text: 'Entrega e tempo' }), el('p', { class: 'hint', text: 'Tudo aqui reflete na hora pro cliente.' }),
    numRow('Taxa de entrega (R$)', s.taxaEntrega, (v) => s.taxaEntrega = v, '0.50'),
    numRow('Pedido mínimo (R$, 0 = sem)', s.pedidoMinimo, (v) => s.pedidoMinimo = v, '1'),
    numRow('Tempo retirada (min)', s.retiradaMinutos, (v) => s.retiradaMinutos = v),
    numRow('Tempo base mínimo (min)', s.tempoBaseMin, (v) => s.tempoBaseMin = v),
    numRow('Tempo base máximo (min)', s.tempoBaseMax, (v) => s.tempoBaseMax = v),
    numRow('Acrescentar (min)', s.tempoIncrementoMin, (v) => s.tempoIncrementoMin = v),
    numRow('A cada quantos pedidos abertos', s.tempoIncrementoCadaPedidos, (v) => s.tempoIncrementoCadaPedidos = v),
    numRow('Retirada: acrescentar (min)', s.retiradaIncrementoMin || 0, (v) => s.retiradaIncrementoMin = v),
    numRow('Retirada: a cada quantos pedidos', s.retiradaIncrementoCadaPedidos || 10, (v) => s.retiradaIncrementoCadaPedidos = v),
  ]);

  // Taxa por bairro (exceções) — o resto usa a taxa de entrega padrão acima
  s.taxasBairro = Array.isArray(s.taxasBairro) ? s.taxasBairro : [];
  const bairroCard = el('div', { class: 'panel-card' }, [el('h3', { text: 'Taxa por bairro (exceções)' }), el('p', { class: 'hint', text: 'A entrega usa a taxa padrão acima. Aqui você cadastra SÓ os bairros com valor diferente (ex: Esplanada R$ 12). O cliente digita o bairro e o sistema reconhece, mesmo com erro de digitação.' })]);
  const bairroBox = el('div');
  const renderBairros = () => {
    bairroBox.innerHTML = '';
    if (!s.taxasBairro.length) bairroBox.append(el('p', { class: 'hint', text: 'Nenhuma exceção. Todos os bairros pagam a taxa padrão.' }));
    s.taxasBairro.forEach((b, idx) => {
      const nome = el('input', { type: 'text', value: b.bairro || '', placeholder: 'Bairro (ex: Esplanada)', style: 'flex:1;min-width:120px;text-align:left' });
      nome.addEventListener('input', () => b.bairro = nome.value);
      const tx = el('input', { type: 'number', step: '0.50', value: Number(b.taxa ?? 0).toFixed(2), style: 'width:90px;text-align:right' });
      tx.addEventListener('input', () => b.taxa = parseFloat(tx.value) || 0);
      const rm = el('button', { class: 'btn btn-ghost mini', title: 'Remover', text: '✕', onclick: () => { s.taxasBairro.splice(idx, 1); renderBairros(); } });
      bairroBox.append(el('div', { class: 'menu-item', style: 'gap:8px' }, [nome, el('span', { class: 'hint', style: 'margin:0', text: 'R$' }), tx, rm]));
    });
  };
  renderBairros();
  bairroCard.append(bairroBox, el('button', { class: 'btn btn-ghost mini', style: 'margin-top:10px', text: '+ Adicionar bairro', onclick: () => { s.taxasBairro.push({ bairro: '', taxa: 12 }); renderBairros(); } }));

  const pays = el('div', { class: 'panel-card' }, [el('h3', { text: 'Formas de pagamento (na entrega)' })]);
  [['pix', 'PIX'], ['cartao', 'Cartão'], ['dinheiro', 'Dinheiro']].forEach(([id, label]) => {
    const inp = el('input', { type: 'checkbox' }); inp.checked = (s.pagamentos || []).includes(id);
    inp.addEventListener('change', () => { s.pagamentos = s.pagamentos || []; inp.checked ? (s.pagamentos.includes(id) || s.pagamentos.push(id)) : (s.pagamentos = s.pagamentos.filter((x) => x !== id)); });
    pays.append(el('div', { class: 'frow' }, [el('label', { text: label }), el('label', { class: 'switch' }, [inp, el('span')])]));
  });

  const dias = ['Domingo', 'Segunda', 'Terça', 'Quarta', 'Quinta', 'Sexta', 'Sábado'];
  const hours = el('div', { class: 'panel-card' }, [el('h3', { text: 'Horário de funcionamento' }), el('p', { class: 'hint', text: 'Fora do horário o cliente navega mas não finaliza.' })]);
  s.horarios = s.horarios || {};
  dias.forEach((d, i) => {
    const h = s.horarios[i] || { abre: '15:00', fecha: '23:00' };
    const aberto = el('input', { type: 'checkbox' }); aberto.checked = !!s.horarios[i];
    const abre = el('input', { type: 'time', value: h.abre }); const fecha = el('input', { type: 'time', value: h.fecha });
    const apply = () => { s.horarios[i] = aberto.checked ? { abre: abre.value, fecha: fecha.value } : null; };
    [aberto, abre, fecha].forEach((x) => x.addEventListener('change', apply));
    hours.append(el('div', { class: 'frow' }, [el('label', { text: d }), el('label', { class: 'switch' }, [aberto, el('span')]), abre, el('span', { text: 'às' }), fecha]));
  });

  // Horários especiais: a data vale no lugar do dia da semana, no site e na Íaça, e volta ao normal sozinha.
  const hojeSP = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date());
  s.horariosEspeciais = (Array.isArray(s.horariosEspeciais) ? s.horariosEspeciais : []).filter((x) => x && x.data >= hojeSP).sort((a, b) => a.data.localeCompare(b.data));
  const espCard = el('div', { class: 'panel-card' }, [el('h3', { text: '🎄 Horários especiais (Natal, Ano Novo, feriado)' }), el('p', { class: 'hint', text: 'Cadastre só os dias diferentes. Vale no site e na Íaça, que avisa os clientes, e no dia seguinte volta ao normal sozinho. O iFood é separado: mude no aplicativo dele.' })]);
  const espBox = el('div');
  const renderEsp = () => {
    espBox.innerHTML = '';
    if (!s.horariosEspeciais.length) espBox.append(el('p', { class: 'hint', text: 'Nenhuma data especial. A loja segue o horário da semana.' }));
    s.horariosEspeciais.forEach((x, idx) => {
      const data = el('input', { type: 'date', value: x.data || '', min: hojeSP }); data.addEventListener('change', () => { x.data = data.value; });
      const abre = el('input', { type: 'time', value: x.abre || '14:30' }), fecha = el('input', { type: 'time', value: x.fecha || '22:30' });
      const aberto = el('input', { type: 'checkbox' }); aberto.checked = !x.fechado;
      const estado = el('span', { class: 'hint', style: 'margin:0;min-width:70px' });
      const apply = () => { x.fechado = !aberto.checked; x.abre = abre.value; x.fecha = fecha.value; abre.disabled = fecha.disabled = x.fechado; estado.textContent = x.fechado ? 'Fechado' : 'Aberto'; };
      [aberto, abre, fecha].forEach((i) => i.addEventListener('change', apply)); apply();
      const rm = el('button', { class: 'btn btn-ghost mini', title: 'Remover', text: '✕', onclick: () => { s.horariosEspeciais.splice(idx, 1); renderEsp(); } });
      espBox.append(el('div', { class: 'frow', style: 'flex-wrap:wrap' }, [data, el('label', { class: 'switch', style: 'flex:none' }, [aberto, el('span')]), estado, abre, el('span', { text: 'às' }), fecha, rm]));
    });
  };
  renderEsp();
  espCard.append(espBox, el('button', { class: 'btn btn-ghost mini', style: 'margin-top:10px', text: '+ Adicionar data', onclick: () => { s.horariosEspeciais.push({ data: '', fechado: false, abre: '14:30', fecha: '22:30' }); renderEsp(); } }));

  // Mensagem do dia: vai no fechamento de todo pedido que a Íaça finaliza, antes do "Muito obrigada pela preferência".
  s.mensagensDoDia = { ...(s.mensagensDoDia || {}) };
  const msgCard = el('div', { class: 'panel-card' }, [el('h3', { text: '🙏 Mensagem do dia (Íaça)' }), el('p', { class: 'hint', text: 'A Íaça manda a mensagem do dia ao finalizar o pedido, antes do "Muito obrigada pela preferência". Troque quando quiser. Dia em branco: ela usa uma bênção curta.' })]);
  [1, 2, 3, 4, 5, 6, 0].forEach((i) => {
    const ta = el('textarea', { rows: '5', maxlength: '900', placeholder: `Mensagem de ${dias[i].toLowerCase()}`, style: 'width:100%;border:2px solid var(--line);border-radius:12px;padding:10px;font:inherit;font-size:.88rem;resize:vertical' });
    ta.value = s.mensagensDoDia[i] || ''; ta.addEventListener('input', () => { s.mensagensDoDia[i] = ta.value; });
    msgCard.append(el('div', { style: 'padding:8px 0' }, [el('label', { style: 'display:block;font-weight:700;font-size:.9rem;margin-bottom:5px', text: dias[i] + (new Date().getDay() === i ? ' (hoje)' : '') }), ta]));
  });

  // PDV: a aba onde a equipe lança o que fechou à mão. Aparece para o dono e para a operação.
  // salva ao tocar, em cima do que está salvo AGORA: a cópia deste computador pode ser velha
  const pdvOn = el('input', { type: 'checkbox' }); pdvOn.checked = !!s.pdv;
  pdvOn.addEventListener('change', async () => {
    const { data: agora } = await client.from('store_config').select('settings').eq('store_slug', STORE_SLUG).maybeSingle();
    const saved = { ...(agora?.settings || currentSettings()), pdv: pdvOn.checked };
    const { error } = await client.from('store_config').upsert({ store_slug: STORE_SLUG, settings: saved, updated_at: new Date().toISOString() });
    if (error) { pdvOn.checked = !pdvOn.checked; return toast('Erro ao salvar'); }
    cfg.settings = saved; toast(saved.pdv ? 'Aba PDV ligada' : 'Aba PDV desligada'); renderApp();
  });
  const pdvCard = el('div', { class: 'panel-card' }, [el('h3', { text: 'PDV' }), el('p', { class: 'hint', text: 'Mostra a aba PDV, para a equipe lançar o pedido que fechou no balcão, no telefone ou no WhatsApp. Entra na mesma numeração, já aceito, imprime e conta no relatório. Só lança no computador da impressora. Salva ao tocar. Nos computadores que já estão com o painel aberto, aperte F5.' }), el('div', { class: 'frow' }, [el('label', { text: 'Mostrar a aba PDV' }), el('label', { class: 'switch', style: 'flex:none' }, [pdvOn, el('span')])])]);

  const save = el('button', { class: 'btn btn-primary', style: 'margin:6px 0 30px', text: 'Salvar configurações', onclick: async (e) => {
    const semData = s.horariosEspeciais.some((x) => !x.data), repetida = new Set(s.horariosEspeciais.map((x) => x.data)).size !== s.horariosEspeciais.length;
    if (semData || repetida) return toast(semData ? 'Escolha a data do horário especial' : 'Tem data repetida nos horários especiais');
    if (s.horariosEspeciais.some((x) => !x.fechado && (!x.abre || !x.fecha))) return toast('Falta a hora de abrir ou de fechar no horário especial');
    e.target.disabled = true;
    // Preserva o status manual (controlado na aba Pedidos) pra este Salvar não sobrescrever.
    // E a cópia deste computador pode ser velha: o status e a aba PDV valem como estão no banco agora.
    const { data: agora } = await client.from('store_config').select('settings').eq('store_slug', STORE_SLUG).maybeSingle();
    const fresh = agora?.settings || currentSettings();
    const settings = { ...s, statusManual: fresh.statusManual, statusManualDia: fresh.statusManualDia, pdv: fresh.pdv, pdvMinutos: fresh.pdvMinutos };
    const { error } = await client.from('store_config').upsert({ store_slug: STORE_SLUG, settings, updated_at: new Date().toISOString() });
    if (error) { toast('Erro ao salvar'); e.target.disabled = false; return; }
    cfg.settings = settings; toast('Configurações salvas. Já valem pro cliente.'); e.target.disabled = false;
  } });

  host.append(pdvCard, ops, bairroCard, pays, hours, espCard, msgCard, save, capiCard(), capiLogCard());
}

// ---- Meta CAPI: pixel + token (mascarado) + versão + test code COM VALIDADE ----
// O token entra e nunca mais sai: capi_token_set grava, capi_config_get só devolve
// a máscara. Quem lê o token de verdade é só a Netlify Function (service key).
function capiCard() {
  const card = el('div', { class: 'panel-card' }, [
    el('h3', { text: 'Meta CAPI (eventos pelo servidor)' }),
    el('p', { class: 'hint', text: 'O nosso servidor manda a compra direto pro Meta, pelo nosso domínio (não depende do navegador do cliente nem do Stape). O token fica guardado no banco e nunca é exibido de volta.' }),
  ]);
  const box = el('div', {}, el('p', { class: 'hint', text: 'Carregando...' }));
  card.append(box);

  const load = async () => {
    box.innerHTML = '';
    const { data, error } = await client.rpc('capi_config_get', { p_store: STORE_SLUG });
    if (error) { box.append(el('p', { class: 'hint', style: 'color:var(--danger)', text: 'Erro ao ler: ' + error.message + ' — você rodou a migração 0022?' })); return; }
    const c = (Array.isArray(data) ? data[0] : data) || {};

    const pixel = el('input', { type: 'text', value: c.pixel_id || '', placeholder: '629750955135545' });
    const ver = el('input', { type: 'text', value: c.graph_api_version || 'v21.0', placeholder: 'v21.0' });
    const testCode = el('input', { type: 'text', value: c.test_event_code || '', placeholder: 'TEST12345 (da aba Testar Eventos)' });
    const horas = el('select', { class: 'crm-select' });
    [[0, 'desligado'], [1, '1 hora'], [6, '6 horas'], [24, '24 horas'], [72, '72 horas']].forEach(([v, t]) => horas.append(el('option', { value: String(v), text: t })));

    // Token: mostra só a máscara; "Trocar token" abre o campo pra colar um novo.
    const tokenWrap = el('div');
    const renderToken = (trocando) => {
      tokenWrap.innerHTML = '';
      if (c.token_mask && !trocando) {
        tokenWrap.append(el('div', { class: 'frow' }, [el('label', { text: 'Token do CAPI' }), el('div', { style: 'display:flex;gap:8px;align-items:center' }, [
          el('span', { class: 'pill', text: c.token_mask }),
          el('button', { class: 'btn btn-ghost mini', text: 'Trocar token', onclick: () => renderToken(true) }),
        ])]));
        return;
      }
      const inp = el('input', { type: 'password', placeholder: 'cole o token do Meta aqui' });
      tokenWrap.append(el('div', { class: 'frow' }, [el('label', { text: 'Token do CAPI' }), el('div', { style: 'display:flex;gap:8px' }, [
        inp,
        el('button', { class: 'btn btn-primary mini', text: 'Salvar token', onclick: async (e) => {
          if (!inp.value.trim()) return toast('Cole o token primeiro');
          e.target.disabled = true;
          const { error: err } = await client.rpc('capi_token_set', { p_store: STORE_SLUG, p_token: inp.value.trim() });
          if (err) { toast('Erro: ' + err.message); e.target.disabled = false; return; }
          toast('Token salvo com segurança'); load();
        } }),
      ])]));
    };
    renderToken(false);

    const status = el('div');
    if (c.test_ativo) status.append(el('p', { class: 'hint', style: 'color:var(--amarelo-dark);font-weight:700', text: '⚠️ Modo TESTE ativo até ' + new Date(c.test_expira_em).toLocaleString('pt-BR') + ' — depois disso desliga sozinho (nenhum evento fica preso no teste).' }));
    const resultado = el('div');

    const salvar = async () => {
      const { error: err } = await client.rpc('capi_config_set', { p_store: STORE_SLUG, p_pixel: pixel.value.trim(), p_version: ver.value.trim(), p_test_code: testCode.value.trim(), p_test_horas: Number(horas.value) || 0 });
      if (err) { toast('Erro: ' + err.message); return false; }
      return true;
    };

    box.append(
      el('div', { class: 'frow' }, [el('label', { text: 'Pixel ID' }), pixel]),
      tokenWrap,
      el('div', { class: 'frow' }, [el('label', { text: 'Versão da API' }), ver]),
      el('div', { class: 'frow' }, [el('label', { text: 'Test code (Testar Eventos)' }), testCode]),
      el('div', { class: 'frow' }, [el('label', { text: 'Ligar teste por' }), horas]),
      status,
      el('div', { style: 'display:flex;gap:8px;margin-top:12px;flex-wrap:wrap' }, [
        el('button', { class: 'btn btn-primary', text: 'Salvar', onclick: async (e) => { e.target.disabled = true; if (await salvar()) { toast('Salvo'); load(); } else e.target.disabled = false; } }),
        el('button', { class: 'btn btn-ghost', text: '🧪 Salvar e testar conexão', onclick: async (e) => {
          e.target.disabled = true; resultado.innerHTML = '';
          if (!(await salvar())) { e.target.disabled = false; return; }
          try {
            const r = await fetch('/.netlify/functions/capi', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ store: STORE_SLUG, teste: true, event_source_url: location.origin + '/' }) });
            const j = await r.json().catch(() => ({}));
            resultado.append(el('p', { class: 'hint', style: 'font-weight:700;color:' + (r.ok ? 'var(--ok)' : 'var(--danger)'), text: r.ok ? '✓ O Meta recebeu o evento de teste. Confere na aba Testar Eventos do Gerenciador.' : '✗ Falhou: ' + JSON.stringify(j.meta || j.error || j).slice(0, 300) }));
          } catch (err) { resultado.append(el('p', { class: 'hint', style: 'color:var(--danger)', text: '✗ Não consegui chamar a Function: ' + err.message })); }
          e.target.disabled = false;
        } }),
      ]),
      resultado,
    );
  };
  load();
  return card;
}

// ---- Recibo de entrega: o que saiu pro Meta e o que ele respondeu ----
function capiLogCard() {
  const card = el('div', { class: 'panel-card' }, [
    el('h3', { text: 'Eventos enviados (recibo)' }),
    el('p', { class: 'hint', text: 'O que o nosso servidor mandou pro Meta e o que ele respondeu. É aqui que aparece o erro quando algo falha.' }),
  ]);
  const box = el('div', {}, el('p', { class: 'hint', text: 'Carregando...' }));
  card.append(box);
  (async () => {
    const { data, error } = await client.from('capi_log').select('*').eq('store_slug', STORE_SLUG).order('criado_em', { ascending: false }).limit(20);
    box.innerHTML = '';
    if (error) { box.append(el('p', { class: 'hint', text: 'Erro: ' + error.message + ' — rodou a migração 0022?' })); return; }
    if (!data || !data.length) { box.append(el('p', { class: 'hint', text: 'Nenhum evento enviado ainda. Faça um pedido de teste (ou use "testar conexão" acima).' })); return; }
    data.forEach((l) => {
      const ok = l.status_code >= 200 && l.status_code < 300;
      const recebidos = (l.response && l.response.events_received) || 0;
      const erro = l.response && l.response.error && (l.response.error.error_user_msg || l.response.error.message);
      const quando = (() => { try { return new Date(l.criado_em).toLocaleString('pt-BR'); } catch (e) { return ''; } })();
      const det = el('details');
      det.append(
        el('summary', { style: 'cursor:pointer;font-weight:700;font-size:.86rem;color:' + (ok ? '#1d894e' : 'var(--danger)'), text: (ok ? '✓ Recebido pelo Meta · ' + recebidos + ' evento(s)' : '✗ ' + (erro || 'Falhou (HTTP ' + l.status_code + ')')) + ' · ' + (l.event_name || '') + ' · ' + quando }),
        el('pre', { style: 'font-size:.68rem;overflow-x:auto;background:var(--surface-2);padding:8px;border-radius:8px;margin-top:6px;white-space:pre-wrap;word-break:break-all', text: JSON.stringify({ enviado: l.payload, resposta: l.response }, null, 2) }),
      );
      box.append(el('div', { class: 'opt-group', style: 'margin-bottom:8px' }, det));
    });
  })();
  return card;
}

// ---------------------------------------------------------------- Acessos (logins do painel)
// Chama a Edge Function "manage-users" (a chave de admin fica só no servidor).
async function callManageUsers(body) {
  const { data, error } = await client.functions.invoke('manage-users', { body });
  if (error) {
    let msg = error.message || 'Erro ao falar com o servidor';
    try { const ctx = await error.context?.json?.(); if (ctx?.error) msg = ctx.error; } catch (e) {}
    throw new Error(msg);
  }
  if (data && data.error) throw new Error(data.error);
  return data || {};
}

function renderAcessos() {
  const host = document.getElementById('tabContent'); host.innerHTML = '';
  const listCard = el('div', { class: 'panel-card' }, [
    el('h3', { text: 'Acessos ao painel' }),
    el('p', { class: 'hint', text: 'Quem pode entrar no painel. "Operação" não vê Dashboard nem Configurações. Você não pode excluir o próprio acesso.' }),
  ]);
  const listBox = el('div', {}, el('p', { class: 'hint', text: 'Carregando...' }));
  listCard.append(listBox);
  host.append(listCard);

  async function load() {
    listBox.innerHTML = '';
    try {
      const { users } = await callManageUsers({ action: 'list' });
      if (!users || !users.length) { listBox.append(el('p', { class: 'hint', text: 'Nenhum acesso ainda.' })); return; }
      users.forEach((u) => {
        const tag = el('span', { class: 'pill', text: u.role === 'owner' ? 'Dono' : 'Operação' });
        const acao = u.self
          ? el('span', { class: 'hint', style: 'margin:0', text: '(você)' })
          : el('button', { class: 'btn btn-ghost mini', title: 'Excluir acesso', text: '✕', onclick: async (e) => {
              if (!confirm(`Excluir o acesso de ${u.nome || u.email}? A pessoa não vai mais conseguir entrar.`)) return;
              e.target.disabled = true;
              try { await callManageUsers({ action: 'delete', id: u.id }); toast('Acesso excluído'); load(); }
              catch (err) { toast(err.message); e.target.disabled = false; }
            } });
        listBox.append(el('div', { class: 'menu-item' }, [
          el('div', { class: 'mi-name' }, [el('span', { text: u.nome || '(sem nome)' }), el('small', { text: u.email })]),
          tag, acao,
        ]));
      });
    } catch (err) {
      listBox.append(el('div', { class: 'notice', html: `<p>${escapeHtml(err.message)}</p><p class="hint" style="margin-top:6px">Se aparecer erro de função não encontrada, falta publicar a Edge Function <code>manage-users</code> no Supabase.</p>` }));
    }
  }
  load();

  // ---- Criar novo acesso ----
  const nome = el('input', { type: 'text', placeholder: 'Ex: Maria', style: 'width:100%;text-align:left' });
  const email = el('input', { type: 'email', placeholder: 'email@exemplo.com', autocomplete: 'off', style: 'width:100%;text-align:left' });
  const senha = el('input', { type: 'text', placeholder: 'mínimo 6 caracteres', autocomplete: 'new-password', style: 'width:100%;text-align:left' });
  const cargo = el('select', { style: 'border:1.5px solid var(--line);border-radius:10px;padding:9px' }, [
    el('option', { value: 'operator', text: 'Operação (sem financeiro)' }),
    el('option', { value: 'owner', text: 'Dono (acesso total)' }),
  ]);
  const criar = el('button', { class: 'btn btn-primary', text: 'Criar acesso' });
  criar.addEventListener('click', async () => {
    if (!nome.value.trim() || !email.value.trim() || senha.value.length < 6) return toast('Preencha nome, e-mail e senha (mín. 6).');
    criar.disabled = true; criar.textContent = 'Criando...';
    try {
      await callManageUsers({ action: 'create', nome: nome.value.trim(), email: email.value.trim(), password: senha.value, role: cargo.value });
      toast('Acesso criado! Já pode entrar com esse e-mail e senha.');
      nome.value = ''; email.value = ''; senha.value = ''; load();
    } catch (err) { toast(err.message); }
    criar.disabled = false; criar.textContent = 'Criar acesso';
  });
  const frow = (label, inp) => el('div', { class: 'frow', style: 'flex-direction:column;align-items:stretch;gap:4px' }, [el('label', { text: label }), inp]);
  host.append(el('div', { class: 'panel-card' }, [
    el('h3', { text: 'Criar novo acesso' }),
    el('p', { class: 'hint', text: 'A pessoa entra no painel com o e-mail e a senha que você definir aqui. Anote e passe pra ela.' }),
    frow('Nome', nome), frow('E-mail de acesso', email), frow('Senha', senha),
    el('div', { class: 'frow' }, [el('label', { text: 'Cargo' }), cargo]),
    criar,
  ]));
}

// ---------------------------------------------------------------- Impressora
function renderImpressora() {
  const host = document.getElementById('tabContent'); host.innerHTML = '';
  const cfg = printer.config();
  const status = el('div', { class: 'pill ' + (cfg.printer ? 'pill-ok' : 'pill-closed'), style: 'margin:8px 0' });
  status.innerHTML = `<span class="dot"></span> ${cfg.printer ? 'Impressora: ' + cfg.printer : 'Nenhuma impressora configurada'}`;
  const pickerBox = el('div', { style: 'margin-top:10px' });

  host.append(el('div', { class: 'panel-card' }, [
    el('h3', { text: 'Impressora térmica (EPSON TM-T20)' }),
    el('p', { class: 'hint', html: 'Sua impressora está instalada no Windows como <b>CAIXA</b>. Pra imprimir por ela, usamos o <b>QZ Tray</b>, um programinha grátis que liga o navegador na impressora.' }),
    status,
    el('p', { class: 'hint', html: '<b>Passo 1:</b> instale o QZ Tray no PC da loja em <b>qz.io/download</b> e deixe aberto (ícone perto do relógio).' }),
    el('p', { class: 'hint', html: '<b>Passo 2:</b> clique abaixo, libere quando o QZ Tray perguntar (marque "lembrar") e escolha a impressora <b>CAIXA</b>.' }),
    el('div', { style: 'display:flex;gap:10px;flex-wrap:wrap;margin-top:6px' }, [
      el('button', { class: 'btn btn-primary', text: '🖨 Conectar e listar impressoras', onclick: async (e) => {
        e.target.disabled = true; const old = e.target.textContent; e.target.textContent = 'Conectando...';
        try {
          const printers = await printer.qzListPrinters();
          pickerBox.innerHTML = '';
          if (!printers || !printers.length) pickerBox.append(el('p', { class: 'hint', text: 'Nenhuma impressora encontrada no QZ Tray.' }));
          else {
            const sel = el('select', { style: 'border:1.5px solid var(--line);border-radius:10px;padding:10px;width:100%' },
              printers.map((p) => el('option', { value: p, text: p, selected: p === cfg.printer || /caixa|tm-t20|epson/i.test(p) })));
            const save = el('button', { class: 'btn btn-amarelo', style: 'margin-top:8px', text: 'Salvar impressora', onclick: () => { printer.setConfig('qz', sel.value); toast('Impressora salva: ' + sel.value); renderImpressora(); } });
            pickerBox.append(el('div', { class: 'frow' }, [el('label', { text: 'Escolha a impressora' }), sel]), save);
          }
        } catch (err) { console.error(err); toast('QZ Tray não encontrado. Instale e deixe aberto.'); }
        e.target.disabled = false; e.target.textContent = old;
      } }),
      el('button', { class: 'btn btn-ghost', text: '🧾 Imprimir teste', onclick: async () => { try { await printer.test(store); toast('Teste enviado'); } catch (err) { toast(err.message || 'Configure a impressora'); } } }),
    ]),
    pickerBox,
    el('p', { class: 'hint', style: 'margin-top:14px', html: 'A impressão sai sozinha quando você aceita um pedido (2 vias do entregador + 1 papel por item). Guia completo em <code>docs/GUIA-IMPRESSORA.md</code>.' }),
  ]));

  if (printer.supportsSerial()) {
    host.append(el('div', { class: 'panel-card' }, [
      el('h3', { text: 'Alternativa: porta serial direta' }),
      el('p', { class: 'hint', text: 'Use apenas se a impressora aparecer como porta serial. Não é o caso da EPSON instalada como CAIXA.' }),
      el('button', { class: 'btn btn-ghost', text: 'Conectar via porta serial', onclick: async () => { try { await printer.connectSerial(); toast('Conectada via serial'); renderImpressora(); } catch (err) { toast(err.message); } } }),
    ]));
  }
}
