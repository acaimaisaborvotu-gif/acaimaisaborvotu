// O número digitado existe no WhatsApp? (pedido falso de 30/12/2026: 3 copos, R$ 99,50, com um número que não existia)
// Pergunta ao servidor do atendimento, que só consulta: nada é enviado à pessoa. true, false, ou null quando não deu
// para saber (sem internet, servidor fora, demora): null nunca segura o pedido.
import { CONFIG } from './config.js';
import { phoneCanon } from './util.js';

const PRAZO_MS = 5000;
const existem = new Set();   // já conferidos nesta visita

export async function numeroTemWhatsApp(tel) {
  const n = phoneCanon(tel);
  if (!n || !CONFIG.CONFERE_NUMERO_URL) return null;
  if (existem.has(n)) return true;
  const corta = new AbortController();
  const relogio = setTimeout(() => corta.abort(), PRAZO_MS);
  try {
    // texto simples: o navegador não faz a pergunta prévia (metade do tempo)
    const r = await fetch(CONFIG.CONFERE_NUMERO_URL, { method: 'POST', body: JSON.stringify({ telefone: n }), signal: corta.signal });
    if (!r.ok) return null;
    const { existe } = await r.json();
    if (existe === true) existem.add(n);
    return typeof existe === 'boolean' ? existe : null;
  } catch (e) {
    return null;
  } finally {
    clearTimeout(relogio);
  }
}
