// Testes da 2.23.0 (Finanças pessoais pelo WhatsApp): a leitura da extensão (financas-wa.js) tem que ser igual à do
// ERP (src/lib/financas.ts). node extension/tests/financas-wa.test.cjs
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert');
(async () => {
  const ctx = { globalThis: null }; ctx.globalThis = ctx; vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'financas-wa.js'), 'utf8'), ctx);
  const W = ctx.TspFinancas;
  const T = await import(path.join(__dirname, '..', '..', 'src', 'lib', 'financas.ts'));
  const plain = (x) => JSON.parse(JSON.stringify(x));
  let fail = 0, n = 0;
  const t = (name, fn) => { n++; try { fn(); console.log('ok -', name); } catch (e) { fail++; console.log('FALHOU -', name, '\n', e.message); } };
  const MSGS = ['gasto 45 farmácia', 'Gastei 32,90 no ifood ontem', 'g 1.200 diarista 10/12', 'gasto mercado R$ 230,50', '💸 18 padaria', 'vou ao mercado', 'gasto farmácia',
    'gasto 28/12 cinema 40', 'gastou 99,9 em presente pra Ana', 'gasto 15 uber anteontem', 'gastos da casa 200', 'g 7 pão'];
  for (const hoje of ['2026-12-14', '2027-01-05']) t(`mesmas mensagens, mesmo resultado (${hoje})`, () => {
    for (const m of MSGS) assert.deepStrictEqual(plain(W.parseMensagemGasto(m, hoje)), plain(T.parseMensagemGasto(m, hoje)), m);
  });
  t('valores', () => { for (const v of ['1.234,56', 'R$ 45', '45,9', '1.200', '45.90', '-32,10', 'abc', '']) assert.strictEqual(W.parseValor(v), T.parseValor(v), v); });
  const cats = [['m', 'Mercado'], ['i', 'iFood e delivery'], ['s', 'Saúde e farmácia'], ['a', 'Assinaturas'], ['c', 'Carro'], ['p', 'Presentes']].map(([id, nome]) => ({ id, nome, grupo: 'pessoal', emoji: '•', orcamento: 0, ordem: 0, ativo: true }));
  const regras = [{ id: 'r', padrao: 'pao de acucar', categoria_id: 'm', fixo_id: null, ignorar: false }];
  t('mesma categoria', () => { for (const x of ['PAO DE ACUCAR 12', 'ifood pizza', 'drogaria raia', 'netflix', 'uber', 'presente pra ana', 'mercado', 'nada a ver']) assert.deepStrictEqual(plain(W.adivinhar(x, regras, cats)), plain(T.adivinhar(x, regras, cats)), x); });
  t('gatilho da ponte (wa-bridge) aceita o que a leitura aceita', () => {
    const re = /^\s*(?:💸|gast(?:o|ei|ou)\b|g\s+r?\$?\s*\d)/i;
    for (const m of MSGS) if (W.parseMensagemGasto(m, '2026-12-14')) assert.ok(re.test(m), m);
    assert.ok(!re.test('gastos da casa 200'));
  });
  t('resposta', () => {
    const r = W.respostaLancado({ valor: 45, descricao: 'farmácia', data: '2026-12-14', categoria: 'Saúde e farmácia', emoji: '💊', orcamento: 100, gastoMes: 120, fixo: null, ignorar: false });
    assert.ok(/R\$\s45,00/.test(r) && r.includes('14/12') && r.includes('dezembro') && r.includes('passou do orçamento'), r);
    assert.ok(W.respostaLancado({ valor: 10, descricao: '', data: '2026-12-14', categoria: null }).includes('Sem categoria'));
  });
  console.log(fail ? `${fail} falharam` : `${n} ok`);
  process.exit(fail ? 1 : 0);
})();
