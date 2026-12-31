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

/** Сколько чего продать, чтобы прибыль уложилась в остаток лимита. Сначала бумаги с самым большим ростом: так продавать приходится меньше. */
export function planHarvest(hs, left) {
  const plan = {};
  const order = hs.filter((h) => h.qty > 0 && h.pnlBase > 0).sort((a, b) => b.pnlBase / b.valueBase - a.pnlBase / a.valueBase);
  for (const h of order) {
    if (left <= 0.5) break;
    let best = gainOnSale(h, h.qty) <= left ? h.qty : 0;
    if (!best) for (let n = Math.min(200000, Math.floor(h.qty)); n >= 1; n--) {
      const g = gainOnSale(h, n);
      if (g > 0 && g <= left) { best = n; break; }
    }
    if (best) { plan[h.symbol] = best; left -= gainOnSale(h, best); }
  }
  return plan;
}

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
