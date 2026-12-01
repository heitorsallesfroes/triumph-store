// 🏷️ PDF da etiqueta do Super Frete de um pedido, para o ERP juntar com o DANFE numa folha só (/api/etiqueta?order=<id>)
// Só para usuário logado no ERP. Não usa o token do Super Frete: a etiqueta já gerada fica num link próprio deles.
import { usuarioLogado } from './nfe.js';

const env = (k) => (process.env[k] || '').trim();

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  const url = env('SUPABASE_URL') || env('VITE_SUPABASE_URL');
  const key = env('SUPABASE_SERVICE_ROLE_KEY') || env('SUPABASE_SECRET_KEY');
  const user = await usuarioLogado(req, { url, key });
  if (!user) return res.status(401).json({ error: 'faça login no ERP' });
  const order = String(req.query?.order || '');
  if (!/^[A-Za-z0-9_-]{8,64}$/.test(order)) return res.status(400).json({ error: 'pedido inválido' });
  const tok = Buffer.from(JSON.stringify({ order_id: order })).toString('base64');
  try {
    const r = await fetch(`https://etiqueta.superfrete.com/_etiqueta/pdf/${encodeURIComponent(tok)}?format=A4`, { headers: { 'User-Agent': 'TriumphStore/1.0' } });
    const buf = Buffer.from(await r.arrayBuffer());
    if (!r.ok || buf.slice(0, 4).toString() !== '%PDF') {
      return res.status(502).json({ error: `o Super Frete não devolveu o PDF da etiqueta (status ${r.status})`, detalhe: buf.slice(0, 200).toString() });
    }
    res.setHeader('Content-Type', 'application/pdf');
    return res.status(200).send(buf);
  } catch (e) {
    return res.status(502).json({ error: 'falha ao buscar a etiqueta: ' + String(e && e.message || e).slice(0, 200) });
  }
}
