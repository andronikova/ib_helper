// Файл личных настроек: группы, тикеры, виды бумаг, налоговые поля. Живёт на компьютере человека, не в репозитории.
import { newNode, leaves, plainTicker } from './rules.js';
import { readCsv, writeCsv } from './csv.js';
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
  if (o.tax) s.de = { married: !!o.tax.married, church: [8, 9].includes(+o.tax.church) ? +o.tax.church : 0, other: text(o.tax.other), stockLoss: text(o.tax.stockLoss), otherLoss: text(o.tax.otherLoss), rate: text(o.tax.rate) };
  s.vorab = Object.fromEntries(entries(o.vorabpauschale).filter(([y]) => /^\d{4}$/.test(y)).map(([y, v]) => [y, { gross: number(v?.gross), taxed: number(v?.taxed), base: text(v?.base) }]));
  return s;
}

// ---------- то же самое таблицей CSV: удобно править в Excel или Google Таблицах ----------
export const CSV_NAME = 'ib_helper_my_settings.csv';
const TITLE = ['Что', 'Название', 'Значение', 'Тикеры'];
const NONAME = '(без названия)';
const KIND = { stock: 'Акция', equity: 'Фонд акций', mixed: 'Смешанный фонд', fund: 'Другой фонд', other: 'Прочее' };
const YES = (v) => (v ? 'да' : 'нет');
const isYes = (v) => /^(да|yes|true|1)$/i.test(v);
const TAX = { other: 'Прибыль у других брокеров', stockLoss: 'Убыток по акциям', otherLoss: 'Прочий убыток', rate: 'Личная ставка' };

export function toCsv(s) {
  const o = exportSettings(s), rows = [TITLE];
  const walk = (list, path) => list.forEach((p) => {
    const here = [...path, (p.name || NONAME).replace(/\s*\/\s*/g, '/')];
    rows.push(['Группа', here.join(' / '), p.share, (p.tickers || []).join('; ')]);
    walk(p.parts || [], here);
  });
  if (o.rules) {
    walk(o.rules, []);
    rows.push(['Не участвуют', '', '', o.excluded.join('; ')], ['Держать деньгами %', '', o.cashPercent, '']);
  }
  if (o.rebalance) rows.push(['Только докупать', '', YES(o.rebalance.buyOnly), ''], ['Можно части акций', '', YES(o.rebalance.fractional), ''],
    ['Не трогать если меньше', '', o.rebalance.minTrade, ''], ['Считать', '', o.rebalance.mode === 'paper' ? 'по бумагам' : 'по группам', '']);
  for (const [k, name] of Object.entries(KIND)) {
    const mine = Object.entries(o.classes || {}).filter(([, v]) => v === k).map(([t]) => t);
    if (mine.length) rows.push(['Вид для налога', name, '', mine.join('; ')]);
  }
  for (const [t, v] of Object.entries(o.targets || {})) rows.push(['Цель по бумаге %', '', v, t]);
  for (const x of o.newPapers || []) rows.push(['Новая бумага: цена', '', x.price, x.key]);
  if (o.tax) {
    rows.push(['Налог', 'Вдвоём с супругом', YES(o.tax.married), ''], ['Налог', 'Церковный налог %', o.tax.church || 0, '']);
    for (const [k, name] of Object.entries(TAX)) if (o.tax[k]) rows.push(['Налог', name, o.tax[k], '']);
  }
  for (const [y, v] of Object.entries(o.vorabpauschale || {})) rows.push(['Vorabpauschale', `${y} вся`, v.gross, ''], ['Vorabpauschale', `${y} облагаемая`, v.taxed, ''], ['Vorabpauschale', `${y} валюта`, v.base, '']);
  return writeCsv(rows);
}

/** Таблица настроек → те же данные, что в файле .js. На чужую таблицу или непонятную строку бросает ошибку с объяснением. */
export function fromCsv(t) {
  const { rows } = readCsv(t);
  if (rows[0]?.[0].trim() !== TITLE[0]) throw new Error('format');
  const o = { format: FORMAT, version: 1, rules: [], excluded: [], cashPercent: 0, rebalance: {}, targets: {}, newPapers: [], classes: {}, vorabpauschale: {} };
  const byPath = new Map();
  rows.slice(1).forEach((row, i) => {
    const [what, name, value, papers] = [0, 1, 2, 3].map((k) => (row[k] ?? '').trim());
    const fail = (why) => { throw Object.assign(new Error('row'), { why: `Строка ${i + 2}: ${why}` }); };
    const number = () => {
      const n = Number(value.replace(/[\s%\u00a0]/g, '').replace(',', '.'));
      return value === '' ? '' : Number.isFinite(n) ? n : fail(`«${value}» не похоже на число.`);
    };
    const tickers = papers.split(/[;,]/).map((x) => x.trim()).filter(Boolean);
    switch (what) {
      case 'Группа': {
        const path = name.split(' / ').map((x) => x.trim()), part = { name: path.at(-1) === NONAME ? '' : path.at(-1), share: number(), tickers };
        const parent = path.length > 1 ? byPath.get(path.slice(0, -1).join(' / ')) : null;
        if (path.length > 1 && !parent) fail(`для «${name}» нет строки с группой «${path.slice(0, -1).join(' / ')}» выше.`);
        if (parent?.tickers?.length) fail(`тикеры группы «${parent.name}» нужно перенести в её части.`);
        if (parent) { delete parent.tickers; (parent.parts ||= []).push(part); } else o.rules.push(part);
        byPath.set(path.join(' / '), part);
        break;
      }
      case 'Не участвуют': o.excluded.push(...tickers); break;
      case 'Держать деньгами %': o.cashPercent = number() || 0; break;
      case 'Только докупать': o.rebalance.buyOnly = isYes(value); break;
      case 'Можно части акций': o.rebalance.fractional = isYes(value); break;
      case 'Не трогать если меньше': o.rebalance.minTrade = String(number()); break;
      case 'Считать': o.rebalance.mode = /бумаг/.test(value) ? 'paper' : 'rules'; break;
      case 'Вид для налога': {
        const k = Object.keys(KIND).find((x) => KIND[x].toLowerCase() === name.toLowerCase()) || fail(`не знаю вид «${name}».`);
        for (const x of tickers) o.classes[x] = k;
        break;
      }
      case 'Цель по бумаге %': for (const x of tickers) o.targets[x] = String(number()); break;
      case 'Новая бумага: цена': for (const x of tickers) o.newPapers.push({ key: x, price: number() }); break;
      case 'Налог': {
        o.tax ||= {};
        const k = Object.keys(TAX).find((x) => TAX[x] === name);
        if (name === 'Вдвоём с супругом') o.tax.married = isYes(value);
        else if (name === 'Церковный налог %') o.tax.church = number() || 0;
        else if (k) o.tax[k] = String(number()); else fail(`не знаю поле «${name}».`);
        break;
      }
      case 'Vorabpauschale': {
        const m = name.match(/^(\d{4}) (вся|облагаемая|валюта)$/) || fail(`не понимаю «${name}».`);
        (o.vorabpauschale[m[1]] ||= {})[{ вся: 'gross', облагаемая: 'taxed', валюта: 'base' }[m[2]]] = m[2] === 'валюта' ? value : number();
        break;
      }
      default: if (what || name || value || papers) fail(`не знаю, что такое «${what}».`);
    }
  });
  if (!o.rules.length) delete o.rules;
  return o;
}
export const isSettingsCsv = (t) => /^\uFEFF?"?Что"?[,;\t]"?Название/.test(t);
