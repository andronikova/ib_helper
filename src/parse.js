// Разбор PDF "Activity Statement" от Interactive Brokers.
// Вход: страницы с кусочками текста и координатами. Выход: обычный объект с цифрами.
// Структура разделов сверена с образцами на ibkrguides.com.

import { isExchange } from './markets.js';

const SECTIONS = [
  'Account Information', 'Account Summary', 'Net Asset Value', 'Change in NAV',
  'Mark-to-Market Performance Summary', 'Realized & Unrealized Performance Summary',
  'Month & Year to Date Performance Summary', 'Cash Report', 'Open Positions',
  'Forex Balances', 'Net Stock Position Summary', 'Trades', 'Transaction Fees',
  'Corporate Actions', 'Transfers', 'Deposits & Withdrawals', 'Dividends',
  'Payment In Lieu Of Dividends', 'Withholding Tax', 'Interest', 'Fees',
  'Bond Interest Paid', 'Bond Interest Received', 'Broker Interest Paid', 'Broker Interest Received',
  'Other Fees', 'Advisor Fees', 'Commission Details', 'Commission Adjustments', 'Sales Tax Details',
  'Interest Accruals', 'Change in Dividend Accruals', 'Open Dividend Accruals',
  'Financial Instrument Information', 'Base Currency Exchange Rate', 'Codes',
  'Collateral for Customer Borrowing', 'Stock Yield Enhancement Program Securities Lent',
  'Stock Yield Enhancement Program Securities Lent Activity',
  'Stock Yield Enhancement Program Securities Lent Interest Details',
  'IBKR Managed Securities Lent', 'IBKR Managed Securities Lent Activity',
  'IBKR Managed Securities Lent Fee Details', 'IBKR Managed Securities Collateral Held at IBSS (Stock Yield Enhancement Program)',
  'CFD Charges', 'Incentive Coupon Accrual Details', 'Grant Activity', 'Notes', 'Legal Notes', 'Notes/Legal Notes',
];
const norm = (s) => s.toLowerCase().replace(/\s+/g, ' ').replace(/\band\b/g, '&').trim();
const SECTION_BY_NAME = new Map(SECTIONS.map((s) => [norm(s), s]));
// Внутри "Fees" бывает подзаголовок "Other Fees" — это не новый раздел.
const SUBHEADINGS = new Set(['Other Fees', 'Advisor Fees']);

const ASSETS = ['Stocks', 'Equity and Index Options', 'Options On Futures', 'Futures Options', 'Options', 'Mutual Funds', 'Funds',
  'Bonds', 'Treasury Bills', 'T-Bills', 'Futures', 'Warrants', 'Structured Products', 'CFDs', 'Forex CFDs',
  'Forex', 'Cryptocurrencies', 'Crypto', 'Metals', 'Commodities'];

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const DATE = /\d{4}-\d{2}-\d{2}/;
const NUM = /^[-−+]?\(?(\d{1,3}(,\d{3})+|\d+)(\.\d+)?\)?%?$/;
const CODE = /^[A-Z][A-Za-z0-9]{0,4}([;,][A-Z][A-Za-z0-9]{0,4})*[;,]?$/;

export function toNumber(s) {
  if (s === '--' || s === '-') return null;
  const neg = /^[-−(]/.test(s);
  const n = parseFloat(s.replace(/[^\d.]/g, ''));
  return neg ? -n : n;
}
const isNum = (t) => NUM.test(t);
const isNumOrBlank = (t) => isNum(t) || t === '--';
const near = (a, b, scale = 0) => Math.abs(a - b) <= Math.max(0.06, Math.abs(scale) * 0.0005);

/** Собирает кусочки текста в строки сверху вниз, строки — в ячейки слева направо. */
export function toLines(pages) {
  const out = [];
  pages.forEach((page, p) => {
    const items = page.items.filter((i) => i.str.trim());
    items.sort((a, b) => a.y - b.y || a.x - b.x);
    const rows = [];
    for (const it of items) {
      const row = rows.length && rows[rows.length - 1];
      if (row && Math.abs(row.y - it.y) <= 0.4 * Math.max(4, it.h)) row.items.push(it);
      else rows.push({ y: it.y, items: [it] });
    }
    for (const r of rows) {
      r.items.sort((a, b) => a.x - b.x);
      const cells = [];
      for (const it of r.items) {
        const last = cells[cells.length - 1];
        const h = Math.max(4, it.h);
        const gap = last ? it.x - (last.x + last.w) : Infinity;
        if (last && gap < 0.9 * h) {
          last.text += (gap > 0.12 * h ? ' ' : '') + it.str;
          last.w = it.x + it.w - last.x;
        } else cells.push({ x: it.x, w: it.w, text: it.str });
      }
      out.push(makeLine(cells.map((c) => ({ ...c, text: c.text.replace(/\s+/g, ' ').trim() })), p, page.width));
    }
  });
  return out;
}
function makeLine(cells, page, width) {
  return { cells, page, width, text: cells.map((c) => c.text).join(' ').trim() };
}

/** Последние n чисел строки (после них допускаются только буквенные коды IBKR). */
export function tail(text, n) {
  const t = text.split(' ').filter(Boolean);
  let codes = 0;
  while (t.length && !isNumOrBlank(t[t.length - 1]) && CODE.test(t[t.length - 1]) && codes < 4) { t.pop(); codes++; }
  if (t.length < n) return null;
  const nums = t.slice(-n);
  if (!nums.every(isNumOrBlank)) return null;
  return { label: t.slice(0, -n).join(' '), nums: nums.map(toNumber) };
}

export function sectionOf(text) {
  const clean = norm(text.replace(/\s*\((continued|cont\.?)\)\s*$/i, ''));
  if (clean === 'change in nav total') return 'Change in NAV';
  return SECTION_BY_NAME.get(clean) || null;
}

function assetOf(text) {
  const head = text.split(' - ')[0].trim();
  return ASSETS.find((a) => a.toLowerCase() === head.toLowerCase()) || null;
}

export function parseDateWords(s) {
  const m = s.match(/([A-Z][a-z]+) (\d{1,2}), (\d{4})/);
  if (!m) return null;
  const mi = MONTHS.indexOf(m[1].toLowerCase());
  return mi < 0 ? null : `${m[3]}-${String(mi + 1).padStart(2, '0')}-${m[2].padStart(2, '0')}`;
}

/** В PDF "Net Asset Value" и "Change in NAV" стоят рядом: разрезаем такие строки пополам. */
function splitNavColumns(lines) {
  const at = lines.findIndex((l) => l.cells.some((c) => /^Starting Value\b/.test(c.text)));
  if (at < 0) return lines;
  const cell = lines[at].cells.find((c) => /^Starting Value\b/.test(c.text));
  if (cell.x < lines[at].width * 0.3) return lines;
  let from = at;
  while (from > 0 && at - from < 25 && sectionOf(lines[from].cells[0].text) !== 'Net Asset Value') from--;
  if (sectionOf(lines[from].cells[0].text) !== 'Net Asset Value') from = at;
  let to = at;
  while (to < lines.length - 1 && to - at < 60 && !lines[to].cells.some((c) => /^Ending Value\b/.test(c.text))) to++;
  // левая таблица может быть длиннее правой — берём всё до следующего раздела
  while (to < lines.length - 1 && !sectionOf(lines[to + 1].text)) to++;
  const cut = cell.x - 6;
  const left = [], right = [];
  for (const l of lines.slice(from, to + 1)) {
    const a = l.cells.filter((c) => c.x < cut), b = l.cells.filter((c) => c.x >= cut);
    if (a.length) left.push(makeLine(a, l.page, l.width));
    if (b.length) right.push(makeLine(b, l.page, l.width));
  }
  const title = makeLine([{ x: 0, w: 0, text: 'Change in NAV' }], lines[at].page, lines[at].width);
  const start = right.findIndex((l) => /^Starting Value\b/.test(l.text));
  return [...lines.slice(0, from), ...left, title, ...right.slice(start), ...lines.slice(to + 1)];
}

export function detectKind(text) {
  if (/Activity (Statement|Summary)|Realized Summary/i.test(text) && /(Account Information|Net Asset Value|Open Positions|Realized & Unrealized)/i.test(text)) return 'activity';
  if (/1042-?S/.test(text)) return '1042s';
  if (/Form\s*1099|1099-(DIV|B|INT)/i.test(text)) return '1099';
  if (/Dividend Report/i.test(text)) return 'dividend-report';
  if (/W-8BEN/i.test(text)) return 'w8ben';
  if (/Trade Confirmation/i.test(text)) return 'trade-confirmation';
  if (/PortfolioAnalyst/i.test(text)) return 'portfolio-analyst';
  if (/Kontoauszug|Relevé d.activité|Estado de actividad|Rendiconto|Отч[её]т о деятельности|Kontoumsatz|Nettoinventarwert|Offene Positionen|Открытые позиции|Чистая стоимость/i.test(text)) return 'other-language';
  return 'unknown';
}

export function parseStatement(pages) {
  let lines = toLines(pages);
  const allText = lines.map((l) => l.text).join('\n');
  const kind = pages.every((p) => !p.items.some((i) => i.str.trim())) ? 'scan' : detectKind(allText);
  if (kind !== 'activity') return { kind };

  const warnings = [];
  const accounts = lines.map((l, i) => (sectionOf(l.text) === 'Account Information' ? i : -1)).filter((i) => i >= 0);
  if (accounts.length > 1) {
    lines = lines.slice(0, accounts[1]);
    warnings.push('В файле несколько счетов подряд. Здесь разобран только первый.');
  }
  lines = splitNavColumns(lines.filter((l) => !/^Page:? ?\d+|^Generated:|\bPage:? \d+( of \d+)?$/.test(l.text)));

  const r = emptyReport(warnings);
  const baseLine = lines.find((l) => /^Base Currency [A-Z]{3}$/.test(l.text));
  if (baseLine) r.base = baseLine.text.slice(-3);
  else warnings.push('Не нашлась основная валюта счёта, считаю, что это USD.');

  const type = lines.find((l) => /^Account Capabilities\b/.test(l.text));
  if (type) r.cashAccount = /\bCash\b/.test(type.text);
  for (const l of lines.slice(0, 25)) {
    const ds = l.text.match(/[A-Z][a-z]+ \d{1,2}, \d{4}/g);
    if (ds && parseDateWords(ds[0])) {
      r.period = { from: parseDateWords(ds[0]), to: parseDateWords(ds[ds.length - 1]) };
      break;
    }
  }

  const strong = {}, listed = {};
  let section = null, asset = null, currency = null, lastTotal = null, prev = '', row = null;
  for (const l of lines) {
    const text = l.text;
    const s = sectionOf(text);
    if (s && !(section === 'Fees' && SUBHEADINGS.has(s))) {
      if (s !== section) { asset = null; currency = null; }
      section = s; lastTotal = null; row = null; prev = '';
      if (!r.sections.includes(s)) r.sections.push(s);
      continue;
    }
    if (!section) continue;
    const a = assetOf(text);
    if (a) { asset = a; currency = null; lastTotal = null; row = null; continue; }
    if (/^[A-Z]{3}$/.test(text) && !['Net Asset Value', 'Change in NAV', 'Codes'].includes(section)) { currency = text; lastTotal = null; row = null; continue; }

    // "Total" и сразу за ней "Total in EUR" дают курс валюты к основной.
    if (/^Total\b/.test(text)) {
      row = null;
      const inBase = text.match(/^Total( .*)? in ([A-Z]{3})\b/);
      const nums = text.split(' ').filter(isNum).map(toNumber);
      if (inBase && inBase[2] === r.base && currency && currency !== r.base && !inBase[1] && lastTotal) {
        const i = lastTotal.reduce((b, v, k) => (Math.abs(v) > Math.abs(lastTotal[b]) ? k : b), 0);
        if (nums.length === lastTotal.length && Math.abs(lastTotal[i]) >= 1) {
          const q = nums[i] / lastTotal[i];
          if (q > 0 && !(strong[currency]?.w >= Math.abs(lastTotal[i]))) strong[currency] = { v: q, w: Math.abs(lastTotal[i]) };
        }
      }
      if (/^Total( |$)[-\d]/.test(text + ' ') || /^Total [-\d]/.test(text)) lastTotal = nums;
    }

    switch (section) {
      case 'Net Asset Value': {
        const tw = text.match(/Time Weighted Rate of Return.*?([-−]?[\d,.]+)%/);
        if (tw) { r.nav.twr = toNumber(tw[1]); break; }
        const t = tail(text, 5) || tail(text, 4);
        if (t && t.label) r.nav.rows.push({ label: t.label, value: t.nums[t.nums.length - 2] ?? 0 });
        break;
      }
      case 'Change in NAV': {
        const t = tail(text, 1);
        if (!t || !t.label || /Rate of Return/.test(t.label)) break;
        if (t.label === 'Starting Value') r.nav.start = t.nums[0];
        else if (t.label === 'Ending Value') { r.nav.end = t.nums[0]; section = null; }
        else r.change.push({ label: t.label, value: t.nums[0] });
        break;
      }
      case 'Mark-to-Market Performance Summary': {
        const all = /^Total \(All Assets\)/.test(text) && tail(text, 5);
        if (all) { r.totals.mtm = all.nums[4]; break; }
        if (/^Total\b/.test(text)) break;
        const t = tail(text, 9);
        if (t && asset && near((t.nums[4] || 0) + (t.nums[5] || 0) + (t.nums[6] || 0) + (t.nums[7] || 0), t.nums[8] || 0)) {
          r.mtm.push({ symbol: t.label || prev, asset, total: t.nums[8] || 0, q0: t.nums[0] || 0, q1: t.nums[1] || 0, p0: t.nums[2], p1: t.nums[3] });
        }
        break;
      }
      case 'Realized & Unrealized Performance Summary': {
        const all = /^Total \(All Assets\)/.test(text);
        if (/^Total\b/.test(text) && !all) break;
        const t = tail(text, 12);
        if (!t) break;
        const [, sp, sl, lp, ll, realized, , , , , unrealized, total] = t.nums.map((x) => x ?? 0);
        if (all) r.totals.performance = { realized, unrealized, total };
        else if (asset) r.performance.push({ symbol: t.label || prev, asset, gains: sp + lp, losses: sl + ll, realized, unrealized });
        break;
      }
      case 'Open Positions': parsePosition(r, text, asset, currency, prev); break;
      case 'Trades': {
        if (asset === 'Forex' || !DATE.test(text) || /^Total/.test(text)) break;
        const t = pickTrade(text);
        if (t) r.trades.push({ ...t, asset, currency });
        else r.tradesSkipped = (r.tradesSkipped || 0) + 1;
        break;
      }
      case 'Deposits & Withdrawals': case 'Dividends': case 'Payment In Lieu Of Dividends': case 'Withholding Tax':
      case 'Interest': case 'Fees': case 'Broker Interest Paid': case 'Broker Interest Received': {
        const list = { 'Deposits & Withdrawals': r.deposits, Dividends: r.dividends, 'Payment In Lieu Of Dividends': r.pil,
          'Withholding Tax': r.withholding, Fees: r.fees }[section] || r.interest;
        if (/^Total\b|^Date\b/.test(text)) break;
        const t = tail(text, 1);
        const d = text.match(/^\d{4}-\d{2}-\d{2}/);
        if (t && d) {
          row = { date: d[0], text: t.label.slice(10).trim(), amount: t.nums[0] ?? 0, currency: currency || r.base };
          if (!row.text) row.text = prev;
          list.push(row);
        } else if (row && !/^[\d,.-]+$/.test(text)) { row.text += ' ' + text; row = null; }
        break;
      }
      case 'Financial Instrument Information': {
        if (/^Symbol\b/.test(text) || l.cells.length < 3) break;
        const [sym, name] = l.cells;
        for (const x of sym.text.split(/,\s*/)) if (x) {
          r.names[x] = name.text;
          const code = l.cells.slice(2).flatMap((c) => c.text.split(' ')).find(isExchange);
          if (code) r.exch[x] = code;
          if (/\bETF\b/.test(l.cells.slice(2).map((c) => c.text).join(' '))) r.types[x] = 'ETF';
        }
        break;
      }
      case 'Base Currency Exchange Rate': {
        for (const m of text.matchAll(/\b([A-Z]{3}) ([\d.,]+)/g)) if (toNumber(m[2])) listed[m[1]] = toNumber(m[2]);
        break;
      }
    }
    prev = /\d[\d,]*\.\d/.test(text) || /^(Symbol|Date|Total)\b/.test(text) ? '' : text;
  }

  return finishReport(r, strong, listed);
}

export function emptyReport(warnings = []) {
  return {
    kind: 'activity', warnings, base: 'USD', period: {}, nav: { rows: [], start: null, end: null, twr: null },
    change: [], positions: [], performance: [], mtm: [], deposits: [], dividends: [], pil: [], withholding: [],
    interest: [], fees: [], trades: [], names: {}, types: {}, exch: {}, cashAccount: null, rates: {}, totals: {}, sections: [],
  };
}

/** Курсы валют и сверка с итогами: одинаково для PDF и CSV. */
export function finishReport(r, strong, listed) {
  r.rates[r.base] = 1;
  for (const [c, v] of Object.entries(listed)) if (!(c in r.rates)) r.rates[c] = v;
  for (const [c, v] of Object.entries(strong)) if (c !== r.base) r.rates[c] = v.v;
  // Запасной путь: прибыль по бумаге есть и в её валюте, и в основной.
  for (const p of r.positions) if (!(p.currency in r.rates)) {
    const f = r.performance.find((x) => x.symbol === p.symbol);
    if (f && Math.abs(p.pnl) > 1 && f.unrealized / p.pnl > 0) r.rates[p.currency] = f.unrealized / p.pnl;
  }
  r.checks = selfCheck(r);
  return r;
}

function parsePosition(r, text, asset, currency, prev) {
  if (/^(Total|Symbol)\b/.test(text)) {
    const m = text.match(/^Total( .*)? in ([A-Z]{3})\b/);
    const nums = text.split(' ').filter(isNum).map(toNumber);
    const [cost, value, pnl] = nums;
    if (/^Total /.test(text) && !m && currency && nums.length >= 3 && near(value - cost, pnl, value)) (r.totals.positions ||= {})[`${asset}|${currency}`] = value;
    return;
  }
  if (!asset || !currency) return;
  const day = text.match(DATE)?.[0];
  if (day) {
    // Позиция, купленная одной партией, печатается одной строкой: и дата, и множитель.
    const rest = text.replace(/^.*?\d{4}-\d{2}-\d{2},?( \d{2}:\d{2}:\d{2})?/, 'x');
    const single = readPosition(rest);
    if (single?.label === 'x') {
      const symbol = text.slice(0, text.indexOf(day)).replace(/( U\w+)?\s*$/, '').trim() || prev;
      delete single.label;
      r.positions.push({ symbol, asset, currency, ...single, lots: [{ date: day, qty: single.qty, cost: single.cost }] });
      return;
    }
    const p = r.positions[r.positions.length - 1];
    if (!p) return;
    for (const n of [6, 7]) {
      const t = tail(rest, n);
      if (!t || t.label !== 'x') continue;
      const [qty, , cost, , value, pnl] = t.nums;
      if (near(value - cost, pnl, value)) { p.lots.push({ date: day, qty, cost }); return; }
    }
    return;
  }
  const hit = readPosition(text);
  if (!hit) {
    if ((text.match(/\d\.\d/g) || []).length >= 4) r.warnings.push(`Не удалось уверенно прочитать строку позиции: «${text.slice(0, 80)}»`);
    return;
  }
  const symbol = (hit.label || prev).replace(/( -)+$/, '').trim();
  delete hit.label;
  r.positions.push({ symbol, asset, currency, ...hit, lots: [] });
}

function readPosition(text) {
  for (const n of [8, 7]) {
    const t = tail(text, n);
    if (!t || t.nums.slice(0, 7).some((x) => x === null)) continue;
    const [qty, mult, , cost, price, value, pnl] = t.nums;
    if (near(value - cost, pnl, value)) return { label: t.label, qty, mult, cost, price, value, pnl };
  }
  return null;
}

function pickTrade(text) {
  const m = text.match(/^(.*?)\s*(\d{4}-\d{2}-\d{2}),?( \d{2}:\d{2}:\d{2})?\s+(.*)$/);
  if (!m) return null;
  for (const n of [8, 9]) {
    const t = tail('x ' + m[4], n);
    if (!t || t.label !== 'x') continue;
    const [qty, price, , proceeds, fee, , realized] = t.nums;
    return { symbol: m[1].replace(/\s*(-|U\w+)$/, ''), date: m[2], qty, price, proceeds, fee, realized: realized ?? 0 };
  }
  return null;
}

/** Сверяем прочитанное с итогами, которые напечатал сам IBKR. */
function selfCheck(r) {
  const c = [];
  const add = (name, mine, theirs) => c.push({ name, mine, theirs, ok: Math.abs(mine - theirs) <= Math.max(1, Math.abs(theirs) * 0.0002) });
  const sum = (a, f) => a.reduce((s, x) => s + f(x), 0);
  if (r.nav.start !== null && r.nav.end !== null) add('Начало + все изменения = конец', r.nav.start + sum(r.change, (x) => x.value), r.nav.end);
  if (r.totals.mtm !== undefined) add('Результат за период по бумагам', sum(r.mtm, (x) => x.total), r.totals.mtm);
  if (r.totals.performance) {
    add('Зафиксированный результат', sum(r.performance, (x) => x.realized), r.totals.performance.realized);
    add('Результат «на бумаге»', sum(r.performance, (x) => x.unrealized), r.totals.performance.unrealized);
  }
  for (const [k, v] of Object.entries(r.totals.positions || {})) {
    const [asset, cur] = k.split('|');
    add(`Стоимость позиций: ${asset}, ${cur}`, sum(r.positions.filter((p) => p.asset === asset && p.currency === cur), (p) => p.value), v);
  }
  return c;
}
