// Pedido do site (2.22.0): a mensagem que o cliente manda pela página de checkout/pulseiras
// ("Olá! Quero o *Pro Series 11 46mm* na cor *Prata* ... https://triumph-store.vercel.app/p/PR2-MI02-LI22") vira os
// itens da "Nova venda desta conversa": o relógio (modelo + cor) e as pulseiras do kit (acessórios). Os códigos do
// link são os da página /pulseiras (public/pulseiras/index.html) e de api/_lib/pulseiras/itens.json: se mudar lá,
// mude aqui. Sem rede, sem DOM: o content.js passa o catálogo do ERP (products/accessories) e a busca (TspSearch).
(function (root) {
  'use strict';
  // relógios do checkout: q = pedaços que acham o produto no ERP ("modelo - cor"); size = tamanho das pulseiras
  const WATCHES = {
    UL1: { nome: 'Ultra Series 11', cor: 'Preto Meia-noite', q: 'ultra 5 pro pret', size: 'big' },
    UL2: { nome: 'Ultra Series 11', cor: 'Prata Titanium', q: 'ultra 5 pro prat', size: 'big' },
    PR1: { nome: 'Pro Series 11', cor: 'Preto', q: 's11 pro pret', size: 'big' },
    PR2: { nome: 'Pro Series 11', cor: 'Prata', q: 's11 pro prat', size: 'big' },
    PR3: { nome: 'Pro Series 11', cor: 'Rose Gold', q: 's11 pro rose', size: 'big' },
    MN1: { nome: 'Mini Series 11', cor: 'Preto', q: 'w11 mini pret', size: 'small' },
    MN2: { nome: 'Mini Series 11', cor: 'Prata', q: 'w11 mini prat', size: 'small' },
    MN3: { nome: 'Mini Series 11', cor: 'Rose Gold', q: 'w11 mini rose', size: 'small' },
  };
  const ITEMS = {"OC01": ["Oceano", "Preta"], "OC02": ["Oceano", "Branca"], "OC03": ["Oceano", "Amarela"], "OC04": ["Oceano", "Vinho"], "OC05": ["Oceano", "Coral"], "OC06": ["Oceano", "Rose"], "OC07": ["Oceano", "Meia-noite"], "OC08": ["Oceano", "Verde"], "OC09": ["Oceano", "Lilás"], "OC10": ["Oceano", "Azul"], "OC11": ["Oceano", "Vermelha"], "OC12": ["Oceano", "Starlight"], "TR01": ["Trail Loop", "Cinza c/ Azul"], "TR02": ["Trail Loop", "Preto"], "TR03": ["Trail Loop", "Bege c/ Amarelo"], "TR04": ["Trail Loop", "Bege c/ Laranja"], "TR05": ["Trail Loop", "Cinza"], "TR06": ["Trail Loop", "Cinza Chumbo"], "AL01": ["Loop Alpina", "Preta"], "AL02": ["Loop Alpina", "Starlight"], "AL03": ["Loop Alpina", "Verde"], "AL04": ["Loop Alpina", "Coral"], "MI01": ["Aço Milanese", "Preta"], "MI02": ["Aço Milanese", "Rose Gold"], "MI03": ["Aço Milanese", "Prata"], "MI04": ["Aço Milanese", "Dourado"], "CO01": ["Couro", "Marrom"], "CO02": ["Couro", "Coral"], "LI22": ["Lisas", "Marrom"], "LI02": ["Lisas", "Bordô"], "LI03": ["Lisas", "Vermelha"], "LI05": ["Lisas", "Laranja"], "LI12": ["Lisas", "Mostarda"], "LI14": ["Lisas", "Amarela"], "LI08": ["Lisas", "Verde Limão"], "LI06": ["Lisas", "Verde Escuro"], "LI11": ["Lisas", "Azul Claro"], "LI10": ["Lisas", "Azul"], "LI09": ["Lisas", "Azul Marinho"], "LI15": ["Lisas", "Azul Lavanda"], "LI16": ["Lisas", "Roxa"], "LI17": ["Lisas", "Roxo Nude"], "LI18": ["Lisas", "Pink"], "LI19": ["Lisas", "Rose"], "LI23": ["Lisas", "Rose Nude"], "LI20": ["Lisas", "Branca"], "LI01": ["Lisas", "Cinza"], "LI21": ["Lisas", "Preta"]};
  // nomes da categoria como podem estar no cadastro de acessórios do ERP (tenta na ordem)
  const CAT_ALIASES = { 'Aço Milanese': ['milanese'], 'Couro': ['couro'], 'Lisas': ['lisa', 'silicone'], 'Loop Alpina': ['alpina', 'alpine'], 'Oceano': ['oceano', 'ocean'], 'Trail Loop': ['trail'] };
  const FREE = 2;
  const SITE_PRICE = 327; // 10x R$ 32,70 no cartão (Pix R$ 307)
  const OFFER = { 1: 24.9, 2: 44.9, 3: 64.9 }; // pulseiras extras (mesmos valores da página)
  // tamanhos das pulseiras no cadastro: Mini = 38/41mm; Pro e Ultra = 45/49mm (22mm é de outro relógio)
  const SIZES = { small: ['38', '40', '41'], big: ['42', '44', '45', '46', '49'] };
  const LINK_RE = /\/p\/((?:UL|PR|MN|[A-Z]{2})\d{1,2}(?:-[A-Z]{2}\d{1,2})*)/;

  // Os códigos do link da mensagem. null se não é um pedido do site.
  function parseOrder(text) {
    const m = String(text || '').match(LINK_RE);
    if (!m) return null;
    const codes = m[1].split('-');
    const watch = WATCHES[codes[0]] ? codes[0] : null;
    const bands = (watch ? codes.slice(1) : codes).filter((c) => ITEMS[c]).slice(0, 12);
    if (!watch && !bands.length) return null;
    return { watch, kit: bands.slice(0, FREE), extras: bands.slice(FREE) };
  }

  const fold = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  // "Preta"/"Preto" → "pret" (a busca acha pedaço no meio da palavra)
  const stems = (s) => fold(s).replace(/c\//g, ' ').split(/[^a-z0-9]+/).filter(Boolean).map((w) => (w.length >= 5 && /[ao]$/.test(w) ? w.slice(0, -1) : w));
  const sizesOf = (name) => (fold(name).match(/(?<!\d)\d{2}(?!\d)/g) || []);

  // 2.25.0: fone Bluetooth i12 de brinde em toda venda de relógio (promoção fixa da loja).
  // No ERP é o produto "Fone Bluetooth" cor "i12". Se não achar no cadastro, não faz nada.
  function findGiftEarbuds(products) {
    const list = (products || []).filter((p) => { const l = fold(`${p.model} ${p.color || ''}`); return /fone/.test(l) && /\bi12\b/.test(l); });
    return list.find((p) => /bluetooth/.test(fold(p.model))) || list[0] || null;
  }
  // Põe o fone (preço 0) nos itens se ainda não estiver lá. true se colocou.
  function addGiftEarbuds(items, products) {
    const fone = findGiftEarbuds(products);
    if (!fone || !Array.isArray(items) || items.some((x) => x.product_id === fone.id)) return false;
    items.push({ product_id: fone.id, quantity: 1, unit_price: 0, unit_cost: Number(fone.cost) || 0 });
    return true;
  }

  const bandLabel = (code) => { const x = ITEMS[code]; return x ? `${x[0]} - ${x[1]}` : code; };
  const watchLabel = (code) => { const w = WATCHES[code]; return w ? `${w.nome} ${w.cor}` : code; };

  function findProduct(products, code, search) {
    const w = WATCHES[code];
    if (!w) return null;
    const cands = (products || []).map((p) => ({ label: `${p.model}${p.color ? ` - ${p.color}` : ''}`, row: p }));
    const hits = search.searchItems(cands, w.q);
    if (!hits.length) return null;
    const inStock = hits.find((h) => Number(h.item.row.current_stock) > 0);
    return (inStock || hits[0]).item.row;
  }

  // 2.22.1: a pulseira pode estar cadastrada como PRODUTO ("Pulseira Aço Milanese Preta - 45/49mm") ou como acessório
  function findBand(catalog, code, size, search) {
    const x = ITEMS[code];
    if (!x) return null;
    const cands = [
      ...(catalog.products || []).map((p) => ({ label: `${p.model}${p.color ? ` - ${p.color}` : ''}`, kind: 'p', row: p })),
      ...(catalog.accessories || []).map((a) => ({ label: String(a.name || ''), kind: 'a', row: a })),
    ];
    const want = size ? SIZES[size] : null;
    for (const alias of CAT_ALIASES[x[0]] || [fold(x[0])]) {
      let hits = search.searchItems(cands, [alias, ...stems(x[1])].join(' ')).map((h) => h.item);
      if (!hits.length) continue;
      if (want) {
        const fit = hits.filter((h) => { const s = sizesOf(h.label); return !s.length || s.some((n) => want.includes(n)); });
        if (!fit.length) continue;
        hits = fit.sort((a, b) => (sizesOf(b.label).length ? 1 : 0) - (sizesOf(a.label).length ? 1 : 0) || (a.kind === b.kind ? 0 : a.kind === 'p' ? -1 : 1) || a.label.length - b.label.length);
      } else {
        // sem o tamanho (pedido só de pulseiras): só se não houver dúvida de tamanho
        const sz = new Set(hits.map((h) => sizesOf(h.label).join('/')));
        if (sz.size > 1) return null;
        hits.sort((a, b) => a.label.length - b.label.length);
      }
      return { kind: hits[0].kind, row: hits[0].row };
    }
    return null;
  }

  // Monta os itens da venda. catalog = { products, accessories } do ERP; search = TspSearch.
  // { items, accessories, manual, found:[texto], missing:[{ label, query }], summary }
  function orderToSale(order, catalog, search) {
    const out = { items: [], accessories: [], manual: [], found: [], missing: [], summary: '', gift: false };
    if (!order || !search) return out;
    const cat = catalog || {};
    const size = order.watch ? WATCHES[order.watch].size : null;
    if (order.watch) {
      const p = findProduct(cat.products, order.watch, search);
      // preço do site (cartão) quando o cadastro está sem preço
      if (p) {
        out.items.push({ product_id: p.id, quantity: 1, unit_price: Number(p.price) || SITE_PRICE, unit_cost: Number(p.cost) || 0 });
        out.found.push(watchLabel(order.watch));
        if (addGiftEarbuds(out.items, cat.products)) { out.found.push('Fone Bluetooth i12 (brinde)'); out.gift = true; }
      }
      else out.missing.push({ label: watchLabel(order.watch), query: WATCHES[order.watch].q });
    }
    [...order.kit, ...order.extras].forEach((code) => {
      const b = findBand(cat, code, size, search);
      const label = `Pulseira ${bandLabel(code)}`;
      if (b && b.kind === 'p') {
        const ex = out.items.find((y) => y.product_id === b.row.id);
        if (ex) ex.quantity += 1; else out.items.push({ product_id: b.row.id, quantity: 1, unit_price: 0, unit_cost: Number(b.row.cost) || 0 });
        out.found.push(label);
      } else if (b) {
        const ex = out.accessories.find((y) => y.accessory_id === b.row.id);
        if (ex) ex.quantity += 1; else out.accessories.push({ accessory_id: b.row.id, quantity: 1, cost: Number(b.row.cost) || 0 });
        out.found.push(label);
      } else {
        const x = ITEMS[code];
        out.missing.push({ label, query: `${(CAT_ALIASES[x[0]] || [x[0]])[0]} ${x[1]}` });
      }
    });
    const n = order.extras.length;
    if (n && OFFER[n]) out.manual.push({ name: `Pulseiras extras (${n})`, price: OFFER[n], cost: 0, quantity: 1 });
    const parts = [];
    if (order.watch) parts.push(watchLabel(order.watch));
    if (order.kit.length) parts.push(`kit: ${order.kit.map(bandLabel).join(' + ')}`);
    if (n) parts.push(`extras: ${order.extras.map(bandLabel).join(' + ')}`);
    if (out.gift) parts.push('brinde: fone i12');
    out.summary = parts.join(' · ');
    return out;
  }

  root.TspSiteOrder = { parseOrder, orderToSale, findGiftEarbuds, addGiftEarbuds, WATCHES, ITEMS };
})(typeof globalThis !== 'undefined' ? globalThis : this);
