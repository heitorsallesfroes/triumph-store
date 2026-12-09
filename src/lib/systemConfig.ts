import { supabase } from './supabase';

// Espelha os valores semeados na migration 20260901130000_create_system_config.sql.
// Servem de fallback enquanto a config não carrega e para chaves que não existam no banco.
const DEFAULTS: Record<string, string> = {
  store_name: 'Triumph Store Smartwatches',
  store_cnpj: '49.923.481/0001-04',
  store_address: 'Rua Quinze de Novembro n°106, Sala 908, Centro - Niterói - RJ, CEP: 24020-125',
  store_whatsapp: '(21) 98708-7535',
  store_instagram: '@store_triumph',

  fee_vm_debit: '0.0099',
  fee_vm_credit_1: '0.0320',
  fee_vm_credit_2: '0.0406',
  fee_vm_credit_3: '0.0466',
  fee_vm_credit_4: '0.0526',
  fee_vm_credit_5: '0.0586',
  fee_vm_credit_6: '0.0646',
  fee_vm_credit_7: '0.0753',
  fee_vm_credit_8: '0.0813',
  fee_vm_credit_9: '0.0873',
  fee_vm_credit_10: '0.0933',
  fee_vm_credit_11: '0.0993',
  fee_vm_credit_12: '0.1053',

  fee_ea_debit: '0.0179',
  fee_ea_credit_1: '0.0400',
  fee_ea_credit_2: '0.0486',
  fee_ea_credit_3: '0.0546',
  fee_ea_credit_4: '0.0606',
  fee_ea_credit_5: '0.0666',
  fee_ea_credit_6: '0.0726',
  fee_ea_credit_7: '0.0833',
  fee_ea_credit_8: '0.0893',
  fee_ea_credit_9: '0.0953',
  fee_ea_credit_10: '0.1013',
  fee_ea_credit_11: '0.1073',
  fee_ea_credit_12: '0.1133',

  // Link de pagamento (Rede): 1 ponto percentual acima do crédito da maquininha, em cada parcela.
  // Só vale para vendas a partir de fee_link_start_date (AAAA-MM-DD); antes disso o link usa a taxa do crédito.
  fee_link_start_date: '2099-01-01',
  fee_link_vm_credit_1: '0.0420',
  fee_link_vm_credit_2: '0.0506',
  fee_link_vm_credit_3: '0.0566',
  fee_link_vm_credit_4: '0.0626',
  fee_link_vm_credit_5: '0.0686',
  fee_link_vm_credit_6: '0.0746',
  fee_link_vm_credit_7: '0.0853',
  fee_link_vm_credit_8: '0.0913',
  fee_link_vm_credit_9: '0.0973',
  fee_link_vm_credit_10: '0.1033',
  fee_link_vm_credit_11: '0.1093',
  fee_link_vm_credit_12: '0.1153',

  fee_link_ea_credit_1: '0.0500',
  fee_link_ea_credit_2: '0.0586',
  fee_link_ea_credit_3: '0.0646',
  fee_link_ea_credit_4: '0.0706',
  fee_link_ea_credit_5: '0.0766',
  fee_link_ea_credit_6: '0.0826',
  fee_link_ea_credit_7: '0.0933',
  fee_link_ea_credit_8: '0.0993',
  fee_link_ea_credit_9: '0.1053',
  fee_link_ea_credit_10: '0.1113',
  fee_link_ea_credit_11: '0.1173',
  fee_link_ea_credit_12: '0.1233',

  // Custo de embalagem: packaging_cost vale para os meses antes de qualquer mudança;
  // packaging_cost_history lista as mudanças, cada uma valendo a partir do mês "from" (AAAA-MM).
  packaging_cost: '2.00',
  packaging_cost_history: '[{"from":"2026-12","value":2.5}]',
  ad_tax_rate: '0.1383',
};

let cache: Record<string, string> = { ...DEFAULTS };
let loaded = false;
let loadingPromise: Promise<void> | null = null;

async function fetchConfig(): Promise<void> {
  const { data, error } = await supabase.from('system_config').select('key, value');
  if (!error && data) {
    const next = { ...DEFAULTS };
    for (const row of data) next[row.key] = row.value;
    cache = next;
  }
  loaded = true;
}

export function loadSystemConfig(): Promise<void> {
  if (!loadingPromise) loadingPromise = fetchConfig();
  return loadingPromise;
}

// Força um novo fetch (usado pela tela de Configurações após salvar).
export function refreshSystemConfig(): Promise<void> {
  loadingPromise = fetchConfig();
  return loadingPromise;
}

export function isSystemConfigLoaded(): boolean {
  return loaded;
}

export function getConfigString(key: string): string {
  return cache[key] ?? DEFAULTS[key] ?? '';
}

export function getConfigNumber(key: string): number {
  const raw = cache[key] ?? DEFAULTS[key];
  const n = Number(raw);
  return Number.isFinite(n) ? n : 0;
}

export interface PackagingChange { from: string; value: number }

// Mudanças de custo de embalagem, em ordem de mês.
export function getPackagingHistory(): PackagingChange[] {
  try {
    const list = JSON.parse(getConfigString('packaging_cost_history') || '[]');
    if (!Array.isArray(list)) return [];
    return list
      .filter((c: any) => /^\d{4}-\d{2}$/.test(String(c?.from)) && Number.isFinite(Number(c?.value)))
      .map((c: any) => ({ from: String(c.from), value: Number(c.value) }))
      .sort((a, b) => a.from.localeCompare(b.from));
  } catch {
    return [];
  }
}

// Custo de embalagem por unidade que vale no mês (AAAA-MM). Sem mês: o mês atual.
export function getPackagingCost(monthStr?: string): number {
  const now = new Date();
  const month = monthStr || `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  let cost = getConfigNumber('packaging_cost');
  for (const c of getPackagingHistory()) if (c.from <= month) cost = c.value;
  return cost;
}

export function getConfigDefaults(): Record<string, string> {
  return { ...DEFAULTS };
}
