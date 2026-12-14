// Testes de Gestão › Finanças pessoais (src/lib/financas.ts), sem banco.
// Sem dependências: node scripts/tests/financas.test.ts
// - valores em reais, contas fixas no mês (periodicidade, início, parcelas), resumo do mês
// - categoria pelo texto, mensagem do WhatsApp ("gasto 45 farmácia"), fatura (CSV Nubank/C6 e linhas coladas)
import assert from 'node:assert/strict';
import {
  acharCartao, competencia, faturaDe, parcelar, vencimentoDe, adivinhar, fixoNoMes, parcelaNoMes, parseFatura, parseMensagemGasto, parseValor, resumoMes, valorMensal, padraoDaDescricao, fimDoFixo,
  type Categoria, type Fixo, type Lancamento,
} from '../../src/lib/financas.ts';

const tests: [string, () => void][] = [];
const test = (name: string, fn: () => void) => tests.push([name, fn]);

const cat = (id: string, nome: string, grupo: 'casa' | 'pessoal', orcamento = 0): Categoria => ({ id, nome, grupo, emoji: '•', orcamento, ordem: 0, ativo: true });
const CATS = [cat('merc', 'Mercado', 'casa', 2000), cat('ifood', 'iFood e delivery', 'pessoal', 500), cat('rest', 'Restaurantes e saídas', 'pessoal', 500),
  cat('saude', 'Saúde e farmácia', 'pessoal'), cat('mor', 'Moradia', 'casa'), cat('carro', 'Carro', 'pessoal'), cat('ass', 'Assinaturas', 'pessoal')];
const fixo = (o: Partial<Fixo>): Fixo => ({ id: 'f', descricao: 'x', categoria_id: null, grupo: 'casa', valor: 100, periodicidade: 'mensal', dia: 5, pagamento: '', inicio: null, parcelas: null, ativo: true, obs: '', ...o });
const lanc = (o: Partial<Lancamento>): Lancamento => ({ id: 'l', data: '2026-12-10', valor: 10, descricao: '', categoria_id: null, fixo_id: null, ignorar: false, origem: 'manual', cartao: '', parcela: '', chave: null, ...o });

test('valores em reais', () => {
  assert.equal(parseValor('1.234,56'), 1234.56);
  assert.equal(parseValor('R$ 45'), 45);
  assert.equal(parseValor('45,9'), 45.9);
  assert.equal(parseValor('1.200'), 1200);
  assert.equal(parseValor('45.90'), 45.9);
  assert.equal(parseValor('-32,10'), -32.1);
  assert.equal(parseValor('abc'), null);
});

test('conta fixa: valor por mês, início e parcelas', () => {
  assert.equal(valorMensal(fixo({ valor: 4500, periodicidade: 'anual' })), 375);
  assert.equal(valorMensal(fixo({ valor: 120, periodicidade: 'bimestral' })), 60);
  const placa = fixo({ valor: 1177.59, inicio: '2027-01-01', parcelas: 20 });
  assert.equal(fixoNoMes(placa, '2026-12'), false);
  assert.equal(fixoNoMes(placa, '2027-01'), true);
  assert.equal(parcelaNoMes(placa, '2027-01'), '1/20');
  assert.equal(fimDoFixo(placa), '2028-08');
  assert.equal(fixoNoMes(placa, '2028-08'), true);
  assert.equal(fixoNoMes(placa, '2028-09'), false);
  assert.equal(fixoNoMes(fixo({ ativo: false }), '2027-01'), false);
});

test('resumo do mês: fixos + variáveis por categoria, sem contar pagamento de fixo duas vezes', () => {
  const fixos = [fixo({ id: 'fin', valor: 4506.46, categoria_id: 'mor' }), fixo({ id: 'seg', valor: 280.41, grupo: 'pessoal', categoria_id: 'carro' }), fixo({ id: 'ipva', valor: 4500, periodicidade: 'anual', grupo: 'pessoal' })];
  const lancs = [
    lanc({ id: 'a', valor: 230, categoria_id: 'merc' }), lanc({ id: 'b', valor: 45.9, categoria_id: 'ifood' }),
    lanc({ id: 'c', valor: 280.41, fixo_id: 'seg' }),                    // pagou o seguro no cartão: não soma de novo
    lanc({ id: 'd', valor: 99, ignorar: true }),                         // gasto da loja: fora
    lanc({ id: 'e', valor: 20 }),                                        // sem categoria
    lanc({ id: 'f', valor: 50, categoria_id: 'merc', data: '2026-11-30' }),// outro mês
  ];
  const r = resumoMes(CATS, fixos, lancs, '2026-12');
  assert.equal(r.totalFixos, 4506.46 + 280.41 + 375);
  assert.equal(r.totalGastoVariavel, 230 + 45.9 + 20);
  assert.equal(r.semCategoria, 1);
  assert.equal(r.fixos.find((f) => f.fixo.id === 'seg')!.pago, true);
  assert.equal(r.realizado, Math.round((r.totalFixos + 295.9) * 100) / 100);
  assert.equal(r.totalOrcadoVariavel, 3000);
  assert.equal(r.previsto, Math.round((r.totalFixos + 2000 + 500 + 500 + 20) * 100) / 100);
  assert.equal(r.porGrupo.casa.fixos, 4506.46);
  assert.equal(r.porGrupo.pessoal.fixos, 655.41);
});

test('categoria pelo texto: regra, nome da categoria, palavras de fábrica', () => {
  const regras = [{ id: 'r', padrao: 'pao de acucar', categoria_id: 'merc', fixo_id: null, ignorar: false }, { id: 'r2', padrao: 'loja triumph', categoria_id: null, fixo_id: null, ignorar: true }];
  assert.equal(adivinhar('PAO DE ACUCAR-1234 RIO', regras, CATS).categoria_id, 'merc');
  assert.equal(adivinhar('compra loja triumph', regras, CATS).ignorar, true);
  assert.equal(adivinhar('mercado', [], CATS).categoria_id, 'merc');
  assert.equal(adivinhar('IFOOD *IFOOD', [], CATS).categoria_id, 'ifood');
  assert.equal(adivinhar('Drogaria Raia', [], CATS).categoria_id, 'saude');
  assert.equal(adivinhar('NETFLIX.COM', [], CATS).categoria_id, 'ass');
  assert.equal(adivinhar('xyz qualquer', [], CATS).categoria_id, null);
  assert.equal(padraoDaDescricao('IFOOD *IFOOD.COM AGENCIA 1234'), 'ifood ifood.com');
});

test('mensagem do WhatsApp', () => {
  const hoje = '2026-12-14';
  assert.deepEqual(parseMensagemGasto('gasto 45 farmácia', hoje), { valor: 45, descricao: 'farmácia', data: hoje, parcelas: 1 });
  assert.deepEqual(parseMensagemGasto('Gastei 32,90 no ifood ontem', hoje), { valor: 32.9, descricao: 'ifood', data: '2026-12-13', parcelas: 1 });
  assert.deepEqual(parseMensagemGasto('g 1.200 diarista 10/12', hoje), { valor: 1200, descricao: 'diarista', data: '2026-12-10', parcelas: 1 });
  assert.deepEqual(parseMensagemGasto('gasto mercado R$ 230,50', hoje), { valor: 230.5, descricao: 'mercado', data: hoje, parcelas: 1 });
  assert.deepEqual(parseMensagemGasto('💸 18 padaria', hoje), { valor: 18, descricao: 'padaria', data: hoje, parcelas: 1 });
  assert.equal(parseMensagemGasto('vou ao mercado amanhã', hoje), null);
  assert.equal(parseMensagemGasto('gasto farmácia', hoje), null);
  assert.equal(parseMensagemGasto('gasto 28/12 cinema 40', '2027-01-05')?.data, '2026-12-28');
});

test('fatura: CSV do Nubank (vírgula, data ISO, valor com ponto)', () => {
  const csv = 'date,title,amount\n2026-12-03,Ifood *Ifood,45.90\n2026-12-04,Pagamento recebido,-1500.00\n2026-12-05,Netflix.com,55.90\n2026-12-05,Netflix.com,55.90';
  const r = parseFatura(csv, 'Nubank PJ', '2026-12-14');
  assert.equal(r.linhas.length, 3);
  assert.equal(r.ignoradas, 1);
  assert.deepEqual(r.linhas[0], { data: '2026-12-03', descricao: 'Ifood *Ifood', valor: 45.9, parcela: '', chave: 'fat:nubank pj|2026-12-03|ifood *ifood|45.90||1' });
  assert.notEqual(r.linhas[1].chave, r.linhas[2].chave); // duas compras iguais no mesmo dia continuam sendo duas
});

test('fatura: CSV do C6 (ponto e vírgula, parcela, valor em R$)', () => {
  const csv = 'Data de Compra;Nome no Cartão;Final do Cartão;Categoria;Descrição;Parcela;Valor (em US$);Cotação (em R$);Valor (em R$)\n' +
    '01/12/2026;HEITOR;1234;Casa;PLACA SOLAR XYZ;1/20;0;0;1177,59\n03/12/2026;HEITOR;1234;Seguro;PORTO SEGURO;Única;0;0;280,41';
  const r = parseFatura(csv, 'C6', '2026-12-14');
  assert.equal(r.linhas.length, 2);
  assert.equal(r.linhas[0].parcela, '1/20');
  assert.equal(r.linhas[0].valor, 1177.59);
  assert.equal(r.linhas[1].parcela, '');
});

test('fatura: linhas coladas do app', () => {
  const txt = '03/12 IFOOD *RESTAURANTE 45,90\n05/12 MAGAZINE LUIZA 02/10 199,90\n10 DEZ DROGARIA RAIA R$ 32,10\nTotal da fatura 1.234,00';
  const r = parseFatura(txt, 'Itaú PF', '2026-12-14');
  assert.equal(r.linhas.length, 3);
  assert.deepEqual([r.linhas[1].descricao, r.linhas[1].parcela, r.linhas[1].valor], ['MAGAZINE LUIZA', '2/10', 199.9]);
  assert.equal(r.linhas[2].data, '2026-12-10');
  assert.equal(r.ignoradas, 1);
});

test('cartão: fatura certa pelo fechamento e vencimento', () => {
  const c6 = { fechamento: 3, vencimento: 10 }; const nu = { fechamento: 25, vencimento: 5 };
  assert.equal(faturaDe('2026-12-02', c6), '2026-12');
  assert.equal(faturaDe('2026-12-03', c6), '2027-01');      // no dia do fechamento já vai pra próxima
  assert.equal(faturaDe('2026-12-20', nu), '2027-01');      // fecha 25/12, vence 05/01
  assert.equal(faturaDe('2026-12-26', nu), '2027-02');
  assert.equal(faturaDe('2026-12-26', null), '2026-12');
  assert.equal(vencimentoDe('2027-02', { vencimento: 31 }), '2027-02-28');
  assert.equal(competencia({ data: '2026-12-26', fatura: '2027-02-01' }), '2027-02');
  assert.equal(competencia({ data: '2026-12-26', fatura: null }), '2026-12');
});

test('compra parcelada: uma linha por fatura, centavos na 1ª', () => {
  const p = parcelar(1000, 3, '2026-12-14', { fechamento: 3, vencimento: 10 });
  assert.deepEqual(p, [{ valor: 333.34, parcela: '1/3', fatura: '2027-01' }, { valor: 333.33, parcela: '2/3', fatura: '2027-02' }, { valor: 333.33, parcela: '3/3', fatura: '2027-03' }]);
  assert.deepEqual(parcelar(45, 1, '2026-12-14', null), [{ valor: 45, parcela: '', fatura: '2026-12' }]);
});

test('WhatsApp: cartão e parcelas na mensagem', () => {
  const cartoes = [{ id: 'nu', nome: 'Nubank PJ', apelidos: 'nubank, nu', ativo: true }, { id: 'c6', nome: 'Cartão C6', apelidos: 'c6, c 6', ativo: true }];
  const g = parseMensagemGasto('gasto 1200 tv 10x no nubank', '2026-12-14')!;
  assert.deepEqual([g.valor, g.parcelas], [1200, 10]);
  assert.deepEqual(acharCartao(g.descricao, cartoes), { cartao_id: 'nu', descricao: 'tv' });
  assert.deepEqual(acharCartao('farmácia c6', cartoes), { cartao_id: 'c6', descricao: 'farmácia' });
  assert.deepEqual(acharCartao('mercado no cartão c 6', cartoes), { cartao_id: 'c6', descricao: 'mercado' });
  assert.deepEqual(acharCartao('numero da sorte', cartoes), { cartao_id: null, descricao: 'numero da sorte' });
  assert.equal(parseMensagemGasto('gasto 300 sofá em 3x', '2026-12-14')!.parcelas, 3);
});

test('resumo: parcela conta no mês da fatura; pago marcado à mão', () => {
  const l = [lanc({ id: 'p1', valor: 120, categoria_id: 'ifood', data: '2026-12-14', fatura: '2027-01-01' })];
  assert.equal(resumoMes(CATS, [], l, '2026-12').totalGastoVariavel, 0);
  assert.equal(resumoMes(CATS, [], l, '2027-01').totalGastoVariavel, 120);
  const fx = [fixo({ id: 'cond', valor: 354.67 }), fixo({ id: 'fin', valor: 4506.46 })];
  const r = resumoMes(CATS, fx, [], '2026-12', [{ id: 'x', fixo_id: 'cond', cartao_id: null, mes: '2026-12-01', pago_em: '2026-12-02', forma: 'Itaú PF', valor: 354.67 }]);
  assert.equal(r.fixos.find((f) => f.fixo.id === 'cond')!.pago, true);
  assert.equal(r.aPagar, 4506.46);
});

let fail = 0;
for (const [n, fn] of tests) { try { fn(); console.log('ok -', n); } catch (e) { fail++; console.log('FALHOU -', n, '\n', (e as Error).message); } }
console.log(fail ? `${fail} falharam` : `${tests.length} ok`);
process.exit(fail ? 1 : 0);
