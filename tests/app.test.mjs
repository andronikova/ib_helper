import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import { readPdf } from '../src/pdf.js';
import { parseStatement, tail, toNumber } from '../src/parse.js';
import { summarize, holdings, gainOnSale, planHarvest, rebalance } from '../src/calc.js';

const load = async (f) => parseStatement(await readPdf(pdfjs, new Uint8Array(readFileSync(new URL(`fixtures/${f}`, import.meta.url)))));
const close = (a, b, e = 0.02) => assert.ok(Math.abs(a - b) <= e, `${a} ≈ ${b}`);

for (const f of ['demo.pdf', 'demo-lots.pdf']) test(`${f}: всё прочитано и сходится с итогами`, async () => {
  const r = await load(f);
  assert.equal(r.base, 'EUR');
  assert.deepEqual(r.period, { from: '2025-01-01', to: '2025-12-31' });
  assert.equal(r.checks.length, 6);
  assert.ok(r.checks.every((c) => c.ok), JSON.stringify(r.checks));
  assert.deepEqual(r.warnings, []);
  assert.deepEqual(r.positions.map((p) => [p.symbol, p.qty, p.currency]), [['VWCE', 100, 'EUR'], ['AAPL', 30, 'USD'], ['KO', 50, 'USD'], ['MSFT', 8, 'USD'], ['PFE', 120, 'USD']]);
  close(r.rates.USD, 1 / 1.1, 1e-4);
  assert.equal(r.trades.length, 3);
  assert.equal(r.names.VWCE, 'VANGUARD FTSE ALL-WORLD ACC');
  const s = summarize(r);
  assert.equal(s.put, 5000); assert.equal(s.took, 500); assert.equal(s.cash, 2350.4);
  close(s.realized, 125.91); close(s.dividends, 153.31); close(s.withholding, -23.01); close(s.interest, 10.49);
  close(s.start + s.flows + s.profit, s.end);
});

test('прибыль при продаже: по партиям точно, без партий по средней', async () => {
  const avg = holdings(await load('demo.pdf')).find((h) => h.symbol === 'VWCE');
  const lot = holdings(await load('demo-lots.pdf')).find((h) => h.symbol === 'VWCE');
  close(gainOnSale(avg, 10), 10 * (141.2 - 102.62));
  close(gainOnSale(lot, 10), 10 * (141.2 - 92.1));
  close(gainOnSale(lot, 70), 60 * (141.2 - 92.1) + 10 * (141.2 - 118.4));
  close(gainOnSale(lot, 999), 3858);
});

test('план не выходит за остаток лимита', async () => {
  const hs = holdings(await load('demo-lots.pdf'));
  for (const left of [5, 100, 710, 2500, 1e6]) {
    const plan = planHarvest(hs, left);
    const g = Object.entries(plan).reduce((a, [k, n]) => a + gainOnSale(hs.find((h) => h.symbol === k), n), 0);
    assert.ok(g <= left + 1e-6, `${g} > ${left}`);
    assert.ok(!plan.PFE, 'убыточное не продаём');
    if (left === 710) assert.ok(g > 600);
  }
});

test('ребалансировка', () => {
  const items = [{ key: 'A', value: 8000, unit: 100, target: 50 }, { key: 'B', value: 1000, unit: 50, target: 40 }];
  const r = rebalance(items, { cash: 1000 });
  assert.deepEqual(r.rows.map((x) => x.units), [-30, 60]);
  assert.equal(r.cashAfter, 1000);
  const b = rebalance(items, { cash: 1000, add: 1000, buyOnly: true });
  assert.ok(b.rows.every((x) => x.units >= 0));
  close(b.cashAfter, 1100, 50); // деньги: 10% от 11 000
  const all = rebalance([{ key: 'A', value: 955, unit: 95.5, target: 0 }, { key: 'B', value: 0, unit: 33, target: 100 }], { cash: 0 });
  assert.equal(all.rows[0].units, -10); assert.ok(all.cashAfter >= 0);
  // округление продаж вниз не уводит счёт в минус
  const tight = rebalance([{ key: 'A', value: 1000, unit: 300, target: 50 }, { key: 'B', value: 0, unit: 10, target: 50 }], { cash: 0 });
  assert.ok(tight.cashAfter >= 0, String(tight.cashAfter));
  assert.equal(rebalance(items, { cash: 1000, minTrade: 5000 }).rows[0].units, 0);
});

test('числа и хвосты строк', () => {
  assert.equal(toNumber('-1,234.50'), -1234.5); assert.equal(toNumber('(12.00)'), -12); assert.equal(toNumber('--'), null);
  assert.deepEqual(tail('T 1 1/8 08/15/40 1,000 86.35 SY', 2), { label: 'T 1 1/8 08/15/40', nums: [1000, 86.35] });
  assert.equal(tail('Total', 1), null);
});

test('другие файлы узнаются, а не читаются как попало', () => {
  const page = (s) => [{ width: 600, items: [{ str: s, x: 0, y: 0, w: 100, h: 8 }] }];
  assert.equal(parseStatement(page('Form 1042-S')).kind, '1042s');
  assert.equal(parseStatement(page('Dividend Report 2025')).kind, 'dividend-report');
  assert.equal(parseStatement(page('Счёт за воду')).kind, 'unknown');
  assert.equal(parseStatement([{ width: 600, items: [] }]).kind, 'scan');
});
