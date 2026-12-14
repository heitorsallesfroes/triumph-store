// 💰 Gestão › Finanças pessoais: custo de vida da CASA e PESSOAL (não é a loja; a loja fica em Custos Operacionais).
// Abas: RESUMO (mês: contas fixas + gastos que variam x orçamento), LANÇAMENTOS (manual; os do WhatsApp chegam pela
// extensão: "gasto 45 farmácia"), CONTAS FIXAS (com periodicidade e parcelas), FATURA (cola/abre o CSV do cartão e
// define a categoria de cada gasto; a escolha vira regra) e CATEGORIAS (orçamento por mês + regras).
// Regras puras em src/lib/financas.ts (scripts/tests/financas.test.ts).
// Tabelas: supabase/migrations/20261214120000_financas_pessoais.sql — sem ela a página mostra o aviso.
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import {
  Wallet, ChevronLeft, ChevronRight, Calendar, Plus, Trash2, X, Pencil, Upload, Tags, ListChecks, Home as HomeIcon, User,
  AlertTriangle, Loader2, Check, MessageCircle, CreditCard, Repeat,
} from 'lucide-react';
import { supabase } from '../lib/supabase';
import { useErpDirty, useErpRefresh } from '../lib/erpRefresh';
import { initialTab, writeTab } from '../lib/erpRoute';
import {
  PERIODOS, adivinhar, brl, competencia, dateKey, faturaDe, fechamentoDe, fimDoFixo, fixoNoMes, fold, mesCurto, mesDe, mesLabel, padraoDaDescricao,
  parcelar, parseFatura, parseValor, resumoMes, round2, somaMes, tabelaFaltando, valorMensal, vencimentoDe,
  type Cartao, type Categoria, type Fixo, type Grupo, type Lancamento, type LinhaFatura, type Pagamento, type Periodicidade, type Regra,
} from '../lib/financas';

const PAGE = 'financas';
const MIGRATION = 'supabase/migrations/20261214120000_financas_pessoais.sql e 20261214130000_financas_cartoes.sql';
const TABS = ['resumo', 'lancamentos', 'cartoes', 'fixos', 'fatura', 'categorias'] as const;
type Tab = (typeof TABS)[number];
const CARTOES = ['Cartão C6', 'Nubank PJ', 'Itaú PF', 'Itaú PJ'];
const FORMAS = ['Itaú PF', 'Itaú PJ', 'Nubank PJ', 'Cartão C6', 'Débito automático', 'Pix', 'Dinheiro'];
const dm = (d: string) => `${d.slice(8, 10)}/${d.slice(5, 7)}`;
const ORIGEM: Record<Lancamento['origem'], { label: string; icon: ReactNode; cls: string }> = {
  manual: { label: 'Manual', icon: <Pencil size={11} />, cls: 'bg-gray-700 text-gray-300' },
  whatsapp: { label: 'WhatsApp', icon: <MessageCircle size={11} />, cls: 'bg-green-500/15 text-green-400' },
  cartao: { label: 'Fatura', icon: <CreditCard size={11} />, cls: 'bg-blue-500/15 text-blue-400' },
};
const inp = 'w-full bg-gray-700 text-white rounded-lg px-3 py-2 border border-gray-600 focus:border-orange-500 focus:outline-none text-sm';
const btn = 'inline-flex items-center gap-2 bg-orange-500 text-white px-4 py-2 rounded-lg hover:bg-orange-600 transition-colors text-sm font-medium disabled:opacity-50';
const btn2 = 'inline-flex items-center gap-2 bg-gray-700 text-white px-3 py-2 rounded-lg hover:bg-gray-600 transition-colors text-sm';
const card = 'bg-gray-800 rounded-xl border border-gray-700';
const errMsg = (e: unknown) => (e && typeof e === 'object' && 'message' in e ? String((e as { message: unknown }).message) : String(e));
const hojeKey = () => dateKey(new Date());
const num = (v: unknown) => Number(v) || 0;

export default function FinancasPessoais() {
  const [tab, setTab] = useState<Tab>(() => initialTab(PAGE, TABS, 'resumo'));
  const choose = (t: Tab) => { setTab(t); writeTab(PAGE, t === 'resumo' ? null : t); };
  const [mes, setMes] = useState(() => mesDe(hojeKey()));
  const [cats, setCats] = useState<Categoria[]>([]);
  const [fixos, setFixos] = useState<Fixo[]>([]);
  const [lancs, setLancs] = useState<Lancamento[]>([]);
  const [regras, setRegras] = useState<Regra[]>([]);
  const [cartoes, setCartoes] = useState<Cartao[]>([]);
  const [pagamentos, setPagamentos] = useState<Pagamento[]>([]);
  const [config, setConfig] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [missing, setMissing] = useState(false);
  const [erro, setErro] = useState<string | null>(null);

  const load = useCallback(async () => {
    setErro(null);
    const desde = `${somaMes(mesDe(hojeKey()), -24)}-01`;
    const [c, f, l, r, k, p, g] = await Promise.all([
      supabase.from('pf_categorias').select('*').order('ordem'),
      supabase.from('pf_fixos').select('*').order('descricao'),
      supabase.from('pf_lancamentos').select('*').gte('data', desde).order('data', { ascending: false }).order('created_at', { ascending: false }).limit(5000),
      supabase.from('pf_regras').select('*').order('padrao'),
      supabase.from('pf_cartoes').select('*').order('ordem').order('nome'),
      supabase.from('pf_pagamentos').select('*').gte('mes', desde).limit(5000),
      supabase.from('pf_config').select('*'),
    ]);
    const e = c.error || f.error || l.error || r.error || k.error || p.error || g.error;
    if (e) { if (tabelaFaltando(e)) setMissing(true); else setErro(errMsg(e)); setLoading(false); return; }
    setMissing(false);
    setCats((c.data || []).map((x) => ({ ...x, orcamento: num(x.orcamento) })) as Categoria[]);
    setFixos((f.data || []).map((x) => ({ ...x, valor: num(x.valor) })) as Fixo[]);
    setLancs((l.data || []).map((x) => ({ ...x, valor: num(x.valor) })) as Lancamento[]);
    setRegras((r.data || []) as Regra[]);
    setCartoes((k.data || []).map((x) => ({ ...x, limite: x.limite == null ? null : num(x.limite) })) as Cartao[]);
    setPagamentos((p.data || []).map((x) => ({ ...x, valor: x.valor == null ? null : num(x.valor) })) as Pagamento[]);
    setConfig(Object.fromEntries((g.data || []).map((x) => [x.chave, x.valor])));
    setLoading(false);
  }, []);
  useEffect(() => { load(); }, [load]);
  useErpRefresh(load);

  const catById = useMemo(() => new Map(cats.map((c) => [c.id, c])), [cats]);
  const run = async (p: PromiseLike<{ error: unknown }>) => { const { error } = await p; if (error) { setErro(errMsg(error)); return false; } return true; };

  if (loading) return <div className="p-8 text-gray-400 flex items-center gap-2"><Loader2 className="animate-spin" size={18} /> Carregando…</div>;

  return (
    <div className="p-4 md:p-6 max-w-6xl mx-auto" data-testid="financas">
      <div className="flex flex-wrap justify-between items-end gap-3 mb-5">
        <div>
          <h1 className="text-3xl font-bold text-white flex items-center gap-3"><Wallet size={30} className="text-orange-500" /> Finanças pessoais</h1>
          <p className="text-gray-400 text-sm mt-1">Custo de vida da casa e pessoal. A loja fica em Custos Operacionais.</p>
        </div>
        {tab !== 'categorias' && tab !== 'fatura' && <MesPicker mes={mes} onChange={setMes} />}
      </div>

      {missing && (
        <div className="mb-5 rounded-xl border border-yellow-500/40 bg-yellow-500/10 p-4 text-yellow-200 text-sm flex gap-3">
          <AlertTriangle size={18} className="flex-shrink-0 mt-0.5" />
          <div>Falta aplicar a migration <code className="text-yellow-100">{MIGRATION}</code> no Supabase. Sem ela nada é salvo.</div>
        </div>
      )}
      {erro && (
        <div className="mb-4 rounded-lg border border-red-500/40 bg-red-500/10 p-3 text-red-300 text-sm flex justify-between gap-3">
          <span>{erro}</span><button onClick={() => setErro(null)}><X size={16} /></button>
        </div>
      )}

      <div className="flex flex-wrap gap-2 mb-5">
        {([['resumo', 'Resumo', <Wallet size={15} />], ['lancamentos', 'Lançamentos', <ListChecks size={15} />], ['cartoes', 'Cartões', <CreditCard size={15} />],
          ['fixos', 'Contas fixas', <Repeat size={15} />], ['fatura', 'Importar fatura', <Upload size={15} />], ['categorias', 'Categorias e ajustes', <Tags size={15} />]] as [Tab, string, ReactNode][]).map(([id, label, icon]) => (
          <button key={id} onClick={() => choose(id)}
            className={`inline-flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-medium border transition-colors ${tab === id ? 'bg-orange-500/15 border-orange-500 text-orange-400' : 'border-gray-700 text-gray-400 hover:text-white hover:bg-gray-700'}`}>
            {icon}{label}
          </button>
        ))}
      </div>

      {!missing && tab === 'resumo' && <Resumo mes={mes} cats={cats} fixos={fixos} lancs={lancs} pagamentos={pagamentos} cartoes={cartoes} run={run} reload={load} onTab={choose} />}
      {!missing && tab === 'lancamentos' && <Lancamentos mes={mes} cats={cats} catById={catById} fixos={fixos} lancs={lancs} regras={regras} cartoes={cartoes} run={run} reload={load} />}
      {!missing && tab === 'cartoes' && <Cartoes mes={mes} setMes={setMes} cats={cats} fixos={fixos} lancs={lancs} cartoes={cartoes} pagamentos={pagamentos} run={run} reload={load} onImport={() => choose('fatura')} />}
      {!missing && tab === 'fixos' && <Fixos mes={mes} cats={cats} catById={catById} fixos={fixos} pagamentos={pagamentos} run={run} reload={load} />}
      {!missing && tab === 'fatura' && <Fatura cats={cats} fixos={fixos} lancs={lancs} regras={regras} cartoes={cartoes} run={run} reload={load} onDone={() => choose('lancamentos')} />}
      {!missing && tab === 'categorias' && <Categorias cats={cats} catById={catById} fixos={fixos} regras={regras} config={config} run={run} reload={load} />}
    </div>
  );
}

function MesPicker({ mes, onChange }: { mes: string; onChange: (m: string) => void }) {
  return (
    <div className={`${card} flex items-center gap-1 p-1`}>
      <button onClick={() => onChange(somaMes(mes, -1))} className="p-2 rounded-lg text-gray-400 hover:text-white hover:bg-gray-700" aria-label="Mês anterior"><ChevronLeft size={18} /></button>
      <div className="flex items-center gap-2 px-3 py-1.5 rounded-lg bg-orange-500/15 border border-orange-500/40 min-w-[170px] justify-center">
        <Calendar size={14} className="text-orange-400" /><span className="text-orange-300 font-semibold text-sm capitalize">{mesLabel(mes)}</span>
      </div>
      <button onClick={() => onChange(somaMes(mes, 1))} className="p-2 rounded-lg text-gray-400 hover:text-white hover:bg-gray-700" aria-label="Próximo mês"><ChevronRight size={18} /></button>
    </div>
  );
}

const Stat = ({ label, value, sub, tone = 'text-white' }: { label: string; value: string; sub?: ReactNode; tone?: string }) => (
  <div className={`${card} p-4`}>
    <p className="text-gray-400 text-xs mb-1">{label}</p>
    <p className={`text-2xl font-bold ${tone}`}>{value}</p>
    {sub && <p className="text-gray-500 text-xs mt-1">{sub}</p>}
  </div>
);

// ───────────────────────── RESUMO ─────────────────────────
function Resumo({ mes, cats, fixos, lancs, pagamentos, cartoes, run, reload, onTab }: CommonProps & { mes: string; cats: Categoria[]; fixos: Fixo[]; lancs: Lancamento[]; pagamentos: Pagamento[]; cartoes: Cartao[]; onTab: (t: Tab) => void }) {
  const r = useMemo(() => resumoMes(cats, fixos, lancs, mes, pagamentos), [cats, fixos, lancs, mes, pagamentos]);
  const faturas = cartoes.filter((c) => c.ativo).map((c) => ({ c, total: round2(lancs.filter((l) => l.cartao_id === c.id && l.fatura && mesDe(l.fatura) === mes).reduce((s, l) => s + l.valor, 0)), pago: pagamentos.find((p) => p.cartao_id === c.id && mesDe(p.mes) === mes) })).filter((x) => x.total > 0);
  const proximos = useMemo(() => Array.from({ length: 12 }, (_, i) => { const m = somaMes(mes, i); return { m, r: resumoMes(cats, fixos, [], m) }; }), [cats, fixos, mes]);
  const maxProx = Math.max(1, ...proximos.map((p) => p.r.previsto));
  const vazio = !fixos.length && !lancs.length;
  return (
    <div className="space-y-5">
      {vazio && (
        <div className={`${card} p-5 text-sm text-gray-300`}>
          Comece cadastrando suas <button className="text-orange-400 underline" onClick={() => onTab('fixos')}>contas fixas</button> e o
          {' '}<button className="text-orange-400 underline" onClick={() => onTab('categorias')}>orçamento</button> dos gastos que variam (mercado, iFood…).
        </div>
      )}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        <Stat label="Custo de vida previsto" value={brl(r.previsto)} sub="fixos + orçamento dos variáveis" tone="text-orange-400" />
        <Stat label="Contas fixas" value={brl(r.totalFixos)} sub={r.aPagar > 0 ? <span className="text-yellow-400">falta pagar {brl(r.aPagar)}</span> : <span className="text-green-400">todas pagas ✓</span>} />
        <Stat label="Variáveis: gasto até agora" value={brl(r.totalGastoVariavel)} sub={`de ${brl(r.totalOrcadoVariavel)} de orçamento`}
          tone={r.totalGastoVariavel > r.totalOrcadoVariavel && r.totalOrcadoVariavel > 0 ? 'text-red-400' : 'text-green-400'} />
        <Stat label="Total já gasto no mês" value={brl(r.realizado)} sub={r.semCategoria ? <button className="text-yellow-400 underline" onClick={() => onTab('lancamentos')}>{r.semCategoria} sem categoria</button> : 'fixos + variáveis lançados'} />
      </div>

      <div className="grid md:grid-cols-2 gap-4">
        {(['casa', 'pessoal'] as Grupo[]).map((g) => {
          const x = r.porGrupo[g];
          return (
            <div key={g} className={`${card} p-4 flex items-center gap-4`}>
              <div className="w-11 h-11 rounded-full bg-orange-500/15 flex items-center justify-center text-orange-400">{g === 'casa' ? <HomeIcon size={20} /> : <User size={20} />}</div>
              <div className="flex-1 min-w-0">
                <p className="text-white font-semibold">{g === 'casa' ? 'Casa' : 'Pessoal'}</p>
                <p className="text-gray-400 text-xs">Fixos {brl(x.fixos)} · variáveis {brl(x.gasto)} de {brl(x.orcado)}</p>
              </div>
              <p className="text-white font-bold text-lg">{brl(round2(x.fixos + Math.max(x.orcado, x.gasto)))}</p>
            </div>
          );
        })}
      </div>

      <div className="grid lg:grid-cols-2 gap-5">
        <div className={`${card} p-4`}>
          <h3 className="text-white font-semibold mb-3">Gastos que variam × orçamento</h3>
          {!r.porCategoria.length && <p className="text-gray-500 text-sm">Nada lançado nem orçado neste mês.</p>}
          <div className="space-y-3">
            {r.porCategoria.map((row) => {
              const pct = row.orcamento > 0 ? Math.min(100, (row.gasto / row.orcamento) * 100) : row.gasto > 0 ? 100 : 0;
              const over = row.orcamento > 0 && row.gasto > row.orcamento;
              return (
                <div key={row.categoria?.id || 'sem'}>
                  <div className="flex justify-between text-sm mb-1 gap-2">
                    <span className="text-gray-200 truncate">{row.categoria ? `${row.categoria.emoji} ${row.categoria.nome}` : '❓ Sem categoria'}</span>
                    <span className={`whitespace-nowrap ${over ? 'text-red-400' : 'text-gray-300'}`}>{brl(row.gasto)}{row.orcamento > 0 && <span className="text-gray-500"> / {brl(row.orcamento)}</span>}</span>
                  </div>
                  <div className="h-2 rounded-full bg-gray-700 overflow-hidden"><div className={`h-full rounded-full ${over ? 'bg-red-500' : row.categoria ? 'bg-orange-500' : 'bg-yellow-500'}`} style={{ width: `${pct}%` }} /></div>
                </div>
              );
            })}
          </div>
        </div>

        <div className={`${card} p-4`}>
          <h3 className="text-white font-semibold mb-3 flex justify-between"><span>Contas fixas do mês</span><span className="text-xs font-normal text-gray-400">{r.fixos.filter((f) => f.pago).length}/{r.fixos.length} pagas</span></h3>
          {!r.fixos.length && <p className="text-gray-500 text-sm">Nenhuma conta fixa neste mês.</p>}
          <div className="divide-y divide-gray-700">
            {r.fixos.map(({ fixo: f, valor, parcela, pago }) => (
              <div key={f.id} className="flex items-center gap-3 py-2 text-sm">
                <span className="w-8 text-center text-gray-500 text-xs">{f.dia ? `dia ${f.dia}` : ''}</span>
                <div className="flex-1 min-w-0">
                  <p className="text-gray-200 truncate">{f.descricao}{parcela && <span className="ml-2 text-xs text-orange-400">{parcela}</span>}</p>
                  <p className="text-gray-500 text-xs truncate">{f.grupo === 'casa' ? 'Casa' : 'Pessoal'}{f.pagamento ? ` · ${f.pagamento}` : ''}{f.periodicidade !== 'mensal' ? ` · ${PERIODOS[f.periodicidade].label.toLowerCase()} (${brl(f.valor)})` : ''}</p>
                </div>
                <span className="text-white whitespace-nowrap">{brl(valor)}</span>
                <PagarBtn mes={mes} fixo={f} valor={valor} pago={pago} pagamento={pagamentos.find((p) => p.fixo_id === f.id && mesDe(p.mes) === mes)} run={run} reload={reload} />
              </div>
            ))}
          </div>
        </div>
      </div>

      {!!faturas.length && (
        <div className={`${card} p-4`}>
          <h3 className="text-white font-semibold mb-3 flex items-center gap-2"><CreditCard size={16} className="text-orange-400" /> Faturas que vencem em {mesLabel(mes)}</h3>
          <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {faturas.map(({ c, total, pago }) => (
              <button key={c.id} onClick={() => onTab('cartoes')} className="text-left rounded-lg border border-gray-700 p-3 hover:bg-gray-700/40">
                <p className="text-sm text-gray-200 flex items-center gap-2"><span className="w-2.5 h-2.5 rounded-full" style={{ background: c.cor }} />{c.nome}</p>
                <p className="text-white font-bold text-lg">{brl(total)}</p>
                <p className={`text-xs ${pago ? 'text-green-400' : 'text-gray-500'}`}>{pago ? `paga em ${dm(pago.pago_em)}` : c.vencimento ? `vence ${dm(vencimentoDe(mes, c))}` : ''}</p>
              </button>
            ))}
          </div>
          <p className="text-gray-500 text-xs mt-2">As compras no cartão já estão nos gastos acima (cada uma no mês da fatura).</p>
        </div>
      )}

      <div className={`${card} p-4`}>
        <h3 className="text-white font-semibold mb-1">Próximos 12 meses (previsto)</h3>
        <p className="text-gray-500 text-xs mb-4">Contas fixas (com início e fim das parcelas) + orçamento dos variáveis.</p>
        <div className="flex items-end gap-2 h-40 overflow-x-auto">
          {proximos.map((p) => (
            <div key={p.m} className="flex-1 min-w-[46px] flex flex-col items-center gap-1 h-full justify-end" title={`${mesLabel(p.m)}: ${brl(p.r.previsto)}`}>
              <span className="text-[10px] text-gray-400 whitespace-nowrap">{(p.r.previsto / 1000).toFixed(1)} mil</span>
              <div className={`w-full rounded-t ${p.m === mes ? 'bg-orange-500' : 'bg-orange-500/40'}`} style={{ height: `${(p.r.previsto / maxProx) * 100}%` }} />
              <span className="text-[10px] text-gray-500 capitalize">{mesCurto(p.m)}</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

// ───────────────────────── LANÇAMENTOS ─────────────────────────
interface CommonProps { run: (p: PromiseLike<{ error: unknown }>) => Promise<boolean>; reload: () => Promise<void> }

// "Pago ✓ 02/12 · Itaú PF" (clique desfaz) ou "Marcar pago" (data de hoje e a forma da conta; dá pra trocar)
function PagarBtn({ mes, fixo, cartao, valor, pago, pagamento, run, reload }: CommonProps & { mes: string; fixo?: Fixo; cartao?: Cartao; valor: number; pago: boolean; pagamento?: Pagamento }) {
  const [open, setOpen] = useState(false);
  const [f, setF] = useState({ data: hojeKey(), forma: fixo?.pagamento || '' });
  if (pagamento) {
    return (
      <button title="Clique para desmarcar" onClick={async () => { if (window.confirm('Desmarcar como pago?') && await run(supabase.from('pf_pagamentos').delete().eq('id', pagamento.id))) reload(); }}
        className="text-[11px] whitespace-nowrap rounded-md px-2 py-1 bg-green-500/15 text-green-400 inline-flex items-center gap-1">
        <Check size={11} /> {dm(pagamento.pago_em)}{pagamento.forma ? ` · ${pagamento.forma}` : ''}
      </button>
    );
  }
  if (pago && fixo) return <span className="text-[11px] rounded-md px-2 py-1 bg-green-500/15 text-green-400 inline-flex items-center gap-1 whitespace-nowrap"><Check size={11} /> na fatura</span>;
  return (
    <>
      <button onClick={() => setOpen(true)} className="text-[11px] whitespace-nowrap rounded-md px-2 py-1 border border-gray-600 text-gray-400 hover:text-white hover:border-orange-500">Marcar pago</button>
      {open && (
        <Modal title={`Pagar: ${fixo ? fixo.descricao : `fatura ${cartao?.nome}`}`} onClose={() => setOpen(false)}>
          <div className="space-y-3">
            <p className="text-sm text-gray-300">{brl(valor)} · {mesLabel(mes)}</p>
            <div className="grid grid-cols-2 gap-3">
              <label className="text-xs text-gray-400">Pago em<input type="date" className={inp} value={f.data} onChange={(e) => setF({ ...f, data: e.target.value })} /></label>
              <label className="text-xs text-gray-400">Como pagou<input list="pf-formas" className={inp} value={f.forma} onChange={(e) => setF({ ...f, forma: e.target.value })} /></label>
            </div>
            <datalist id="pf-formas">{FORMAS.map((x) => <option key={x} value={x} />)}</datalist>
            <button className={`${btn} w-full justify-center`} onClick={async () => {
              const row = { fixo_id: fixo?.id || null, cartao_id: cartao?.id || null, mes: `${mes}-01`, pago_em: f.data, forma: f.forma.trim(), valor };
              if (await run(supabase.from('pf_pagamentos').insert(row))) { setOpen(false); reload(); }
            }}><Check size={15} /> Confirmar pagamento</button>
          </div>
        </Modal>
      )}
    </>
  );
}
function CatSelect({ cats, value, onChange, fixos, fixoId, ignorar, compact }: {
  cats: Categoria[]; value: string | null; onChange: (v: { categoria_id: string | null; fixo_id: string | null; ignorar: boolean }) => void;
  fixos?: Fixo[]; fixoId?: string | null; ignorar?: boolean; compact?: boolean;
}) {
  const v = ignorar ? 'ign' : fixoId ? `fx:${fixoId}` : value || '';
  return (
    <select value={v} className={`${inp} ${compact ? 'py-1 text-xs' : ''} ${!v ? '!border-yellow-500/60' : ''}`}
      onChange={(e) => { const x = e.target.value; onChange(x === 'ign' ? { categoria_id: null, fixo_id: null, ignorar: true } : x.startsWith('fx:') ? { categoria_id: null, fixo_id: x.slice(3), ignorar: false } : { categoria_id: x || null, fixo_id: null, ignorar: false }); }}>
      <option value="">❓ Sem categoria</option>
      {(['casa', 'pessoal'] as Grupo[]).map((g) => (
        <optgroup key={g} label={g === 'casa' ? 'Casa' : 'Pessoal'}>
          {cats.filter((c) => c.ativo && c.grupo === g).map((c) => <option key={c.id} value={c.id}>{c.emoji} {c.nome}</option>)}
        </optgroup>
      ))}
      {!!fixos?.length && (
        <optgroup label="É pagamento de conta fixa (não soma de novo)">
          {fixos.filter((f) => f.ativo).map((f) => <option key={f.id} value={`fx:${f.id}`}>🔁 {f.descricao}</option>)}
        </optgroup>
      )}
      <option value="ign">🚫 Não é gasto pessoal (ignorar)</option>
    </select>
  );
}

function Lancamentos({ mes, cats, catById, fixos, lancs, regras, cartoes, run, reload }: CommonProps & { mes: string; cats: Categoria[]; catById: Map<string, Categoria>; fixos: Fixo[]; lancs: Lancamento[]; regras: Regra[]; cartoes: Cartao[] }) {
  const [form, setForm] = useState({ data: hojeKey(), valor: '', descricao: '', categoria_id: null as string | null, fixo_id: null as string | null, ignorar: false, tocou: false, cartao_id: '', parcelas: '1' });
  const cartaoById = useMemo(() => new Map(cartoes.map((c) => [c.id, c])), [cartoes]);
  const [filtro, setFiltro] = useState<'todos' | 'sem'>('todos');
  const [salvando, setSalvando] = useState(false);
  const [lembrar, setLembrar] = useState(true);
  useErpDirty(!!form.valor || !!form.descricao);
  const doMes = lancs.filter((l) => competencia(l) === mes);
  const lista = filtro === 'sem' ? doMes.filter((l) => !l.categoria_id && !l.fixo_id && !l.ignorar) : doMes;
  const semCat = doMes.filter((l) => !l.categoria_id && !l.fixo_id && !l.ignorar).length;
  const total = round2(doMes.filter((l) => !l.fixo_id && !l.ignorar).reduce((s, l) => s + l.valor, 0));

  const setDesc = (descricao: string) => setForm((f) => {
    if (f.tocou) return { ...f, descricao };
    const p = adivinhar(descricao, regras, cats);
    return { ...f, descricao, categoria_id: p.categoria_id, fixo_id: p.fixo_id, ignorar: p.ignorar };
  });
  const add = async () => {
    const valor = parseValor(form.valor);
    if (!valor || valor <= 0) return;
    setSalvando(true);
    const c = form.cartao_id ? cartaoById.get(form.cartao_id) || null : null;
    const base = { data: form.data, descricao: form.descricao.trim(), categoria_id: form.categoria_id, fixo_id: form.fixo_id, ignorar: form.ignorar, origem: 'manual' };
    const rows = c
      ? parcelar(valor, Number(form.parcelas) || 1, form.data, c).map((p) => ({ ...base, valor: p.valor, parcela: p.parcela, cartao_id: c.id, cartao: c.nome, fatura: `${p.fatura}-01` }))
      : [{ ...base, valor }];
    const ok = await run(supabase.from('pf_lancamentos').insert(rows));
    setSalvando(false);
    if (ok) { setForm({ data: form.data, valor: '', descricao: '', categoria_id: null, fixo_id: null, ignorar: false, tocou: false, cartao_id: form.cartao_id, parcelas: '1' }); reload(); }
  };
  const mudarCat = async (l: Lancamento, v: { categoria_id: string | null; fixo_id: string | null; ignorar: boolean }) => {
    if (!(await run(supabase.from('pf_lancamentos').update(v).eq('id', l.id)))) return;
    // a escolha vira regra (a próxima fatura / mensagem com esse texto já vem certa)
    if (lembrar && l.descricao && (v.categoria_id || v.fixo_id || v.ignorar)) {
      const padrao = l.origem === 'cartao' ? padraoDaDescricao(l.descricao) : fold(l.descricao).slice(0, 40);
      if (padrao.length > 2) await supabase.from('pf_regras').upsert({ padrao, ...v }, { onConflict: 'padrao' });
    }
    reload();
  };
  const del = async (id: string) => { if (await run(supabase.from('pf_lancamentos').delete().eq('id', id))) reload(); };

  return (
    <div className="space-y-5">
      <div className={`${card} p-4`}>
        <h3 className="text-white font-semibold mb-3 flex items-center gap-2"><Plus size={16} className="text-orange-400" /> Lançar gasto</h3>
        <div className="grid grid-cols-2 md:grid-cols-[130px_110px_1fr_200px_150px_70px_auto] gap-3 items-end">
          <label className="text-xs text-gray-400">Data<input type="date" className={inp} value={form.data} onChange={(e) => setForm({ ...form, data: e.target.value })} /></label>
          <label className="text-xs text-gray-400">Valor (R$)<input inputMode="decimal" className={inp} placeholder="0,00" value={form.valor} onChange={(e) => setForm({ ...form, valor: e.target.value })} onKeyDown={(e) => e.key === 'Enter' && add()} /></label>
          <label className="text-xs text-gray-400 col-span-2 md:col-span-1">Descrição<input className={inp} placeholder="ex.: farmácia, iFood pizza…" value={form.descricao} onChange={(e) => setDesc(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && add()} /></label>
          <label className="text-xs text-gray-400 col-span-2 md:col-span-1">Categoria
            <CatSelect cats={cats} fixos={fixos} value={form.categoria_id} fixoId={form.fixo_id} ignorar={form.ignorar} onChange={(v) => setForm({ ...form, ...v, tocou: true })} />
          </label>
          <label className="text-xs text-gray-400">Pagou com
            <select className={inp} value={form.cartao_id} onChange={(e) => setForm({ ...form, cartao_id: e.target.value, parcelas: e.target.value ? form.parcelas : '1' })}>
              <option value="">Pix / débito / dinheiro</option>
              {cartoes.filter((c) => c.ativo).map((c) => <option key={c.id} value={c.id}>💳 {c.nome}</option>)}
            </select>
          </label>
          <label className="text-xs text-gray-400">Parcelas<input type="number" min={1} max={48} className={inp} disabled={!form.cartao_id} value={form.parcelas} onChange={(e) => setForm({ ...form, parcelas: e.target.value })} /></label>
          <button className={btn} disabled={salvando || !parseValor(form.valor)} onClick={add}>{salvando ? <Loader2 size={15} className="animate-spin" /> : <Plus size={15} />} Lançar</button>
        </div>
        <p className="text-gray-500 text-xs mt-3 flex items-center gap-1.5"><MessageCircle size={13} className="text-green-400" />
          Pelo WhatsApp (pra você mesmo ou do seu número pessoal pro da loja): “<b className="text-gray-300">gasto 45 farmácia c6</b>”, “<b className="text-gray-300">gasto 1200 tv 10x nubank</b>”, “<b className="text-gray-300">gastei 32,90 no ifood ontem</b>”.</p>
        {form.cartao_id && parseValor(form.valor) && (() => { const c = cartaoById.get(form.cartao_id)!; const p = parcelar(parseValor(form.valor)!, Number(form.parcelas) || 1, form.data, c);
          return <p className="text-xs text-blue-300 mt-2">💳 {c.nome}: {p.length > 1 ? `${p.length}x de ${brl(p[p.length - 1].valor)} · ` : ''}1ª na fatura de {mesLabel(p[0].fatura)}{c.vencimento ? ` (vence ${dm(vencimentoDe(p[0].fatura, c))})` : ''}</p>; })()}
      </div>

      <div className={`${card} p-4`}>
        <div className="flex flex-wrap justify-between items-center gap-3 mb-3">
          <div className="flex gap-2">
            <button onClick={() => setFiltro('todos')} className={`px-3 py-1.5 rounded-lg text-xs border ${filtro === 'todos' ? 'border-orange-500 text-orange-400 bg-orange-500/10' : 'border-gray-700 text-gray-400'}`}>Todos ({doMes.length})</button>
            <button onClick={() => setFiltro('sem')} className={`px-3 py-1.5 rounded-lg text-xs border ${filtro === 'sem' ? 'border-yellow-500 text-yellow-400 bg-yellow-500/10' : 'border-gray-700 text-gray-400'}`}>Sem categoria ({semCat})</button>
          </div>
          <div className="flex items-center gap-4">
            <label className="text-xs text-gray-400 flex items-center gap-1.5 cursor-pointer"><input type="checkbox" checked={lembrar} onChange={(e) => setLembrar(e.target.checked)} /> lembrar a categoria pro mesmo texto</label>
            <span className="text-sm text-gray-300">Variáveis no mês: <b className="text-white">{brl(total)}</b></span>
          </div>
        </div>
        {!lista.length && <p className="text-gray-500 text-sm py-6 text-center">Nenhum lançamento {filtro === 'sem' ? 'sem categoria ' : ''}em {mesLabel(mes)}.</p>}
        <div className="divide-y divide-gray-700">
          {lista.map((l) => {
            const o = ORIGEM[l.origem];
            const c = l.categoria_id ? catById.get(l.categoria_id) : null;
            return (
              <div key={l.id} className={`grid grid-cols-[64px_1fr_auto] md:grid-cols-[70px_1fr_240px_110px_32px] gap-3 items-center py-2 text-sm ${l.ignorar ? 'opacity-50' : ''}`}>
                <span className="text-gray-400 text-xs">{l.data.slice(8, 10)}/{l.data.slice(5, 7)}</span>
                <div className="min-w-0">
                  <p className="text-gray-200 truncate" title={l.descricao}>{l.descricao || <span className="text-gray-500">{c ? c.nome : '(sem descrição)'}</span>}</p>
                  <p className="text-[11px] flex items-center gap-2 mt-0.5">
                    <span className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded ${o.cls}`}>{o.icon}{o.label}</span>
                    {(l.cartao_id || l.cartao) && <span className="text-blue-300">💳 {(l.cartao_id && cartaoById.get(l.cartao_id)?.nome) || l.cartao}{l.fatura && mesDe(l.fatura) !== mesDe(l.data) ? ` · compra ${dm(l.data)}` : ''}</span>}
                    {l.parcela && <span className="text-orange-400">{l.parcela}</span>}
                  </p>
                </div>
                <div className="col-span-3 md:col-span-1 order-last md:order-none">
                  <CatSelect compact cats={cats} fixos={fixos} value={l.categoria_id} fixoId={l.fixo_id} ignorar={l.ignorar} onChange={(v) => mudarCat(l, v)} />
                </div>
                <span className="text-white text-right whitespace-nowrap">{brl(l.valor)}</span>
                <button onClick={() => del(l.id)} className="text-gray-500 hover:text-red-400 justify-self-end" aria-label="Excluir"><Trash2 size={15} /></button>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

// ───────────────────────── CARTÕES ─────────────────────────
type CartaoForm = { id?: string; nome: string; apelidos: string; final: string; fechamento: string; vencimento: string; limite: string; cor: string; ativo: boolean };
const CORES_CARTAO = ['#f97316', '#8b5cf6', '#111827', '#2563eb', '#16a34a', '#dc2626', '#facc15', '#ec4899'];
function Cartoes({ mes, setMes, cats, fixos, lancs, cartoes, pagamentos, run, reload, onImport }: CommonProps & {
  mes: string; setMes: (m: string) => void; cats: Categoria[]; fixos: Fixo[]; lancs: Lancamento[]; cartoes: Cartao[]; pagamentos: Pagamento[]; onImport: () => void;
}) {
  const ativos = cartoes.filter((c) => c.ativo);
  const [selId, setSelId] = useState<string | null>(null);
  const sel = cartoes.find((c) => c.id === selId) || ativos[0] || null;
  const [edit, setEdit] = useState<CartaoForm | null>(null);
  useErpDirty(!!edit);
  const totalFatura = (cid: string, m: string) => round2(lancs.filter((l) => l.cartao_id === cid && l.fatura && mesDe(l.fatura) === m).reduce((s, l) => s + l.valor, 0));
  const hoje = hojeKey();
  const save = async () => {
    if (!edit || !edit.nome.trim()) return;
    const n = (v: string, max: number) => (v ? Math.min(max, Math.max(1, Number(v))) : null);
    const row = { nome: edit.nome.trim(), apelidos: edit.apelidos.trim(), final: edit.final.trim().slice(-4), fechamento: n(edit.fechamento, 31), vencimento: n(edit.vencimento, 31), limite: edit.limite ? parseValor(edit.limite) : null, cor: edit.cor, ativo: edit.ativo };
    if (await run(edit.id ? supabase.from('pf_cartoes').update(row).eq('id', edit.id) : supabase.from('pf_cartoes').insert(row))) { setEdit(null); reload(); }
  };
  const itens = sel ? lancs.filter((l) => l.cartao_id === sel.id && l.fatura && mesDe(l.fatura) === mes).sort((a, b) => a.data.localeCompare(b.data)) : [];
  const total = sel ? totalFatura(sel.id, mes) : 0;
  const pago = sel ? pagamentos.find((p) => p.cartao_id === sel.id && mesDe(p.mes) === mes) : undefined;
  const fecha = sel && sel.fechamento ? fechamentoDe(mes, sel) : null;
  const vence = sel && sel.vencimento ? vencimentoDe(mes, sel) : null;
  const status = pago ? 'paga' : fecha && hoje < fecha ? 'aberta' : 'fechada';
  const proximas = sel ? Array.from({ length: 6 }, (_, i) => somaMes(faturaDe(hoje, sel), i)).map((m) => ({ m, v: totalFatura(sel.id, m) })) : [];
  const mudarCat = async (l: Lancamento, v: { categoria_id: string | null; fixo_id: string | null; ignorar: boolean }) => { if (await run(supabase.from('pf_lancamentos').update(v).eq('id', l.id))) reload(); };
  return (
    <div className="space-y-5">
      <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-3">
        {ativos.map((c) => (
          <button key={c.id} onClick={() => setSelId(c.id)} className={`text-left rounded-xl p-4 border-2 transition-colors relative overflow-hidden ${sel?.id === c.id ? 'border-orange-500' : 'border-gray-700 hover:border-gray-500'} bg-gray-800`}>
            <span className="absolute inset-y-0 left-0 w-1.5" style={{ background: c.cor }} />
            <p className="text-white font-semibold flex items-center gap-2"><CreditCard size={15} style={{ color: c.cor }} />{c.nome}{c.final && <span className="text-gray-500 text-xs font-normal">•••• {c.final}</span>}</p>
            <p className="text-gray-500 text-xs mt-0.5">{c.fechamento ? `fecha dia ${c.fechamento}` : 'sem fechamento'}{c.vencimento ? ` · vence dia ${c.vencimento}` : ''}</p>
            <p className="text-white text-xl font-bold mt-2">{brl(totalFatura(c.id, mes))}</p>
            <p className="text-gray-400 text-xs capitalize">fatura de {mesCurto(mes)}</p>
          </button>
        ))}
        <button onClick={() => setEdit({ nome: '', apelidos: '', final: '', fechamento: '', vencimento: '', limite: '', cor: CORES_CARTAO[ativos.length % CORES_CARTAO.length], ativo: true })}
          className="rounded-xl p-4 border-2 border-dashed border-gray-700 text-gray-400 hover:text-white hover:border-orange-500 flex flex-col items-center justify-center gap-1 min-h-[120px]">
          <Plus size={20} /> <span className="text-sm">Novo cartão</span>
        </button>
      </div>

      {!sel && <p className="text-gray-500 text-sm">Cadastre seus cartões com o dia que a fatura fecha e o dia que vence: cada compra cai sozinha na fatura certa.</p>}
      {sel && (
        <div className={`${card} p-4`}>
          <div className="flex flex-wrap items-start justify-between gap-3 mb-4">
            <div>
              <h3 className="text-white font-semibold text-lg flex items-center gap-2">
                <button onClick={() => setMes(somaMes(mes, -1))} className="p-1 rounded hover:bg-gray-700 text-gray-400"><ChevronLeft size={16} /></button>
                <span className="capitalize">{sel.nome} · fatura de {mesLabel(mes)}</span>
                <button onClick={() => setMes(somaMes(mes, 1))} className="p-1 rounded hover:bg-gray-700 text-gray-400"><ChevronRight size={16} /></button>
              </h3>
              <p className="text-gray-400 text-xs mt-1">
                {fecha && <>fecha {dm(fecha)} · </>}{vence && <>vence {dm(vence)} · </>}
                <span className={status === 'paga' ? 'text-green-400' : status === 'aberta' ? 'text-blue-300' : 'text-yellow-400'}>{status === 'paga' ? 'paga' : status === 'aberta' ? 'aberta (ainda entra compra)' : 'fechada'}</span>
              </p>
            </div>
            <div className="flex items-center gap-3">
              <div className="text-right"><p className="text-gray-400 text-xs">Total</p><p className="text-white text-2xl font-bold">{brl(total)}</p>
                {sel.limite ? <p className="text-gray-500 text-xs">limite {brl(sel.limite)}</p> : null}</div>
              {total > 0 && <PagarBtn mes={mes} cartao={sel} valor={total} pago={false} pagamento={pago} run={run} reload={reload} />}
            </div>
          </div>
          <div className="flex flex-wrap gap-2 mb-4">
            <button className={btn2} onClick={onImport}><Upload size={14} /> Importar CSV da fatura</button>
            <button className={btn2} onClick={() => setEdit({ id: sel.id, nome: sel.nome, apelidos: sel.apelidos, final: sel.final, fechamento: sel.fechamento ? String(sel.fechamento) : '', vencimento: sel.vencimento ? String(sel.vencimento) : '', limite: sel.limite != null ? String(sel.limite).replace('.', ',') : '', cor: sel.cor, ativo: sel.ativo })}><Pencil size={14} /> Editar cartão</button>
          </div>
          {!itens.length && <p className="text-gray-500 text-sm py-4">Nenhuma compra nesta fatura.</p>}
          <div className="divide-y divide-gray-700">
            {itens.map((l) => (
              <div key={l.id} className="grid grid-cols-[56px_1fr_auto] md:grid-cols-[60px_1fr_230px_100px] gap-3 items-center py-2 text-sm">
                <span className="text-gray-400 text-xs">{dm(l.data)}</span>
                <div className="min-w-0"><p className="text-gray-200 truncate" title={l.descricao}>{l.descricao || '(sem descrição)'}</p>
                  <p className="text-[11px] text-gray-500">{l.parcela && <span className="text-orange-400 mr-2">{l.parcela}</span>}{ORIGEM[l.origem].label}</p></div>
                <div className="col-span-3 md:col-span-1 order-last md:order-none"><CatSelect compact cats={cats} fixos={fixos} value={l.categoria_id} fixoId={l.fixo_id} ignorar={l.ignorar} onChange={(v) => mudarCat(l, v)} /></div>
                <span className="text-white text-right whitespace-nowrap">{brl(l.valor)}</span>
              </div>
            ))}
          </div>
          <div className="mt-5 pt-4 border-t border-gray-700">
            <p className="text-gray-400 text-xs mb-2">Próximas faturas (com as parcelas já lançadas)</p>
            <div className="flex flex-wrap gap-2">
              {proximas.map((p) => (
                <button key={p.m} onClick={() => setMes(p.m)} className={`rounded-lg px-3 py-2 text-left border ${p.m === mes ? 'border-orange-500 bg-orange-500/10' : 'border-gray-700 hover:bg-gray-700/40'}`}>
                  <p className="text-[11px] text-gray-400 capitalize">{mesCurto(p.m)}</p><p className="text-sm text-white font-semibold">{brl(p.v)}</p>
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {edit && (
        <Modal title={edit.id ? 'Editar cartão' : 'Novo cartão'} onClose={() => setEdit(null)}>
          <div className="space-y-3">
            <div className="grid grid-cols-2 gap-3">
              <label className="text-xs text-gray-400 col-span-2">Nome<input autoFocus className={inp} value={edit.nome} onChange={(e) => setEdit({ ...edit, nome: e.target.value })} placeholder="Cartão C6, Nubank PJ…" /></label>
              <label className="text-xs text-gray-400 col-span-2">Palavras no WhatsApp (separe por vírgula)<input className={inp} value={edit.apelidos} onChange={(e) => setEdit({ ...edit, apelidos: e.target.value })} placeholder="c6, c 6" /></label>
              <label className="text-xs text-gray-400">Fecha no dia<input type="number" min={1} max={31} className={inp} value={edit.fechamento} onChange={(e) => setEdit({ ...edit, fechamento: e.target.value })} /></label>
              <label className="text-xs text-gray-400">Vence no dia<input type="number" min={1} max={31} className={inp} value={edit.vencimento} onChange={(e) => setEdit({ ...edit, vencimento: e.target.value })} /></label>
              <label className="text-xs text-gray-400">Final (4 dígitos)<input className={inp} maxLength={4} value={edit.final} onChange={(e) => setEdit({ ...edit, final: e.target.value.replace(/\D/g, '') })} /></label>
              <label className="text-xs text-gray-400">Limite (opcional)<input inputMode="decimal" className={inp} value={edit.limite} onChange={(e) => setEdit({ ...edit, limite: e.target.value })} /></label>
            </div>
            <div className="flex gap-2">{CORES_CARTAO.map((c) => <button key={c} onClick={() => setEdit({ ...edit, cor: c })} className={`w-7 h-7 rounded-full border-2 ${edit.cor === c ? 'border-white' : 'border-transparent'}`} style={{ background: c }} aria-label={c} />)}</div>
            {edit.fechamento && <p className="text-xs text-gray-400">Compra até o dia {Number(edit.fechamento) - 1 || 31} entra na fatura que fecha no dia {edit.fechamento}; do dia {edit.fechamento} em diante, na seguinte.</p>}
            {edit.id && <label className="flex items-center gap-2 text-sm text-gray-300"><input type="checkbox" checked={edit.ativo} onChange={(e) => setEdit({ ...edit, ativo: e.target.checked })} /> Ativo</label>}
            <div className="flex gap-3 pt-2">
              <button className={`${btn} flex-1 justify-center`} onClick={save} disabled={!edit.nome.trim()}>Salvar</button>
              <button className={`${btn2} flex-1 justify-center`} onClick={() => setEdit(null)}>Cancelar</button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}

// ───────────────────────── CONTAS FIXAS ─────────────────────────
type FixoForm = Omit<Fixo, 'id' | 'valor' | 'parcelas' | 'dia' | 'inicio'> & { id?: string; valor: string; parcelas: string; dia: string; inicio: string };
const novoFixo = (): FixoForm => ({ descricao: '', categoria_id: null, grupo: 'casa', valor: '', periodicidade: 'mensal', dia: '', pagamento: '', inicio: '', parcelas: '', ativo: true, obs: '' });
function Fixos({ mes, cats, catById, fixos, pagamentos, run, reload }: CommonProps & { mes: string; cats: Categoria[]; catById: Map<string, Categoria>; fixos: Fixo[]; pagamentos: Pagamento[] }) {
  const [edit, setEdit] = useState<FixoForm | null>(null);
  useErpDirty(!!edit);
  const save = async () => {
    if (!edit) return;
    const valor = parseValor(edit.valor);
    if (!edit.descricao.trim() || valor == null || valor < 0) return;
    const row = {
      descricao: edit.descricao.trim(), categoria_id: edit.categoria_id, grupo: edit.grupo, valor, periodicidade: edit.periodicidade,
      dia: edit.dia ? Math.min(31, Math.max(1, Number(edit.dia))) : null, pagamento: edit.pagamento.trim(), inicio: edit.inicio ? `${edit.inicio}-01` : null,
      parcelas: edit.parcelas ? Math.max(1, Number(edit.parcelas)) : null, ativo: edit.ativo, obs: edit.obs,
    };
    const ok = await run(edit.id ? supabase.from('pf_fixos').update(row).eq('id', edit.id) : supabase.from('pf_fixos').insert(row));
    if (ok) { setEdit(null); reload(); }
  };
  const del = async (id: string) => { if (window.confirm('Excluir esta conta fixa?') && await run(supabase.from('pf_fixos').delete().eq('id', id))) reload(); };
  const grupos: Grupo[] = ['casa', 'pessoal'];
  return (
    <div className="space-y-5">
      <div className="flex justify-between items-center">
        <p className="text-gray-400 text-sm">Marque o que já pagou em {mesLabel(mes)}. Anuais e bimestrais aparecem divididas por mês; as parceladas saem sozinhas quando acabam.</p>
        <button className={btn} onClick={() => setEdit(novoFixo())}><Plus size={15} /> Nova conta fixa</button>
      </div>
      {grupos.map((g) => {
        const list = fixos.filter((f) => f.grupo === g).sort((a, b) => valorMensal(b) - valorMensal(a));
        const doMes = list.filter((f) => fixoNoMes(f, mes));
        const totalMes = round2(doMes.reduce((s, f) => s + valorMensal(f), 0));
        const pagoMes = round2(doMes.filter((f) => pagamentos.some((p) => p.fixo_id === f.id && mesDe(p.mes) === mes)).reduce((s, f) => s + valorMensal(f), 0));
        return (
          <div key={g} className={`${card} p-4`}>
            <div className="flex justify-between items-center mb-3">
              <h3 className="text-white font-semibold flex items-center gap-2">{g === 'casa' ? <HomeIcon size={16} className="text-orange-400" /> : <User size={16} className="text-orange-400" />}{g === 'casa' ? 'Casa' : 'Pessoal'}</h3>
              <span className="text-gray-300 text-sm">{mesLabel(mes)}: <b className="text-white">{brl(totalMes)}</b> · <span className="text-green-400">pago {brl(pagoMes)}</span>{totalMes - pagoMes > 0.009 && <span className="text-yellow-400"> · falta {brl(round2(totalMes - pagoMes))}</span>}</span>
            </div>
            {!list.length && <p className="text-gray-500 text-sm">Nenhuma conta.</p>}
            <div className="divide-y divide-gray-700">
              {list.map((f) => {
                const fim = fimDoFixo(f); const c = f.categoria_id ? catById.get(f.categoria_id) : null;
                const futuro = f.inicio && f.inicio.slice(0, 7) > mes; const acabou = fim && fim < mes; const noMes = fixoNoMes(f, mes);
                return (
                  <div key={f.id} className={`flex items-center gap-3 py-2.5 text-sm ${!f.ativo || acabou ? 'opacity-50' : ''}`}>
                    <div className="flex-1 min-w-0">
                      <p className="text-gray-200 truncate">{f.descricao}{c && <span className="text-gray-500 text-xs ml-2">{c.emoji} {c.nome}</span>}</p>
                      <p className="text-gray-500 text-xs">
                        {f.dia ? `dia ${f.dia}` : 'sem dia'}{f.pagamento ? ` · ${f.pagamento}` : ''} · {PERIODOS[f.periodicidade].label}
                        {f.parcelas ? ` · ${f.parcelas}x de ${f.inicio ? mesCurto(f.inicio.slice(0, 7)) : '?'} até ${fim ? mesCurto(fim) : '?'}` : ''}
                        {futuro ? ' · começa depois' : ''}{acabou ? ' · terminou' : ''}{!f.ativo ? ' · desativada' : ''}
                      </p>
                    </div>
                    <div className="text-right">
                      <p className="text-white whitespace-nowrap">{brl(valorMensal(f))}<span className="text-gray-500 text-xs">/mês</span></p>
                      {f.periodicidade !== 'mensal' && <p className="text-gray-500 text-xs">{brl(f.valor)} {PERIODOS[f.periodicidade].label.toLowerCase()}</p>}
                    </div>
                    <div className="w-[130px] flex justify-end">{noMes && <PagarBtn mes={mes} fixo={f} valor={valorMensal(f)} pago={false} pagamento={pagamentos.find((p) => p.fixo_id === f.id && mesDe(p.mes) === mes)} run={run} reload={reload} />}</div>
                    <button onClick={() => setEdit({ ...f, valor: String(f.valor).replace('.', ','), parcelas: f.parcelas ? String(f.parcelas) : '', dia: f.dia ? String(f.dia) : '', inicio: f.inicio ? f.inicio.slice(0, 7) : '' })} className="text-gray-400 hover:text-white" aria-label="Editar"><Pencil size={15} /></button>
                    <button onClick={() => del(f.id)} className="text-gray-500 hover:text-red-400" aria-label="Excluir"><Trash2 size={15} /></button>
                  </div>
                );
              })}
            </div>
          </div>
        );
      })}

      {edit && (
        <Modal title={edit.id ? 'Editar conta fixa' : 'Nova conta fixa'} onClose={() => setEdit(null)}>
          <div className="space-y-3">
            <label className="block text-xs text-gray-400">Descrição<input autoFocus className={inp} value={edit.descricao} onChange={(e) => setEdit({ ...edit, descricao: e.target.value })} placeholder="ex.: Financiamento, Plano de saúde" /></label>
            <div className="grid grid-cols-2 gap-3">
              <label className="text-xs text-gray-400">Grupo
                <select className={inp} value={edit.grupo} onChange={(e) => setEdit({ ...edit, grupo: e.target.value as Grupo })}><option value="casa">Casa</option><option value="pessoal">Pessoal</option></select>
              </label>
              <label className="text-xs text-gray-400">Categoria
                <select className={inp} value={edit.categoria_id || ''} onChange={(e) => setEdit({ ...edit, categoria_id: e.target.value || null })}>
                  <option value="">—</option>{cats.filter((c) => c.ativo).map((c) => <option key={c.id} value={c.id}>{c.emoji} {c.nome}</option>)}
                </select>
              </label>
              <label className="text-xs text-gray-400">Valor de cada cobrança (R$)<input inputMode="decimal" className={inp} value={edit.valor} onChange={(e) => setEdit({ ...edit, valor: e.target.value })} /></label>
              <label className="text-xs text-gray-400">Periodicidade
                <select className={inp} value={edit.periodicidade} onChange={(e) => setEdit({ ...edit, periodicidade: e.target.value as Periodicidade })}>
                  {(Object.keys(PERIODOS) as Periodicidade[]).map((p) => <option key={p} value={p}>{PERIODOS[p].label}</option>)}
                </select>
              </label>
              <label className="text-xs text-gray-400">Dia do vencimento<input type="number" min={1} max={31} className={inp} value={edit.dia} onChange={(e) => setEdit({ ...edit, dia: e.target.value })} /></label>
              <label className="text-xs text-gray-400">Como paga<input list="pf-pagamentos" className={inp} value={edit.pagamento} onChange={(e) => setEdit({ ...edit, pagamento: e.target.value })} placeholder="Itaú PF, Cartão C6…" /></label>
              <label className="text-xs text-gray-400">Começa em (mês)<input type="month" className={inp} value={edit.inicio} onChange={(e) => setEdit({ ...edit, inicio: e.target.value })} /></label>
              <label className="text-xs text-gray-400">Nº de parcelas (vazio = sem fim)<input type="number" min={1} className={inp} value={edit.parcelas} onChange={(e) => setEdit({ ...edit, parcelas: e.target.value })} /></label>
            </div>
            <datalist id="pf-pagamentos">{['Itaú PF', 'Itaú PJ', 'Nubank PJ', 'Cartão C6', 'Débito automático', 'Pix', 'Dinheiro'].map((p) => <option key={p} value={p} />)}</datalist>
            {parseValor(edit.valor) != null && edit.periodicidade !== 'mensal' && <p className="text-xs text-gray-400">= {brl(valorMensal({ valor: parseValor(edit.valor)!, periodicidade: edit.periodicidade }))} por mês</p>}
            {edit.parcelas && edit.inicio && <p className="text-xs text-gray-400">Última parcela em {mesLabel(fimDoFixo({ inicio: `${edit.inicio}-01`, parcelas: Number(edit.parcelas), periodicidade: edit.periodicidade })!)}</p>}
            <label className="flex items-center gap-2 text-sm text-gray-300"><input type="checkbox" checked={edit.ativo} onChange={(e) => setEdit({ ...edit, ativo: e.target.checked })} /> Ativa</label>
            <div className="flex gap-3 pt-2">
              <button className={`${btn} flex-1 justify-center`} onClick={save} disabled={!edit.descricao.trim() || parseValor(edit.valor) == null}>Salvar</button>
              <button className={`${btn2} flex-1 justify-center`} onClick={() => setEdit(null)}>Cancelar</button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}

function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  return (
    <div className="fixed inset-0 bg-black/60 flex items-center justify-center z-50 p-4" onClick={onClose}>
      <div className={`${card} p-5 w-full max-w-lg max-h-[90vh] overflow-y-auto`} onClick={(e) => e.stopPropagation()}>
        <div className="flex justify-between items-center mb-4"><h2 className="text-lg font-bold text-white">{title}</h2><button onClick={onClose} className="text-gray-400 hover:text-white"><X size={20} /></button></div>
        {children}
      </div>
    </div>
  );
}

// ───────────────────────── FATURA ─────────────────────────
interface Linha extends LinhaFatura { categoria_id: string | null; fixo_id: string | null; ignorar: boolean; incluir: boolean; jaTem: boolean; mudou: boolean }
function Fatura({ cats, fixos, lancs, regras, cartoes, run, reload, onDone }: CommonProps & { cats: Categoria[]; fixos: Fixo[]; lancs: Lancamento[]; regras: Regra[]; cartoes: Cartao[]; onDone: () => void }) {
  const ativos = cartoes.filter((c) => c.ativo);
  const [cartaoId, setCartaoId] = useState<string>(() => ativos[0]?.id || '');
  const [cartaoTxt, setCartaoTxt] = useState(CARTOES[0]);
  const cSel = ativos.find((c) => c.id === cartaoId) || null;
  const cartao = cSel ? cSel.nome : cartaoTxt;
  // fatura: a última que já fechou (o CSV que o banco deixa baixar)
  const [faturaMes, setFaturaMes] = useState(() => somaMes(faturaDe(hojeKey(), ativos[0] || null), ativos[0]?.fechamento ? -1 : 0));
  const [texto, setTexto] = useState('');
  const [linhas, setLinhas] = useState<Linha[] | null>(null);
  const [ignoradas, setIgnoradas] = useState(0);
  const [salvando, setSalvando] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  useErpDirty(!!texto || !!linhas);
  const chaves = useMemo(() => new Set(lancs.map((l) => l.chave).filter(Boolean)), [lancs]);
  const ler = (t = texto) => {
    const r = parseFatura(t, cartao, hojeKey());
    setIgnoradas(r.ignoradas);
    setLinhas(r.linhas.map((l) => { const p = adivinhar(l.descricao, regras, cats); const jaTem = chaves.has(l.chave); return { ...l, categoria_id: p.categoria_id, fixo_id: p.fixo_id, ignorar: p.ignorar, incluir: !jaTem, jaTem, mudou: false }; }));
    setMsg(null);
  };
  const abrirArquivo = async (file: File | undefined) => {
    if (!file) return;
    const buf = await file.arrayBuffer();
    let t = new TextDecoder('utf-8').decode(buf);
    if (t.includes('�')) t = new TextDecoder('windows-1252').decode(buf); // CSV salvo pelo Excel
    setTexto(t); ler(t);
  };
  const setLinha = (i: number, v: Partial<Linha>) => setLinhas((ls) => ls && ls.map((l, j) => (j === i ? { ...l, ...v } : l)));
  const sel = linhas?.filter((l) => l.incluir) || [];
  const total = round2(sel.filter((l) => !l.ignorar && !l.fixo_id).reduce((s, l) => s + l.valor, 0));
  const importar = async () => {
    if (!sel.length) return;
    setSalvando(true);
    const rows = sel.map((l) => ({ data: l.data, valor: l.valor, descricao: l.descricao, categoria_id: l.categoria_id, fixo_id: l.fixo_id, ignorar: l.ignorar, origem: 'cartao', cartao, parcela: l.parcela, chave: l.chave, cartao_id: cSel ? cSel.id : null, fatura: cSel ? `${faturaMes}-01` : null }));
    const ok = await run(supabase.from('pf_lancamentos').upsert(rows, { onConflict: 'chave', ignoreDuplicates: true }));
    if (ok) {
      // o que você escolheu na mão vira regra
      const novas = new Map<string, { padrao: string; categoria_id: string | null; fixo_id: string | null; ignorar: boolean }>();
      for (const l of sel) if (l.mudou && (l.categoria_id || l.fixo_id || l.ignorar)) { const padrao = padraoDaDescricao(l.descricao); if (padrao.length > 2) novas.set(padrao, { padrao, categoria_id: l.categoria_id, fixo_id: l.fixo_id, ignorar: l.ignorar }); }
      if (novas.size) await supabase.from('pf_regras').upsert([...novas.values()], { onConflict: 'padrao' });
      setSalvando(false); setTexto(''); setLinhas(null); await reload();
      setMsg(`${sel.length} gastos importados do ${cartao}${novas.size ? ` · ${novas.size} regras novas` : ''}.`);
      onDone();
      return;
    }
    setSalvando(false);
  };
  return (
    <div className="space-y-5">
      {msg && <div className="rounded-lg border border-green-500/40 bg-green-500/10 p-3 text-green-300 text-sm">{msg}</div>}
      <div className={`${card} p-4 space-y-3`}>
        <div className="flex flex-wrap gap-3 items-end">
          {ativos.length ? (
            <>
              <label className="text-xs text-gray-400 w-48">Cartão
                <select className={inp} value={cartaoId} onChange={(e) => { setCartaoId(e.target.value); const c = ativos.find((x) => x.id === e.target.value); setFaturaMes(somaMes(faturaDe(hojeKey(), c || null), c?.fechamento ? -1 : 0)); }}>
                  {ativos.map((c) => <option key={c.id} value={c.id}>{c.nome}</option>)}
                </select>
              </label>
              <label className="text-xs text-gray-400 w-44">Fatura que vence em<input type="month" className={inp} value={faturaMes} onChange={(e) => e.target.value && setFaturaMes(e.target.value)} /></label>
            </>
          ) : (
            <>
              <label className="text-xs text-gray-400 w-48">Cartão / conta<input list="pf-cartoes" className={inp} value={cartaoTxt} onChange={(e) => setCartaoTxt(e.target.value)} /></label>
              <datalist id="pf-cartoes">{CARTOES.map((c) => <option key={c} value={c} />)}</datalist>
            </>
          )}
          <label className={`${btn2} cursor-pointer`}><Upload size={15} /> Abrir CSV da fatura<input type="file" accept=".csv,.txt,text/csv,text/plain" className="hidden" onChange={(e) => abrirArquivo(e.target.files?.[0])} /></label>
        </div>
        <textarea className={`${inp} font-mono h-36`} value={texto} onChange={(e) => setTexto(e.target.value)}
          placeholder={'Cole aqui a fatura: o CSV do Nubank/C6 ou as linhas do app\n03/12 IFOOD *RESTAURANTE 45,90\n05/12 MAGAZINE LUIZA 02/10 199,90'} />
        <div className="flex items-center gap-3">
          <button className={btn} onClick={() => ler()} disabled={!texto.trim()}>Ler fatura</button>
          <p className="text-gray-500 text-xs">Pagamentos da fatura, estornos e créditos ficam de fora. O que já foi importado aparece marcado.</p>
        </div>
      </div>

      {linhas && (
        <div className={`${card} p-4`}>
          <div className="flex flex-wrap justify-between items-center gap-3 mb-3">
            <p className="text-sm text-gray-300">{linhas.length} gastos lidos{ignoradas ? ` · ${ignoradas} linhas ignoradas` : ''} · <b className="text-yellow-400">{sel.filter((l) => !l.categoria_id && !l.fixo_id && !l.ignorar).length} sem categoria</b></p>
            <button className={btn} onClick={importar} disabled={salvando || !sel.length}>{salvando ? <Loader2 size={15} className="animate-spin" /> : <Check size={15} />} Importar {sel.length} ({brl(total)} de gastos pessoais)</button>
          </div>
          {!linhas.length && <p className="text-gray-500 text-sm">Não reconheci nenhum gasto. Tente o CSV exportado pelo app do banco.</p>}
          <div className="divide-y divide-gray-700">
            {linhas.map((l, i) => (
              <div key={l.chave} className={`grid grid-cols-[24px_56px_1fr_auto] md:grid-cols-[24px_60px_1fr_260px_100px] gap-3 items-center py-2 text-sm ${!l.incluir ? 'opacity-40' : ''}`}>
                <input type="checkbox" checked={l.incluir} onChange={(e) => setLinha(i, { incluir: e.target.checked })} />
                <span className="text-gray-400 text-xs">{l.data.slice(8, 10)}/{l.data.slice(5, 7)}</span>
                <div className="min-w-0"><p className="text-gray-200 truncate" title={l.descricao}>{l.descricao}</p>
                  <p className="text-[11px] text-gray-500">{l.parcela && <span className="text-orange-400 mr-2">{l.parcela}</span>}{l.jaTem && <span className="text-blue-400">já importado</span>}</p></div>
                <div className="col-span-4 md:col-span-1 order-last md:order-none">
                  <CatSelect compact cats={cats} fixos={fixos} value={l.categoria_id} fixoId={l.fixo_id} ignorar={l.ignorar} onChange={(v) => setLinha(i, { ...v, mudou: true })} />
                </div>
                <span className="text-white text-right whitespace-nowrap">{brl(l.valor)}</span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

// ───────────────────────── CATEGORIAS ─────────────────────────
function Categorias({ cats, catById, fixos, regras, config, run, reload }: CommonProps & { cats: Categoria[]; catById: Map<string, Categoria>; fixos: Fixo[]; regras: Regra[]; config: Record<string, string> }) {
  const [numeros, setNumeros] = useState<string | null>(null);
  const numerosAtual = config.whatsapp_numeros || '';
  const salvarNumeros = async () => {
    if (numeros == null) return;
    const lista = numeros.split(/[,;\n]/).map((x) => x.replace(/\D/g, '')).filter((x) => x.length >= 10).map((x) => (x.length <= 11 ? `55${x}` : x));
    if (await run(supabase.from('pf_config').upsert({ chave: 'whatsapp_numeros', valor: [...new Set(lista)].join(','), updated_at: new Date().toISOString() }))) { setNumeros(null); reload(); }
  };
  const [orc, setOrc] = useState<Record<string, string>>({});
  const [nova, setNova] = useState({ nome: '', grupo: 'pessoal' as Grupo, emoji: '📦' });
  const [regra, setRegra] = useState({ padrao: '', categoria_id: null as string | null, fixo_id: null as string | null, ignorar: false });
  const fixoById = useMemo(() => new Map(fixos.map((f) => [f.id, f])), [fixos]);
  const totalOrc = round2(cats.filter((c) => c.ativo).reduce((s, c) => s + c.orcamento, 0));
  const salvarOrc = async (c: Categoria) => {
    const raw = orc[c.id]; if (raw === undefined) return;
    const v = raw.trim() === '' ? 0 : parseValor(raw);
    if (v == null || v < 0) return;
    if (await run(supabase.from('pf_categorias').update({ orcamento: v }).eq('id', c.id))) { setOrc((o) => { const n = { ...o }; delete n[c.id]; return n; }); reload(); }
  };
  const addCat = async () => {
    if (!nova.nome.trim()) return;
    if (await run(supabase.from('pf_categorias').insert({ nome: nova.nome.trim(), grupo: nova.grupo, emoji: nova.emoji || '•', ordem: 50 }))) { setNova({ nome: '', grupo: 'pessoal', emoji: '📦' }); reload(); }
  };
  const toggle = async (c: Categoria) => { if (await run(supabase.from('pf_categorias').update({ ativo: !c.ativo }).eq('id', c.id))) reload(); };
  const addRegra = async () => {
    const padrao = fold(regra.padrao);
    if (padrao.length < 2 || (!regra.categoria_id && !regra.fixo_id && !regra.ignorar)) return;
    if (await run(supabase.from('pf_regras').upsert({ padrao, categoria_id: regra.categoria_id, fixo_id: regra.fixo_id, ignorar: regra.ignorar }, { onConflict: 'padrao' }))) { setRegra({ padrao: '', categoria_id: null, fixo_id: null, ignorar: false }); reload(); }
  };
  const delRegra = async (id: string) => { if (await run(supabase.from('pf_regras').delete().eq('id', id))) reload(); };
  return (
    <div className="grid lg:grid-cols-2 gap-5">
      <div className={`${card} p-4`}>
        <div className="flex justify-between items-center mb-1"><h3 className="text-white font-semibold">Orçamento por mês (gastos que variam)</h3><span className="text-sm text-gray-300">Total: <b className="text-white">{brl(totalOrc)}</b></span></div>
        <p className="text-gray-500 text-xs mb-3">Quanto você quer gastar por mês em cada coisa. As contas fixas ficam na aba Contas fixas.</p>
        {(['casa', 'pessoal'] as Grupo[]).map((g) => (
          <div key={g} className="mb-3">
            <p className="text-xs uppercase tracking-wide text-gray-500 mb-1">{g === 'casa' ? 'Casa' : 'Pessoal'}</p>
            {cats.filter((c) => c.grupo === g).map((c) => (
              <div key={c.id} className={`flex items-center gap-3 py-1.5 ${!c.ativo ? 'opacity-40' : ''}`}>
                <span className="flex-1 text-sm text-gray-200">{c.emoji} {c.nome}</span>
                <input inputMode="decimal" className={`${inp} !w-28 text-right`} placeholder="0,00" disabled={!c.ativo}
                  value={orc[c.id] ?? (c.orcamento ? String(c.orcamento.toFixed(2)).replace('.', ',') : '')}
                  onChange={(e) => setOrc({ ...orc, [c.id]: e.target.value })} onBlur={() => salvarOrc(c)} onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()} />
                <button onClick={() => toggle(c)} className="text-xs text-gray-500 hover:text-white w-16 text-right">{c.ativo ? 'desativar' : 'ativar'}</button>
              </div>
            ))}
          </div>
        ))}
        <div className="flex gap-2 mt-3 pt-3 border-t border-gray-700">
          <input className={`${inp} !w-14 text-center`} value={nova.emoji} onChange={(e) => setNova({ ...nova, emoji: e.target.value })} />
          <input className={inp} placeholder="Nova categoria" value={nova.nome} onChange={(e) => setNova({ ...nova, nome: e.target.value })} onKeyDown={(e) => e.key === 'Enter' && addCat()} />
          <select className={`${inp} !w-28`} value={nova.grupo} onChange={(e) => setNova({ ...nova, grupo: e.target.value as Grupo })}><option value="casa">Casa</option><option value="pessoal">Pessoal</option></select>
          <button className={btn} onClick={addCat} disabled={!nova.nome.trim()}><Plus size={15} /></button>
        </div>
      </div>

      <div className={`${card} p-4 lg:col-span-2`}>
        <h3 className="text-white font-semibold mb-1 flex items-center gap-2"><MessageCircle size={16} className="text-green-400" /> Lançar pelo WhatsApp</h3>
        <p className="text-gray-500 text-xs mb-3">Na conversa com você mesmo no WhatsApp da loja já funciona. Pra mandar <b className="text-gray-300">do seu celular pessoal pro número da loja</b>, coloque seu número aqui (só esses números podem lançar; o resto é ignorado).</p>
        <div className="flex gap-2">
          <input className={inp} placeholder="21 99999-9999 (separe vários por vírgula)" value={numeros ?? numerosAtual.split(',').filter(Boolean).join(', ')} onChange={(e) => setNumeros(e.target.value)} />
          <button className={btn} onClick={salvarNumeros} disabled={numeros == null}>Salvar</button>
        </div>
        <p className="text-gray-500 text-xs mt-2">Exemplos: “gasto 45 farmácia c6” · “gasto 1200 tv 10x nubank” · “gastei 32,90 no ifood ontem”. A resposta volta na mesma conversa.</p>
      </div>

      <div className={`${card} p-4`}>
        <h3 className="text-white font-semibold mb-1">Regras automáticas</h3>
        <p className="text-gray-500 text-xs mb-3">Quando o texto do gasto (fatura ou WhatsApp) tiver a palavra, já vem com a categoria. Escolher a categoria nos lançamentos cria a regra sozinho.</p>
        <div className="grid grid-cols-[1fr_1fr_auto] gap-2 mb-3">
          <input className={inp} placeholder="palavra (ex.: pao de acucar)" value={regra.padrao} onChange={(e) => setRegra({ ...regra, padrao: e.target.value })} />
          <CatSelect cats={cats} fixos={fixos} value={regra.categoria_id} fixoId={regra.fixo_id} ignorar={regra.ignorar} onChange={(v) => setRegra({ ...regra, ...v })} />
          <button className={btn} onClick={addRegra}><Plus size={15} /></button>
        </div>
        {!regras.length && <p className="text-gray-500 text-sm">Nenhuma regra ainda.</p>}
        <div className="divide-y divide-gray-700 max-h-[480px] overflow-y-auto">
          {regras.map((r) => {
            const c = r.categoria_id ? catById.get(r.categoria_id) : null; const f = r.fixo_id ? fixoById.get(r.fixo_id) : null;
            return (
              <div key={r.id} className="flex items-center gap-3 py-2 text-sm">
                <code className="text-orange-300 flex-1 truncate">{r.padrao}</code>
                <span className="text-gray-300 truncate">{r.ignorar ? '🚫 ignorar' : f ? `🔁 ${f.descricao}` : c ? `${c.emoji} ${c.nome}` : '—'}</span>
                <button onClick={() => delRegra(r.id)} className="text-gray-500 hover:text-red-400"><Trash2 size={14} /></button>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
