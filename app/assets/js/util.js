// Helpers compartilhados (cardápio + painel)

export const BRL = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
export const money = (n) => BRL.format(Number(n) || 0);

export const el = (tag, props = {}, children = []) => {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') node.className = v;
    else if (k === 'html') node.innerHTML = v;
    else if (k === 'text') node.textContent = v;
    else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2).toLowerCase(), v);
    else if (v !== null && v !== undefined && v !== false) node.setAttribute(k, v);
  }
  for (const c of [].concat(children)) {
    if (c == null || c === false) continue;
    node.append(c.nodeType ? c : document.createTextNode(c));
  }
  return node;
};

export const escapeHtml = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));

// Cada aviso tem o seu relógio: com um só para todos, um aviso novo cancelava o do anterior, que ficava preso na tela até recarregar.
export function toast(msg) {
  let wrap = document.querySelector('.toast-wrap');
  if (!wrap) { wrap = el('div', { class: 'toast-wrap' }); document.body.append(wrap); }
  const t = el('div', { class: 'toast', text: msg });
  wrap.append(t);
  requestAnimationFrame(() => t.classList.add('show'));
  setTimeout(() => { t.classList.remove('show'); setTimeout(() => t.remove(), 250); }, 2200);
}

// Foto do cardapio ja no tamanho certo, servida pelo proprio site (/fotos-prontas/v1/{box}/{nome}.webp, feita da original).
// Antes o Supabase reduzia na hora: o plano Pro inclui 100 fotos por mes e o cardapio tem 103 (30/12/2026). Foto que a loja subir depois, ou
// tamanho fora da lista: vai a original, NUNCA a reducao do Supabase (render/image). Refazer: _preparado-2026-12-31-fotos/prontas.py.
const PRONTAS = new Set(('1780635343002-006 1780687903723-frapes 1780687916987-milks 1781636170520-MONTEOSEU 1781636392926-MONTEOSEU 1781636404500-FRAPES 1781636407908-MILKSHAKE 1781636454495-220VOLTS 1781636458309-ARCOIRIS 1781636461806-BANANATRUFADA 1781636466084-BARBIE 1781636469079-BEIJINHO 1781636472166-BRASILEIRINHO 1781636488391-DAGALERA 1781636493445-DINAMITE 1781636498365-DOBRANCO 1781636503285-DOCHEFE 1781636508547-DOSSONHOS 1781636515365-FLORESTANEGRA 1781636651003-JOANINHA 1781636659437-KIDS 1781636665153-KITKAT 1781636676563-MANIA 1781636682444-MARAVILHOSO 1781636687565-MIXDEFRUTAS 1781636693913-MORANGUETE 1781636698930-NINHOTRUFADO 1781636703383-POWER 1781636710389-PREFERIDO 1781636716615-PRESTIGIO 1781636720479-QUEMAISSAI 1781636725867-QUEROMAIS 1781636731890-RASPAS 1781636742267-SABOR 1781636746834-SABOROSO 1781636757547-TANTOFAZ 1781636763082-TOP 1781636767769-TRENTO 1781637878399-CHOCOLATEQUENTE 1781637883763-FONDUE 1781638650638-PETITGATEAU 1781638655342-BROWNIE 1781707325607-5D685D6D284449A7BC67000CC28D33 1781707328785-056 1781746884361-059 1781746894243-069 1781746925703-3E6A126DFBBB47699BACB5492AA6C1 1781747041084-060 1781747045042-061 1781747055956-069 1781747061013-070 1781747064097-062 1781889185262-071 1791643014012-CHOCOBISCOITO 1791643014012-PREDILETO 1791643014012-SALADA-VERAO 1791643014012-SUPREMO 1791812454624-075 1798457730102-040 1798457766689-040 card-1791643014012-agua-c-gas card-1791643014012-agua-s-gas card-1791643014012-arco-iris card-1791643014012-banana-trufada card-1791643014012-barbie card-1791643014012-beijinho card-1791643014012-brasileirinho card-1791643014012-brownie card-1791643014012-chocobiscoito card-1791643014012-chocolate-quente card-1791643014012-chocomaster card-1791643014012-combo-predileto card-1791643014012-da-casa card-1791643014012-da-galera card-1791643014012-do-branco card-1791643014012-do-chefe card-1791643014012-dos-sonhos card-1791643014012-floresta-negra card-1791643014012-fondue card-1791643014012-frape card-1791643014012-joaninha card-1791643014012-kids card-1791643014012-mania card-1791643014012-milkshake card-1791643014012-mix-frutas card-1791643014012-monte card-1791643014012-moranguete card-1791643014012-ninho-trufado card-1791643014012-petit-gateau card-1791643014012-power card-1791643014012-preferido card-1791643014012-prestigio card-1791643014012-que-mais-sai card-1791643014012-quero-mais card-1791643014012-raspas card-1791643014012-refri-2l card-1791643014012-refri-600 card-1791643014012-refri-lata card-1791643014012-sabor card-1791643014012-saboroso card-1791643014012-salada-verao card-1791643014012-supremo card-1791643014012-trento').split(' '));
const TAMANHOS = new Set([120, 240, 360, 400, 640, 900]);
export function imgUrl(url, box) {
  if (!url || typeof url !== 'string' || !url.includes('/storage/v1/object/public/')) return url;
  const nome = url.split('?')[0].split('/').pop().replace(/\.\w+$/, '');
  return PRONTAS.has(nome) && TAMANHOS.has(box) ? `/fotos-prontas/v1/${box}/${nome}.webp` : url;
}

// Normaliza nome de bairro pra comparar: tira acento, deixa minúsculo, remove a
// palavra "bairro" e pontuação. Ex: "Bairro Esplanada!" -> "esplanada".
export function normBairro(s) {
  return String(s || '')
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/\bbairro\b/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ').trim();
}

// Distância de edição (Levenshtein): quantas letras diferem. Usada pra reconhecer
// bairro mesmo com erro de digitação (ex: "explanada" ~ "esplanada" = distância 1).
export function levenshtein(a, b) {
  a = String(a); b = String(b);
  const m = a.length, n = b.length;
  if (!m) return n; if (!n) return m;
  let prev = Array.from({ length: n + 1 }, (_, i) => i);
  for (let i = 1; i <= m; i++) {
    const cur = [i];
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
    }
    prev = cur;
  }
  return prev[n];
}

// "HH:MM" -> minutos
export const hmToMin = (hm) => { const [h, m] = String(hm).split(':').map(Number); return h * 60 + m; };
export const uid = () => Math.random().toString(36).slice(2, 9);

// ---- Telefone (centralizado: usado no checkout, tracking, login e WhatsApp) ----
// Tira o DDI 55 que vem em autofill/colagem (ex "+55 (17) 99999-8888"), pra nao virar DDD.
// Numeros do DDD 55 (Santa Maria/RS) tem 10-11 digitos e NAO sao afetados (so tira de 12-13).
function semDDI(d) { return (d.length > 11 && d.startsWith('55')) ? d.slice(2) : d; }

// So digitos com DDI 55: '(17) 99999-8888' / '+5517999998888' -> '5517999998888'
export function phoneCanon(tel) {
  const d = semDDI(String(tel ?? '').replace(/\D/g, ''));
  return d ? '55' + d : '';
}
// E.164 (+55...) pro tracking / advanced matching. Vazio -> undefined.
export const phoneE164 = (tel) => { const c = phoneCanon(tel); return c ? '+' + c : undefined; };

// Mascara de digitacao "(17) 99999-8888". Robusta a autofill com +55 e a colagem.
export function maskPhone(v) {
  let d = semDDI(String(v ?? '').replace(/\D/g, '')).slice(0, 11);
  if (d.length <= 10) return d.replace(/(\d{2})(\d{0,4})(\d{0,4}).*/, (_, a, b, c) => `(${a}) ${b}${c ? '-' + c : ''}`).trim();
  return d.replace(/(\d{2})(\d{5})(\d{0,4}).*/, '($1) $2-$3');
}
// DDDs que existem no Brasil. Fora desta lista, o numero e inventado.
const DDDS = new Set([11,12,13,14,15,16,17,18,19,21,22,24,27,28,31,32,33,34,35,37,38,
  41,42,43,44,45,46,47,48,49,51,53,54,55,61,62,63,64,65,66,67,68,69,
  71,73,74,75,77,79,81,82,83,84,85,86,87,88,89,91,92,93,94,95,96,97,98,99]);

// Telefone valido. Antes so contava digitos, entao "(00) 00000-0000" passava e a loja
// mandou entregador atras de pedido trote (26/08/2026). Agora confere o basico que todo
// numero brasileiro de verdade tem. NAO garante que o numero exista: pra isso so codigo
// por SMS/WhatsApp. Serve pra barrar o inventado na hora.
export function phoneValido(tel) {
  const d = semDDI(String(tel ?? '').replace(/\D/g, ''));
  if (d.length !== 10 && d.length !== 11) return false;
  if (!DDDS.has(Number(d.slice(0, 2)))) return false;
  const num = d.slice(2);                      // numero sem o DDD
  if (d.length === 11 && num[0] !== '9') return false;   // celular sempre comeca com 9
  if (d.length === 10 && !/^[2-5]/.test(num)) return false; // fixo comeca de 2 a 5
  if (/^(\d)\1+$/.test(num)) return false;     // 99999-9999, 00000-0000...
  return true;
}

// Icone do WhatsApp (inline SVG) reaproveitado em varios lugares.
export const ICON_WHATS = '<svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor" style="vertical-align:-4px;margin-right:6px"><path d="M.057 24l1.687-6.163a11.867 11.867 0 0 1-1.587-5.945C.16 5.335 5.495 0 12.05 0a11.817 11.817 0 0 1 8.413 3.488 11.824 11.824 0 0 1 3.48 8.414c-.003 6.557-5.338 11.892-11.893 11.892a11.9 11.9 0 0 1-5.688-1.448L.057 24zm6.597-3.807c1.676.995 3.276 1.591 5.392 1.592 5.448 0 9.886-4.434 9.889-9.885.002-5.462-4.415-9.89-9.881-9.892-5.452 0-9.887 4.434-9.889 9.884a9.86 9.86 0 0 0 1.51 5.26l-.999 3.648 3.477-.999zm11.387-5.464c-.074-.124-.272-.198-.57-.347-.297-.149-1.758-.868-2.031-.967-.272-.099-.47-.149-.669.149-.198.297-.768.967-.941 1.165-.173.198-.347.223-.644.074-.297-.149-1.255-.462-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.297-.347.446-.521.151-.172.2-.296.3-.495.099-.198.05-.372-.025-.521-.075-.148-.669-1.611-.916-2.206-.242-.579-.487-.501-.669-.51l-.57-.01c-.198 0-.52.074-.792.372s-1.04 1.016-1.04 2.479 1.065 2.876 1.213 3.074c.149.198 2.095 3.2 5.076 4.487.709.306 1.263.489 1.694.626.712.226 1.36.194 1.872.118.571-.085 1.758-.719 2.006-1.413.248-.695.248-1.29.173-1.414z"/></svg>';
