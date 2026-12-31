// Разбор CSV "Activity Statement" от Interactive Brokers. Результат такой же, как у parseStatement для PDF.
// Строка файла: раздел, вид строки (Header, Data, Total, SubTotal, Notes), дальше ячейки.
// Берём ячейки по названиям колонок из строки Header, а не по порядку.
import { readCsv } from './csv.js';
import { emptyReport, finishReport, parseDateWords, sectionOf } from './parse.js';

const num = (s) => {
  const n = s === undefined || /^(--?|)$/.test(s) ? NaN : Number(s.replace(/,/g, '').replace(/%$/, '').replace(/^\((.*)\)$/, '-$1'));
  return Number.isFinite(n) ? n : null;
};
const NEED = {
  'Net Asset Value': ['Asset Class', 'Current Total'],
  'Change in NAV': ['Field Name', 'Field Value'],
  'Mark-to-Market Performance Summary': ['Asset Category', 'Symbol', 'Prior Quantity', 'Current Quantity', 'Prior Price', 'Current Price', 'Mark-to-Market P/L Total'],
  'Realized & Unrealized Performance Summary': ['Asset Category', 'Symbol', 'Realized S/T Profit', 'Realized S/T Loss', 'Realized L/T Profit', 'Realized L/T Loss', 'Realized Total', 'Unrealized Total', 'Total'],
  'Open Positions': ['DataDiscriminator', 'Asset Category', 'Currency', 'Symbol', 'Quantity', 'Mult', 'Cost Basis', 'Close Price', 'Value', 'Unrealized P/L'],
  Trades: ['DataDiscriminator', 'Asset Category', 'Currency', 'Symbol', 'Date/Time', 'Quantity', 'T. Price', 'Proceeds'],
};
const LISTS = {
  'Deposits & Withdrawals': 'deposits', Dividends: 'dividends', 'Payment In Lieu Of Dividends': 'pil', 'Withholding Tax': 'withholding',
  Interest: 'interest', Fees: 'fees', 'Broker Interest Paid': 'interest', 'Broker Interest Received': 'interest',
};

export function parseCsvStatement(text) {
  const { rows, sep } = readCsv(text);
  const table = rows.filter((x) => /^(Header|Data|Total|SubTotal|Notes)$/.test(x[1]?.trim()));
  if (sep !== ',' && rows.some((x) => sectionOf(x[0].trim()))) return { kind: 'resaved' };
  if (!rows.some((x) => x[1] === 'Header')) return { kind: rows.some((x) => sectionOf(x[0].trim())) ? 'resaved' : 'unknown' };
  if (!table.some((x) => ['Net Asset Value', 'Open Positions', 'Realized & Unrealized Performance Summary'].includes(sectionOf(x[0].trim())))) {
    return { kind: table.some((x) => /Activity Statement/i.test(x[3])) || table.length > 20 ? 'other-language' : 'unknown' };
  }

  const r = emptyReport(), strong = {}, listed = {}, trades = [], bad = new Set();
  let head = {}, last = null, prevTotal = null, accounts = 0;
  for (const line of table) {
    const name = line[0].trim(), kind = line[1].trim(), cells = line.slice(2).map((c) => c.trim());
    const section = sectionOf(name) || name;
    if (kind === 'Header') {
      if (section === 'Account Information' && ++accounts > 1) { r.warnings.push('В файле несколько счетов подряд. Здесь разобран только первый.'); break; }
      head = { section, col: new Map(cells.map((c, i) => [c.toLowerCase(), i])) };
      last = prevTotal = null;
      if (!r.sections.includes(section)) r.sections.push(section);
      head.rate = section === 'Net Asset Value' && /Rate of Return/.test(cells[0]);
      head.skip = !head.rate && (NEED[section] || []).some((c) => !head.col.has(c.toLowerCase()));
      if (head.skip) bad.add(section);
      continue;
    }
    if (kind === 'Notes' || head.section !== section || head.skip) continue;
    const at = (c) => cells[head.col.get(c.toLowerCase())] ?? '';
    const n = (c) => num(at(c)), z = (c) => n(c) ?? 0;

    switch (section) {
      case 'Statement':
        if (cells[0] === 'Period') {
          const ds = cells[1].match(/[A-Z][a-z]+ \d{1,2}, \d{4}/g);
          if (ds) r.period = { from: parseDateWords(ds[0]), to: parseDateWords(ds[ds.length - 1]) };
        }
        break;
      case 'Account Information':
        if (cells[0] === 'Base Currency' && /^[A-Z]{3}$/.test(cells[1])) r.base = cells[1];
        if (cells[0] === 'Account Capabilities') r.cashAccount = /\bCash\b/.test(cells[1]);
        break;
      case 'Net Asset Value':
        if (head.rate) r.nav.twr = num(cells[0]);
        else r.nav.rows.push({ label: at('Asset Class'), value: z('Current Total') });
        break;
      case 'Change in NAV': {
        const label = at('Field Name'), value = n('Field Value');
        if (value === null) break;
        if (label === 'Starting Value') r.nav.start = value;
        else if (label === 'Ending Value') r.nav.end = value;
        else r.change.push({ label, value });
        break;
      }
      case 'Mark-to-Market Performance Summary': {
        const asset = at('Asset Category'), total = z('Mark-to-Market P/L Total');
        if (/^Total \(All Assets\)/.test(asset)) r.totals.mtm = total;
        else if (!/^Total/.test(asset) && at('Symbol')) r.mtm.push({ symbol: at('Symbol'), asset, total, q0: z('Prior Quantity'), q1: z('Current Quantity'), p0: n('Prior Price'), p1: n('Current Price') });
        break;
      }
      case 'Realized & Unrealized Performance Summary': {
        const asset = at('Asset Category'), realized = z('Realized Total'), unrealized = z('Unrealized Total');
        if (/^Total \(All Assets\)/.test(asset)) r.totals.performance = { realized, unrealized, total: z('Total') };
        else if (!/^Total/.test(asset) && at('Symbol')) r.performance.push({ symbol: at('Symbol'), asset, gains: z('Realized S/T Profit') + z('Realized L/T Profit'), losses: z('Realized S/T Loss') + z('Realized L/T Loss'), realized, unrealized });
        break;
      }
      case 'Open Positions': {
        const asset = at('Asset Category'), currency = at('Currency');
        if (kind === 'Total') {
          // после бумаг в валюте идёт итог в ней, затем тот же итог в основной валюте
          if (last && last.asset === asset && last.currency === currency) {
            (r.totals.positions ||= {})[`${asset}|${currency}`] = z('Value');
            prevTotal = last.currency === currency ? { currency, v: z('Value') } : null;
            last = null;
          } else if (prevTotal && currency !== prevTotal.currency) { learn(strong, prevTotal.currency, prevTotal.v, z('Value')); prevTotal = null; }
          break;
        }
        if (kind !== 'Data' || /^Total/.test(asset)) break;
        prevTotal = null;
        const kindOfRow = at('DataDiscriminator'), qty = n('Quantity'), cost = n('Cost Basis');
        if (kindOfRow === 'Summary') {
          last = { symbol: at('Symbol'), asset, currency, qty, mult: n('Mult') ?? 1, cost, price: n('Close Price'), value: n('Value'), pnl: n('Unrealized P/L'), lots: [] };
          if ([qty, cost, last.price, last.value].includes(null)) r.warnings.push(`Не удалось уверенно прочитать строку позиции: «${last.symbol}»`);
          else r.positions.push(last);
        } else if (kindOfRow === 'Lot' && last?.symbol === at('Symbol') && qty !== null && cost !== null) {
          const date = at('Open').match(/\d{4}-\d{2}-\d{2}/)?.[0];
          if (date) last.lots.push({ date, qty, cost });
        }
        break;
      }
      case 'Trades': {
        const asset = at('Asset Category'), date = at('Date/Time').match(/\d{4}-\d{2}-\d{2}/)?.[0], level = at('DataDiscriminator');
        if (kind !== 'Data' || asset === 'Forex' || !/^(Order|Trade|Execution)$/.test(level) || !date) break;
        if (!head.col.has('realized p/l')) { bad.add(section); break; }
        trades.push({ level, t: { symbol: at('Symbol'), date, qty: n('Quantity'), price: n('T. Price'), proceeds: n('Proceeds'), fee: num(at('Comm/Fee')), realized: z('Realized P/L'), asset, currency: at('Currency') } });
        break;
      }
      case 'Financial Instrument Information':
        for (const s of at('Symbol').split(/,\s*/)) if (s) {
          r.names[s] = at('Description');
          if (at('Listing Exch')) r.exch[s] = at('Listing Exch');
          if (/\bETF\b/.test(at('Type'))) r.types[s] = 'ETF';
        }
        break;
      case 'Base Currency Exchange Rate':
        if (n('Rate')) listed[at('Currency')] = n('Rate');
        break;
      default: {
        const list = r[LISTS[section]];
        if (!list) break;
        const amount = n('Amount'), first = [cells[0], at('Currency')].find((c) => /^Total/.test(c));
        if (first) {
          if (first === 'Total') prevTotal = last && { currency: last.currency, v: amount };
          else if (first === `Total in ${r.base}` && prevTotal) { learn(strong, prevTotal.currency, prevTotal.v, amount); prevTotal = null; }
          break;
        }
        const date = (at('Date') || at('Settle Date')).match(/\d{4}-\d{2}-\d{2}/)?.[0];
        if (date && amount !== null) list.push(last = { date, text: at('Description'), amount, currency: at('Currency') || r.base });
      }
    }
  }
  // Один и тот же приказ может быть напечатан и целиком (Order), и по частям (Trade, Execution).
  const level = ['Order', 'Trade', 'Execution'].find((l) => trades.some((x) => x.level === l));
  r.trades = trades.filter((x) => x.level === level).map((x) => x.t);
  for (const s of bad) r.warnings.push(`Раздел «${s}» устроен не так, как я ожидаю. Он пропущен.`);
  delete strong[r.base];
  return finishReport(r, strong, listed);
}

function learn(strong, currency, own, inBase) {
  const q = inBase / own;
  if (Math.abs(own) >= 1 && q > 0 && Number.isFinite(q) && !(strong[currency]?.w >= Math.abs(own))) strong[currency] = { v: q, w: Math.abs(own) };
}
