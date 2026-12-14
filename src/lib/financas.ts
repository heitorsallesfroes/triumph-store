// Gestão › Finanças pessoais (casa + pessoal): regras puras, sem banco. Testadas em scripts/tests/financas.test.ts.
// - mês: contas fixas do mês (periodicidade, início e parcelas), resumo orçado x gasto por categoria
// - texto: categoria pelo texto (regras "palavra → categoria" e nome da categoria)
// - WhatsApp: "gasto 45 farmácia", "gastei 32,90 no ifood ontem", "g 1.200 diarista 10/12"
// - fatura: CSV do Nubank/C6/Itaú (ou linhas coladas "dd/mm descrição 123,45") → linhas para categorizar
// Tabelas: supabase/migrations/20261214120000_financas_pessoais.sql

export type Grupo = 'casa' | 'pessoal';
export type Periodicidade = 'mensal' | 'bimestral' | 'trimestral' | 'semestral' | 'anual';

export interface Categoria { id: string; nome: string; grupo: Grupo; emoji: string; orcamento: number; ordem: number; ativo: boolean }
export interface Fixo {
  id: string; descricao: string; categoria_id: string | null; grupo: Grupo; valor: number; periodicidade: Periodicidade;
  dia: number | null; pagamento: string; inicio: string | null; parcelas: number | null; ativo: boolean; obs: string;
}
export interface Lancamento {
  id: string; data: string; valor: number; descricao: string; categoria_id: string | null; fixo_id: string | null; ignorar: boolean;
  origem: 'manual' | 'whatsapp' | 'cartao'; cartao: string; parcela: string; chave: string | null;
  cartao_id?: string | null; fatura?: string | null;   // fatura = mês da fatura (AAAA-MM-01)
}
export interface Cartao { id: string; nome: string; apelidos: string; final: string; fechamento: number | null; vencimento: number | null; limite: number | null; cor: string; ordem: number; ativo: boolean }
export interface Pagamento { id: string; fixo_id: string | null; cartao_id: string | null; mes: string; pago_em: string; forma: string; valor: number | null }
export interface Regra { id: string; padrao: string; categoria_id: string | null; fixo_id: string | null; ignorar: boolean }

export const PERIODOS: Record<Periodicidade, { meses: number; label: string }> = {
  mensal: { meses: 1, label: 'Mensal' }, bimestral: { meses: 2, label: 'A cada 2 meses' }, trimestral: { meses: 3, label: 'A cada 3 meses' },
  semestral: { meses: 6, label: 'A cada 6 meses' }, anual: { meses: 12, label: 'Anual' },
};

export const tabelaFaltando = (e: unknown) => {
  const x = e as { code?: string; message?: string } | null;
  return !!x && (x.code === 'PGRST205' || x.code === '42P01' || /does not exist|could not find the table/i.test(String(x.message || '')));
};

// ── dinheiro ──
export const round2 = (n: number) => Math.round((Number(n) || 0) * 100) / 100;
export const brl = (n: number) => (Number(n) || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
// "1.234,56" | "1234.56" | "R$ 45" | "45,9" → número (null se não for valor)
export function parseValor(s: string): number | null {
  let t = String(s || '').replace(/R\$\s*/i, '').replace(/\s/g, '').trim();
  if (!t) return null;
  const neg = /^-|^\(.*\)$/.test(t);
  t = t.replace(/^[-+(]|\)$/g, '');
  if (!/^\d[\d.,]*$/.test(t)) return null;
  const lastComma = t.lastIndexOf(','), lastDot = t.lastIndexOf('.');
  if (lastComma > lastDot) t = t.replace(/\./g, '').replace(',', '.');      // 1.234,56 / 45,9
  else if (/^\d{1,3}(\.\d{3})+$/.test(t)) t = t.replace(/\./g, '');          // 1.200 (milhar)
  else t = t.replace(/,/g, '');                                              // 1,234.56 / 45.90
  const n = Number(t);
  if (!Number.isFinite(n)) return null;
  return round2(neg ? -n : n);
}

// ── datas (AAAA-MM-DD, sem fuso) ──
export const pad2 = (n: number) => String(n).padStart(2, '0');
export const dateKey = (d: Date) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
export const mesDe = (data: string) => data.slice(0, 7);                      // 'AAAA-MM'
export const mesIndex = (mes: string) => Number(mes.slice(0, 4)) * 12 + Number(mes.slice(5, 7)) - 1;
export const mesDoIndex = (i: number) => `${Math.floor(i / 12)}-${pad2((i % 12) + 1)}`;
export const somaMes = (mes: string, n: number) => mesDoIndex(mesIndex(mes) + n);
const MESES = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
export const mesLabel = (mes: string) => `${MESES[Number(mes.slice(5, 7)) - 1]} de ${mes.slice(0, 4)}`;
export const mesCurto = (mes: string) => `${MESES[Number(mes.slice(5, 7)) - 1].slice(0, 3)}/${mes.slice(2, 4)}`;

// ── contas fixas ──
// valor por mês (equivalente): R$ 4.500 por ano = R$ 375/mês
export const valorMensal = (f: Pick<Fixo, 'valor' | 'periodicidade'>) => round2((Number(f.valor) || 0) / (PERIODOS[f.periodicidade]?.meses || 1));
// último mês com cobrança (null = sem fim)
export function fimDoFixo(f: Pick<Fixo, 'inicio' | 'parcelas' | 'periodicidade'>): string | null {
  if (!f.parcelas || !f.inicio) return null;
  return somaMes(mesDe(f.inicio), (f.parcelas - 1) * (PERIODOS[f.periodicidade]?.meses || 1));
}
// a conta entra no custo deste mês? (ativa, já começou e não acabou)
export function fixoNoMes(f: Fixo, mes: string): boolean {
  if (!f.ativo) return false;
  if (f.inicio && mesIndex(mes) < mesIndex(mesDe(f.inicio))) return false;
  const fim = fimDoFixo(f);
  if (fim && mesIndex(mes) > mesIndex(fim) + (PERIODOS[f.periodicidade]?.meses || 1) - 1) return false;
  return true;
}
// "3/20" no mês (só para parcelado)
export function parcelaNoMes(f: Fixo, mes: string): string | null {
  if (!f.parcelas || !f.inicio) return null;
  const n = Math.floor((mesIndex(mes) - mesIndex(mesDe(f.inicio))) / (PERIODOS[f.periodicidade]?.meses || 1)) + 1;
  return n >= 1 && n <= f.parcelas ? `${n}/${f.parcelas}` : null;
}

// ── cartão: em qual fatura a compra cai ──
// Compra no dia do fechamento ou depois vai para a fatura seguinte. A fatura tem o nome do MÊS EM QUE VENCE.
export function faturaDe(data: string, c: Pick<Cartao, 'fechamento' | 'vencimento'> | null | undefined): string {
  const mes = mesDe(data);
  if (!c || !c.fechamento) return mes;
  const fecha = Number(data.slice(8, 10)) >= c.fechamento ? somaMes(mes, 1) : mes;   // mês em que essa fatura fecha
  return c.vencimento && c.vencimento <= c.fechamento ? somaMes(fecha, 1) : fecha;   // vence no mesmo mês ou no seguinte
}
const ultimoDia = (mes: string) => new Date(Number(mes.slice(0, 4)), Number(mes.slice(5, 7)), 0).getDate();
export const vencimentoDe = (mes: string, c: Pick<Cartao, 'vencimento'>) => `${mes}-${pad2(Math.min(c.vencimento || 1, ultimoDia(mes)))}`;
export function fechamentoDe(mes: string, c: Pick<Cartao, 'fechamento' | 'vencimento'>): string {
  const m = c.vencimento && c.fechamento && c.vencimento <= c.fechamento ? somaMes(mes, -1) : mes;
  return `${m}-${pad2(Math.min(c.fechamento || 1, ultimoDia(m)))}`;
}
// mês em que o gasto conta no custo de vida: no cartão, o mês da fatura; senão, o mês da data
export const competencia = (l: Pick<Lancamento, 'data' | 'fatura'>) => (l.fatura ? mesDe(l.fatura) : mesDe(l.data));
// compra parcelada no cartão → uma linha por parcela, cada uma na sua fatura (a 1ª leva os centavos que sobram)
export function parcelar(total: number, n: number, data: string, c: Pick<Cartao, 'fechamento' | 'vencimento'> | null): { valor: number; parcela: string; fatura: string }[] {
  const qtd = Math.max(1, Math.min(48, Math.floor(n) || 1));
  const base = Math.floor((total / qtd) * 100) / 100;
  const primeira = round2(total - base * (qtd - 1));
  const f0 = faturaDe(data, c);
  return Array.from({ length: qtd }, (_, i) => ({ valor: i === 0 ? primeira : base, parcela: qtd > 1 ? `${i + 1}/${qtd}` : '', fatura: somaMes(f0, i) }));
}
// "gasto 45 farmácia c6" → o cartão pelo nome ou apelido (palavra inteira); o texto sai sem ele
export function acharCartao(descricao: string, cartoes: Pick<Cartao, 'id' | 'nome' | 'apelidos' | 'ativo'>[]): { cartao_id: string | null; descricao: string } {
  const t = fold(descricao);
  let best: { id: string; w: string } | null = null;
  for (const c of cartoes.filter((x) => x.ativo)) {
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

// ── resumo do mês ──
export interface LinhaCategoria { categoria: Categoria | null; orcamento: number; gasto: number; fixos: number; lancamentos: number }
export interface ResumoMes {
  mes: string;
  fixos: { fixo: Fixo; valor: number; parcela: string | null; pago: boolean }[];
  totalFixos: number;
  porCategoria: LinhaCategoria[];           // variáveis (o que foi lançado) x orçamento, por categoria
  totalOrcadoVariavel: number;
  totalGastoVariavel: number;
  semCategoria: number;                     // lançamentos sem categoria (falta definir)
  aPagar: number;                           // contas fixas do mês ainda não marcadas como pagas
  previsto: number;                         // fixos + orçamento dos variáveis
  realizado: number;                        // fixos + o que já foi gasto nos variáveis
  porGrupo: Record<Grupo, { fixos: number; orcado: number; gasto: number }>;
}
export function resumoMes(cats: Categoria[], fixos: Fixo[], lancs: Lancamento[], mes: string, pagamentos: Pagamento[] = []): ResumoMes {
  const doMes = lancs.filter((l) => competencia(l) === mes);
  const pagos = new Set([...doMes.filter((l) => l.fixo_id).map((l) => l.fixo_id), ...pagamentos.filter((p) => p.fixo_id && mesDe(p.mes) === mes).map((p) => p.fixo_id)]);
  const fx = fixos.filter((f) => fixoNoMes(f, mes)).map((f) => ({ fixo: f, valor: valorMensal(f), parcela: parcelaNoMes(f, mes), pago: pagos.has(f.id) }));
  const variaveis = doMes.filter((l) => !l.fixo_id && !l.ignorar);
  const byCat = new Map<string, LinhaCategoria>();
  const ativas = cats.filter((c) => c.ativo).sort((a, b) => a.ordem - b.ordem || a.nome.localeCompare(b.nome));
  for (const c of ativas) byCat.set(c.id, { categoria: c, orcamento: Number(c.orcamento) || 0, gasto: 0, fixos: 0, lancamentos: 0 });
  const semCat: LinhaCategoria = { categoria: null, orcamento: 0, gasto: 0, fixos: 0, lancamentos: 0 };
  for (const l of variaveis) {
    const row = (l.categoria_id && byCat.get(l.categoria_id)) || semCat;
    row.gasto = round2(row.gasto + Number(l.valor)); row.lancamentos++;
  }
  for (const f of fx) { const row = f.fixo.categoria_id && byCat.get(f.fixo.categoria_id); if (row) row.fixos = round2(row.fixos + f.valor); }
  const porCategoria = [...byCat.values()].filter((r) => r.orcamento > 0 || r.gasto > 0); // só o que tem orçamento ou gasto lançado
  if (semCat.lancamentos) porCategoria.push(semCat);
  const porGrupo: ResumoMes['porGrupo'] = { casa: { fixos: 0, orcado: 0, gasto: 0 }, pessoal: { fixos: 0, orcado: 0, gasto: 0 } };
  for (const f of fx) porGrupo[f.fixo.grupo].fixos = round2(porGrupo[f.fixo.grupo].fixos + f.valor);
  for (const r of porCategoria) { const g = r.categoria?.grupo || 'pessoal'; porGrupo[g].orcado = round2(porGrupo[g].orcado + r.orcamento); porGrupo[g].gasto = round2(porGrupo[g].gasto + r.gasto); }
  const totalFixos = round2(fx.reduce((s, f) => s + f.valor, 0));
  const totalOrcadoVariavel = round2(porCategoria.reduce((s, r) => s + r.orcamento, 0));
  const totalGastoVariavel = round2(porCategoria.reduce((s, r) => s + r.gasto, 0));
  return {
    mes, fixos: fx.sort((a, b) => (a.fixo.dia || 99) - (b.fixo.dia || 99) || b.valor - a.valor), totalFixos, porCategoria,
    totalOrcadoVariavel, totalGastoVariavel, semCategoria: semCat.lancamentos, aPagar: round2(fx.filter((f) => !f.pago).reduce((s, f) => s + f.valor, 0)),
    previsto: round2(totalFixos + porCategoria.reduce((s, r) => s + Math.max(r.orcamento, r.gasto), 0)),
    realizado: round2(totalFixos + totalGastoVariavel), porGrupo,
  };
}

// ── categoria pelo texto ──
export const fold = (s: string) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
// palavras-chave de fábrica (servem enquanto não houver regra cadastrada)
const PADRAO: [RegExp, string][] = [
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
export interface Palpite { categoria_id: string | null; fixo_id: string | null; ignorar: boolean; fonte: 'regra' | 'nome' | 'padrao' | null }
export function adivinhar(texto: string, regras: Regra[], cats: Categoria[]): Palpite {
  const t = fold(texto);
  const vazio: Palpite = { categoria_id: null, fixo_id: null, ignorar: false, fonte: null };
  if (!t) return vazio;
  // 1) regra cadastrada (a mais específica = maior padrão)
  const r = regras.filter((x) => x.padrao && t.includes(fold(x.padrao))).sort((a, b) => b.padrao.length - a.padrao.length)[0];
  if (r) return { categoria_id: r.categoria_id, fixo_id: r.fixo_id, ignorar: !!r.ignorar, fonte: 'regra' };
  const ativas = cats.filter((c) => c.ativo);
  // 2) o nome da categoria no texto ("mercado", "presentes")
  const byNome = ativas.find((c) => { const n = fold(c.nome); return n.length > 2 && (t.includes(n) || n.split(' ').some((w) => w.length > 3 && new RegExp(`\\b${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`).test(t))); });
  if (byNome) return { ...vazio, categoria_id: byNome.id, fonte: 'nome' };
  // 3) palavras-chave de fábrica
  for (const [re, nome] of PADRAO) if (re.test(t)) { const c = ativas.find((x) => fold(x.nome) === nome); if (c) return { ...vazio, categoria_id: c.id, fonte: 'padrao' }; }
  return vazio;
}
// padrão de regra a partir de uma descrição de fatura ("IFOOD *IFOOD.COM AGENCIA" → "ifood")
export function padraoDaDescricao(desc: string): string {
  const t = fold(desc).replace(/[*_#]/g, ' ').replace(/\d{2,}/g, ' ').replace(/\s+/g, ' ').trim();
  const words = t.split(' ').filter((w) => w.length > 2 && !/^(pg|pag|com|br|ltda|me|sa|eireli|www|de|da|do)$/.test(w));
  return (words.slice(0, 2).join(' ') || t).slice(0, 40);
}

// ── WhatsApp: "gasto 45 farmácia" ──
export interface GastoMsg { valor: number; descricao: string; data: string; parcelas: number }
const GATILHO = /^(?:💸\s*|gast(?:o|ei|ou)\b\s*|g\s+(?=r?\$?\s*\d))/i;
export function parseMensagemGasto(texto: string, hoje: string): GastoMsg | null {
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
        if (!dm[3] && k > hoje) k = `${y - 1}-${pad2(mm)}-${pad2(dd)}`; // "28/12" em janeiro = ano passado
        data = k; resto = resto.replace(dm[0], '');
      }
    }
  }
  resto = resto.replace(/^(?:reais|real|no|na|em|de|com|pra|para|r\$)\s+/i, '').replace(/\s+/g, ' ').replace(/^[-–:,.\s]+|[-–:,.\s]+$/g, '').trim();
  return { valor, descricao: resto.slice(0, 120), data, parcelas };
}

// ── fatura do cartão ──
export interface LinhaFatura { data: string; descricao: string; valor: number; parcela: string; chave: string }
function splitCsv(line: string, sep: string): string[] {
  const out: string[] = []; let cur = ''; let q = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') { if (q && line[i + 1] === '"') { cur += '"'; i++; } else q = !q; }
    else if (ch === sep && !q) { out.push(cur); cur = ''; }
    else cur += ch;
  }
  out.push(cur);
  return out.map((s) => s.trim());
}
// "2026-12-03" | "03/12/2026" | "03/12" (ano da fatura) → AAAA-MM-DD
export function parseData(s: string, anoPadrao: number, hoje?: string): string | null {
  const t = String(s || '').trim();
  let m = t.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = t.match(/^(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?$/);
  if (m) {
    const y = m[3] ? (m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3])) : anoPadrao;
    const k = `${y}-${pad2(Number(m[2]))}-${pad2(Number(m[1]))}`;
    if (!m[3] && hoje && k > hoje) return `${y - 1}-${pad2(Number(m[2]))}-${pad2(Number(m[1]))}`;
    return k;
  }
  const MES3: Record<string, number> = { jan: 1, fev: 2, mar: 3, abr: 4, mai: 5, jun: 6, jul: 7, ago: 8, set: 9, out: 10, nov: 11, dez: 12 };
  m = fold(t).match(/^(\d{1,2})\s*(?:de\s*)?([a-z]{3})/);
  if (m && MES3[m[2]]) { const k = `${anoPadrao}-${pad2(MES3[m[2]])}-${pad2(Number(m[1]))}`; return hoje && k > hoje ? `${anoPadrao - 1}-${pad2(MES3[m[2]])}-${pad2(Number(m[1]))}` : k; }
  return null;
}
const PULAR = /\b(pagamento (recebido|efetuado|de fatura)|pagto|pag fatura|estorno|credito de|ajuste a credito|saldo anterior|total da fatura|encargos|iof de)\b/;
export function parseFatura(texto: string, cartao: string, hoje: string): { linhas: LinhaFatura[]; ignoradas: number } {
  const ano = Number(hoje.slice(0, 4));
  const raw = String(texto || '').replace(/\r/g, '').split('\n').map((l) => l.trim()).filter(Boolean);
  const linhas: LinhaFatura[] = []; let ignoradas = 0;
  const seen = new Map<string, number>();
  const push = (data: string, descricao: string, valor: number, parcela: string) => {
    const d = descricao.replace(/\s+/g, ' ').trim();
    if (!d || !valor) { ignoradas++; return; }
    if (valor < 0 || PULAR.test(fold(d))) { ignoradas++; return; }
    const base = `${fold(cartao)}|${data}|${fold(d)}|${valor.toFixed(2)}|${parcela}`;
    const n = (seen.get(base) || 0) + 1; seen.set(base, n);
    linhas.push({ data, descricao: d.slice(0, 120), valor: round2(valor), parcela, chave: `fat:${base}|${n}` });
  };
  if (!raw.length) return { linhas, ignoradas };
  const sep = (raw[0].match(/;/g) || []).length > (raw[0].match(/,/g) || []).length ? ';' : ',';
  const head = splitCsv(raw[0], sep).map(fold);
  const col = (re: RegExp) => head.findIndex((h) => re.test(h));
  const iData = col(/^(data|date)/), iDesc = col(/(descri|title|estabelecimento|historico|lancamento)/), iParc = col(/^parcela|installment/);
  const iValor = (() => { const brl = head.findIndex((h) => /^valor.*r\$/.test(h)); return brl >= 0 ? brl : col(/^(valor|amount|value)/); })();
  if (iData >= 0 && iDesc >= 0 && iValor >= 0) {
    for (const line of raw.slice(1)) {
      const c = splitCsv(line, sep);
      const data = parseData(c[iData], ano, hoje); const v = parseValor(c[iValor] || '');
      if (!data || v == null) { ignoradas++; continue; }
      const p = iParc >= 0 ? String(c[iParc] || '').trim() : '';
      push(data, c[iDesc] || '', v, /^\d+\s*\/\s*\d+$/.test(p) ? p.replace(/\s/g, '') : (fold(p) === 'unica' ? '' : (p.match(/\d+\/\d+/)?.[0] || '')));
    }
    return { linhas, ignoradas };
  }
  // linhas coladas do app/PDF: "03/12 IFOOD *RESTAURANTE 45,90" (parcela "02/10" opcional)
  for (const line of raw) {
    const m = line.match(/^(\d{1,2}\/\d{1,2}(?:\/\d{2,4})?|\d{1,2}\s*(?:de\s*)?[A-Za-zç]{3,})\s+(.+?)\s+(-?\s*(?:R\$\s*)?-?\d{1,3}(?:\.\d{3})*,\d{2}|-?\s*(?:R\$\s*)?-?\d+[.,]\d{2})\s*$/i);
    if (!m) { ignoradas++; continue; }
    const data = parseData(m[1], ano, hoje); const v = parseValor(m[3].replace(/\s/g, ''));
    if (!data || v == null) { ignoradas++; continue; }
    let desc = m[2]; let parcela = '';
    const pm = desc.match(/\s(?:parc(?:ela)?\s*)?(\d{1,2})\s*\/\s*(\d{1,2})$/i);
    if (pm) { parcela = `${Number(pm[1])}/${Number(pm[2])}`; desc = desc.slice(0, pm.index); }
    push(data, desc, v, parcela);
  }
  return { linhas, ignoradas };
}
