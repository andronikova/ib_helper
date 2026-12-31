import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import { parseCsvStatement } from '../src/parsecsv.js';
import { readPdf } from '../src/pdf.js';
import { parseStatement, tail, toNumber } from '../src/parse.js';
import { summarize, holdings, gainOnSale, rebalance, joinReports, buyAfterSale } from '../src/calc.js';
import { guessClass, taxYear, taxable, room, planSales, taxDue, vorabpauschale } from '../src/germany.js';
import { marketOf, onDay, nextOpen, settles, germanNow } from '../src/markets.js';
import { newNode, defaultRules, flat, leafShares, unfilled, applyRules, autoAssign, sharesNow } from '../src/rules.js';
import { exportSettings, importSettings, toFile, fromFile } from '../src/settings.js';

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

test('Германия: корзины, льгота для фондов, лимит', async () => {
  const r = await load('demo.pdf'), s = summarize(r), cls = (x) => guessClass(r, x);
  assert.equal(cls('VWCE'), 'equity'); assert.equal(cls('AAPL'), 'stock');
  const y = taxYear(r, s, { cls });
  close(y.stockGains, 629.55); close(y.stockLosses, -503.64);
  close(taxable(y), 125.91 + 153.31 + 10.49); close(y.wht, 23.0);
  close(room(y, 1000, 'stock'), 710.29); close(room(y, 1000, 'equity'), 710.29 / 0.7);
  // убыток по акциям не уменьшает дивиденды и проценты
  const loss = taxYear(r, s, { cls, stockLoss: 1000 });
  close(taxable(loss), 163.8); close(room(loss, 1000, 'stock'), 836.2 + 874.09);
  close(taxable(loss, [{ cls: 'equity', gain: 100 }]), 233.8);
  close(taxable(loss, [{ cls: 'stock', gain: 874.09 }]), 163.8);
  // убыток по фонду уменьшает всё, но только на 70%
  close(taxable(y, [{ cls: 'equity', gain: -100 }]), 289.71 - 70);
  // лимит выбран, но убыток по акциям ещё закрывает прибыль по акциям
  close(room(loss, 100, 'stock'), 874.09); close(room(loss, 100, 'equity'), 0);
});

test('Германия: подбор продаж не добавляет налога', async () => {
  const r = await load('demo-lots.pdf'), s = summarize(r), hs = holdings(r), cls = (x) => guessClass(r, x);
  for (const stockLoss of [0, 1000]) for (const limit of [100, 1000, 2000, 1e6]) {
    const y = taxYear(r, s, { cls, stockLoss }), plan = planSales(y, limit, hs, cls);
    const extra = Object.entries(plan).map(([k, n]) => ({ cls: cls(k), gain: gainOnSale(hs.find((h) => h.symbol === k), n) }));
    assert.ok(taxable(y, extra) <= Math.max(limit, taxable(y)) + 1e-3);
    assert.ok(!plan.PFE, 'убыточное не продаём');
    if (limit === 1000) assert.ok(taxable(y, extra) > 950, 'лимит почти использован');
  }
});

test('Германия: ставка налога и Vorabpauschale', async () => {
  close(taxDue(1000, 0), 263.75); close(taxDue(1000, 0, 8), 278.19, 0.02); close(taxDue(1000, 0, 9), 279.95, 0.02);
  close(taxDue(1000, 150), 105.5); assert.equal(taxDue(-5, 0), 0); assert.equal(taxDue(100, 100), 0);
  const r = await load('demo.pdf'), cls = (x) => guessClass(r, x), v = vorabpauschale(r, cls);
  close(v.gross, 100 * 128.5 * 0.0253 * 0.7); close(v.taxed, v.gross * 0.7);
  assert.equal(vorabpauschale({ ...r, period: { from: '2025-01-01', to: '2025-06-30' } }, cls), null);
  const flat = { ...r, mtm: r.mtm.map((m) => ({ ...m, p1: m.p0 })) };
  assert.equal(vorabpauschale(flat, cls).gross, 0, 'без роста дохода нет');
  const bought = { ...r, mtm: r.mtm.map((m) => (m.symbol === 'VWCE' ? { ...m, q0: 0 } : m)), trades: [{ symbol: 'VWCE', qty: 100, date: '2025-07-10' }] };
  close(vorabpauschale(bought, cls).gross, v.gross * 6 / 12);
  // куплено в этом году, цены на начало нет: верхняя граница по цене на конец года
  const fresh = { ...bought, mtm: bought.mtm.map((m) => (m.symbol === 'VWCE' ? { ...m, p0: null } : m)) }, e = vorabpauschale(fresh, cls);
  assert.deepEqual(e.est, ['VWCE']); assert.deepEqual(e.missing, []); close(e.gross, 100 * 141.2 * 0.0253 * 0.7 * 6 / 12); assert.ok(e.gross >= vorabpauschale(bought, cls).gross);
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

test('правила по группам', () => {
  assert.deepEqual(unfilled(defaultRules()), ['Портфель']);
  const d = defaultRules([['Акции', 80, [['Мир', 75, [['А1', 2], ['Б', 2]]], ['Малые', 25]]], ['Облигации', 20, [['О1', 1], ['Г', 1]]]]);
  assert.deepEqual(unfilled(d), []);
  const id = (n) => flat(d).find((x) => x.n.name === n).n.id, sh = leafShares(d);
  close(sh[id('А1')], 30, 1e-9); close(sh[id('Малые')], 20, 1e-9); close(sh[id('О1')], 10, 1e-9);
  close(Object.values(sh).reduce((a, b) => a + b), 100, 1e-9);
  d.cash = 5; close(Object.values(leafShares(d)).reduce((a, b) => a + b), 95, 1e-9);

  const a = newNode('A', 70), b = newNode('B', 30), rules = { cash: 0, kids: [a, b] };
  const items = [{ key: 'X', value: 600, unit: 1 }, { key: 'Y', value: 200, unit: 1 }, { key: 'Z', value: 200, unit: 1 }];
  const assign = { X: a.id, Y: a.id, Z: b.id };
  assert.deepEqual(applyRules(rules, items, assign).empty, []);
  assert.deepEqual(rebalance(items, { cash: 0 }).rows.map((x) => x.units), [-75, -25, 100]);
  assert.equal(sharesNow(rules, (i) => (i === a.id ? 800 : 200))[a.id], 80);
  assert.equal(applyRules(rules, items.slice(0, 2), assign).empty[0], b);
});

test('бумаги раскладываются по тикерам из шаблона, выбор человека важнее', () => {
  const d = defaultRules([['A', 50, [], ['AAA']], ['B', 50, [], ['BBB']]]), [a, b] = d.kids, assign = { BBB: '' };
  autoAssign(d, ['AAAd', 'BBB', 'NVDA'], assign);
  assert.deepEqual(assign, { BBB: '', AAAd: a.id }); assert.ok(b.id);
});
test('облигационный фонд не получает льготу', () => {
  const r = (n) => ({ positions: [], performance: [], mtm: [], names: { X: n }, types: { X: 'ETF' } });
  for (const n of ['ISHARES USD TRES 20PLUS YR', 'ISHARES USD TREASURY BOND 20', 'AMUNDI EURO GOVERNMENT BOND', 'LYXOR EUR GOVT BND']) assert.equal(guessClass(r(n), 'X'), 'fund', n);
  assert.equal(guessClass(r('ISHARES EDGE MSCI USA MOMENTUM'), 'X'), 'equity');
});

test('файл настроек: пример читается, сохранение и загрузка ничего не теряют', () => {
  const example = fromFile(readFileSync(new URL('../ib_helper_my_settings.example.js', import.meta.url), 'utf8'));
  const s = importSettings(example);
  assert.deepEqual(unfilled(s.rules), []);
  assert.equal(s.assign.TICKER5, ''); assert.equal(s.reb.buyOnly, true);
  assert.deepEqual(exportSettings(s), example);
  assert.deepEqual(fromFile(toFile(s)), example); assert.deepEqual(fromFile(JSON.stringify(example)), example);
  const w = {}; new Function('window', toFile(s))(w); assert.deepEqual(w.IB_HELPER_SETTINGS, example);
  const full = { ...example, tax: { married: true, church: 9, other: '100', stockLoss: '', otherLoss: '', rate: '' }, vorabpauschale: { 2025: { gross: 10, taxed: 7, base: 'EUR', est: true } }, newPapers: [{ key: 'NEW', price: 5 }] };
  assert.deepEqual(JSON.parse(JSON.stringify(exportSettings(importSettings(full)))), full);
  assert.throws(() => importSettings({ rules: [] })); assert.throws(() => importSettings(null));
  assert.deepEqual(importSettings({ ...example, classes: { X: 'bad', Y: 'stock' } }).cls, { Y: 'stock' });
});

const csvText = (f) => readFileSync(new URL(`fixtures/${f}`, import.meta.url), 'utf8');
for (const f of ['demo', 'demo-lots']) test(`${f}: CSV даёт то же, что PDF`, async () => {
  const a = await load(`${f}.pdf`), b = parseCsvStatement(csvText(`${f}.csv`));
  assert.ok(b.checks.length === 6 && b.checks.every((c) => c.ok), JSON.stringify(b.checks));
  assert.deepEqual(b.warnings, []); close(a.rates.USD, b.rates.USD, 1e-5);
  const same = (x, y, path) => {
    if (typeof x === 'number' && typeof y === 'number') return close(x, y, 0.011);
    if (x && y && typeof x === 'object') { assert.deepEqual(Object.keys(x).sort(), Object.keys(y).sort(), path); for (const k in x) same(x[k], y[k], `${path}.${k}`); return undefined; }
    return assert.equal(x, y, path);
  };
  for (const k of ['base', 'period', 'nav', 'change', 'positions', 'performance', 'mtm', 'deposits', 'dividends', 'pil', 'withholding', 'interest', 'fees', 'trades', 'names', 'types', 'exch', 'cashAccount', 'totals']) same(a[k], b[k], k);
});
test('CSV: чужие и испорченные файлы узнаются', () => {
  const t = csvText('demo.csv');
  assert.equal(parseCsvStatement('a,b\n1,2').kind, 'unknown');
  assert.equal(parseCsvStatement(t.replace(/"[^"\n]*"/g, 'x').replace(/,/g, ';')).kind, 'resaved');
  assert.ok(parseCsvStatement(t.replace(/Cost Basis/g, 'Стоимость')).warnings.some((w) => /Open Positions/.test(w)));
  assert.equal(parseCsvStatement(t.replace(/^(Statement|Account Information),/gm, 'S$1,').replace(/^(?!S)/gm, 'Ü')).kind, 'other-language');
});

test('несколько отчётов складываются, а несовместимые нет', () => {
  const rep = (from, to, start, end, put, twr = 10, base = 'EUR') => ({ r: { base, period: { from, to }, nav: { twr } }, s: { start, end, put, took: 0, profit: end - start - put } });
  const a = rep('2024-03-01', '2024-12-31', 0, 1100, 1000), b = rep('2025-01-01', '2025-12-31', 1100, 1500, 200), c = rep('2026-01-02', '2026-12-30', 1500, 1400, 0, -5);
  const day = rep('2026-12-30', '2026-12-30', 1390, 1400, 0);
  const j = joinReports([c, day, a, b]);
  assert.equal(j.years.length, 3); assert.equal(j.main, c); assert.equal(j.problem, null);
  assert.equal(j.total.profit, 200); assert.equal(j.total.put, 1200); close(j.total.twr, 14.95);
  close(j.total.start + j.total.put - j.total.took + j.total.profit, j.total.end);
  assert.equal(joinReports([a, c]).problem.kind, 'gap');
  assert.equal(joinReports([b, rep('2025-06-01', '2026-05-01', 1300, 1500, 0)]).problem.kind, 'overlap');
  assert.equal(joinReports([a, rep('2025-01-01', '2025-12-31', 5000, 6000, 0)]).problem.kind, 'differs');
  assert.equal(joinReports([a, rep('2025-01-01', '2025-12-31', 1100, 1500, 0, 1, 'USD')]).problem.kind, 'currency');
  assert.equal(joinReports([day]).total, null); assert.equal(joinReports([c, day]).main, c);
});

test('расписание бирж', () => {
  const shut = (m, y) => { const out = []; for (let d = Date.UTC(y, 0, 1); d < Date.UTC(y + 1, 0, 1); d += 864e5) { const s = new Date(d).toISOString().slice(0, 10), w = new Date(d).getUTCDay(); if (w % 6 && !onDay(m, s).open) out.push(s.slice(5)); } return out; };
  assert.deepEqual(shut('xetra', 2026), ['01-01', '04-03', '04-06', '05-01', '12-24', '12-25', '12-31']);
  assert.deepEqual(shut('euronext', 2027), ['01-01', '03-26', '03-29']);
  assert.deepEqual(shut('lse', 2027), ['01-01', '03-26', '03-29', '05-03', '05-31', '08-30', '12-27', '12-28']);
  assert.deepEqual(shut('us', 2026), ['01-01', '01-19', '02-16', '04-03', '05-25', '06-19', '07-03', '09-07', '11-26', '12-25']);
  assert.deepEqual(shut('six', 2027), ['01-01', '03-26', '03-29', '05-06', '05-17', '12-24', '12-31']);
  assert.equal(onDay('lse', '2026-12-31', { date: '2026-12-31', time: '13:00' }).open, true);
  assert.equal(onDay('lse', '2026-12-31', { date: '2026-12-31', time: '13:30' }).open, false);
  assert.equal(onDay('us', '2026-12-31').close, '22:00'); assert.equal(onDay('', '2026-12-31').open, null);
  assert.equal(nextOpen('xetra', '2026-12-31'), '2027-01-04'); assert.equal(settles('us', '2026-12-31'), '2027-01-04'); assert.equal(settles('lse', '2026-12-31'), '2027-01-05');
  assert.equal(marketOf('IBIS2'), 'xetra'); assert.deepEqual(germanNow(new Date('2026-12-31T23:30:00Z')), { date: '2027-01-01', time: '00:30' });
});
test('покупка после продажи', () => {
  const items = [{ key: 'A', value: 1000, unit: 10, target: 50 }, { key: 'B', value: 1000, unit: 10, target: 50 }, { key: 'N', value: 500, unit: 50 }];
  const p = buyAfterSale(items, { A: 40, N: 4 }, { cash: 200 }), by = Object.fromEntries(p.rows.map((x) => [x.key, x.units]));
  assert.deepEqual(by, { N: 4, A: 50, B: 10 }); close(p.cashAfter, 0);
  const same = buyAfterSale(items.map((x) => ({ ...x, target: undefined })), { A: 40 }, { cash: -100 });
  assert.equal(same.rows[0].units, 30); assert.ok(same.cashAfter >= 0);
});
