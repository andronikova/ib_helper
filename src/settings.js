// Файл личных настроек: группы, тикеры, виды бумаг, налоговые поля. Живёт на компьютере человека, не в репозитории.
import { newNode, leaves, plainTicker } from './rules.js';
import { MARKETS } from './markets.js';
import { CLASSES } from './germany.js';

export const FORMAT = 'ib-helper-settings';
export const FILE_NAME = 'ib_helper_my_settings.js';
// Файл — .js, а не .json: соседний .json браузер прочитать не даёт, а скрипт из той же папки подключает.
const HEAD = `// Личные настройки для ib_helper.html. Положи этот файл в ту же папку. Никуда не выкладывай.\nwindow.IB_HELPER_SETTINGS = `;
export const toFile = (s) => `${HEAD}${JSON.stringify(exportSettings(s), null, 2)};\n`;
/** Текст файла (.js или старый .json) → данные. Код из файла не выполняется. */
export const fromFile = (t) => JSON.parse(t.replace(/^[^{]*/, '').replace(/;?\s*$/, ''));
const text = (v) => (typeof v === 'string' || typeof v === 'number' ? String(v).slice(0, 100) : '');
const number = (v) => (Number.isFinite(+v) ? +v : 0);
const list = (v) => (Array.isArray(v) ? v : []);
const entries = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? Object.entries(v) : []);

export function exportSettings(s) {
  const out = { format: FORMAT, version: 1 };
  if (s.rules) {
    const assign = s.assign || {}, ends = new Set(leaves(s.rules).map((x) => x.n.id));
    const taken = new Set(Object.keys(assign).flatMap((k) => [k, plainTicker(k)]));
    const part = (n) => {
      const mine = Object.keys(assign).filter((k) => assign[k] === n.id);
      const tickers = [...mine, ...list(n.tickers).filter((t) => !taken.has(t))];
      return { name: n.name, share: n.w === '' ? '' : number(n.w), ...(n.kids.length ? { parts: n.kids.map(part) } : { tickers }) };
    };
    out.rules = s.rules.kids.map(part);
    out.cashPercent = number(s.rules.cash);
    out.excluded = Object.keys(assign).filter((k) => !ends.has(assign[k]));
  }
  if (s.reb) out.rebalance = { mode: s.reb.mode === 'paper' ? 'paper' : 'rules', buyOnly: !!s.reb.buyOnly, fractional: !!s.reb.frac, minTrade: text(s.reb.min) };
  if (s.targets && Object.keys(s.targets).length) out.targets = s.targets;
  if (s.extra?.length) out.newPapers = s.extra;
  if (s.cls && Object.keys(s.cls).length) out.classes = s.cls;
  if (s.exch && Object.keys(s.exch).length) out.exchanges = s.exch;
  if (s.de) out.tax = s.de;
  if (s.vorab && Object.keys(s.vorab).length) out.vorabpauschale = s.vorab;
  return out;
}

/** Читает файл настроек. Берёт только известные поля; на чужой файл бросает ошибку. */
export function importSettings(o) {
  if (!o || o.format !== FORMAT) throw new Error('format');
  const s = {};
  if (Array.isArray(o.rules)) {
    s.assign = {};
    const part = (p) => {
      const n = newNode(text(p?.name), p?.share === '' || p?.share == null ? '' : number(p.share), list(p?.parts).map(part));
      if (!n.kids.length) { n.tickers = list(p?.tickers).map(text).filter(Boolean); n.tickers.forEach((t) => { s.assign[t] = n.id; }); }
      return n;
    };
    s.rules = { cash: number(o.cashPercent), kids: o.rules.map(part) };
    list(o.excluded).map(text).filter(Boolean).forEach((t) => { s.assign[t] = ''; });
  }
  if (o.rebalance) s.reb = { mode: o.rebalance.mode === 'paper' ? 'paper' : 'rules', buyOnly: !!o.rebalance.buyOnly, frac: !!o.rebalance.fractional, min: text(o.rebalance.minTrade) };
  s.targets = Object.fromEntries(entries(o.targets).map(([k, v]) => [k, text(v)]));
  s.extra = list(o.newPapers).filter((x) => x?.key && x.price > 0).map((x) => ({ key: text(x.key), price: +x.price }));
  s.cls = Object.fromEntries(entries(o.classes).filter(([, v]) => Object.hasOwn(CLASSES, v)));
  s.exch = Object.fromEntries(entries(o.exchanges).filter(([, v]) => Object.hasOwn(MARKETS, v)));
  if (o.tax) s.de = { married: !!o.tax.married, church: [8, 9].includes(+o.tax.church) ? +o.tax.church : 0, other: text(o.tax.other), stockLoss: text(o.tax.stockLoss), otherLoss: text(o.tax.otherLoss), rate: text(o.tax.rate) };
  s.vorab = Object.fromEntries(entries(o.vorabpauschale).filter(([y]) => /^\d{4}$/.test(y)).map(([y, v]) => [y, { gross: number(v?.gross), taxed: number(v?.taxed), base: text(v?.base), ...(v?.est && { est: true }), ...(v?.manual && { manual: true }) }]));
  return s;
}
