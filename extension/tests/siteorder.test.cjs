// Testes da 2.22.0 (pedido do site → itens da "Nova venda desta conversa"): node extension/tests/siteorder.test.cjs
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert');
const ctx = { globalThis: null };
ctx.globalThis = ctx;
vm.createContext(ctx);
for (const f of ['product-search.js', 'site-order.js']) vm.runInContext(fs.readFileSync(path.join(__dirname, '..', f), 'utf8'), ctx);
const SO = ctx.TspSiteOrder;
const S = ctx.TspSearch;
const plain = (x) => JSON.parse(JSON.stringify(x));
const MSG = 'Olá! Quero o *Pro Series 11 46mm* na cor *Prata* ⌚\n(já vem com a pulseira Lisa Branca)\n\n*Pulseiras do kit (2):*\n• Aço Milanese - Rose Gold (MI02)\n• Lisas - Marrom (LI22)\n\nhttps://triumph-store.vercel.app/p/PR2-MI02-LI22';
const CAT = {
  products: [
    { id: 'u1', model: 'Smartwatch Series 11 Ultra 5 Pro', color: 'Preto Meia-noite', price: 327, cost: 100, current_stock: 29 },
    { id: 'u5x', model: 'Smartwatch Series 11 Ultra 5x Preto', color: 'Meia-noite', price: 300, cost: 90, current_stock: 1 },
    { id: 'p1', model: 'Smartwatch S11 Pro', color: 'Preto', price: 327, cost: 100, current_stock: 35 },
    { id: 'p2', model: 'Smartwatch S11 Pro', color: 'Prata', price: 327, cost: 100, current_stock: 30 },
    { id: 'p3', model: 'Smartwatch S11 Pro Rose', color: 'Gold', price: 327, cost: 100, current_stock: 3 },
    { id: 'm2', model: 'Smartwatch W11 Mini', color: 'Prata', price: 327, cost: 100, current_stock: 35 },
    { id: 'g2', model: 'Smartwatch GT5 Mini', color: 'Prata', price: 327, cost: 100, current_stock: 1 },
    { id: 'm1', model: 'Smartwatch W11 Mini', color: 'Preto', price: 0, cost: 80, current_stock: 28 },
    { id: 'bp-b', model: 'Pulseira Aço Milanese Preta', color: '45/49mm', price: 0, cost: 10, current_stock: -59 },
    { id: 'bp-s', model: 'Pulseira Aço Milanese Preta', color: '38/41mm', price: 0, cost: 10, current_stock: -24 },
    { id: 'bp-22', model: 'Pulseira Aço Milanese Preta', color: '22mm', price: 0, cost: 10, current_stock: -4 },
    { id: 'os-b', model: 'Pulseira Oceano Starlight', color: '45/49mm', price: 0, cost: 8, current_stock: -8 },
    { id: 'os-s', model: 'Pulseira Oceano Starlight', color: '38/41mm', price: 0, cost: 8, current_stock: -8 },
  ],
  accessories: [
    { id: 'mi-s', name: 'Pulseira Aço Milanese Rose Gold 38/41mm', cost: 12 },
    { id: 'mi-b', name: 'Pulseira Aço Milanese Rose Gold 42/49mm', cost: 13 },
    { id: 'li-b', name: 'Pulseira Lisa Marrom 42/49mm', cost: 5 },
    { id: 'li-s', name: 'Pulseira Lisa Marrom 38/41mm', cost: 5 },
    { id: 'co', name: 'Pulseira Couro Marrom 42/49mm', cost: 20 },
    { id: 'oc', name: 'Pulseira Oceano Preto', cost: 6 },
  ],
};
const CAT_FONE = { products: [...CAT.products, { id: 'fone', model: 'Fone Bluetooth', color: 'i12', category: 'acessorio', price: 0, cost: 10, current_stock: -1482 }, { id: 'fmax', model: 'Fone Bluetooth Max', color: 'Verde', price: 0, cost: 0, current_stock: 0 }], accessories: CAT.accessories };
const tests = [
  ['2.25.0: relógio do pedido já vem com o fone i12 de brinde (preço 0)', () => {
    const r = plain(SO.orderToSale(SO.parseOrder(MSG), CAT_FONE, S));
    assert.deepEqual(r.items.map((x) => [x.product_id, x.unit_price]), [['p2', 327], ['fone', 0]]);
    assert.ok(/fone i12/.test(r.summary));
  }],
  ['2.25.0: fone não entra 2 vezes e sem cadastro não faz nada', () => {
    const items = [{ product_id: 'fone', quantity: 1 }];
    assert.equal(SO.addGiftEarbuds(items, CAT_FONE.products), false);
    assert.equal(items.length, 1);
    assert.equal(SO.addGiftEarbuds([], CAT.products), false);
  }],
  ['2.25.0: pedido só de pulseiras não leva fone', () => {
    const r = plain(SO.orderToSale(SO.parseOrder('https://triumph-store.vercel.app/p/MI02-LI22'), CAT_FONE, S));
    assert.ok(!r.items.some((x) => x.product_id === 'fone'));
  }],
  ['lê os códigos do link', () => assert.deepEqual(plain(SO.parseOrder(MSG)), { watch: 'PR2', kit: ['MI02', 'LI22'], extras: [] })],
  ['mensagem sem link = null', () => assert.equal(SO.parseOrder('oi, quero o pro prata'), null)],
  ['Pro prata + pulseiras do tamanho grande', () => {
    const r = plain(SO.orderToSale(SO.parseOrder(MSG), CAT, S));
    assert.deepEqual(r.items.map((x) => x.product_id), ['p2']);
    assert.deepEqual(r.accessories.map((x) => x.accessory_id), ['mi-b', 'li-b']);
    assert.equal(r.missing.length, 0);
    assert.equal(r.manual.length, 0);
  }],
  ['Mini pega o tamanho pequeno', () => {
    const r = plain(SO.orderToSale(SO.parseOrder('/p/MN2-MI02-LI22'), CAT, S));
    assert.deepEqual(r.items.map((x) => x.product_id), ['m2']);
    assert.deepEqual(r.accessories.map((x) => x.accessory_id), ['mi-s', 'li-s']);
  }],
  ['Ultra preto não pega o Ultra 5x; Pro rose acha "S11 Pro Rose - Gold"', () => {
    assert.deepEqual(plain(SO.orderToSale(SO.parseOrder('/p/UL1-OC01'), CAT, S)).items.map((x) => x.product_id), ['u1']);
    assert.deepEqual(plain(SO.orderToSale(SO.parseOrder('/p/PR3-OC01'), CAT, S)).items.map((x) => x.product_id), ['p3']);
  }],
  ['"Preta" acha "Preto" (sem tamanho no nome)', () => assert.deepEqual(plain(SO.orderToSale(SO.parseOrder('/p/PR1-OC01'), CAT, S)).accessories.map((x) => x.accessory_id), ['oc'])],
  ['extras: acessórios + item manual com o valor', () => {
    const r = plain(SO.orderToSale(SO.parseOrder('/p/PR2-MI02-LI22-LI22'), CAT, S));
    assert.deepEqual(r.accessories.map((x) => [x.accessory_id, x.quantity]), [['mi-b', 1], ['li-b', 2]]);
    assert.deepEqual(r.manual, [{ name: 'Pulseiras extras (1)', price: 24.9, cost: 0, quantity: 1 }]);
  }],
  ['pulseiras cadastradas como produto (o pedido real MN1-MI01-OC12): 38/41mm no Mini; relógio sem preço = 327', () => {
    const r = plain(SO.orderToSale(SO.parseOrder('/p/MN1-MI01-OC12'), CAT, S));
    assert.deepEqual(r.items.map((x) => [x.product_id, x.unit_price]), [['m1', 327], ['bp-s', 0], ['os-s', 0]]);
    assert.equal(r.missing.length, 0);
    const u = plain(SO.orderToSale(SO.parseOrder('/p/UL1-MI01-OC12'), CAT, S));
    assert.deepEqual(u.items.map((x) => x.product_id), ['u1', 'bp-b', 'os-b']);
  }],
  ['o que não existe vai para "não achei"', () => {
    const r = plain(SO.orderToSale(SO.parseOrder('/p/PR2-TR01-AL02'), CAT, S));
    assert.deepEqual(r.missing.map((x) => x.label), ['Pulseira Trail Loop - Cinza c/ Azul', 'Pulseira Loop Alpina - Starlight']);
  }],
];
let fail = 0;
for (const [n, fn] of tests) { try { fn(); console.log('ok -', n); } catch (e) { fail++; console.log('FALHOU -', n, '\n', e.message); } }
console.log(fail ? `${fail} falharam` : `${tests.length} ok`);
process.exit(fail ? 1 : 0);
