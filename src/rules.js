// Правила ребалансировки деревом: портфель → группы → части. Бумаги привязаны к частям без вложений.
// Доли внутри группы — пропорции: 33/33/33 означает «поровну».
const sum = (a, f = (x) => x) => a.reduce((s, x) => s + f(x), 0);
const weight = (n) => { const v = parseFloat(String(n.w).replace(',', '.')); return Number.isFinite(v) && v >= 0 ? v : null; };
let seq = 0;
export const newNode = (name = '', w = '', kids = []) => ({ id: `n${Date.now().toString(36)}${seq++}`, name, w, kids });

/** Начальное дерево. preset — личный шаблон вида [['Название', доля, [вложенные], [тикеры]]], в репозитории он пустой. */
export function defaultRules(preset) {
  const make = (list) => list.map(([name, w, kids = [], tickers]) => ({ ...newNode(name, w, make(kids)), ...(tickers && { tickers }) }));
  return { cash: 0, kids: make(preset?.length ? preset : [['Акции', ''], ['Облигации', '']]) };
}

// IBKR иногда дописывает к тикеру строчную букву биржи: SXR1d
export const plainTicker = (s) => s.replace(/[a-z]$/, '');
/** Раскладывает новые бумаги по частям, если их тикеры указаны в шаблоне. Выбор человека не трогает. */
export function autoAssign(rules, keys, assign) {
  for (const key of keys) if (!(key in assign)) {
    const hit = leaves(rules).find(({ n }) => n.tickers?.includes(plainTicker(key)));
    if (hit) assign[key] = hit.n.id;
  }
}

/** Все строки дерева сверху вниз. */
export function flat(node, depth = 0, parent = null) {
  return node.kids.flatMap((n) => [{ n, depth, parent }, ...flat(n, depth + 1, n)]);
}
export const leaves = (rules) => flat(rules).filter((x) => !x.n.kids.length);

/** Группы, где проценты вписаны не полностью. */
export function unfilled(rules) {
  const bad = [];
  const go = (node, name) => {
    if (!node.kids.length) return;
    if (node.kids.some((k) => weight(k) === null) || !sum(node.kids, weight)) bad.push(name);
    node.kids.forEach((k) => go(k, k.name || 'Без названия'));
  };
  go(rules, 'Портфель');
  return bad;
}

/** Доля каждой конечной части во всём портфеле, в процентах (без денег, которые решено оставить). */
export function leafShares(rules) {
  const out = {};
  const go = (node, share) => {
    if (!node.kids.length) { out[node.id] = share; return; }
    const all = sum(node.kids, weight);
    node.kids.forEach((k) => go(k, all ? (share * weight(k)) / all : 0));
  };
  go(rules, 100 - Math.min(100, Math.max(0, weight({ w: rules.cash }) ?? 0)));
  return out;
}

/**
 * Проставляет бумагам target в процентах. items: [{key, value}], assign: {key: id части}.
 * Внутри одной части бумаги сохраняют текущие пропорции. empty — части без бумаг: их доля останется деньгами.
 */
export function applyRules(rules, items, assign) {
  const shares = leafShares(rules), empty = [];
  for (const { n } of leaves(rules)) {
    const mine = items.filter((i) => assign[i.key] === n.id), have = sum(mine, (i) => i.value);
    if (!mine.length) { if (shares[n.id] > 0) empty.push(n); continue; }
    for (const i of mine) i.target = shares[n.id] * (have > 0 ? i.value / have : 1 / mine.length);
  }
  return { empty };
}

/** Доля каждой строки дерева внутри своей группы: {id: проценты или null, если группа пуста}. */
export function sharesNow(rules, valueOf) {
  const total = (n) => (n.kids.length ? sum(n.kids, total) : valueOf(n.id));
  const out = {};
  const go = (node) => { const all = sum(node.kids, total); node.kids.forEach((k) => { out[k.id] = all > 0 ? (total(k) / all) * 100 : null; go(k); }); };
  go(rules);
  return out;
}
export const targetInGroup = (parent, n) => { const all = sum(parent.kids, (k) => weight(k) ?? 0); return weight(n) === null || !all ? null : (weight(n) / all) * 100; };
