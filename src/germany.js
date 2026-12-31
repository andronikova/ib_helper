// Налоги Германии на доход от вложений (Kapitalerträge) для частного лица.
// Всё считается в основной валюте счёта; лимит переводится в неё снаружи.
import { gainOnSale } from './calc.js';
const sum = (a, f = (x) => x) => a.reduce((s, x) => s + f(x), 0);

// free — какая часть дохода не облагается (Teilfreistellung, § 20 InvStG)
export const CLASSES = {
  stock: { name: 'Акция', free: 0 },
  equity: { name: 'Фонд акций (30% без налога)', free: 0.3, fund: true },
  mixed: { name: 'Смешанный фонд (15% без налога)', free: 0.15, fund: true },
  fund: { name: 'Другой фонд (без льготы)', free: 0, fund: true },
  other: { name: 'Прочее: облигация, ETC, опцион', free: 0 },
};
// Basiszins Минфина для Vorabpauschale
export const BASISZINS = { 2023: 2.55, 2024: 2.29, 2025: 2.53, 2026: 3.2 };

export function guessClass(r, symbol) {
  const asset = [...r.positions, ...r.performance, ...r.mtm].find((x) => x.symbol === symbol)?.asset || 'Stocks';
  const name = r.names[symbol] || '';
  const fund = r.types[symbol] === 'ETF' || /Funds/.test(asset) || /\b(UCITS|ETF)\b/i.test(name);
  if (/\bETC\b/i.test(name)) return 'other';
  if (fund) return /bond|\bbnd|treas|\btres|\btsy|\btrsy|aggregate|\bagg\b|gov|\bgilt|\bbund|corp|money market|overnight|gold|commodit|t-?bill/i.test(name) ? 'fund' : 'equity';
  return asset === 'Stocks' ? 'stock' : 'other';
}

/** Дивиденды и удержанный налог по бумагам. */
export function dividendsBySymbol(r) {
  const by = {};
  const add = (list, k) => list.forEach((x) => {
    const sym = x.text.match(/^(.+?)\s*\(/)?.[1] || 'Прочее', rate = r.rates[x.currency];
    if (rate !== undefined) (by[sym] ||= { got: 0, tax: 0 })[k] += x.amount * rate;
  });
  add(r.dividends, 'got'); add(r.pil, 'got'); add(r.withholding, 'tax');
  return by;
}

/**
 * Доход за год по немецким корзинам.
 * cls(symbol) — вид бумаги; vorab — облагаемая Vorabpauschale; stockLoss и otherLoss — убытки прошлых лет (плюсом).
 */
export function taxYear(r, s, { cls, vorab = 0, stockLoss = 0, otherLoss = 0 }) {
  const free = (sym) => CLASSES[cls(sym)].free;
  const sales = r.performance.filter((x) => x.asset !== 'Forex');
  const stocks = sales.filter((x) => cls(x.symbol) === 'stock'), rest = sales.filter((x) => cls(x.symbol) !== 'stock');
  // по бумагам — курс конца периода, поэтому подгоняем к точному итогу отчёта
  const by = dividendsBySymbol(r), listed = sum(Object.values(by), (x) => x.got);
  const k = listed > 0 && s.dividends > 0 ? s.dividends / listed : 1;
  let divStock = 0, divFund = 0, divFundTaxed = 0, wht = 0;
  for (const [sym, v] of Object.entries(by)) {
    const got = v.got * k;
    if (CLASSES[cls(sym)].fund) { divFund += got; divFundTaxed += got * (1 - free(sym)); } else {
      divStock += got;
      wht += Math.min(Math.max(0, -v.tax * k), Math.max(0, got * 0.15)); // к зачёту не больше 15%
    }
  }
  if (!listed) divStock = s.dividends;
  // проценты за заём у брокера из дохода не вычитаются
  const interest = r.interest.length ? sum(r.interest.filter((x) => x.amount > 0), (x) => x.amount * (r.rates[x.currency] ?? 0)) : Math.max(0, s.interest);
  return {
    stockGains: sum(stocks, (x) => x.gains), stockLosses: sum(stocks, (x) => x.losses),
    stock: sum(stocks, (x) => x.realized) - stockLoss,
    fundSales: sum(rest.filter((x) => CLASSES[cls(x.symbol)].fund), (x) => x.realized),
    otherSales: sum(rest.filter((x) => !CLASSES[cls(x.symbol)].fund), (x) => x.realized),
    restTaxed: sum(rest, (x) => x.realized * (1 - free(x.symbol))),
    divStock, divFund, divFundTaxed, interest, vorab, otherLoss, wht,
    get other() { return this.restTaxed + this.divStock + this.divFundTaxed + this.interest + this.vorab - this.otherLoss; },
  };
}

/** Новый год: дохода по отчёту ещё нет, только Vorabpauschale за прошлый. */
export const freshYear = (vorab = 0) => ({ stock: 0, stockGains: 0, stockLosses: 0, restTaxed: 0, divStock: 0, divFund: 0, divFundTaxed: 0, interest: 0, vorab, otherLoss: 0, wht: 0, other: vorab });

/** Облагаемый доход до лимита. Минус по акциям не уменьшает остальной доход, поэтому обрезается нулём. */
export function taxable(y, extra = []) {
  let stock = y.stock, other = y.other;
  for (const e of extra) if (e.cls === 'stock') stock += e.gain; else other += e.gain * (1 - CLASSES[e.cls].free);
  return Math.max(0, stock) + other;
}

/** Сколько прибыли ещё поместится, если продавать бумаги такого вида. */
export function room(y, limit, cls) {
  const left = Math.max(0, limit - taxable(y));
  if (cls !== 'stock') return left / (1 - CLASSES[cls].free);
  return left + Math.max(0, -y.stock);
}

/** Подбор продаж, после которых налога не прибавится. Начинает с бумаг с самым большим ростом. */
export function planSales(y, limit, hs, cls) {
  const plan = {}, extra = [], cap = Math.max(limit, taxable(y)) + 1e-6;
  const order = hs.filter((h) => h.qty > 0 && h.pnlBase > 0).sort((a, b) => b.pnlBase / b.valueBase - a.pnlBase / a.valueBase);
  for (const h of order) {
    const c = cls(h.symbol), ok = (n) => { const gain = gainOnSale(h, n); return gain > 0 && taxable(y, [...extra, { cls: c, gain }]) <= cap; };
    let best = ok(h.qty) ? h.qty : 0;
    if (!best) for (let n = Math.min(200000, Math.floor(h.qty)); n >= 1; n--) if (ok(n)) { best = n; break; }
    if (best) { plan[h.symbol] = best; extra.push({ cls: c, gain: gainOnSale(h, best) }); }
  }
  return plan;
}

/** Налог по § 32d EStG: 25% с зачётом иностранного налога, плюс 5,5% Soli и церковный налог (church: 0, 8 или 9). */
export function taxDue(income, wht, church = 0) {
  if (income <= 0) return 0;
  const est = Math.max(0, (income - 4 * wht) / (4 + church / 100));
  return est * (1 + 0.055 + church / 100);
}

/**
 * Vorabpauschale за год отчёта. Засчитывается в первый рабочий день следующего года.
 * Если фонд куплен в этом году, цены на 1 января в отчёте нет. Тогда считаем верхнюю границу (est) по цене на конец года:
 * если фонд за год вырос, начальная цена была ниже, а если нет, Vorabpauschale равна нулю.
 */
export function vorabpauschale(r, cls) {
  const { from, to } = r.period, year = +from?.slice(0, 4);
  if (!from || from.slice(5) !== '01-01' || to.slice(0, 4) !== from.slice(0, 4) || to.slice(5) < '12-28' || !BASISZINS[year]) return null;
  const by = dividendsBySymbol(r), rows = [], missing = [], est = [];
  for (const p of r.positions) {
    const c = CLASSES[cls(p.symbol)], rate = r.rates[p.currency];
    if (!c.fund || p.qty <= 0 || rows.some((x) => x.symbol === p.symbol)) continue;
    const m = r.mtm.find((x) => x.symbol === p.symbol);
    const p1 = m?.p1 || p.price, q1 = m?.q1 || p.qty;
    if (!p1 || rate === undefined) { missing.push(p.symbol); continue; }
    let exact = !!m?.p0;
    // купленное в течение года: минус 1/12 за каждый полный месяц до месяца покупки
    let parts = Math.min(m?.q0 || 0, q1), extra = q1 - parts;
    if (extra > 0) {
      const buys = r.trades.filter((t) => t.symbol === p.symbol && t.qty > 0).sort((a, b) => b.date.localeCompare(a.date));
      for (const t of buys) { const n = Math.min(extra, t.qty); parts += (n * (13 - +t.date.slice(5, 7))) / 12; extra -= n; }
      if (extra > 1e-6) { parts += extra; exact = false; } // покупка не видна: берём полный год
    }
    const paid = by[p.symbol]?.got || 0;
    const base = (exact ? m.p0 : p1) * parts * rate * (BASISZINS[year] / 100) * 0.7;
    const growth = exact ? Math.max(0, (p1 - m.p0) * q1 * rate) + paid : Infinity;
    if (!exact) est.push(p.symbol);
    const gross = Math.max(0, Math.min(base, growth) - paid);
    rows.push({ symbol: p.symbol, gross, taxed: gross * (1 - c.free) });
  }
  return { year, rows, missing, est, gross: sum(rows, (x) => x.gross), taxed: sum(rows, (x) => x.taxed) };
}
