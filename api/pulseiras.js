// 🎨 Escolha de pulseiras do catálogo (/pulseiras), aberta pelo link que chega no WhatsApp: /p/OC01-TR03
//   /p/<códigos>           → página com as fotos das pulseiras escolhidas (com prévia para o WhatsApp)
//   /p/<códigos>?img=1     → imagem 1200x630 com as pulseiras (a prévia que aparece na conversa)
// Sem banco e sem login: só monta a página/imagem a partir dos códigos do catálogo.
import fs from 'node:fs';
import jpeg from 'jpeg-js';

const ITENS = JSON.parse(fs.readFileSync(new URL('./_lib/pulseiras/itens.json', import.meta.url), 'utf8'));
const ler = (nome) => jpeg.decode(fs.readFileSync(new URL(`./_lib/pulseiras/${nome}.jpg`, import.meta.url)), { useTArray: true });
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

const codigosDe = (q) => String(q || '').toUpperCase().split(/[-,\s]+/).filter((c) => ITENS[c]).slice(0, 6);

function montarImagem(codigos) {
  const base = ler(codigos.some((c) => /^(UL|PR|MN)\d/.test(c)) ? 'base_pedido' : 'base');
  const W = base.width, H = base.height, out = Buffer.from(base.data);
  const cards = codigos.map(ler);
  const cw = 250, ch = 330, gap = 24;
  const n = cards.length;
  const total = n * cw + (n - 1) * gap;
  const escala = total > W - 40 ? (W - 40) / total : 1; // 5 ou 6 pulseiras: encolhe um pouco
  const w = Math.round(cw * escala), h = Math.round(ch * escala), g = Math.round(gap * escala);
  let x0 = Math.round((W - (n * w + (n - 1) * g)) / 2);
  const y0 = 130 + Math.round((430 - h) / 2);
  for (const c of cards) {
    for (let y = 0; y < h; y++) {
      const sy = Math.min(c.height - 1, Math.floor(y / escala));
      for (let x = 0; x < w; x++) {
        const sx = Math.min(c.width - 1, Math.floor(x / escala));
        const si = (sy * c.width + sx) * 4, di = ((y0 + y) * W + (x0 + x)) * 4;
        out[di] = c.data[si]; out[di + 1] = c.data[si + 1]; out[di + 2] = c.data[si + 2]; out[di + 3] = 255;
      }
    }
    x0 += w + g;
  }
  return jpeg.encode({ data: out, width: W, height: H }, 84).data;
}

function pagina(codigos, host) {
  const titulo = codigos.some((c) => /^(UL|PR|MN)\d/.test(c)) ? 'Seu pedido' : 'Pulseiras escolhidas';
  const lista = codigos.map((c) => `${ITENS[c].cat} ${ITENS[c].nome}`).join(' + ');
  const slug = codigos.join('-');
  const url = `https://${host}/p/${slug}`;
  const cards = codigos.map((c) => `<figure><img src="/pulseiras/img/${c}.webp" alt="${esc(ITENS[c].cat + ' ' + ITENS[c].nome)}"><figcaption><b>${esc(ITENS[c].nome)}</b><span>${esc(ITENS[c].cat)} · ${c}</span></figcaption></figure>`).join('');
  return `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${titulo}</title><meta name="robots" content="noindex">
<meta property="og:type" content="website"><meta property="og:site_name" content="Triumph Store">
<meta property="og:title" content="${titulo}"><meta property="og:description" content="${esc(lista)}">
<meta property="og:url" content="${esc(url)}"><meta property="og:image" content="${esc(url)}/foto.jpg"><meta property="og:image:secure_url" content="${esc(url)}/foto.jpg"><meta property="og:image:alt" content="${titulo}">
<meta property="og:image:width" content="1200"><meta property="og:image:height" content="630"><meta property="og:image:type" content="image/jpeg">
<link href="https://fonts.googleapis.com/css2?family=Bebas+Neue&family=Poppins:wght@400;600&display=swap" rel="stylesheet">
<style>*{box-sizing:border-box}body{margin:0;background:#0c0c0e;color:#fff;font:16px/1.4 Poppins,system-ui,sans-serif;padding:28px 16px 40px;text-align:center}
h1{font:400 44px/1 'Bebas Neue',sans-serif;color:#F5A72C;margin:10px 0 22px}.br{font-weight:600;letter-spacing:.05em;font-size:14px}
main{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,220px));justify-content:center;gap:14px;max-width:720px;margin:0 auto}
figure{margin:0;background:#fff;color:#141414;border-radius:18px;padding:10px}figure img{width:100%;aspect-ratio:1;object-fit:contain;display:block}
figcaption b{display:block;font-size:16px}figcaption span{color:#777;font-size:13px}
a{display:inline-block;margin-top:26px;color:#F5A72C}</style></head><body>
<div class="br">TRIUMPH STORE</div><h1>${titulo}</h1><main>${cards || '<p>Nenhuma pulseira encontrada.</p>'}</main>
<a href="/pulseiras/">Ver o catálogo completo</a></body></html>`;
}

export default function handler(req, res) {
  const codigos = codigosDe(req.query.c);
  if (req.query.img) {
    if (!codigos.length) { res.statusCode = 404; return res.end('sem pulseiras'); }
    res.setHeader('Content-Type', 'image/jpeg');
    res.setHeader('Cache-Control', 'public, max-age=31536000, s-maxage=31536000, immutable');
    return res.end(montarImagem(codigos));
  }
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Cache-Control', 'public, max-age=300, s-maxage=86400');
  return res.end(pagina(codigos, req.headers['x-forwarded-host'] || req.headers.host || 'triumph-store.vercel.app'));
}
