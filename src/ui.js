import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import * as pdfWorker from 'pdfjs-dist/legacy/build/pdf.worker.mjs';
import { readPdf } from './pdf.js';
import { parseCsvStatement } from './parsecsv.js';
import { parseStatement } from './parse.js';
import { summarize, holdings, gainOnSale, hasLots, rebalance, joinReports, buyAfterSale } from './calc.js';
import { CLASSES, guessClass, dividendsBySymbol, taxYear, taxable, room, planSales, taxDue, vorabpauschale, freshYear } from './germany.js';
import { newNode, defaultRules, flat, leaves, unfilled, applyRules, autoAssign, plainTicker, sharesNow, targetInGroup } from './rules.js';
import { MARKETS, marketOf, onDay, nextOpen, settles, germanNow } from './markets.js';
import DEMO from 'demo-pdf';
import { importSettings, toFile, fromFile, FILE_NAME } from './settings.js';

globalThis.pdfjsWorker = pdfWorker; // разбор идёт в этой же странице, отдельный файл не нужен

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

// ---------- числа и слова ----------
let base = 'EUR';
const cur = (v, c = base, d = 0) => {
  try { return new Intl.NumberFormat('ru-RU', { style: 'currency', currency: c, currencyDisplay: 'narrowSymbol', minimumFractionDigits: d, maximumFractionDigits: d }).format(Math.abs(v) < 0.5 * 10 ** -d ? 0 : v); }
  catch { return `${v.toFixed(d)} ${c}`; }
};
const signed = (v, c = base, d = 0) => (v >= 0.5 * 10 ** -d ? '+' : '') + cur(v, c, d);
const num = (v, d = 4) => new Intl.NumberFormat('ru-RU', { maximumFractionDigits: d }).format(v);
const pct = (v, d = 1) => `${num(v, d)}%`;
const day = (s) => (s ? new Date(s + 'T12:00:00').toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', year: 'numeric' }).replace(/\s*г\.$/, '') : '');
const val = (el) => { const n = parseFloat(String(el?.value ?? '').replace(',', '.')); return Number.isFinite(n) ? n : 0; };

// ---------- настройки: только проценты и лимит, на этом компьютере ----------
const KEY = 'ib_helper_settings';
let settings = {};
try { settings = JSON.parse(localStorage.getItem(KEY)) || {}; } catch { /* хранилище недоступно, живём без него */ }
// Файл настроек из той же папки. Берём его, только когда он новый или изменился: иначе он затирал бы правки, сделанные на странице.
const FILE_KEY = 'ib_helper_settings_file';
let fromFolder = '';
if (window.IB_HELPER_SETTINGS) {
  try {
    const sig = JSON.stringify(window.IB_HELPER_SETTINGS);
    let seen = null;
    try { seen = localStorage.getItem(FILE_KEY); } catch { /* хранилище недоступно */ }
    if (seen !== sig || !settings.rules) {
      const next = importSettings(window.IB_HELPER_SETTINGS);
      settings = { ...next, vorab: { ...settings.vorab, ...next.vorab } };
      fromFolder = 'ok';
      try { localStorage.setItem(KEY, JSON.stringify(settings)); localStorage.setItem(FILE_KEY, sig); } catch { /* не страшно */ }
    }
  } catch { fromFolder = 'bad'; }
}
const save = () => { if (state.demo) return; try { localStorage.setItem(KEY, JSON.stringify(settings)); } catch { /* не страшно */ } };

const state = { r: null, s: null, hs: [], demo: false, tab: 'sum' };

// ---------- открыть файл ----------
const OTHER = {
  '1042s': ['Это форма 1042-S', 'Её IBKR делает для налоговой США. В ней указано, сколько дохода пришло из США (обычно это дивиденды) и сколько налога там уже удержали. Она пригодится, если в своей стране ты захочешь зачесть этот налог. Прибыли от продажи акций и состава портфеля в ней нет.'],
  1099: ['Это форма 1099', 'Это налоговая форма для налогоплательщиков США: дивиденды, проценты и продажи за год. Состава портфеля в ней нет.'],
  'dividend-report': ['Это Dividend Report', 'Это список всех дивидендов за год: кто заплатил, сколько и какой налог удержали. Он пригодится для декларации. Те же дивиденды есть в Activity Statement, вместе со всем остальным.'],
  w8ben: ['Это форма W-8BEN', 'В ней ты подтверждаешь, что не являешься налогоплательщиком США. Благодаря ей с дивидендов США могут удерживать меньше налога. Цифр по портфелю в ней нет.'],
  'trade-confirmation': ['Это подтверждение сделок', 'Здесь только отдельные покупки и продажи. Общей картины по счёту в этом файле нет.'],
  'portfolio-analyst': ['Это отчёт PortfolioAnalyst', 'Он показывает доходность в графиках, но в нём нет точных сумм, которые нужны для расчётов.'],
  'other-language': ['Отчёт не на английском', 'Пока я умею читать только английскую версию. При скачивании выбери язык English.'],
  scan: ['В этом PDF нет текста', 'Похоже, это скан или фотография. Нужен файл, скачанный прямо с сайта IBKR.'],
  resaved: ['Похоже, этот CSV уже открывали и сохраняли в Excel или другой программе', 'После этого цифры могут читаться неверно. Скачай отчёт из IBKR заново и открой его здесь сразу.'],
  unknown: ['Не узнаю этот файл', 'Он не похож на отчёт Activity Statement из Interactive Brokers.'],
};
function fail(title, text, needsStatement = true) {
  $('#report').hidden = true; $('#welcome').hidden = false;
  $('#error').innerHTML = `<div class="note bad"><b>${esc(title)}.</b> ${esc(text)}${needsStatement ? '<br>Для разбора нужен <b>Activity Statement</b>. Как его скачать, написано ниже.' : ''}</div>`;
  $('#error').scrollIntoView({ block: 'nearest' });
}
async function read(bytes) {
  const isPdf = new TextDecoder('latin1').decode(bytes.subarray(0, 1024)).includes('%PDF');
  const r = !isPdf ? parseCsvStatement(new TextDecoder().decode(bytes)) : parseStatement(await readPdf(pdfjs, bytes, (update, reason) => {
    const p = prompt(reason === 2 ? 'Пароль не подошёл. Попробуй ещё раз:' : 'Файл защищён паролем. Введи пароль:');
    if (p === null) throw new Error('password');
    update(p);
  }));
  if (r.kind !== 'activity') throw Object.assign(new Error('kind'), { why: OTHER[r.kind] });
  if (r.nav.end === null && !r.positions.length) throw Object.assign(new Error('empty'), { why: ['Не получилось прочитать отчёт', 'Файл похож на Activity Statement, но в нём не нашлись ни стоимость счёта, ни бумаги.'] });
  return { r, s: summarize(r) };
}
/** files: [{ name, bytes }]. Несколько отчётов складываются в общий итог, остальные вкладки берут самый свежий. */
async function open(files, demo = false) {
  $('#error').innerHTML = '<p class="center">Читаю…</p>';
  const list = [];
  for (const { name, bytes } of files) {
    try { list.push(await read(bytes)); } catch (e) {
      const which = files.length > 1 ? `Файл «${name}»: ` : '';
      if (e.why) return fail(e.why[0], which + e.why[1]);
      console.error(e);
      return fail('Не получилось открыть файл', `${which}возможно, он повреждён, защищён паролем или это не отчёт IBKR. Попробуй скачать его ещё раз.`, false);
    }
  }
  const all = joinReports(list), { r, s } = all.main;
  base = r.base;
  Object.assign(state, { r, s, hs: holdings(r), all, list, demo, tab: 'sum', cls: {}, box: null, vorab: null, exch: null, when: null, buyMode: null });
  rememberVorab();
  $('#error').innerHTML = ''; $('#welcome').hidden = true;
  render(); scrollTo(0, 0);
}
// Можно выбрать сразу несколько отчётов и файл настроек. Настройки читаем первыми.
const loadAll = async (files) => {
  const mine = [], rest = [];
  for (const f of files) (/\.(js|json)$/i.test(f.name) ? mine : rest).push(f);
  for (const f of mine) await loadSettings(f);
  if (rest.length) await open(await Promise.all(rest.map(async (f) => ({ name: f.name, bytes: new Uint8Array(await f.arrayBuffer()) }))));
};
// ---------- файл личных настроек ----------
const say = (html) => { $('#setmsg').innerHTML = html; };
async function loadSettings(f) {
  let next;
  try { next = importSettings(fromFile(await f.text())); } catch { say('<p class="note bad"><b>Это не файл настроек.</b> Нужен файл, который сохранила эта страница. Текущие настройки не изменились.</p>'); return; }
  if (!blank() && !confirm('Заменить настройки на этой странице теми, что в файле?')) return;
  settings = next;
  try { localStorage.setItem(KEY, JSON.stringify(settings)); } catch { /* не страшно */ }
  say(`<p class="note ok">Настройки загружены из файла «${esc(f.name)}».${state.r ? '' : ' Теперь открой отчёт.'}</p>`);
  if (state.r && !state.demo) go(state.tab);
}
if (fromFolder === 'ok') say('<p class="note ok">Настройки взяты из файла рядом со страницей. Теперь открой отчёт.</p>');
if (fromFolder === 'bad') say(`<p class="note bad">Файл <b>${FILE_NAME}</b> рядом со страницей не похож на файл настроек. Он не использован.</p>`);
$('#setload').onclick = () => $('#setfile').click();
addEventListener('click', (e) => { if (e.target.id === 'findset') $('#setfile').click(); });
$('#setfile').onchange = (e) => { if (e.target.files[0]) loadSettings(e.target.files[0]); e.target.value = ''; };
$('#setsave').onclick = () => {
  if (!settings.rules && !settings.de) { say('<p class="note">Сохранять пока нечего. Сначала открой свой отчёт и заполни вкладку «Ребалансировка» или «Зафиксировать прибыль».</p>'); return; }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([toFile(settings)], { type: 'text/javascript' }));
  a.download = FILE_NAME; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
  say(`<p class="note ok">Файл <b>${FILE_NAME}</b> сохранён в загрузки. Положи его в папку со страницей вместо старого, и он будет подключаться сам. Имя должно быть точно таким, без «(1)». Никуда его не выкладывай.</p>`);
};
$('#pick').onclick = $('#drop').onclick = () => $('#file').click();
$('#file').onchange = (e) => { loadAll([...e.target.files]).finally(() => { e.target.value = ''; }); };
$('#demo').onclick = () => open([{ name: 'demo.pdf', bytes: DEMO.slice() }], true);
addEventListener('dragover', (e) => { e.preventDefault(); $('#drop').classList.add('over'); });
addEventListener('dragleave', () => $('#drop').classList.remove('over'));
addEventListener('drop', (e) => { e.preventDefault(); $('#drop').classList.remove('over'); loadAll([...e.dataTransfer.files]); });

// ---------- подсказки ----------
const tip = $('#tip');
const showTip = (e) => {
  const el = e.target.closest?.('[data-tip]');
  if (!el) { tip.hidden = true; return; }
  tip.textContent = el.dataset.tip; tip.hidden = false;
  const b = el.getBoundingClientRect(), x = e.clientX || b.left + b.width / 2, y = e.clientY || b.bottom;
  tip.style.left = `${Math.max(8, Math.min(x + 12, innerWidth - tip.offsetWidth - 8))}px`;
  tip.style.top = `${y + 18 + tip.offsetHeight > innerHeight ? y - tip.offsetHeight - 10 : y + 18}px`;
};
addEventListener('mousemove', showTip); addEventListener('focusin', showTip); addEventListener('scroll', () => { tip.hidden = true; }, true);

// ---------- каркас ----------
const TABS = { sum: 'Итоги', pos: 'Мои бумаги', div: 'Дивиденды и расходы', tax: 'Зафиксировать прибыль', reb: 'Ребалансировка', files: 'Какие отчёты скачать', dict: 'Словарик' };
const VIEWS = { sum: viewSum, pos: viewPos, div: viewDiv, tax: viewTax, reb: viewReb, files: viewFiles, dict: viewDict };
function render() {
  const { r, demo } = state, el = $('#report');
  el.hidden = false;
  const bad = r.checks.filter((c) => !c.ok), noRate = [...new Set(state.hs.filter((h) => h.rate === null).map((h) => h.currency))];
  const checked = r.checks.length > 0 && !bad.length;
  el.innerHTML = `
    ${demo ? '<p class="note">Это вымышленный пример. Чтобы увидеть свои цифры, нажми «Открыть отчёт».</p>' : ''}
    <p class="muted" style="margin:0">Отчёт: ${day(r.period.from)}${r.period.to !== r.period.from ? ` – ${day(r.period.to)}` : ''}. Все суммы в ${esc(base)}, если не указано другое.</p>
    ${state.all.years.filter((x) => x.r !== r && x.r.checks.some((c) => !c.ok)).map((x) => `<p class="note bad">Отчёт ${day(x.r.period.from)} – ${day(x.r.period.to)}: цифры не сошлись с итогами в нём. Общему итогу доверять нельзя.</p>`).join('')}
    ${bad.length ? `<div class="note bad"><b>Часть цифр может быть прочитана неверно.</b> Они не сошлись с итогами в самом отчёте. Не принимай по ним решений, сверься с самим отчётом.${checksTable()}</div>`
    : checked ? `<details class="small"><summary>Проверено: цифры сошлись с итогами в отчёте</summary>${checksTable()}</details>`
      : '<div class="note bad">В отчёте не нашлось итогов для сверки. Проверь цифры по самому отчёту.</div>'}
    ${[...r.warnings, ...noRate.map((c) => `Не нашёлся курс ${c}. Бумаги в этой валюте не попали в расчёты.`)].map((w) => `<p class="note">${esc(w)}</p>`).join('')}
    <div role="tablist" aria-label="Разделы">${Object.entries(TABS).map(([k, t]) => `<button role="tab" id="t-${k}" data-tab="${k}" aria-controls="view">${t}</button>`).join('')}</div>
    <div id="view" role="tabpanel"></div>`;
  $$('[data-tab]').forEach((b) => { b.onclick = () => go(b.dataset.tab); });
  $('[role=tablist]').onkeydown = (e) => {
    const d = { ArrowRight: 1, ArrowLeft: -1 }[e.key]; if (!d) return;
    const k = Object.keys(TABS); go(k[(k.indexOf(state.tab) + d + k.length) % k.length]); $(`#t-${state.tab}`).focus();
  };
  go(state.tab);
}
function go(tab) {
  state.tab = tab;
  $$('[data-tab]').forEach((b) => { const on = b.dataset.tab === tab; b.setAttribute('aria-selected', on); b.tabIndex = on ? 0 : -1; });
  $('#view').setAttribute('aria-labelledby', `t-${tab}`);
  $('#view').oninput = null;
  VIEWS[tab]($('#view'));
}
const checksTable = () => `<div class="scroll"><table><tr><th>Что сверяли</th><th>Прочитано здесь</th><th>Итог в отчёте</th><th></th></tr>${state.r.checks.map((c) => `<tr><td>${esc(c.name)}</td><td>${num(c.mine, 2)}</td><td>${num(c.theirs, 2)}</td><td>${c.ok ? 'сошлось' : 'не сошлось'}</td></tr>`).join('')}</table></div>`;

function bars(rows) {
  const max = Math.max(0, ...rows.map((r) => r.v)), min = Math.min(0, ...rows.map((r) => r.v)), span = max - min || 1;
  const zero = (-min / span) * 100;
  return rows.map((r) => {
    const w = (Math.abs(r.v) / span) * 100;
    return `<div class="bar" tabindex="0" style="--zero:${zero}%" data-tip="${esc(r.tip || '')}"><span>${esc(r.name)}${r.sub ? `<small>${esc(r.sub)}</small>` : ''}</span><span class="track">${r.v ? `<i class="${r.v > 0 ? 'p' : 'm'}" style="left:${r.v > 0 ? zero : zero - w}%;width:${w}%"></i>` : ''}</span><b>${signed(r.v)}</b></div>`;
  }).join('');
}
const nameOf = (s) => state.r.names[s] || '';

// ---------- Итоги ----------
const PARTS = [
  [/^Mark-to-Market/i, 'Изменение цен', 'Бумаги подорожали или подешевели. Сюда входят и проданные за этот период.'],
  [/^Realized/i, 'Результат продаж', 'Прибыль или убыток от бумаг, которые были проданы.'],
  [/^Change in Unrealized/i, 'Изменение цен того, что не продано', 'Эта прибыль или убыток пока «на бумаге».'],
  [/^Change in Dividend Accruals/i, 'Дивиденды в пути', 'Уже объявлены, но деньги ещё не пришли. Минус значит, что обещанное раньше выплатили.'],
  [/^Change in Interest Accruals/i, 'Проценты в пути', 'Уже начислены, но ещё не выплачены.'],
  [/^Dividends/i, 'Дивиденды', 'Компании поделились с тобой прибылью.'],
  [/^Payment.? in Lieu/i, 'Выплаты вместо дивидендов', 'То же, что дивиденды, но твои акции в этот момент были одолжены другому.'],
  [/^(Withholding Tax|871)/i, 'Налог с дивидендов', 'Его удержали сразу, ещё до зачисления денег.'],
  [/Interest/i, 'Проценты', 'Плюс: брокер заплатил за свободные деньги. Минус: ты платишь за заём у брокера.'],
  [/^Commissions/i, 'Комиссии за сделки', 'Плата брокеру за покупки и продажи.'],
  [/Fees/i, 'Прочие сборы', 'Например, подписка на котировки.'],
  [/FX Trans/i, 'Изменение курсов валют', 'Часть денег и бумаг в другой валюте, а её курс изменился.'],
  [/Transaction (Tax|Fees)|Sales Tax/i, 'Налоги и сборы со сделок', 'Их берут биржи и государства при покупке или продаже.'],
];
const partOf = (label) => PARTS.find(([re]) => re.test(label));
function viewSum(el) {
  const { s, r } = state;
  if (s.end === null || s.start === null) { el.innerHTML = '<div class="card">В этом отчёте нет раздела «Change in NAV», поэтому итоги посчитать нельзя. Посмотри вкладку «Мои бумаги».</div>'; return; }
  const won = s.profit >= 0, diff = s.end - s.start;
  const year = r.mtm.filter((x) => x.asset !== 'Forex' && Math.abs(x.total) >= 0.5).sort((a, b) => b.total - a.total);
  const top = year.length > 16 ? [...year.slice(0, 8), ...year.slice(-8)] : year;
  const lost = year.filter((x) => x.total < 0), lostSum = lost.reduce((a, x) => a + x.total, 0);
  const net = s.put - s.took, { from, to } = r.period;
  const when = !from ? 'За период отчёта' : from === to ? `За ${day(to)}` : `С ${day(from)} по ${day(to)}`;
  el.innerHTML = `${allTime()}
    <div class="card"><p class="lead">${when} на счёте стало ${diff >= 0 ? 'больше' : 'меньше'} на <b>${cur(Math.abs(diff))}</b>.
      ${Math.abs(net) >= 1 ? `Из них ${net > 0 ? `<b>${cur(net)}</b> добавлено тобой (пополнения минус снятия)` : `<b>${cur(-net)}</b> снято тобой (снятия минус пополнения)`}, а сами вложения` : 'Вложения'} ${won ? 'заработали' : 'потеряли'} <b>${cur(Math.abs(s.profit))}</b>.</p></div>
    <div class="tiles"><div><span>Было${from ? `<br>на начало ${day(from)}` : ''}</span><b>${cur(s.start)}</b></div><div><span>Внесено</span><b>${cur(s.put)}</b></div><div><span>Снято</span><b>${cur(s.took)}</b></div><div><span>${won ? 'Заработано' : 'Потеряно'}</span><b>${signed(s.profit)}</b></div><div><span>Стало${to ? `<br>на конец ${day(to)}` : ''}</span><b>${cur(s.end)}</b></div></div>
    ${r.nav.twr !== null ? `<p class="muted">Доходность за период: ${pct(r.nav.twr, 2)}. Её посчитал IBKR так, чтобы пополнения и снятия на неё не влияли.</p>` : ''}
    <div class="card"><h2>Из чего сложился результат</h2><div class="scroll"><table>${s.parts.filter((p) => Math.abs(p.value) >= 0.005).map((p) => { const x = partOf(p.label); return `<tr><td>${x ? x[1] : esc(p.label)}<small>${x ? x[2] : 'Так эта строка называется в отчёте.'}</small></td><td>${signed(p.value, base, 2)}</td></tr>`; }).join('')}<tr class="sum"><td>Итого</td><td>${signed(s.profit, base, 2)}</td></tr></table></div></div>
    ${top.length ? `<div class="card"><h2>Кто заработал, а кто потерял</h2><p class="muted">Результат каждой бумаги за эти же даты, а не с момента покупки. Без дивидендов. ${lost.length ? `Бумаг в минусе: ${lost.length}, вместе ${cur(lostSum)}.` : 'Ни одна бумага не ушла в минус.'}${year.length > 16 ? ' Показаны 8 лучших и 8 худших.' : ''}</p>${bars(top.map((x) => ({ name: x.symbol, sub: nameOf(x.symbol), v: x.total, tip: `${nameOf(x.symbol) || x.symbol}: ${signed(x.total, base, 2)} за период` })))}</div>` : ''}`;
  if ($('#howall')) $('#howall').onclick = () => go('files');
}

const PROBLEM = {
  empty: () => 'в одном из файлов нет дат или стоимости счёта.',
  currency: () => 'у них разная основная валюта.',
  overlap: (a, b) => `они перекрываются: один кончается ${day(a.to)}, а следующий начинается ${day(b.from)}.`,
  gap: (a, b) => `между ними пропуск: с ${day(a.to)} до ${day(b.from)}. Добавь отчёт за эти даты.`,
  differs: (a, b) => `на ${day(a.to)} и на ${day(b.from)} стоимость счёта не совпадает. Возможно, это разные счета.`,
};
/** Общий итог по нескольким отчётам или подсказка, как его получить. */
function allTime() {
  const { years, total, problem } = state.all, { from, to } = state.r.period;
  if (problem) return `<p class="note bad"><b>Не могу сложить эти отчёты:</b> ${PROBLEM[problem.kind](problem.a, problem.b)} Ниже показан только самый свежий.</p>`;
  if (!total) {
    const days = from ? (Date.parse(to) - Date.parse(from)) / 864e5 + 1 : 0;
    return `<div class="note">${days && days < 300 ? `<b>Этот отчёт только за ${days === 1 ? 'один день' : 'часть года'}.</b> ` : ''}Чтобы увидеть прибыль за год, скачай отчёт за год. За всё время: скачай отчёт за каждый год и выбери все файлы сразу. <button class="link" id="howall">Как это сделать</button></div>`;
  }
  const sofar = Math.abs(total.start) < 1;
  return `<div class="card"><h2>${sofar ? 'За всё время' : 'За все отчёты вместе'}</h2>
    <p class="lead">С ${day(total.from)} по ${day(total.to)} вложения ${total.profit >= 0 ? 'заработали' : 'потеряли'} <b>${cur(Math.abs(total.profit))}</b>.</p>
    <div class="scroll"><table><tr><th>Период</th><th>Было</th><th>Внесено</th><th>Снято</th><th>Результат</th><th>Стало</th></tr>
    ${years.map(({ r, s }) => `<tr><td>${day(r.period.from)} – ${day(r.period.to)}</td><td>${cur(s.start)}</td><td>${cur(s.put)}</td><td>${cur(s.took)}</td><td>${signed(s.profit)}</td><td>${cur(s.end)}</td></tr>`).join('')}
    <tr class="sum"><td>Вместе</td><td>${cur(total.start)}</td><td>${cur(total.put)}</td><td>${cur(total.took)}</td><td>${signed(total.profit)}</td><td>${cur(total.end)}</td></tr></table></div>
    ${total.twr !== null ? `<p class="muted">Доходность за всё это время: ${pct(total.twr, 1)}. Пополнения и снятия на неё не влияют.</p>` : ''}
    ${sofar ? '' : `<p class="note">В начале первого отчёта на счёте уже было ${cur(total.start)}. Чтобы увидеть всё время, добавь отчёты за более ранние годы.</p>`}
    <p class="small muted">Всё, что ниже, и другие вкладки: по самому свежему отчёту.</p></div>`;
}

// ---------- Мои бумаги ----------
function viewPos(el) {
  const { hs, s, r } = state;
  const rows = [...hs].sort((a, b) => (b.valueBase ?? 0) - (a.valueBase ?? 0)), total = hs.reduce((a, h) => a + (h.valueBase ?? 0), 0) + s.cash;
  const big = rows[0]?.valueBase && total > 0 && (rows[0].valueBase / total) * 100;
  const sold = r.performance.filter((x) => x.asset !== 'Forex' && Math.abs(x.realized) >= 0.005).sort((a, b) => b.realized - a.realized);
  el.innerHTML = `
    <div class="card"><h2>Что у тебя есть на ${day(r.period.to)}</h2>
      <p>${s.unrealized >= 0 ? `Если всё продать по этим ценам, прибыль с момента покупки составит <b>${cur(s.unrealized)}</b>.` : `Если всё продать по этим ценам, убыток с момента покупки составит <b>${cur(-s.unrealized)}</b>.`} Пока ты не продаёшь, этот результат только «на бумаге».</p>
      ${big > 40 && r.types[rows[0].symbol] !== 'ETF' ? `<p class="muted">${esc(rows[0].symbol)} занимает ${pct(big, 0)} счёта, поэтому результат сильно зависит от этой одной бумаги.</p>` : ''}
      <div class="scroll"><table><tr><th>Бумага</th><th>Штук</th><th>Заплачено</th><th>Сейчас стоит</th><th>Результат</th><th>Доля счёта</th></tr>
      ${rows.map((h) => `<tr><td><b>${esc(h.symbol)}</b>${r.types[h.symbol] === 'ETF' ? ' · фонд' : ''}<small>${esc(h.name)}</small></td><td>${num(h.qty)}</td><td>${h.rate === null ? '?' : cur(h.cost * h.rate)}</td><td>${h.rate === null ? cur(h.value, h.currency) : cur(h.valueBase)}${h.currency !== base ? `<small>${cur(h.value, h.currency)}</small>` : ''}</td><td>${h.rate === null ? signed(h.pnl, h.currency) : signed(h.pnlBase)}<small>${h.cost ? `${h.pnl >= 0 ? '+' : ''}${pct((h.pnl / Math.abs(h.cost)) * 100)}` : ''}</small></td><td>${h.valueBase === null || !total ? '?' : pct((h.valueBase / total) * 100)}</td></tr>`).join('')}
      <tr><td><b>Деньги</b><small>Свободные, не вложены</small></td><td></td><td></td><td>${cur(s.cash)}</td><td></td><td>${total ? pct((s.cash / total) * 100) : ''}</td></tr>
      <tr class="sum"><td>Всего</td><td></td><td></td><td>${cur(total)}</td><td>${signed(hs.reduce((a, h) => a + (h.pnlBase ?? 0), 0))}</td><td></td></tr></table></div></div>
    <div class="card"><h2>Что уже продано за период</h2>${sold.length ? `<p>Этот результат уже зафиксирован. Обычно именно с него считают налог.</p><div class="scroll"><table><tr><th>Бумага</th><th>Результат</th></tr>${sold.map((x) => `<tr><td><b>${esc(x.symbol)}</b><small>${esc(nameOf(x.symbol))}</small></td><td>${signed(x.realized, base, 2)}</td></tr>`).join('')}<tr class="sum"><td>Итого</td><td>${signed(s.realized, base, 2)}</td></tr></table></div>` : '<p>За этот период продаж с прибылью или убытком не было.</p>'}</div>`;
}

// ---------- Дивиденды и расходы ----------
function viewDiv(el) {
  const { r, s } = state, by = dividendsBySymbol(r);
  const rows = Object.entries(by).sort((a, b) => b[1].got - a[1].got);
  const costs = s.parts.filter((p) => /Fees|Commissions|Transaction|Sales Tax/i.test(p.label) && p.value), costSum = costs.reduce((a, p) => a + p.value, 0);
  el.innerHTML = `
    <div class="card"><h2>Дивиденды</h2>${s.dividends || rows.length ? `<p>Компании начислили <b>${cur(s.dividends, base, 2)}</b>. Налога сразу удержали <b>${cur(Math.abs(s.withholding), base, 2)}</b>. На счёт пришло <b>${cur(s.dividends + s.withholding, base, 2)}</b>.</p>
      ${rows.length ? `<div class="scroll"><table><tr><th>Кто заплатил</th><th>Начислено</th><th>Удержан налог</th><th>Ставка</th></tr>${rows.map(([k, v]) => `<tr><td><b>${esc(k)}</b><small>${esc(nameOf(k))}</small></td><td>${cur(v.got, base, 2)}</td><td>${cur(v.tax, base, 2)}</td><td>${v.got > 0 ? pct((-v.tax / v.got) * 100, 0) : ''}</td></tr>`).join('')}</table></div>` : ''}
      <p class="small muted">Налог, удержанный за границей с акций, в Германии можно зачесть в декларации: до 15% от дивидендов. Суммы по бумагам пересчитаны по курсу на конец периода, поэтому могут немного отличаться от общего итога.</p>` : '<p>За этот период дивидендов не было.</p>'}</div>
    <div class="card"><h2>Проценты</h2><p>${s.interest > 0 ? `Брокер заплатил тебе <b>${cur(s.interest, base, 2)}</b> за свободные деньги на счёте.` : s.interest < 0 ? `Ты платишь брокеру за заём: <b>${cur(-s.interest, base, 2)}</b>. Такое бывает, если покупать бумаг больше, чем есть денег.` : 'За этот период процентов не было.'}</p></div>
    <div class="card"><h2>Во что обошёлся брокер</h2>${costs.length ? `<div class="scroll"><table>${costs.map((p) => { const x = partOf(p.label); return `<tr><td>${x ? x[1] : esc(p.label)}</td><td>${signed(p.value, base, 2)}</td></tr>`; }).join('')}<tr class="sum"><td>Итого</td><td>${signed(costSum, base, 2)}</td></tr></table></div>` : '<p>Комиссий и сборов в отчёте нет.</p>'}</div>`;
}

// ---------- Зафиксировать прибыль (Германия) ----------
const classIn = (r) => (sym) => (state.demo ? state.cls ||= {} : settings.cls ||= {})[sym] || (!state.demo && settings.cls?.[plainTicker(sym)]) || guessClass(r, sym);
const classOf = (sym) => classIn(state.r)(sym);
/** Считает Vorabpauschale по всем открытым годовым отчётам и запоминает. Вписанное вручную не трогает. */
function rememberVorab() {
  const store = state.demo ? state.vorab ||= {} : settings.vorab ||= {};
  for (const { r } of state.list) {
    const v = vorabpauschale(r, classIn(r)), old = v && store[v.year];
    if (!v || v.missing.length || old?.manual || (old && !old.gross && old.taxed)) continue;
    store[v.year] = { gross: v.gross, taxed: v.taxed, base: r.base, ...(v.est.length && { est: true }) };
  }
  save();
  return store;
}
function viewTax(el) {
  const { r, s, hs } = state;
  const t = { married: false, church: 0, other: '', stockLoss: '', otherLoss: '', rate: '', ...(state.demo ? {} : settings.de) };
  const list = hs.filter((h) => h.qty > 0 && h.unit).sort((a, b) => b.pnlBase - a.pnlBase);
  const lots = list.length > 0 && list.every(hasLots);
  const year = +(r.period.to || '').slice(0, 4), prev = year - 1;
  const savedVorab = () => { const v = rememberVorab()[prev]; return v?.base === base ? v : null; };
  const clock = germanNow(), store = state.demo ? (state.exch ||= {}) : (settings.exch ||= {});
  const exOf = (sym) => store[sym] ?? marketOf(r.exch[sym]);
  const when = state.when && state.when >= r.period.to ? state.when : clock.date > r.period.to ? clock.date : r.period.to;
  const shown = (v) => (v ? Math.round(v.taxed * 100) / 100 : '');
  const money = (n, id, v, hint = '0') => `<label class="f">${n}<input type="number" id="${id}" min="0" step="any" value="${esc(v)}" placeholder="${hint}"></label>`;
  const symbols = [...new Set([...hs, ...r.performance.filter((x) => x.asset !== 'Forex' && x.realized)].map((x) => x.symbol).concat(Object.keys(dividendsBySymbol(r))))].filter((x) => x !== 'Прочее');
  const hadFunds = () => r.mtm.some((m) => m.q0 > 0 && CLASSES[classOf(m.symbol)].fund);
  el.innerHTML = `
    <div class="card"><h2>Твой лимит в Германии</h2>
      <p>Каждый год <b>1 000 €</b> дохода от вложений не облагаются налогом (Sparerpauschbetrag). У супругов с общей декларацией <b>2 000 €</b>. Сюда идут прибыль от продаж, дивиденды и проценты. Остаток не переносится на следующий год.</p>
      <div><label class="f">Кто подаёт декларацию<select id="married" style="width:auto"><option value="">Только я: 1 000 €</option><option value="1"${t.married ? ' selected' : ''}>С супругом: 2 000 €</option></select></label>
      ${money('Уже занято в других банках, €', 'other', t.other)}
      <label class="f">Церковный налог<select id="church" style="width:auto">${[[0, 'Не плачу'], [8, '8% (Бавария, Баден-Вюртемберг)'], [9, '9% (остальные земли)']].map(([v, n]) => `<option value="${v}"${+t.church === v ? ' selected' : ''}>${n}</option>`).join('')}</select></label>
      ${base === 'EUR' || r.rates.EUR ? '' : money(`Сколько ${esc(base)} в 1 €`, 'rate', t.rate, '')}</div>
      <details><summary>Убытки прошлых лет и Vorabpauschale</summary>
        <p class="small muted" style="margin-top:8px">Убытки берутся из письма налоговой (Verlustfeststellungsbescheid). Если его нет, оставь пусто.</p>
        <div>${money(`Убыток по акциям, ${esc(base)}`, 'stockLoss', t.stockLoss)}${money(`Прочий убыток, ${esc(base)}`, 'otherLoss', t.otherLoss)}
        ${money(`Vorabpauschale за ${prev} после льготы, ${esc(base)}`, 'vorab', shown(savedVorab()))}</div>
        <p class="small muted">Vorabpauschale это доход, который налоговая приписывает фондам, даже если ты их не продаёшь. За ${prev} год он засчитывается в начале ${year} года. Чтобы его посчитать, открой здесь годовой отчёт (Annual) за ${prev} год, можно вместе с этим: сумма подставится сама.</p></details></div>
    <div class="card"><h2>Что это за бумаги</h2>
      <p>От вида бумаги зависит налог. У фонда акций облагается только 70% дохода. Вид угадан по названию, <b>проверь его</b>: у фонда он указан в описании как Aktienfonds или Mischfonds.</p>
      <div class="scroll"><table><tr><th>Бумага</th><th class="l">Вид</th></tr>${symbols.map((x) => `<tr><td><b>${esc(x)}</b><small>${esc(nameOf(x))}</small></td><td class="l"><select style="width:auto;max-width:100%" data-cls="${esc(x)}" aria-label="Вид бумаги ${esc(x)}">${Object.entries(CLASSES).map(([k, c]) => `<option value="${k}"${classOf(x) === k ? ' selected' : ''}>${c.name}</option>`).join('')}</select></td></tr>`).join('')}</table></div></div>
    <div class="card" id="used" aria-live="polite"></div>
    <div class="card"><h2>Что продать</h2>
      <label class="f">День продажи<input type="date" id="when" style="width:auto" min="${esc(r.period.to)}" value="${esc(when)}"></label>
      <div id="dayinfo" aria-live="polite"></div>
      <div class="row"><button class="primary" id="auto">Подобрать за меня</button><button id="clear">Очистить</button></div>
      <p class="small muted">Подбор начинает с бумаг, которые выросли сильнее всего: так продавать нужно меньше. Бумаги, чья биржа в этот день закрыта, не предлагаются. Количество и биржу можно поменять.</p>
      <div class="scroll"><table><tr><th>Бумага</th><th class="l">Биржа</th><th>Есть, штук</th><th>Прибыль, если продать всё</th><th>Продать, штук</th><th>Получишь деньгами</th><th>Из них прибыль</th></tr>
      ${list.map((h, i) => `<tr><td><b>${esc(h.symbol)}</b><small>${esc(h.name)}</small></td><td class="l"><select data-ex="${esc(h.symbol)}" style="width:auto;max-width:190px" aria-label="Биржа ${esc(h.symbol)}"><option value="">Не знаю</option>${Object.entries(MARKETS).map(([k, m]) => `<option value="${k}"${exOf(h.symbol) === k ? ' selected' : ''}>${m.name}</option>`).join('')}</select><small data-open="${esc(h.symbol)}"></small></td><td>${num(h.qty)}</td><td>${signed(h.pnlBase)}</td><td><input type="number" min="0" max="${h.qty}" step="any" data-sell="${i}" aria-label="Сколько продать ${esc(h.symbol)}"></td><td data-money="${i}"></td><td data-gain="${i}"></td></tr>`).join('')}</table></div>
      <div id="result" aria-live="polite"></div></div>
    <div class="card" id="buy" aria-live="polite"></div>
    <div class="card" id="nextv"></div>
    <div class="card"><h2>Прежде чем продавать</h2><ul>
      <li><b>Считается день сделки.</b> Год налога определяется по дню, когда продажа исполнилась. Расписание бирж посчитано по их обычным правилам. В IBKR проверь, открыта ли биржа сейчас.</li>
      <li>${lots ? 'Прибыль посчитана по отдельным покупкам: первыми продаются самые старые (правило FIFO). Так же считает налоговая.' : '<b>Прибыль здесь примерная.</b> В отчёте только средняя цена покупки, а в Германии первыми считаются проданными самые старые покупки (правило FIFO). Они могли быть дешевле, и тогда прибыль больше.'}</li>
      <li>Налоговая переводит покупку и продажу в евро по курсу дня каждой сделки. У бумаг в долларах прибыль в евро может заметно отличаться.</li>
      <li>Проданное можно купить обратно, чтобы новая цена покупки была выше. Сначала дождись продажи, потом покупай: встречные заявки самому себе запрещены.</li>
      <li>Если за фонд уже засчитывалась Vorabpauschale, при продаже она вычитается из прибыли. Здесь это не учтено, поэтому настоящий доход может быть чуть меньше.</li>
      <li>Цены взяты на ${day(r.period.to)}. Более поздние сделки и комиссия за новые продажи не учтены.</li></ul></div>
    <div class="card" id="decl"></div>`;
  let y, limit = 0, ys, date = when, sameYear = true; // ys — доход того года, в котором продажа
  const calc = () => {
    const saved = savedVorab();
    if (document.activeElement !== $('#vorab')) $('#vorab').value = shown(saved);
    Object.assign(t, { married: !!$('#married').value, church: +$('#church').value, other: $('#other').value, stockLoss: $('#stockLoss').value, otherLoss: $('#otherLoss').value, rate: $('#rate')?.value || '' });
    if (!state.demo) { settings.de = t; save(); }
    const eur = r.rates.EUR ?? val($('#rate'));
    y = taxYear(r, s, { cls: classOf, vorab: val($('#vorab')), stockLoss: val($('#stockLoss')), otherLoss: val($('#otherLoss')) });
    limit = Math.max(0, (t.married ? 2000 : 1000) - val($('#other'))) * eur;
    const now = taxable(y), left = limit - now;
    const line = (n, v, small = '') => (Math.abs(v) < 0.005 ? '' : `<tr><td>${n}${small ? `<small>${small}</small>` : ''}</td><td>${signed(v, base, 2)}</td></tr>`);
    const rs = room(y, limit, 'stock'), rf = room(y, limit, 'equity');
    const vat = $('#vorab').value === '' && hadFunds();
    $('#used').innerHTML = `<h2>Сколько лимита осталось в ${year}</h2>
      ${!eur ? '<p class="note">Впиши курс евро выше, чтобы посчитать.</p>' : left > 0.5 ? `<p class="lead">Из лимита свободно ещё <b>${cur(left)}</b>.</p><p>Без налога можно взять до <b>${cur(rs)}</b> прибыли на акциях или до <b>${cur(rf)}</b> на фондах акций.</p>`
    : `<p class="lead">Лимит уже выбран.</p><p>${now - limit > 0.5 ? `Сверх лимита: <b>${cur(now - limit)}</b>. Налог с этого примерно <b>${cur(taxDue(now - limit, y.wht, t.church))}</b>.` : ''}${rs > 0.5 ? ` Но на акциях можно взять ещё <b>${cur(rs)}</b> прибыли: её закроет убыток по акциям.` : ''}</p>`}
      ${limit ? `<div class="meter${left < 0 ? ' over' : ''}"><i style="width:${Math.max(0, Math.min(100, (now / limit) * 100))}%"></i></div>` : ''}
      <div class="scroll"><table>
      ${line('Продажа акций', Math.max(0, y.stock), val($('#stockLoss')) ? 'За вычетом убытка прошлых лет' : '')}
      ${line('Продажа фондов и прочего', y.restTaxed, 'После льготы для фондов')}
      ${line('Дивиденды акций', y.divStock, 'До вычета удержанного налога')}${line('Выплаты фондов', y.divFundTaxed, 'После льготы для фондов')}
      ${line('Проценты', y.interest)}${line(`Vorabpauschale за ${prev}`, y.vorab, saved?.est ? 'Не больше этой суммы, точная может быть меньше' : 'После льготы для фондов')}${line('Прочий убыток прошлых лет', -y.otherLoss)}
      <tr class="sum"><td>Облагаемый доход</td><td>${signed(now, base, 2)}</td></tr></table></div>
      ${y.stock < -0.5 ? `<p class="note">По акциям убыток <b>${cur(-y.stock)}</b>. В Германии он уменьшает только прибыль от акций, но не дивиденды, проценты и фонды. Неиспользованный убыток переносится на следующий год.</p>` : ''}
      ${saved?.est ? `<p class="small muted">Часть фондов куплена в ${prev} году, а их цены на 1 января ${prev} в отчёте нет. Поэтому Vorabpauschale взята с запасом. Если знаешь точную сумму, впиши её выше, в «Убытки прошлых лет и Vorabpauschale».</p>` : ''}
      ${vat ? `<p class="note"><b>Не хватает Vorabpauschale за ${prev} год.</b> У тебя уже были фонды в начале ${year} года, и часть лимита могла уйти на неё. Открой годовой отчёт (Annual) за ${prev} год, можно вместе с этим, и сумма появится сама. Нужен отчёт с 1 января по 31 декабря.</p>` : ''}
      ${Math.abs(s.realizedForex) >= 1 ? `<p class="small muted">Результат обмена валют (${signed(s.realizedForex)}) не включён: для него свои правила.</p>` : ''}
      ${r.period.from?.slice(5) !== '01-01' ? '<p class="note">Отчёт начинается не с 1 января. Лимит считается за весь год, поэтому нужен отчёт с 1 января.</p>' : ''}`;
    date = $('#when').value || when; state.when = date;
    const sellYear = +date.slice(0, 4);
    sameYear = sellYear === year;
    const nextVorab = rememberVorab()[year];
    ys = sameYear ? y : freshYear(nextVorab?.base === base ? nextVorab.taxed : 0);
    const before = taxable(ys), free = limit - before, status = {};
    list.forEach((h) => { const x = status[h.symbol] = onDay(exOf(h.symbol), date, clock), c = $(`[data-open="${CSS.escape(h.symbol)}"]`); c.textContent = x.open ? `открыта до ${x.close}` : x.open === null ? 'проверь в IBKR' : x.why; });
    const shut = list.filter((h) => status[h.symbol].open === false), nexts = shut.map((h) => nextOpen(exOf(h.symbol), date, clock)).filter(Boolean).sort();
    $('#dayinfo').innerHTML = `<p>${day(date)}: ${sameYear ? `продажа попадёт в лимит ${sellYear} года.` : sellYear === year + 1 ? `это уже <b>лимит ${sellYear} года</b>. ${eur ? `Из него свободно <b>${cur(Math.max(0, free))}</b>${nextVorab?.taxed ? `, Vorabpauschale за ${year} уже учтена` : ''}.` : ''}` : 'для такого далёкого дня нужен более свежий отчёт.'}
      ${date === clock.date ? ` Сейчас в Германии ${clock.time}.` : ''}</p>
      ${shut.length ? `<p class="note">${shut.length === list.length ? '<b>В этот день продать ничего нельзя.</b>' : `Нельзя продать в этот день: ${shut.map((h) => esc(h.symbol)).join(', ')}.`} ${nexts.length ? `Ближайший день, когда откроется биржа: ${day(nexts[0])}.${+nexts[0].slice(0, 4) !== sellYear ? ` Это уже ${nexts[0].slice(0, 4)} год.` : ''}` : ''}</p>` : ''}
      ${list.some((h) => status[h.symbol].half) ? '<p class="small muted">День короткий: некоторые биржи закрываются раньше обычного.</p>' : ''}
      ${!sameYear || date > r.period.to ? `<p class="small muted">Отчёт кончается ${day(r.period.to)}. Сделки и выплаты после этого дня здесь не видны.</p>` : ''}`;
    let cash = 0, gain = 0, over = false; const extra = [], sold = {}, closed = [];
    list.forEach((h, i) => {
      const inp = $(`[data-sell="${i}"]`), n = Math.max(0, val(inp)), g = gainOnSale(h, n), m = Math.min(n, h.qty) * h.unit;
      if (n > h.qty) over = true;
      inp.setAttribute('aria-invalid', n > h.qty);
      $(`[data-money="${i}"]`).textContent = n > 0 ? cur(m) : ''; $(`[data-gain="${i}"]`).textContent = n > 0 ? signed(g) : '';
      if (n > 0) { cash += m; gain += g; extra.push({ cls: classOf(h.symbol), gain: g }); sold[h.symbol] = (sold[h.symbol] || 0) + Math.min(n, h.qty); if (status[h.symbol].open === false) closed.push(h.symbol); }
    });
    const after = taxable(ys, extra), due = (v) => taxDue(v - limit, ys.wht, t.church), more = due(after) - due(before);
    $('#result').innerHTML = !cash ? '' : `${over ? '<p class="note bad">Указано больше штук, чем есть. Посчитано по тому, что есть.</p>' : ''}${closed.length ? `<p class="note bad">Биржа в этот день закрыта для: ${closed.map(esc).join(', ')}. Выбери другой день или убери их.</p>` : ''}
      <p class="note ${after > Math.max(limit, before) + 0.5 ? 'bad' : 'ok'}">Получишь примерно <b>${cur(cash)}</b>, из них ${gain >= 0 ? 'прибыль' : 'убыток'} <b>${cur(Math.abs(gain))}</b>. ${!eur ? '' : after > Math.max(limit, before) + 0.5 ? `Облагаемый доход выйдет за лимит на <b>${cur(after - limit)}</b>. ${more > 0.5 ? `Налога прибавится примерно <b>${cur(more)}</b>.` : 'Налога почти не прибавится: его закроет налог, уже удержанный за границей.'}` : after <= limit ? `Это укладывается в лимит, свободно останется ${cur(limit - after)}.` : 'Налога от этого не прибавится.'}</p>
      ${lots ? '' : '<p class="note"><b>Это оценка по средней цене.</b> Если бумага куплена в несколько приёмов, настоящая прибыль может быть больше и выйти за лимит. Проверь её в IBKR перед продажей.</p>'}`;
    showBuy(sold, cash);
    const v = vorabpauschale(r, classOf), nv = $('#nextv');
    nv.hidden = !v || (!v.rows.length && !v.missing.length);
    if (!nv.hidden) {
      nv.innerHTML = `<h2>Vorabpauschale за ${v.year} год</h2><p>Она засчитается в начале ${v.year + 1} года и займёт ${v.est.length ? 'не больше' : 'примерно'} <b>${cur(v.taxed)}</b> нового лимита (до льготы ${cur(v.gross, base, 2)}). Продавать для этого ничего не нужно.</p>
        ${v.missing.length ? `<p class="note">Не хватило данных для ${v.missing.map(esc).join(', ')}: в отчёте нет цены или курса валюты. Сумма неполная.</p>` : state.demo ? '' : `<p class="small muted">Сумма запомнилась и подставится, когда ты откроешь отчёт за ${v.year + 1} год.</p>`}`;
    }
    const dl = (n, v2, h = '') => (Math.abs(v2) < 0.005 ? '' : `<tr><td>${n}${h ? `<small>${h}</small>` : ''}</td><td>${cur(v2, base, 2)}</td></tr>`);
    const gross = saved && $('#vorab').value !== '' ? saved.gross : 0;
    $('#decl').innerHTML = `<h2>Что внести в декларацию</h2>
      <p>IBKR не удерживает немецкий налог и не принимает Freistellungsauftrag. Поэтому доход нужно указать самостоятельно, а лимит засчитает налоговая. Это черновик для сверки, а не готовая декларация: точные суммы в евро считаются по курсу дня каждой операции.</p>
      <div class="scroll"><table><tr><th>Anlage KAP</th><th>${esc(base)}</th></tr>
      ${dl('Дивиденды и проценты', y.divStock + y.interest)}${dl('Прибыль от продажи акций', y.stockGains, 'Без убытков')}${dl('Убыток от продажи акций', y.stockLosses, 'Указывается отдельно')}${dl('Прочие продажи', y.otherSales)}
      ${dl('Иностранный налог к зачёту', y.wht, 'Не больше 15% от дивидендов. Уменьшает налог, но не доход')}
      </table><table style="margin-top:12px"><tr><th>Anlage KAP-INV (фонды), до льготы</th><th>${esc(base)}</th></tr>
      ${dl('Выплаты фондов', y.divFund)}${dl('Результат продажи фондов', y.fundSales)}${dl(`Vorabpauschale за ${prev}`, gross)}
      ${Math.abs(y.divFund) + Math.abs(y.fundSales) + gross < 0.005 ? '<tr><td>Нечего указывать</td><td></td></tr>' : ''}</table></div>
      <p class="small muted" style="margin-top:12px">Номера строк меняются от года к году, поэтому смотри их в форме ELSTER. Комиссии за сделки уже учтены в прибыли, а прочие сборы и проценты за заём вычесть нельзя.</p>`;
  };
  /** Что купить сразу после продажи: на свободные деньги и на выручку. */
  const showBuy = (sold, got) => {
    const p = portfolio(), why = setTargets(p), mode = why ? 'same' : state.buyMode || 'rules', o = p.box.reb;
    const items = mode === 'same' ? p.items.map((x) => ({ ...x, target: undefined })) : p.items;
    const plan = buyAfterSale(items, sold, { cash: s.cash, fractional: o.frac, minTrade: +o.min || 0 });
    const place = (k) => { const m = exOf(k), x = onDay(m, date, clock); if (x.open === null) return 'проверь биржу в IBKR'; if (x.open) return `в тот же день, до ${x.close}`; const d = nextOpen(m, date, clock); return d ? `${day(d)}: раньше биржа закрыта` : 'проверь биржу в IBKR'; };
    const spend = plan.rows.reduce((a, x) => a + x.amount, 0), ready = Object.keys(sold).map((k) => settles(exOf(k), date)).sort().at(-1);
    const foreign = [...new Set(plan.rows.map((x) => hs.find((h) => h.symbol === x.key)?.currency).filter((c) => c && c !== base))];
    $('#buy').innerHTML = `<h2>Что купить после этого</h2>
      <p>Свободно сейчас <b>${cur(s.cash)}</b>${got ? ` + от продажи <b>${cur(got)}</b> = <b>${cur(s.cash + got)}</b>` : ''}.</p>
      ${why ? `<p class="note">Купить по правилам не получится: ${why}. Заполни вкладку «Ребалансировка». Пока показано, как выкупить проданное.</p>`
    : `<div class="row"><label class="c"><input type="radio" name="buym" value="rules"${mode === 'rules' ? ' checked' : ''}><span>По моим правилам</span></label><label class="c" style="margin-left:12px"><input type="radio" name="buym" value="same"${mode === 'same' ? ' checked' : ''}><span>То же, что продано</span></label></div>`}
      ${plan.rows.length ? `<div class="scroll"><table><tr><th>Купить</th><th>Штук</th><th>Примерно</th><th class="l">Когда</th></tr>${plan.rows.map((x) => `<tr><td><b>${esc(x.key)}</b>${x.back && mode === 'rules' ? '<small>Выкупить обратно: в правилах её нет</small>' : ''}</td><td>${num(x.units)}</td><td>${cur(x.amount)}</td><td class="l">${place(x.key)}</td></tr>`).join('')}
      <tr class="sum"><td>Вместе</td><td></td><td>${cur(spend)}</td><td></td></tr></table></div><p>После этого останется <b>${cur(plan.cashAfter)}</b>.</p>` : `<p>${got || mode === 'rules' ? 'На покупку не хватает свободных денег, или докупать нечего.' : 'Выбери, что продать, и здесь появится список.'}</p>`}
      ${got && plan.rows.length ? `<p class="note${r.cashAccount === false ? ' ok' : ''}">${r.cashAccount === false ? 'Сначала дождись, пока продажа исполнится, потом покупай.' : `${r.cashAccount ? '<b>У тебя счёт типа Cash.</b> ' : 'Если у тебя счёт типа Cash: '}IBKR может не дать потратить деньги от продажи сразу. Окончательно они придут примерно ${day(ready)}. До этого можно покупать на то, что уже было свободно: ${cur(Math.max(0, s.cash))}.`}</p>` : ''}
      ${foreign.length ? `<p class="small muted">Часть бумаг в ${foreign.map(esc).join(', ')}: для покупки может понадобиться обмен валюты.</p>` : ''}
      <p class="small muted">Расчёт по ценам на ${day(r.period.to)}, без комиссий. Количество сверь со свежими ценами перед покупкой.</p>`;
    $$('[name=buym]').forEach((x) => { x.onchange = (e) => { e.stopPropagation(); state.buyMode = x.value; calc(); }; });
  };
  $$('[data-ex]', el).forEach((x) => { x.onchange = () => { store[x.dataset.ex] = x.value; save(); $$('[data-ex]', el).forEach((q) => { if (q.dataset.ex === x.dataset.ex) q.value = x.value; }); calc(); }; });
  $('#when').onchange = () => { calc(); $('#auto').click(); };
  $('#vorab').onchange = (e) => {
    if (state.demo) return;
    if (e.target.value === '') delete settings.vorab[prev]; else settings.vorab[prev] = { taxed: val(e.target), gross: 0, base, manual: true };
    save(); calc();
  };
  $$('[data-cls]', el).forEach((x) => { x.onchange = () => { (state.demo ? state.cls : settings.cls)[x.dataset.cls] = x.value; calc(); }; });
  $('#auto').onclick = () => {
    const far = +date.slice(0, 4) > year + 1, can = list.filter((h) => onDay(exOf(h.symbol), date, clock).open !== false);
    const plan = limit && !far ? planSales(ys, limit, can, classOf) : {};
    list.forEach((h, i) => { $(`[data-sell="${i}"]`).value = plan[h.symbol] || ''; }); calc();
    if (!Object.keys(plan).length) $('#result').innerHTML = !can.length ? '<p class="note">В этот день все биржи закрыты. Выбери другой день.</p>' : '<p class="note">Продать без налога в этот день нечего: лимит уже выбран, нет бумаг в плюсе или прибыль даже с одной штуки больше остатка.</p>';
  };
  $('#clear').onclick = () => { $$('[data-sell]').forEach((i) => { i.value = ''; }); calc(); };
  el.oninput = (e) => { if (e.target.name !== 'buym') calc(); }; calc();
}

// ---------- Ребалансировка ----------
function demoRules() {
  const vw = newNode('Весь мир', 60), tech = newNode('Технологии', 50), rest = newNode('Остальные', 50);
  return { rules: { cash: 5, kids: [vw, newNode('Отдельные акции', 40, [tech, rest])] }, assign: { VWCE: vw.id, AAPL: tech.id, MSFT: tech.id, KO: rest.id, PFE: rest.id } };
}
// Правил ещё нет и файла рядом нет: человек, скорее всего, ждал своих настроек.
const blank = () => !settings.rules || leaves(settings.rules).every(({ n }) => n.w === '' && !n.tickers?.length);
const noFile = () => !state.demo && !window.IB_HELPER_SETTINGS && blank();
/** Правила и бумаги для ребалансировки: общие для двух вкладок. */
function portfolio() {
  const { hs } = state;
  const box = state.demo ? (state.box ||= { ...demoRules(), targets: {}, extra: [], reb: {} }) : settings;
  box.rules ||= defaultRules(); box.assign ||= {}; box.targets ||= {}; box.extra ||= [];
  box.reb = { mode: 'rules', buyOnly: false, frac: false, min: '', ...(box.reb || {}) };
  box.extra = box.extra.filter((x) => !hs.some((h) => h.symbol === x.key));
  // одна бумага может лежать в двух строках (например, в двух валютах) — считаем их вместе
  const map = new Map();
  for (const h of hs) if (h.unit && h.qty > 0) { const m = map.get(h.symbol); if (m) { m.value += h.valueBase; m.hs.push(h); } else map.set(h.symbol, { key: h.symbol, name: h.name, value: h.valueBase, unit: h.unit, hs: [h] }); }
  const items = [...map.values()].sort((a, b) => b.value - a.value).concat(box.extra.map((x) => ({ key: x.key, name: 'Новая бумага', value: 0, unit: x.price, isNew: true, hs: [] })));
  autoAssign(box.rules, items.map((x) => x.key), box.assign);
  return { box, items };
}
/** Проставляет бумагам цели по правилам. Возвращает причину, если правила ещё не готовы. */
function setTargets({ box, items }) {
  if (box.reb.mode === 'paper') {
    let any = 0;
    for (const x of items) if ((box.targets[x.key] ?? '') !== '') { x.target = Math.max(0, +box.targets[x.key] || 0); any += x.target; }
    return any > 0 && any <= 100.005 ? '' : 'проценты по бумагам не заполнены';
  }
  const ends = new Set(leaves(box.rules).map((x) => x.n.id)), active = items.filter((x) => ends.has(box.assign[x.key]));
  if (unfilled(box.rules).length || !active.length) return 'правила ещё не заполнены';
  active.forEach((x) => { x.target = 0; });
  return applyRules(box.rules, active, box.assign).empty.length ? 'для некоторых частей ещё не выбрана бумага' : '';
}
function viewReb(el) {
  const { s, hs, r } = state;
  const { box, items } = portfolio(), o = box.reb;
  const { rules, assign, targets } = box, byRules = o.mode === 'rules';
  const total0 = items.reduce((a, i) => a + i.value, 0) + s.cash;
  const share = (i) => (total0 ? (i.value / total0) * 100 : 0);
  const rows = flat(rules), ends = leaves(rules), isEnd = new Set(ends.map((x) => x.n.id));
  const label = (x) => x.n.name || 'Без названия';
  const path = (x) => { const p = x.parent && rows.find((y) => y.n === x.parent); return (p ? path(p) + ' → ' : '') + label(x); };
  const find = (id) => rows.find((x) => x.n.id === id);
  const slot = (x) => (isEnd.has(assign[x.key]) ? assign[x.key] : '');
  const opts = ends.map((x) => [x.n.id, path(x)]);
  el.innerHTML = `
    <div class="row"><label class="c"><input type="radio" name="mode" value="rules"${byRules ? ' checked' : ''}><span>По группам (мои правила)</span></label><label class="c" style="margin-left:12px"><input type="radio" name="mode" value="paper"${byRules ? '' : ' checked'}><span>По каждой бумаге</span></label></div>
    ${byRules ? `<div class="card"><h2>Мои правила</h2>${noFile() ? `<div class="note"><b>Файл настроек не найден.</b> Поэтому здесь пустой шаблон. Если файл у тебя есть, выбери его: <button class="link" id="findset">Загрузить настройки</button><br>Чтобы он подключался сам, он должен лежать в одной папке со страницей и называться точно <b>${FILE_NAME}</b>.</div>` : ''}
      <p>Проценты считаются внутри своей группы. 50/50 и 1/1 значат одно и то же: поровну. Черта на полоске показывает, где должно быть.</p>
      <div class="scroll"><table class="tree"><tr><th>Группа</th><th>Должно быть</th><th class="l">Сейчас внутри группы</th><th>Станет</th><th></th></tr>
      ${rows.map(({ n, depth }) => `<tr><td style="padding-left:${depth * 22}px"><input type="text" data-name="${n.id}" value="${esc(n.name)}" placeholder="Впиши название" aria-label="Название группы"${depth ? '' : ' class="top0"'}></td><td><input type="number" min="0" step="any" data-w="${n.id}" value="${esc(n.w)}" placeholder="?" aria-label="Доля: ${esc(n.name || 'без названия')}"></td><td class="l"><div class="now"><span class="mini"><i data-bar="${n.id}"></i><u data-mark="${n.id}"></u></span><span data-now="${n.id}"></span></div></td><td data-then="${n.id}"></td><td><button class="link small" data-plus="${n.id}">+ часть</button><button class="link small" data-minus="${n.id}">убрать</button></td></tr>`).join('')}</table></div>
      <div class="row"><button id="plus0">Добавить группу</button><label class="f" style="margin:0 0 0 12px">Держать деньгами, %<input type="number" id="cashp" min="0" max="100" step="any" value="${esc(rules.cash)}"></label></div></div>
    <div class="card"><h2>Какая бумага к чему относится</h2>
      <p>Выбери это один раз, дальше страница запомнит. Бумаги без группы не участвуют: их не предложат ни продать, ни купить.</p>`
    : `<div class="card"><h2>Каким должен быть портфель</h2>
      <p>Впиши, сколько процентов должна занимать каждая бумага. Всё, что останется до 100%, будет деньгами.</p>`}
      <div class="scroll"><table><tr><th>Бумага</th><th>Стоит</th>${byRules ? '<th class="l">Группа</th>' : '<th>Сейчас</th><th>Должно быть, %</th>'}<th>Что сделать</th>${byRules ? '' : '<th>Станет</th>'}</tr>
      ${items.map((x, i) => `<tr><td><b>${esc(x.key)}</b>${x.isNew ? ` <button class="link small" data-del="${esc(x.key)}">убрать</button>` : ''}<small>${esc(x.name)}</small></td><td>${cur(x.value)}</td>${byRules
    ? `<td class="l"><select data-slot="${i}" style="width:100%;min-width:150px;max-width:340px" aria-label="Группа для ${esc(x.key)}"><option value="">Не участвует</option>${opts.map(([id, n]) => `<option value="${id}"${slot(x) === id ? ' selected' : ''}>${esc(n)}</option>`).join('')}</select></td>`
    : `<td>${pct(share(x))}</td><td><input type="number" min="0" max="100" step="any" data-t="${i}" value="${esc(targets[x.key] ?? '')}" aria-label="Сколько процентов должно быть в ${esc(x.key)}"></td>`}<td data-do="${i}"></td>${byRules ? '' : `<td data-after="${i}"></td>`}</tr>`).join('')}
      <tr><td><b>Деньги</b></td><td>${cur(s.cash)}</td>${byRules ? '<td></td><td></td>' : `<td>${pct(total0 ? (s.cash / total0) * 100 : 0)}</td><td id="cashT"></td><td></td><td id="cashA"></td>`}</tr></table></div>
      ${byRules ? '' : '<div class="row"><button id="asnow">Вписать как сейчас</button><button id="even">Всем поровну</button><button id="wipe">Очистить</button></div>'}
      <details${state.addOpen ? ' open' : ''}><summary>Добавить бумагу, которой ещё нет</summary><div class="row"><label class="f">Тикер<input type="text" id="nk" maxlength="20" placeholder="VWCE"></label><label class="f">Цена одной штуки в ${esc(base)}<input type="number" id="np" min="0" step="any"></label><button id="nadd">Добавить</button></div></details></div>
    <div class="card"><h2>Сколько денег вложить</h2>
      <p>Свободные деньги из отчёта: <b>${cur(s.cash)}</b> на ${day(r.period.to)}. Они уже учтены, вписывать их не нужно.</p>
      <label class="f">Пополню счёт ещё на, ${esc(base)} (необязательно)<input type="number" id="add" min="0" step="any" value="${esc(state.add ?? '')}" placeholder="0"></label>
      <label class="f">Не трогать, если меньше, ${esc(base)}<input type="number" id="min" min="0" step="any" value="${esc(o.min)}" placeholder="0"></label>
      <label class="c"><input type="checkbox" id="buyonly"${o.buyOnly ? ' checked' : ''}><span>Только докупать, ничего не продавать<br><small class="muted">Так не появится налог с продаж, но выравнивать доли придётся дольше.</small></span></label>
      <label class="c"><input type="checkbox" id="frac"${o.frac ? ' checked' : ''}><span>Можно покупать части акций</span></label></div>
    <div class="card" id="todo" aria-live="polite"></div>
    ${hs.some((h) => h.qty < 0) ? '<p class="note">В отчёте есть короткие позиции (бумаги, проданные в долг). В ребалансировке они не участвуют.</p>' : ''}`;
  const out = $('#todo'), H = '<h2>Что купить и что продать</h2>';
  const stop = (msg) => { $$('[data-do],[data-after],[data-then]', el).forEach((c) => { c.textContent = ''; }); if ($('#cashA')) $('#cashA').textContent = ''; out.innerHTML = H + msg; };
  const paint = (attr, by) => { const sh = sharesNow(rules, (id) => items.reduce((a, x) => a + (slot(x) === id ? by(x) : 0), 0)); rows.forEach(({ n }) => { $(`[data-${attr}="${n.id}"]`).textContent = sh[n.id] === null ? 'пусто' : pct(sh[n.id]); }); return sh; };
  const calc = () => {
    let active = items, empty = [], notes = '';
    items.forEach((x) => { x.target = 0; });
    Object.assign(o, { buyOnly: $('#buyonly').checked, frac: $('#frac').checked, min: $('#min').value }); state.add = $('#add').value;
    if (byRules) {
      rows.forEach(({ n }) => { n.name = $(`[data-name="${n.id}"]`).value; n.w = $(`[data-w="${n.id}"]`).value; });
      rules.cash = $('#cashp').value;
      save();
      const sh = paint('now', (x) => x.value);
      rows.forEach(({ n, parent }) => {
        const g = targetInGroup(parent || rules, n), m = $(`[data-mark="${n.id}"]`);
        $(`[data-bar="${n.id}"]`).style.width = `${sh[n.id] || 0}%`;
        m.hidden = g === null; m.style.left = `${g || 0}%`;
      });
      const bad = unfilled(rules);
      active = items.filter(slot);
      if (bad.length) return stop(`<p class="note">Впиши все проценты в ${bad.length > 1 ? 'группах' : 'группе'}: ${bad.map((x) => `<b>${esc(x)}</b>`).join(', ')}. Лишнюю строку можно убрать.</p>`);
      if (!active.length) return stop('<p>Выбери группу для каждой бумаги, и здесь появится список.</p>');
      empty = applyRules(rules, active, assign).empty;
      const out0 = items.filter((x) => !slot(x));
      if (empty.length) return stop(`<p class="note">Сначала выбери бумагу для каждой части. Пока ничего нет для: ${empty.map((n) => `<b>${esc(path(find(n.id)))}</b>${n.tickers ? ` (${esc(n.tickers.join(', '))})` : ''}`).join(', ')}.</p><p>Если такой бумаги ещё нет в портфеле, добавь её выше. Если часть не нужна, поставь ей 0 или убери.</p>`);
      if (out0.length) notes += `<p class="small muted">Не участвуют: ${out0.map((x) => esc(x.key)).join(', ')}.</p>`;
    } else {
      items.forEach((x, i) => { const v = $(`[data-t="${i}"]`).value; if (v === '') delete targets[x.key]; else targets[x.key] = v; x.target = Math.max(0, val($(`[data-t="${i}"]`))); });
      save();
      const all = items.reduce((a, x) => a + x.target, 0);
      $('#cashT').textContent = pct(100 - all);
      if (!all) return stop('<p>Впиши проценты в таблице выше, и здесь появится список.</p>');
      if (all > 100.005) return stop(`<p class="note bad">Вместе получилось ${pct(all, 2)}. Убери ${pct(all - 100, 2)}, чтобы было не больше 100%.</p>`);
      const none = items.filter((x) => x.value > 0 && !(x.key in targets));
      if (none.length && !o.buyOnly) notes += `<p class="note">Для ${none.map((x) => esc(x.key)).join(', ')} процент не вписан. Это считается как 0%, то есть продать всё.</p>`;
    }
    const res = rebalance(active, { cash: s.cash, add: val($('#add')), buyOnly: o.buyOnly, fractional: o.frac, minTrade: val($('#min')) });
    let gain = 0;
    items.forEach((x, i) => {
      const y = res.rows.find((q) => q.key === x.key), n = Math.abs(y?.units || 0);
      $(`[data-do="${i}"]`).textContent = !y ? '' : n > 1e-9 ? `${y.units > 0 ? 'купить' : 'продать'} ${num(n)}` : 'ничего';
      if (!byRules) $(`[data-after="${i}"]`).textContent = pct(y.after);
      if (y?.units < 0) { let need = n; for (const h of x.hs) { const q = Math.min(need, h.qty); gain += gainOnSale(h, q); need -= q; } }
    });
    if (byRules) paint('then', (x) => { const y = res.rows.find((q) => q.key === x.key); return y ? y.value + y.amount : 0; });
    else $('#cashA').textContent = pct(res.total ? (res.cashAfter / res.total) * 100 : 0);
    const plus = val($('#add'));
    const does = res.rows.filter((x) => Math.abs(x.units) > 1e-9).sort((a, b) => a.amount - b.amount);
    out.innerHTML = `${H}<p>Свободно <b>${cur(s.cash)}</b>${plus ? ` + пополнение <b>${cur(plus)}</b> = <b>${cur(s.cash + plus)}</b>` : ''}.${+rules.cash > 0 && byRules ? ` Из них оставляем деньгами ${pct(+rules.cash)} портфеля.` : ''}</p>${notes}
      ${does.length ? `<ul class="todo">${does.map((x) => `<li><span class="verb">${x.units > 0 ? 'Купить' : 'Продать'}</span> <b>${esc(x.key)}</b>: ${num(Math.abs(x.units))} шт., примерно на ${cur(Math.abs(x.amount))}</li>`).join('')}</ul>
      <p>После этого свободных денег останется <b>${cur(res.cashAfter)}</b>.</p>` : `<p>Ничего делать не нужно${o.buyOnly ? ' или не хватает свободных денег на покупку' : ''}.</p>`}
      ${does.some((x) => x.amount < 0) ? `<p class="note">Эти продажи зафиксируют ${gain >= 0 ? 'прибыль' : 'убыток'} примерно <b>${cur(Math.abs(gain))}</b>. ${gain > 0 ? 'С неё может понадобиться заплатить налог. Сравни с остатком на вкладке «Зафиксировать прибыль».' : ''} Сначала продай, потом покупай.</p>` : ''}
      <p class="small muted">Расчёт по ценам и курсам на ${day(r.period.to)}. Перед сделкой проверь свежие цены. Комиссии не учтены.</p>`;
  };
  const redo = () => { save(); viewReb(el); };
  $$('[name=mode]', el).forEach((x) => { x.onchange = () => { o.mode = x.value; redo(); }; });
  $$('[data-slot]', el).forEach((x) => { x.onchange = () => { assign[items[x.dataset.slot].key] = x.value; calc(); }; });
  $$('[data-plus]', el).forEach((b) => { b.onclick = () => { find(b.dataset.plus).n.kids.push(newNode()); redo(); }; });
  $$('[data-minus]', el).forEach((b) => { b.onclick = () => { const { n, parent } = find(b.dataset.minus), p = parent || rules; p.kids = p.kids.filter((k) => k !== n); redo(); }; });
  // названия групп видны и в списке у бумаг, поэтому обновляем его после правки
  $$('[data-name]', el).forEach((x) => { x.onchange = () => { calc(); $$('[data-slot] option', el).forEach((q) => { const f = q.value && find(q.value); if (f) q.textContent = path(f); }); }; });
  if (byRules) $('#plus0').onclick = () => { rules.kids.push(newNode()); redo(); };
  else {
    const fill = (f) => { items.forEach((x, i) => { $(`[data-t="${i}"]`).value = f(x); }); calc(); };
    $('#asnow').onclick = () => fill((x) => Math.floor(share(x) * 10) / 10);
    $('#even').onclick = () => fill(() => Math.floor(1000 / items.length) / 10);
    $('#wipe').onclick = () => fill(() => '');
  }
  $('#nadd').onclick = () => {
    const key = $('#nk').value.trim().toUpperCase(), price = val($('#np'));
    if (!key || !(price > 0)) { ($('#nk').value.trim() ? $('#np') : $('#nk')).focus(); return; }
    state.addOpen = true;
    if (!items.some((x) => x.key === key)) box.extra.push({ key, price });
    redo();
  };
  $$('[data-del]', el).forEach((b) => { b.onclick = () => { box.extra = box.extra.filter((x) => x.key !== b.dataset.del); delete targets[b.dataset.del]; delete assign[b.dataset.del]; redo(); }; });
  el.oninput = (e) => { if (!['nk', 'np'].includes(e.target.id) && !e.target.matches('select,[type=radio]')) calc(); };
  calc();
}

// ---------- Какие отчёты скачать ----------
const GUIDE = `
  <div class="card"><h2>Какие отчёты скачать</h2>
    <p>Для этой страницы нужен один вид отчёта: <b>Activity Statement</b>. Меняется только период.</p>
    <div class="scroll"><table class="guide"><tr><th>Что ты хочешь</th><th class="l">Какой период выбрать</th></tr>
      <tr><td><b>Зафиксировать прибыль в этом году</b></td><td class="l"><b>Custom Date Range</b>: с 1 января по последний доступный день</td></tr>
      <tr><td><b>Посчитать Vorabpauschale</b> (если есть фонды)</td><td class="l"><b>Annual</b> за прошлый год. Открой его первым: сумма запомнится для этого года</td></tr>
      <tr><td><b>Сделать ребалансировку</b></td><td class="l">Любой период, который кончается последним доступным днём. Подойдёт тот же файл</td></tr>
      <tr><td><b>Прибыль с начала этого года</b></td><td class="l"><b>Custom Date Range</b>: с 1 января по последний доступный день</td></tr>
      <tr><td><b>Прибыль за последние 12 месяцев</b></td><td class="l"><b>Custom Date Range</b>: последние 365 дней</td></tr>
      <tr><td><b>Прибыль за прошлый год</b></td><td class="l"><b>Annual</b> и нужный год</td></tr>
      <tr><td><b>Прибыль за всё время</b></td><td class="l"><b>Annual</b> за каждый год, начиная с открытия счёта, и <b>Custom Date Range</b> с 1 января за этот год. Здесь выбери все файлы сразу</td></tr>
    </table></div>
    <h3>Как скачать</h3>
    <ol>
      <li>Зайди на сайт IBKR (Client Portal), лучше с компьютера.</li>
      <li>Открой <b>Performance &amp; Reports → Statements</b>.</li>
      <li>Выбери <b>Activity Statement</b> и период из таблицы выше.</li>
      <li>Поставь язык <b>English</b> и формат <b>CSV</b>. PDF тоже подойдёт, но CSV читается надёжнее. На другом языке страница отчёт не прочитает.</li>
      <li>Скачанный CSV не открывай и не сохраняй в Excel: он может поменять цифры. Сразу открывай его здесь.</li>
      <li>Скачай файл и открой его здесь.</li>
    </ol>
    <p class="small muted">Один отчёт может охватывать не больше 365 дней. За несколько лет скачай несколько файлов и выбери их здесь все вместе (с зажатой клавишей Ctrl или Cmd): страница сложит их.</p></div>
  <div class="card"><h2>Что ещё пригодится для налогов</h2>
    <p>Эти файлы лежат в разделе <b>Tax Documents</b>. Здесь они не разбираются, но могут понадобиться для декларации. Обычно они появляются в феврале и марте следующего года.</p>
    <div class="scroll"><table class="guide"><tr><th>Файл</th><th class="l">Зачем он</th></tr>
      <tr><td><b>Dividend Report</b></td><td class="l">Все дивиденды за год и удержанный с них налог</td></tr>
      <tr><td><b>1042-S</b></td><td class="l">Доход из США и налог, который там удержали. Для тех, кто не платит налоги в США</td></tr>
      <tr><td><b>1099</b></td><td class="l">То же для налогоплательщиков США</td></tr>
    </table></div>
    <p class="small muted">Набор файлов зависит от страны и от того, какой был доход. Если какого-то файла нет, возможно, он тебе не положен.</p></div>`;
$('#guide').innerHTML = GUIDE;
function viewFiles(el) { el.innerHTML = GUIDE; }

// ---------- Словарик ----------
const DICT = [
  ['NAV, Net Asset Value', 'Сколько стоит весь счёт: бумаги плюс деньги.'],
  ['Realized P/L', 'Зафиксированная прибыль или убыток. Бумага уже продана, результат не изменится.'],
  ['Unrealized P/L', 'Прибыль или убыток «на бумаге». Бумага ещё у тебя, и завтра цифра будет другой.'],
  ['Mark-to-Market', 'Насколько изменилась стоимость бумаг за период. Считается от цены в начале периода, а не от цены покупки.'],
  ['Cost Basis', 'Сколько заплачено за бумагу вместе с комиссией.'],
  ['Close Price', 'Цена одной штуки на конец дня.'],
  ['Dividends', 'Часть прибыли, которую компания раздала владельцам акций.'],
  ['Withholding Tax', 'Налог, который удержали с дивидендов сразу, до зачисления на счёт.'],
  ['Accruals', 'Деньги, которые уже начислены, но ещё не пришли.'],
  ['Payment in Lieu', 'Замена дивиденду. Бывает, когда твои акции одолжены другому.'],
  ['S/T и L/T', 'Короткий и длинный срок владения. Граница в один год важна для налогов США, в других странах правила свои.'],
  ['FIFO', '«Первым пришёл, первым ушёл». При продаже считается, что сначала продаются самые старые покупки.'],
  ['Лимит без налога', 'Доход за год, с которого не нужно платить налог. В Германии это Sparerpauschbetrag: 1 000 € или 2 000 € на супругов.'],
  ['Abgeltungsteuer', 'Налог на доход от вложений в Германии: 25%, плюс Soli, всего 26,375%. С церковным налогом около 28%.'],
  ['Teilfreistellung', 'Льгота для фондов. У фонда акций 30% дохода не облагается, у смешанного 15%. Убыток уменьшается так же.'],
  ['Vorabpauschale', 'Доход, который налоговая приписывает фонду каждый год, даже если ты его не продаёшь. При продаже он вычитается из прибыли.'],
  ['Ребалансировка', 'Продать немного того, что разрослось, и докупить того, чего стало мало, чтобы вернуть свои проценты.'],
  ['ETF', 'Фонд. Покупая одну штуку, ты покупаешь понемногу сразу много компаний.'],
  ['Forex', 'Обмен валют. IBKR показывает его отдельной строкой рядом с бумагами.'],
];
function viewDict(el) {
  el.innerHTML = `<div class="card"><h2>Слова из отчёта</h2><dl>${DICT.map(([a, b]) => `<dt>${a}</dt><dd>${b}</dd>`).join('')}</dl></div>
    <div class="card"><h2>Что запоминает эта страница</h2><p>Сам отчёт не сохраняется: закроешь вкладку, и его здесь больше нет. В браузере на этом компьютере остаются только налоговые настройки (лимит, убытки прошлых лет, Vorabpauschale), виды бумаг, правила и проценты для ребалансировки, тикеры к ним и цены бумаг, которых ещё нет в портфеле.</p><p>Чтобы не потерять настройки или перенести их на другой компьютер, нажми «Сохранить настройки» вверху. Получится файл: положи его в папку со страницей, и он подключится сам.</p><button id="forget">Стереть и это</button> <span id="forgot" role="status"></span></div>`;
  $('#forget').onclick = () => { settings = {}; try { localStorage.removeItem(KEY); localStorage.removeItem(FILE_KEY); } catch { /* пусто */ } $('#forgot').textContent = window.IB_HELPER_SETTINGS ? 'Стёрто. Файл настроек в папке остался, при следующем открытии страница возьмёт его снова.' : 'Стёрто.'; };
}
