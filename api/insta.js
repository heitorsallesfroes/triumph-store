// 📸 Posts do Instagram da loja para a vitrine (/loja). Sem login: devolve só dados públicos dos posts
// (link, tipo, legenda curta) a partir da tabela ig_daily_media, que a rotina do Instagram já atualiza todo dia.
//   /api/insta          → lista de posts (os 12 mais vistos do último dia coletado)
//   /api/insta?t=<id>   → a capa do post (a imagem vem do Instagram pelo servidor e fica em cache)
// O token do Instagram não é usado aqui: fica só nos secrets do Supabase.
import { criarDb } from './_lib/db.js';

const env = (k) => (process.env[k] || '').trim();

export default async function handler(req, res) {
  let db;
  try { db = criarDb({ url: env('SUPABASE_URL') || env('VITE_SUPABASE_URL'), key: env('SUPABASE_SERVICE_ROLE_KEY') || env('SUPABASE_SECRET_KEY') }); }
  catch { return res.status(500).json({ error: 'configuração ausente' }); }
  const t = String(req.query?.t || '');
  try {
    if (t) {
      if (!/^[0-9]{5,30}$/.test(t)) return res.status(400).end();
      const [m] = await db.select('ig_daily_media', `select=thumb&media_id=eq.${t}&thumb=not.is.null&order=day.desc&limit=1`);
      if (!m || !/^https:\/\/[a-z0-9.-]+\.(cdninstagram\.com|fbcdn\.net)\//.test(m.thumb)) return res.status(404).end();
      const r = await fetch(m.thumb);
      if (!r.ok) return res.status(502).end();
      const buf = Buffer.from(await r.arrayBuffer());
      res.setHeader('Content-Type', r.headers.get('content-type') || 'image/jpeg');
      res.setHeader('Cache-Control', 'public, max-age=86400, s-maxage=86400, stale-while-revalidate=604800');
      return res.status(200).send(buf);
    }
    const [ult] = await db.select('ig_daily_media', 'select=day&order=day.desc&limit=1');
    if (!ult) return res.status(200).json({ posts: [] });
    const rows = await db.select('ig_daily_media', `select=media_id,kind,caption,permalink,views,posted_at&day=eq.${ult.day}&thumb=not.is.null&permalink=not.is.null&order=views.desc.nullslast&limit=12`);
    const posts = rows.filter((r) => /^https:\/\/(www\.)?instagram\.com\//.test(r.permalink)).map((r) => ({
      id: r.media_id, tipo: r.kind, link: r.permalink, img: `/api/insta?t=${r.media_id}`,
      legenda: String(r.caption || '').split('\n')[0].slice(0, 90),
    }));
    res.setHeader('Cache-Control', 'public, max-age=600, s-maxage=3600, stale-while-revalidate=86400');
    return res.status(200).json({ posts });
  } catch (e) {
    return res.status(502).json({ error: 'falha ao ler os posts' });
  }
}
