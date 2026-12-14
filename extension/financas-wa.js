// Finanças pessoais pelo WhatsApp (2.23.0): "gasto 45 farmácia" na conversa com você mesmo vira lançamento no ERP
// (pf_lancamentos). CÓPIA da leitura do ERP (src/lib/financas.ts: parseValor, parseMensagemGasto, adivinhar);
// tests/financas-wa.test.cjs roda os dois com as mesmas mensagens. Se mudar lá, mude aqui. Sem rede, sem DOM.
(function (root) {
  'use strict';
  const pad2 = (n) => String(n).padStart(2, '0');
  const dateKey = (d) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
  const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
  const fold = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();

  function parseValor(s) {
    let t = String(s || '').replace(/R\$\s*/i, '').replace(/\s/g, '').trim();
    if (!t) return null;
    const neg = /^-|^\(.*\)$/.test(t);
    t = t.replace(/^[-+(]|\)$/g, '');
    if (!/^\d[\d.,]*$/.test(t)) return null;
    const lastComma = t.lastIndexOf(','), lastDot = t.lastIndexOf('.');
    if (lastComma > lastDot) t = t.replace(/\./g, '').replace(',', '.');
    else if (/^\d{1,3}(\.\d{3})+$/.test(t)) t = t.replace(/\./g, '');
    else t = t.replace(/,/g, '');
    const n = Number(t);
    if (!Number.isFinite(n)) return null;
    return round2(neg ? -n : n);
  }

  const GATILHO = /^(?:💸\s*|gast(?:o|ei|ou)\b\s*|g\s+(?=r?\$?\s*\d))/i;
  const temGatilho = (texto) => GATILHO.test(String(texto || '').trim());
  function parseMensagemGasto(texto, hoje) {
    let t = String(texto || '').trim();
    if (!GATILHO.test(t)) return null;
    t = t.replace(GATILHO, '').trim();
    const m = t.match(/(?:^|\s)(r\$\s*)?(\d{1,3}(?:\.\d{3})+(?:,\d{1,2})?|\d+(?:[.,]\d{1,2})?)(?=\s|$)/i);
    if (!m) return null;
    const valor = parseValor(m[2]);
    if (!valor || valor <= 0 || valor > 100000) return null;
    let resto = (t.slice(0, m.index) + ' ' + t.slice((m.index || 0) + m[0].length)).replace(/\s+/g, ' ').trim();
    let parcelas = 1;
    const px = resto.match(/(?:^|\s)(?:em\s+)?(\d{1,2})\s*x(?=\s|$)/i);
    if (px && Number(px[1]) >= 1 && Number(px[1]) <= 48) { parcelas = Number(px[1]); resto = (resto.slice(0, px.index) + ' ' + resto.slice((px.index || 0) + px[0].length)).replace(/\s+/g, ' ').trim(); }
    let data = hoje;
    const d0 = new Date(`${hoje}T12:00:00`);
    if (/\bontem\b/i.test(resto)) { d0.setDate(d0.getDate() - 1); data = dateKey(d0); resto = resto.replace(/\bontem\b/i, ''); }
    else if (/\banteontem\b/i.test(resto)) { d0.setDate(d0.getDate() - 2); data = dateKey(d0); resto = resto.replace(/\banteontem\b/i, ''); }
    else {
      const dm = resto.match(/\b(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?\b/);
      if (dm) {
        const y = dm[3] ? (dm[3].length === 2 ? 2000 + Number(dm[3]) : Number(dm[3])) : Number(hoje.slice(0, 4));
        const dd = Number(dm[1]), mm = Number(dm[2]);
        if (dd >= 1 && dd <= 31 && mm >= 1 && mm <= 12) {
          let k = `${y}-${pad2(mm)}-${pad2(dd)}`;
          if (!dm[3] && k > hoje) k = `${y - 1}-${pad2(mm)}-${pad2(dd)}`;
          data = k; resto = resto.replace(dm[0], '');
        }
      }
    }
    resto = resto.replace(/^(?:reais|real|no|na|em|de|com|pra|para|r\$)\s+/i, '').replace(/\s+/g, ' ').replace(/^[-–:,.\s]+|[-–:,.\s]+$/g, '').trim();
    return { valor, descricao: resto.slice(0, 120), data, parcelas };
  }

  // ── cartão (igual a src/lib/financas.ts: faturaDe, parcelar, acharCartao) ──
  const mesDe = (d) => d.slice(0, 7);
  const somaMes = (mes, n) => { const i = Number(mes.slice(0, 4)) * 12 + Number(mes.slice(5, 7)) - 1 + n; return `${Math.floor(i / 12)}-${pad2((i % 12) + 1)}`; };
  function faturaDe(data, c) {
    const mes = mesDe(data);
    if (!c || !c.fechamento) return mes;
    const fecha = Number(data.slice(8, 10)) >= c.fechamento ? somaMes(mes, 1) : mes;
    return c.vencimento && c.vencimento <= c.fechamento ? somaMes(fecha, 1) : fecha;
  }
  const ultimoDia = (mes) => new Date(Number(mes.slice(0, 4)), Number(mes.slice(5, 7)), 0).getDate();
  const vencimentoDe = (mes, c) => `${mes}-${pad2(Math.min(c.vencimento || 1, ultimoDia(mes)))}`;
  function parcelar(total, n, data, c) {
    const qtd = Math.max(1, Math.min(48, Math.floor(n) || 1));
    const base = Math.floor((total / qtd) * 100) / 100;
    const primeira = round2(total - base * (qtd - 1));
    const f0 = faturaDe(data, c);
    return Array.from({ length: qtd }, (_, i) => ({ valor: i === 0 ? primeira : base, parcela: qtd > 1 ? `${i + 1}/${qtd}` : '', fatura: somaMes(f0, i) }));
  }
  function acharCartao(descricao, cartoes) {
    const t = fold(descricao);
    let best = null;
    for (const c of (cartoes || []).filter((x) => x.ativo)) {
      const words = [c.nome, ...String(c.apelidos || '').split(',')].map(fold).filter((w) => w.length >= 2);
      for (const w of words) {
        const re = new RegExp(`(^|\\s)${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?=\\s|$)`);
        if (re.test(t) && (!best || w.length > best.w.length)) best = { id: c.id, w };
      }
    }
    if (!best) return { cartao_id: null, descricao };
    const words = descricao.split(/\s+/);
    const n = best.w.split(' ').length;
    for (let i = 0; i + n <= words.length; i++) {
      if (fold(words.slice(i, i + n).join(' ')) === best.w) {
        let a = i; if (a > 0 && /^(no|na|do|da|pelo|pela|cartao|cartão|com)$/i.test(words[a - 1])) a--;
        if (a > 0 && /^(no|na|pelo|pela|com)$/i.test(words[a - 1]) && /^cart[aã]o$/i.test(words[a])) a--;
        words.splice(a, i + n - a);
        break;
      }
    }
    return { cartao_id: best.id, descricao: words.join(' ').replace(/\s+/g, ' ').replace(/^[-–:,.\s]+|[-–:,.\s]+$/g, '').trim() };
  }

  const PADRAO = [
    [/\b(ifood|rappi|delivery|ze delivery|aiqfome)\b/, 'ifood e delivery'],
    [/\b(mercado|supermercado|padaria|acougue|hortifruti|feira|atacadao|assai|guanabara|mundial|prezunic|carrefour|extra)\b/, 'mercado'],
    [/\b(farmacia|drogaria|raia|pacheco|venancio|remedio|consulta|medico|dentista|exame)\b/, 'saude e farmacia'],
    [/\b(restaurante|lanchonete|bar|pizzaria|hamburgueria|churrascaria|cinema|saida|jantar|almoco)\b/, 'restaurantes e saidas'],
    [/\b(uber|99|posto|gasolina|combustivel|estacionamento|pedagio|lavagem|oficina|ipva|sem parar|veloe)\b/, 'carro'],
    [/\b(netflix|spotify|disney|hbo|max|prime video|amazon prime|youtube|icloud|apple\.com|google one|claude|chatgpt|deezer|globoplay)\b/, 'assinaturas'],
    [/\b(cabelo|barbearia|salao|unha|manicure|academia|smartfit|estetica)\b/, 'cuidados pessoais'],
    [/\b(renner|riachuelo|c&a|cea|zara|shein|roupa|tenis|centauro|netshoes)\b/, 'roupas'],
    [/\b(pet|petshop|petz|cobasi|racao|veterinario)\b/, 'pet'],
    [/\b(presente|aniversario)\b/, 'presentes'],
    [/\b(diarista|faxina|piscineiro|jardineiro)\b/, 'diarista e servicos'],
    [/\b(luz|enel|light|agua|gas|condominio|internet|tim|vivo|claro|oi)\b/, 'contas da casa'],
    [/\b(viagem|hotel|airbnb|passagem|latam|gol|azul|booking)\b/, 'lazer e viagens'],
  ];
  function adivinhar(texto, regras, cats) {
    const t = fold(texto);
    const vazio = { categoria_id: null, fixo_id: null, ignorar: false, fonte: null };
    if (!t) return vazio;
    const r = (regras || []).filter((x) => x.padrao && t.includes(fold(x.padrao))).sort((a, b) => b.padrao.length - a.padrao.length)[0];
    if (r) return { categoria_id: r.categoria_id, fixo_id: r.fixo_id, ignorar: !!r.ignorar, fonte: 'regra' };
    const ativas = (cats || []).filter((c) => c.ativo);
    const byNome = ativas.find((c) => { const n = fold(c.nome); return n.length > 2 && (t.includes(n) || n.split(' ').some((w) => w.length > 3 && new RegExp(`\\b${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`).test(t))); });
    if (byNome) return { ...vazio, categoria_id: byNome.id, fonte: 'nome' };
    for (const [re, nome] of PADRAO) if (re.test(t)) { const c = ativas.find((x) => fold(x.nome) === nome); if (c) return { ...vazio, categoria_id: c.id, fonte: 'padrao' }; }
    return vazio;
  }

  const brl = (n) => (Number(n) || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
  const MESES = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
  // resposta no WhatsApp depois de lançar
  function respostaLancado(r) {
    const d = `${r.data.slice(8, 10)}/${r.data.slice(5, 7)}`;
    const linhas = [`✅ Lançado: *${brl(r.valor)}*${r.descricao ? ` · ${r.descricao}` : ''} (${d})`];
    if (r.cartao) linhas.push(`💳 ${r.cartao}${r.parcelas > 1 ? ` · ${r.parcelas}x de ${brl(r.valorParcela)}` : ''} · ${r.parcelas > 1 ? '1ª na ' : ''}fatura de ${MESES[Number(r.fatura.slice(5, 7)) - 1]}${r.vence ? ` (vence ${r.vence.slice(8, 10)}/${r.vence.slice(5, 7)})` : ''}`);
    if (r.ignorar) linhas.push('🚫 Marcado como "não é gasto pessoal"');
    else if (r.fixo) linhas.push(`🔁 Pagamento da conta fixa: ${r.fixo}`);
    else if (r.categoria) linhas.push(`${r.emoji || '•'} ${r.categoria} · em ${MESES[Number((r.fatura || r.data).slice(5, 7)) - 1]}: ${brl(r.gastoMes)}${r.orcamento > 0 ? ` de ${brl(r.orcamento)}${r.gastoMes > r.orcamento ? ' ⚠️ passou do orçamento' : ''}` : ''}`);
    else linhas.push('❓ Sem categoria: defina no ERP (Finanças pessoais › Lançamentos)');
    return linhas.join('\n');
  }
  const AJUDA = 'Não entendi o valor 🤔 Exemplos:\n• gasto 45 farmácia\n• gasto 45 farmácia c6\n• gasto 1200 tv 10x nubank\n• gastei 32,90 no ifood ontem\n• gasto 120 mercado 10/12';

  root.TspFinancas = { fold, parseValor, parseMensagemGasto, temGatilho, adivinhar, respostaLancado, AJUDA, dateKey, faturaDe, vencimentoDe, parcelar, acharCartao };
})(typeof globalThis !== 'undefined' ? globalThis : this);
