// Testes da regra de custos operacionais por mês (src/lib/opCosts.ts) e do cálculo mensal
// do Resumo Anual (src/lib/resumoAnualCalc.ts). Sem banco: node scripts/tests/opCosts.test.ts
import assert from 'node:assert/strict';
import { costCountsInMonth, sumOperationalCosts } from '../../src/lib/opCosts.ts';
import { computeMonth } from '../../src/lib/resumoAnualCalc.ts';

const tests: [string, () => void][] = [];
const test = (name: string, fn: () => void) => tests.push([name, fn]);

// Cenário real de nov/2026: aluguel teve aumento (apagou o antigo e criou outro),
// garagem mudou de 250 para 400, condomínio idem, e um aluguel criado e apagado no mesmo dia.
const COSTS = [
  { id: 'alug-old', amount: 1021.21, is_active: false, created_at: '2026-05-05', deactivated_at: '2026-10-02' },
  { id: 'alug-erro', amount: 1163.05, is_active: false, created_at: '2026-10-02', deactivated_at: '2026-10-02' },
  { id: 'alug', amount: 1163.05, is_active: true, created_at: '2026-10-02', deactivated_at: null },
  { id: 'gar-old', amount: 250, is_active: false, created_at: '2026-04-04', deactivated_at: '2026-10-05' },
  { id: 'gar', amount: 400, is_active: true, created_at: '2026-10-05', deactivated_at: null },
  { id: 'cond-old', amount: 695.5, is_active: false, created_at: '2026-05-05', deactivated_at: '2026-11-04' },
  { id: 'cond', amount: 759.94, is_active: true, created_at: '2026-11-04', deactivated_at: null },
  { id: 'novo-dez', amount: 500, is_active: true, created_at: '2026-12-09', deactivated_at: null },
];

test('custo apagado só conta antes do mês da exclusão', () => {
  const c = (id: string) => COSTS.find(x => x.id === id)!;
  assert.equal(costCountsInMonth(c('alug-old'), '2026-09', '2026-12'), true);
  assert.equal(costCountsInMonth(c('alug-old'), '2026-10', '2026-12'), false);
  assert.equal(costCountsInMonth(c('alug-erro'), '2026-10', '2026-12'), false); // criado e apagado no mesmo mês: nunca
  assert.equal(costCountsInMonth(c('alug'), '2026-09', '2026-12'), false);      // ainda não existia
  assert.equal(costCountsInMonth(c('alug'), '2026-11', '2026-12'), true);
  assert.equal(costCountsInMonth(c('novo-dez'), '2026-11', '2026-12'), false);
});

test('inativo sem data de exclusão (registro antigo) conta só até o mês anterior ao atual', () => {
  const old = { id: 'x', amount: 10, is_active: false, created_at: '2026-01-01', deactivated_at: null };
  assert.equal(costCountsInMonth(old, '2026-11', '2026-12'), true);
  assert.equal(costCountsInMonth(old, '2026-12', '2026-12'), false);
});

test('novembro: cada custo entra uma vez só (sem o antigo + o novo)', () => {
  const total = sumOperationalCosts(COSTS, new Map(), '2026-11', '2026-12');
  assert.equal(Math.round(total * 100) / 100, 1163.05 + 400 + 759.94);
});

test('valor lançado no mês substitui o valor cadastrado, mas só de custo que conta no mês', () => {
  const pays = new Map([['gar', 380], ['gar-old', 250]]); // lançamento no item antigo é ignorado em nov
  const total = sumOperationalCosts(COSTS, pays, '2026-11', '2026-12');
  assert.equal(Math.round(total * 100) / 100, 1163.05 + 380 + 759.94);
});

test('Resumo Anual: ads com imposto e entrega das pequenas vendas uma vez só', () => {
  const r = computeMonth({
    monthStr: '2026-11', currentMonthStr: '2026-12',
    sales: [{ total_sale_price: 1000, net_received: 950, total_cost: 420, delivery_fee: 20, delivery_cost: 0, status: 'finalizado', delivery_type: 'motoboy' }],
    saleItems: [{ quantity: 1, products: { category: 'smartwatch' } }],
    adSpendRows: [{ amount: 100 }],
    costPayments: [], allCosts: COSTS, avulsos: [], motoboyExtras: [],
    motoboyFeesSales: [{ delivery_fee: 20 }],
    motoboyFeesSmall: [{ delivery_fee: 15 }],
    smallSales: [{ sale_price: 100, quantity: 1, cost: 30, delivery_fee: 15, payment_method: 'pix' }],
    calculateCardFee: () => 0,
    packagingCost: 2,
    adTaxRate: 0.1383,
  });
  // 950 − 400 (produto) − 20 (motoboy) − 113,83 (ads c/ imposto) − 2.322,99 (custos) − 2 (embalagem)
  assert.equal(Math.round(r.lucroSmartwatch * 100) / 100, Math.round((950 - 400 - 20 - 113.83 - 2322.99 - 2) * 100) / 100);
  assert.equal(r.smallProfit, 100 - 30 - 15); // entrega da pequena venda só aqui
});

let fail = 0;
for (const [name, fn] of tests) {
  try { fn(); console.log('ok  ', name); } catch (e) { fail++; console.log('FAIL', name, '\n', e); }
}
if (fail) process.exit(1);
