// Расписание бирж: праздники считаются по правилам, поэтому работает для любого года без интернета.
// Время закрытия — по Германии, конец обычных торгов.
export const MARKETS = {
  xetra: { name: 'Xetra, Германия', close: '17:30', settle: 2 },
  lse: { name: 'Лондон', close: '17:30', half: '13:30', settle: 2 },
  euronext: { name: 'Euronext: Париж, Амстердам', close: '17:30', half: '14:05', settle: 2 },
  milan: { name: 'Милан', close: '17:30', half: '14:05', settle: 2 },
  six: { name: 'Швейцария', close: '17:30', settle: 2 },
  us: { name: 'США', close: '22:00', half: '19:00', settle: 1 },
};
// коды из колонки Listing Exch в отчёте IBKR
const CODES = {
  xetra: /^(IBIS2?|FWB2?|XETRA)$/, lse: /^(LSE|LSEETF|LSEIOB1)$/, euronext: /^(SBF|AEB|ENEXT\.BE|BVL|PARIS)$/, milan: /^(BVME|BVME\.ETF)$/,
  six: /^(EBS|EBSETF|SWX|VIRTX)$/, us: /^(NYSE|NASDAQ|ARCA|AMEX|BATS|IEX|PINK|NMS|ISLAND)$/,
};
export const marketOf = (code) => Object.keys(CODES).find((k) => CODES[k].test(code || '')) || '';
export const isExchange = (t) => !!marketOf(t);

const D = 864e5, ms = (iso) => Date.parse(iso + 'T00:00:00Z'), iso = (t) => new Date(t).toISOString().slice(0, 10);
const md = (y, m, d) => iso(Date.UTC(y, m - 1, d));
const wd = (s) => new Date(ms(s)).getUTCDay();
export const addDays = (s, n) => iso(ms(s) + n * D);
function easter(y) {
  const a = y % 19, b = Math.floor(y / 100), c = y % 100, h = (19 * a + b - Math.floor(b / 4) - Math.floor((b - Math.floor((b + 8) / 25) + 1) / 3) + 15) % 30;
  const l = (32 + 2 * (b % 4) + 2 * Math.floor(c / 4) - h - (c % 4)) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451), n = h + l - 7 * m + 114;
  return md(y, Math.floor(n / 31), (n % 31) + 1);
}
const nth = (y, m, day, n) => addDays(md(y, m, 1), ((day - wd(md(y, m, 1)) + 7) % 7) + 7 * (n - 1));
const last = (y, m, day) => { const e = addDays(md(y, m + 1, 1), -1); return addDays(e, -((wd(e) - day + 7) % 7)); };

function calendar(market, y) {
  const e = easter(y), off = new Set([addDays(e, -2)]), half = new Set(), add = (...x) => x.forEach((d) => off.add(d));
  if (market === 'us') {
    // суббота переносится на пятницу (кроме Нового года), воскресенье — на понедельник
    const seen = (d) => (wd(d) === 6 ? addDays(d, -1) : wd(d) === 0 ? addDays(d, 1) : d);
    if (wd(md(y, 1, 1)) !== 6) add(seen(md(y, 1, 1)));
    add(nth(y, 1, 1, 3), nth(y, 2, 1, 3), last(y, 5, 1), seen(md(y, 6, 19)), seen(md(y, 7, 4)), nth(y, 9, 1, 1), nth(y, 11, 4, 4), seen(md(y, 12, 25)));
    half.add(addDays(nth(y, 11, 4, 4), 1)); half.add(md(y, 12, 24)); half.add(md(y, 7, 3));
    return { off, half };
  }
  add(addDays(e, 1));
  if (market === 'lse') {
    const free = (d, taken) => { while ([0, 6].includes(wd(d)) || taken?.includes(d)) d = addDays(d, 1); return d; };
    const xmas = free(md(y, 12, 25));
    add(free(md(y, 1, 1)), nth(y, 5, 1, 1), last(y, 5, 1), last(y, 8, 1), xmas, free(md(y, 12, 26), [xmas]));
    half.add(md(y, 12, 24)); half.add(md(y, 12, 31));
    return { off, half };
  }
  add(md(y, 1, 1), md(y, 5, 1), md(y, 12, 25), md(y, 12, 26));
  if (market === 'euronext' || (market === 'milan' && y >= 2027)) { half.add(md(y, 12, 24)); half.add(md(y, 12, 31)); } else add(md(y, 12, 24), md(y, 12, 31));
  if (market === 'six') add(md(y, 1, 2), addDays(e, 39), addDays(e, 50), md(y, 8, 1));
  return { off, half };
}

/** Торгует ли биржа в этот день. now — { date, time } по Германии, чтобы знать, не закрылась ли она уже. */
export function onDay(market, date, now) {
  const m = MARKETS[market];
  if (!m) return { open: null };
  const { off, half } = calendar(market, +date.slice(0, 4));
  if ([0, 6].includes(wd(date))) return { open: false, why: 'выходной' };
  if (off.has(date)) return { open: false, why: 'биржа закрыта' };
  const close = half.has(date) ? m.half : m.close;
  if (now?.date === date && now.time >= close) return { open: false, why: `уже закрылась в ${close}` };
  return { open: true, close, half: half.has(date) };
}
export function nextOpen(market, date, now) {
  for (let i = 0, d = date; i < 15; i++, d = addDays(d, 1)) if (onDay(market, d, now).open) return d;
  return null;
}
/** Когда деньги от продажи окончательно придут. В Европе с 11 октября 2027 — на следующий день, как в США. */
export function settles(market, date) {
  let n = MARKETS[market]?.settle ?? 2, d = date;
  if (n === 2 && date >= '2027-10-11') n = 1;
  while (n > 0) { d = addDays(d, 1); if (!market ? ![0, 6].includes(wd(d)) : onDay(market, d).open) n--; }
  return d;
}
export function germanNow(at = new Date()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Berlin', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(at).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}` };
}
