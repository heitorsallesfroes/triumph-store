// Regra única de "quanto de custo operacional entra no mês" — usada pelo Relatório Mensal,
// Resumo Anual, Início, Resumo de Vendas e pela própria tela de Custos Operacionais.
//
// Um custo só entra a partir do mês em que foi criado. Se estiver inativo (excluído), só entra
// nos meses ANTERIORES ao mês em que foi excluído. Isso evita contar em dobro quando um custo é
// "atualizado" apagando o antigo e criando um novo (ex.: aluguel que teve aumento).
// Custo inativo sem data de exclusão (registros antigos): conta até o mês anterior ao atual.

export interface OpCostRow {
  id: string;
  amount: number | string;
  is_active?: boolean | null;
  created_at?: string | null;
  deactivated_at?: string | null;
}

export function costCountsInMonth(c: OpCostRow, month: string, currentMonth: string): boolean {
  if (c.created_at && c.created_at.slice(0, 7) > month) return false;
  if (c.is_active !== false) return true;
  const deactivatedMonth = c.deactivated_at ? c.deactivated_at.slice(0, 7) : currentMonth;
  return month < deactivatedMonth;
}

// Soma dos custos fixos/mensais do mês: usa o valor lançado para o mês (operational_cost_payments)
// quando existe, senão o valor cadastrado do custo.
export function sumOperationalCosts(
  costs: OpCostRow[],
  amountForMonth: Map<string, number>,
  month: string,
  currentMonth: string,
): number {
  return costs.reduce((sum, c) => {
    if (!costCountsInMonth(c, month, currentMonth)) return sum;
    if (amountForMonth.has(c.id)) return sum + amountForMonth.get(c.id)!;
    return sum + Number(c.amount || 0);
  }, 0);
}
