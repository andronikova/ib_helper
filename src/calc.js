// Расчёты: итоги года, план фиксации прибыли, ребалансировка. Никакого интерфейса.
const sum = (a, f = (x) => x) => a.reduce((s, x) => s + f(x), 0);

const FLOWS = /^(Deposits|Withdrawals|Deposits & Withdrawals|Position Transfers|Account Transfers|Internal Transfers|Cash Transfers|Linking Adjustments|Debit Card Activity|Bill Pay)/i;

export function summarize(r) {
  const get = (re) => sum(r.change.filter((x) => re.test(x.label)), (x) => x.value);
  const inBase = (x) => x.amount * (r.rates[x.currency] ?? NaN);
  const flows = get(FLOWS);
  const cash = r.nav.rows.find((x) => /^Cash$/i.test(x.label))?.value ?? 0;
  const deposits = r.deposits.map((x) => ({ ...x, base: inBase(x) }));
  const known = deposits.length > 0 && deposits.every((x) => Number.isFinite(x.base));
  const noForex = r.performance.filter((x) => x.asset !== 'Forex');
  return {
    start: r.nav.start, end: r.nav.end, flows, cash,
    put: known ? sum(deposits.filter((x) => x.base > 0), (x) => x.base) : Math.max(0, flows),
    took: known ? -sum(deposits.filter((x) => x.base < 0), (x) => x.base) : Math.max(0, -flows),
    profit: r.nav.end === null ? null : r.nav.end - r.nav.start - flows,
    parts: r.change.filter((x) => !FLOWS.test(x.label)),
    dividends: get(/^(Dividends|Payment.? in Lieu)/i),
    withholding: get(/^(Withholding Tax|871\(m\))/i),
    interest: get(/^((Broker |Bond )?Interest)/i),
    fees: get(/^(Commissions|Other Fees|Advisor Fees|Client Fees|Transaction Fees|Sales Tax)/i),
    realized: sum(noForex, (x) => x.realized),
    realizedForex: sum(r.performance.filter((x) => x.asset === 'Forex'), (x) => x.realized),
    unrealized: sum(noForex, (x) => x.unrealized),
  };
}

export function holdings(r) {
  return r.positions.map((p) => {
    const rate = r.rates[p.currency] ?? null;
    return {
      ...p, rate, name: r.names[p.symbol] || '',
      valueBase: rate === null ? null : p.value * rate,
      pnlBase: rate === null ? null : p.pnl * rate,
      unit: rate === null || !p.qty ? null : (p.value / p.qty) * rate,
    };
  });
}

/** Прибыль (в основной валюте) при продаже qty штук. По партиям FIFO, если они есть в отчёте, иначе по средней цене. */
export function gainOnSale(h, qty) {
  const n = Math.min(qty, h.qty);
  if (n <= 0 || !h.unit) return 0;
  let cost;
  if (hasLots(h)) {
    let left = n; cost = 0;
    for (const lot of [...h.lots].sort((a, b) => a.date.localeCompare(b.date))) {
      const take = Math.min(left, lot.qty);
      cost += (lot.cost / lot.qty) * take;
      left -= take;
      if (left <= 1e-9) break;
    }
  } else cost = (h.cost / h.qty) * n;
  return h.unit * n - cost * h.rate;
}
export const hasLots = (h) => h.lots.length > 0 && Math.abs(sum(h.lots, (l) => l.qty) - h.qty) < 1e-6 * Math.max(1, h.qty);

/**
 * items: [{key, value, unit, target}] — стоимость и цена штуки в основной валюте, target в процентах.
 * Остаток до 100% — это наличные.
 */
export function rebalance(items, { cash, add = 0, buyOnly = false, fractional = false, minTrade = 0 }) {
  const total = sum(items, (i) => i.value) + cash + add;
  const targetSum = sum(items, (i) => i.target);
  const cashTarget = ((100 - targetSum) / 100) * total;
  let want = items.map((i) => (i.target / 100) * total - i.value);
  if (buyOnly) {
    const budget = Math.max(0, cash + add - cashTarget);
    const need = sum(want, (w) => Math.max(0, w));
    const k = need > budget ? budget / need : 1;
    want = want.map((w) => Math.max(0, w) * k);
  }
  const step = fractional ? 1e4 : 1;
  const rows = items.map((i, n) => {
    let units = 0;
    if (i.unit > 0 && Math.abs(want[n]) >= minTrade) {
      units = Math.trunc((want[n] / i.unit) * step + Math.sign(want[n]) * 1e-6) / step;
      // цель 0% — продаём всё, включая дробный хвостик
      if (i.target === 0 && !buyOnly && i.value > 0) units = -i.value / i.unit;
    }
    return { ...i, units, amount: units * i.unit || 0 };
  });
  let after = cash + add - sum(rows, (x) => x.amount);
  // округление не должно уводить счёт в минус
  for (let guard = 0; after < -0.005 && cash + add >= 0 && guard < 10000; guard++) {
    const buys = rows.filter((x) => x.units > 0).sort((a, b) => a.unit - b.unit);
    if (!buys.length) break;
    const x = buys.find((b) => Math.min(b.units, 1) * b.unit >= -after) || buys[buys.length - 1];
    const cut = fractional ? Math.min(x.units, Math.ceil((-after / x.unit) * step) / step) : Math.min(x.units, 1);
    x.units -= cut; x.amount = x.units * x.unit; after += cut * x.unit;
  }
  for (const x of rows) x.after = total ? ((x.value + x.amount) / total) * 100 : 0;
  return { total, targetSum, cashTarget, cashAfter: after, rows };
}

const DAY = 864e5;
/**
 * Складывает отчёты за соседние периоды в один итог. list: [{ r, s }].
 * Возвращает { main, years, total, problem }: main — самый свежий отчёт, по нему работают остальные вкладки.
 */
export function joinReports(list) {
  const t = (d) => Date.parse(d), good = list.filter((x) => x.r.period.from && x.s.start !== null && x.s.end !== null);
  const main = [...list].sort((a, b) => (b.r.period.to || '').localeCompare(a.r.period.to || '') || (a.r.period.from || '').localeCompare(b.r.period.from || ''))[0];
  const fail = (problem, a, b) => ({ main, years: [], total: null, problem: { kind: problem, a: a?.r.period, b: b?.r.period } });
  if (list.length < 2) return { main, years: [], total: null, problem: null };
  if (good.length < list.length) return fail('empty');
  if (new Set(good.map((x) => x.r.base)).size > 1) return fail('currency');
  // отчёт, который целиком лежит внутри другого, ничего не добавляет
  const years = [];
  for (const x of good.sort((a, b) => t(a.r.period.from) - t(b.r.period.from) || t(b.r.period.to) - t(a.r.period.to))) {
    const last = years.at(-1);
    if (last && t(x.r.period.to) <= t(last.r.period.to)) continue;
    if (last) {
      const gap = (t(x.r.period.from) - t(last.r.period.to)) / DAY;
      if (gap < 1) return fail('overlap', last, x);
      if (gap > 5) return fail('gap', last, x); // выходные и праздники между отчётами допустимы
      if (Math.abs(x.s.start - last.s.end) > Math.max(1, Math.abs(last.s.end) * 0.005)) return fail('differs', last, x);
    }
    years.push(x);
  }
  if (years.length < 2) return { main, years: [], total: null, problem: null };
  const add = (k) => sum(years, (x) => x.s[k]), twr = years.map((x) => x.r.nav.twr);
  return { main, years, problem: null, total: {
    from: years[0].r.period.from, to: years.at(-1).r.period.to, start: years[0].s.start, end: years.at(-1).s.end,
    put: add('put'), took: add('took'), profit: add('profit'),
    twr: twr.includes(null) ? null : (twr.reduce((a, x) => a * (1 + x / 100), 1) - 1) * 100,
  } };
}

/**
 * Что купить после продажи. items — бумаги с целями в процентах (target) по нынешнему портфелю, sold: {тикер: штук}.
 * Проданное без цели (бумага вне правил) выкупаем обратно, остальные деньги идут по правилам.
 */
export function buyAfterSale(items, sold, { cash, fractional = false, minTrade = 0 }) {
  let money = cash;
  const rows = [];
  const left = items.map((i) => { const n = sold[i.key] || 0; money += n * i.unit; return { ...i, value: i.value - n * i.unit }; });
  for (const i of left) if (i.target === undefined && sold[i.key]) {
    const n = money >= sold[i.key] * i.unit - 0.005 ? sold[i.key] : Math.max(0, Math.floor(money / i.unit));
    if (n) rows.push({ key: i.key, units: n, amount: n * i.unit, back: true });
    money -= n * i.unit;
  }
  const active = left.filter((i) => i.target !== undefined);
  const res = active.length && money > 0 ? rebalance(active, { cash: money, buyOnly: true, fractional, minTrade }) : { rows: [], cashAfter: money };
  return { rows: rows.concat(res.rows.filter((x) => x.units > 1e-9)), cashAfter: res.cashAfter };
}
