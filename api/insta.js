// 📸 Posts do Instagram da loja para a vitrine (/loja). Sem login: devolve só dados públicos dos posts
// (link, tipo, legenda curta) a partir da tabela ig_daily_media, que a rotina do Instagram já atualiza todo dia.
//   /api/insta          → lista de posts (os 12 mais vistos do último dia coletado)
//   /api/insta?t=<id>   → a capa do post (a imagem vem do Instagram pelo servidor e fica em cache)
// O token do Instagram não é usado aqui: fica só nos secrets do Supabase.
import { criarDb } from './_lib/db.js';
import jpeg from 'jpeg-js';

// diminui a capa (as do Instagram vêm com ~1,5 MB) para no máximo 540 px de largura
function reduzir(buf) {
  try {
    const im = jpeg.decode(buf, { useTArray: true, maxMemoryUsageInMB: 512 });
    const k = Math.min(1, 540 / im.width);
    if (k >= 1) return buf;
    const w = Math.round(im.width * k), h = Math.round(im.height * k), out = Buffer.alloc(w * h * 4);
    for (let y = 0; y < h; y++) { const sy = Math.min(im.height - 1, Math.floor(y / k)); for (let x = 0; x < w; x++) { const sx = Math.min(im.width - 1, Math.floor(x / k)); const si = (sy * im.width + sx) * 4, di = (y * w + x) * 4; out[di] = im.data[si]; out[di + 1] = im.data[si + 1]; out[di + 2] = im.data[si + 2]; out[di + 3] = 255; } }
    return Buffer.from(jpeg.encode({ data: out, width: w, height: h }, 78).data);
  } catch { return buf; }
}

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
      const ct = r.headers.get('content-type') || 'image/jpeg';
      let buf = Buffer.from(await r.arrayBuffer());
      if (/jpe?g/.test(ct)) buf = reduzir(buf);
      res.setHeader('Content-Type', ct);
      res.setHeader('Cache-Control', 'public, max-age=86400, s-maxage=86400, stale-while-revalidate=604800');
      return res.status(200).send(buf);
    }
    const desde = new Date(Date.now() - 21 * 864e5).toISOString().slice(0, 10);
    const linhas = await db.select('ig_daily_media', `select=media_id,kind,caption,permalink,views,day&day=gte.${desde}&thumb=not.is.null&permalink=not.is.null&order=day.desc,views.desc.nullslast&limit=500`);
    const vistos = new Set(), rows = [];
    for (const r of linhas) { if (!vistos.has(r.media_id)) { vistos.add(r.media_id); rows.push(r); } }
    rows.sort((a, b) => (b.views || 0) - (a.views || 0)); rows.splice(16);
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
