"""Делает вымышленные PDF-отчёты в раскладке IBKR Activity Statement (для тестов и демо).

python3 tests/make_sample.py   -> tests/fixtures/demo.pdf, demo-lots.pdf и такие же .csv
Все имена, счета и суммы придуманы. Нужен только reportlab.
"""
import csv
import os
from reportlab.pdfgen import canvas
from reportlab.lib.pagesizes import A4, landscape

W, H = landscape(A4)
OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'fixtures')
FX = 1.10  # 1 EUR = 1.10 USD -> USD в EUR
USD = 1 / FX

# symbol, name, type, currency, партии [(дата, шт, цена)], цена на конец, цена на начало, шт на начало
POS = [
    ('VWCE', 'VANGUARD FTSE ALL-WORLD ACC', 'ETF', 'EUR', [('2023-03-14', 60, 92.10), ('2024-06-11', 40, 118.40)], 141.20, 128.50, 100),
    ('AAPL', 'APPLE INC', 'COMMON', 'USD', [('2022-10-05', 20, 145.00), ('2025-02-20', 10, 245.00)], 262.40, 243.85, 20),
    ('KO', 'COCA-COLA CO/THE', 'COMMON', 'USD', [('2024-01-17', 50, 60.20)], 70.10, 62.26, 50),
    ('MSFT', 'MICROSOFT CORP', 'COMMON', 'USD', [('2024-07-02', 8, 455.30)], 484.90, 421.50, 8),
    ('PFE', 'PFIZER INC', 'COMMON', 'USD', [('2023-01-19', 120, 44.75)], 25.05, 26.53, 120),
]
EXCH = {'VWCE': 'IBIS2', 'KO': 'NYSE', 'PFE': 'NYSE', 'AAPL': 'NASDAQ', 'MSFT': 'NASDAQ', 'INTC': 'NASDAQ', 'NVDA': 'NASDAQ'}
f = lambda v, d=2: f'{v:,.{d}f}'
r2 = lambda v: round(v + 1e-9, 2)


class Doc:
    def __init__(self, name):
        self.c = canvas.Canvas(os.path.join(OUT, name), pagesize=(W, H), invariant=1)
        self.y, self.page, self.head = H - 40, 1, None

    def text(self, x, s, right=False, bold=False, size=7):
        self.c.setFont('Helvetica-Bold' if bold else 'Helvetica', size)
        (self.c.drawRightString if right else self.c.drawString)(x, self.y, s)

    def nl(self, h=11):
        self.y -= h
        if self.y < 40:
            self.foot(); self.c.showPage(); self.page += 1; self.y = H - 40
            if self.head:
                self.header(*self.head)

    def foot(self):
        self.y = 20
        self.text(30, 'Activity Statement - January 1, 2025 - December 31, 2025'); self.text(W - 30, f'Page: {self.page}', True)

    def title(self, s, xs=None, names=None):
        self.head = None
        self.nl(8)
        if self.y < 90:
            self.y = 0; self.nl()
        self.c.setFillGray(.85); self.c.rect(28, self.y - 3, W - 56, 11, 0, 1); self.c.setFillGray(0)
        self.text(30, s, bold=True, size=8); self.nl(13)
        if xs:
            self.head = (xs, names); self.header(xs, names)

    def header(self, xs, names):
        self.row(xs, names, bold=True)

    def row(self, xs, cells, bold=False, left=1):
        for i, (x, s) in enumerate(zip(xs, cells)):
            if s != '':
                self.text(x, s, right=i >= left, bold=bold)
        self.nl()

    def line(self, s, bold=True):
        self.text(30, s, bold=bold); self.nl()


def build(name, lots=False, pct=False):
    d = Doc(name)
    d.text(30, 'Activity Statement', bold=True, size=14); d.nl(16)
    d.text(30, 'January 1, 2025 - December 31, 2025'); d.nl(14)
    d.text(30, 'Interactive Brokers Ireland Limited, North Dock One, 91/92 North Wall Quay, Dublin 1 D01 H7Y7'); d.nl(14)
    d.title('Account Information')
    for k, v in [('Name', 'Demo Person'), ('Account', 'U0000000'), ('Account Type', 'Individual'), ('Account Capabilities', 'Cash'), ('Base Currency', 'EUR')]:
        d.text(30, k); d.text(180, v); d.nl()

    rate = {'EUR': 1, 'USD': USD}
    val = {s: r2(sum(l[1] for l in L) * p) for s, _, _, _, L, p, *_ in POS}
    cost = {s: r2(sum(q * c for _, q, c in L)) for s, _, _, _, L, *_ in POS}
    cur = {p[0]: p[3] for p in POS}
    stock = r2(sum(val[s] * rate[cur[s]] for s in val))
    # продажа: 15 NVDA куплены по 95, проданы по 171.30; 30 INTC куплены по 41, проданы по 22.60
    trades = [('AAPL', 'USD', '2025-02-20', 10, 245.00, 0), ('INTC', 'USD', '2025-04-09', -30, 22.60, r2(30 * (22.60 - 41) - 2)),
              ('NVDA', 'USD', '2025-09-18', -15, 171.30, r2(15 * (171.30 - 125) - 2))]
    realized = {t[0]: r2(t[5] * USD) for t in trades if t[5]}
    divs = [('2025-04-01', 'KO', 'US1912161007', .51, 50), ('2025-05-15', 'AAPL', 'US0378331005', .26, 30), ('2025-06-13', 'PFE', 'US7170811035', .43, 120),
            ('2025-07-01', 'KO', 'US1912161007', .51, 50), ('2025-09-11', 'MSFT', 'US5949181045', .83, 8), ('2025-12-05', 'PFE', 'US7170811035', .43, 120)]
    div_usd = r2(sum(r2(a * q) for *_, a, q in divs)); tax_usd = -r2(sum(r2(a * q * .15) for *_, a, q in divs))
    interest = [('2025-03-05', 'EUR Credit Interest for Feb-2025', 6.12), ('2025-10-03', 'EUR Credit Interest for Sep-2025', 4.37)]
    dep = [('2025-01-20', 'Electronic Fund Transfer', 3000.00), ('2025-07-15', 'Electronic Fund Transfer', 2000.00), ('2025-11-10', 'Disbursement (Electronic Fund Transfer)', -500.00)]
    prior_extra = {'INTC': (30, 20.05, 22.60), 'NVDA': (15, 134.29, 171.30)}
    mtm = []
    for s, _, _, c, L, p, p0, q0 in POS:
        new = [l for l in L if l[0] >= '2025']
        pos = r2((q0 * (p - p0) + sum(q * (p - c0) for _, q, c0 in new)) * rate[c])
        com = r2(-1 * len(new) * rate[c])
        mtm.append((s, q0, sum(l[1] for l in L), p0, p, pos, 0, com))
    for s, (q, p0, p1) in prior_extra.items():
        mtm.append((s, q, 0, p0, None, 0, r2(q * (p1 - p0) * USD), r2(-1 * USD)))
    fee = r2(-10.0); fxt = -38.55
    move = r2(sum(m[5] + m[6] for m in mtm)); com = r2(sum(m[7] for m in mtm))
    end_cash = 2350.40
    end = r2(stock + end_cash)
    ch = [('Mark-to-Market', move), ('Deposits & Withdrawals', sum(x[2] for x in dep)), ('Dividends', r2(div_usd * USD)), ('Withholding Tax', r2(tax_usd * USD)),
          ('Interest', r2(sum(x[2] for x in interest))), ('Other Fees', fee), ('Commissions', com), ('Other FX Translations', fxt)]
    start = r2(end - sum(v for _, v in ch))

    t_ = []
    def sec(title, names, rows):
        t_.append([title, 'Header', *names]); t_.extend([title, *([] if x[0] in ('Total', 'SubTotal') and title in ('Open Positions', 'Trades') else ['Data']), *x] for x in rows)
    n = lambda v: repr(round(v, 9))
    sec('Statement', ['Field Name', 'Field Value'], [['BrokerName', 'Interactive Brokers Ireland Limited'], ['Title', 'Activity Statement'], ['Period', 'January 1, 2025 - December 31, 2025']])
    sec('Account Information', ['Field Name', 'Field Value'], [['Name', 'Demo Person'], ['Account', 'U0000000'], ['Account Capabilities', 'Cash'], ['Base Currency', 'EUR']])
    sec('Net Asset Value', ['Asset Class', 'Prior Total', 'Current Long', 'Current Short', 'Current Total', 'Change'],
        [['Cash ', 1200, end_cash, 0, end_cash, end_cash - 1200], ['Stock', r2(start - 1200), stock, 0, stock, 0], ['Total', start, end, 0, end, 0]])
    sec('Net Asset Value', ['Time Weighted Rate of Return'], [['9.84%']])
    sec('Change in NAV', ['Field Name', 'Field Value'], [[k, n(v)] for k, v in [('Starting Value', start), *ch, ('Ending Value', end)]])
    M = 'Mark-to-Market P/L '
    sec('Mark-to-Market Performance Summary', ['Asset Category', 'Symbol', 'Prior Quantity', 'Current Quantity', 'Prior Price', 'Current Price', M + 'Position', M + 'Transaction', M + 'Commissions', M + 'Other', M + 'Total', 'Code'],
        [['Stocks', s, q0, q1, f(p0, 4), '--' if p1 is None else f(p1, 4), a, b, c_, 0, n(a + b + c_), ''] for s, q0, q1, p0, p1, a, b, c_ in sorted(mtm)]
        + [[k, '', '', '', '', '', '', '', '', '', n(move + com), ''] for k in ('Total', 'Total (All Assets)')])
    pr = []
    for s in sorted([p[0] for p in POS] + list(realized)):
        re = realized.get(s, 0); un = r2((val.get(s, 0) - cost.get(s, 0)) * rate[cur.get(s, 'USD')])
        pr.append([0, max(re, 0), min(re, 0), 0, 0, re, 0, 0, max(un, 0), min(un, 0), un, n(re + un), s])
    tt = [n(sum(float(x[i]) for x in pr)) for i in range(12)]
    sec('Realized & Unrealized Performance Summary', ['Asset Category', 'Symbol', 'Cost Adj.', *[f'{a} {b}' for a in ('Realized', 'Unrealized') for b in ('S/T Profit', 'S/T Loss', 'L/T Profit', 'L/T Loss', 'Total')], 'Total', 'Code'],
        [['Stocks', x[-1], *x[:-1], ''] for x in pr] + [['Total', '', *tt, ''], ['Forex', 'USD', *[0] * 12, ''], ['Total', '', *[0] * 12, ''], ['Total (All Assets)', '', *tt, '']])
    op = []
    for c in ('EUR', 'USD'):
        g = [p for p in POS if p[3] == c]
        for s, _, _, _, Ls, p, *_ in g:
            q = sum(l[1] for l in Ls)
            op.append(['Summary', 'Stocks', c, s, '-', q, 1, n(cost[s] / q), cost[s], p, val[s], n(val[s] - cost[s]), ''])
            if lots:
                op += [['Lot', 'Stocks', c, s, dt + ', 10:15:00', q_, '', cp, n(q_ * cp), p, n(q_ * p), n(q_ * (p - cp)), 'LT'] for dt, q_, cp in Ls]
        cb, v = sum(cost[p[0]] for p in g), sum(val[p[0]] for p in g)
        for k, x in [(c, 1)] + ([('EUR', USD)] if c != 'EUR' else []):
            op.append(['Total', '', 'Stocks', k, '', '', '', '', '', n(cb * x), '', n(v * x), n((v - cb) * x), ''])
    sec('Open Positions', ['DataDiscriminator', 'Asset Category', 'Currency', 'Symbol', 'Open', 'Quantity', 'Mult', 'Cost Price', 'Cost Basis', 'Close Price', 'Value', 'Unrealized P/L', 'Code'], op)
    tr = []
    for s, c, dt, q, p, re in trades:
        x = -q * p
        tr += [['Order', 'Stocks', c, s, dt + ', 15:42:10', q, p, p, x, -1, n(1 + re - x), re, 0, 'O' if q > 0 else 'C'], ['SubTotal', '', 'Stocks', c, s, '', q, '', '', x, -1, n(1 + re - x), re, 0, '']]
    sec('Trades', ['DataDiscriminator', 'Asset Category', 'Currency', 'Symbol', 'Date/Time', 'Quantity', 'T. Price', 'C. Price', 'Proceeds', 'Comm/Fee', 'Basis', 'Realized P/L', 'MTM P/L', 'Code'], tr)
    def cash(title, c, rows, day='Date'):
        t = sum(x[2] for x in rows)
        sec(title, ['Currency', day, 'Description', 'Amount'], [[c, *x] for x in rows] + [['Total', '', '', n(t)]] + ([['Total in EUR', '', '', n(t * USD)]] if c != 'EUR' else []))
    cash('Deposits & Withdrawals', 'EUR', dep, 'Settle Date')
    cash('Dividends', 'USD', [(t, f'{s}({i}) Cash Dividend USD {a:.2f} per Share (Ordinary Dividend)', r2(a * q)) for t, s, i, a, q in divs])
    cash('Withholding Tax', 'USD', [(t, f'{s}({i}) Cash Dividend USD {a:.2f} per Share - US Tax', -r2(a * q * .15)) for t, s, i, a, q in divs])
    cash('Interest', 'EUR', interest)
    sec('Fees', ['Subtitle', 'Currency', 'Date', 'Description', 'Amount'], [['Other Fees', 'EUR', '2025-06-03', 'Market data subscription for Jun 2025', fee], ['Total', '', '', '', fee]])
    sec('Financial Instrument Information', ['Asset Category', 'Symbol', 'Description', 'Conid', 'Security ID', 'Listing Exch', 'Multiplier', 'Type', 'Code'],
        [['Stocks', s, nm, 10000001 + i, 'XX000000000' + str(i), EXCH[s], 1, t, ''] for i, (s, nm, t, *_) in enumerate(POS + [('INTC', 'INTEL CORP', 'COMMON'), ('NVDA', 'NVIDIA CORP', 'COMMON')])])
    sec('Base Currency Exchange Rate', ['Currency', 'Rate'], [['USD', f(USD, 6)]])
    with open(os.path.join(OUT, name.replace('.pdf', '.csv')), 'w', newline='', encoding='utf-8-sig') as h:
        csv.writer(h).writerows(t_)

    # Net Asset Value слева, Change in NAV справа
    d.title('Net Asset Value')
    top = d.y
    L = [(150, 'December 31, 2024', 'December 31, 2025'), None, ('Cash', 1200.0, end_cash, 0, end_cash), ('Stock', r2(start - 1200), stock, 0, stock), ('Total', start, end, 0, end)]
    d.text(180, 'December 31, 2024', True, True); d.text(330, 'December 31, 2025', True, True); d.nl()
    xs = [30, 180, 240, 300, 360, 420]
    d.row(xs, ['', 'Total', 'Long', 'Short', 'Total', 'Change'], True)
    for r in L[2:]:
        d.row(xs, [r[0], *map(f, r[1:]), f(r[4] - r[1])])
    d.nl(); d.text(30, 'Time Weighted Rate of Return', bold=True); d.text(420, '9.84%', True); d.nl()
    bottom, d.y = d.y, top
    d.text(480, 'Change in NAV', bold=True); d.text(W - 30, 'Total', True, True); d.nl()
    for k, v in [('Starting Value', start), *ch, ('Ending Value', end)]:
        d.text(480, k); d.text(W - 30, f(v), True); d.nl()
    d.y = min(d.y, bottom)

    d.title('Mark-to-Market Performance Summary')
    d.text(200, 'Quantity', bold=True); d.text(340, 'Price', bold=True); d.text(560, 'Mark-to-Market P/L', bold=True); d.nl()
    xs = [30, 170, 230, 300, 370, 450, 530, 610, 680, 750, 800]
    d.head = (xs, ['Symbol', 'Prior', 'Current', 'Prior', 'Current', 'Position', 'Transaction', 'Commissions', 'Other', 'Total', 'Code']); d.header(*d.head)
    d.line('Stocks')
    for s, q0, q1, p0, p1, a, b, c_ in sorted(mtm):
        d.row(xs, [s, f(q0, 0), f(q1, 0), f(p0, 4), '--' if p1 is None else f(p1, 4), f(a), f(b), f(c_), '0.00', f(a + b + c_), ''])
    tot = ['', '', '', '', f(sum(m[5] for m in mtm)), f(sum(m[6] for m in mtm)), f(com), '0.00', f(move + com), '']
    d.row(xs, ['Total Stocks', *tot], True)
    d.row(xs, ['Total (All Assets)', *tot], True)

    d.title('Realized & Unrealized Performance Summary')
    xs = [30, 130, 190, 250, 310, 370, 430, 490, 550, 610, 670, 730, 785, 810]
    d.text(300, 'Realized', bold=True); d.text(590, 'Unrealized', bold=True); d.nl()
    d.head = (xs, ['Symbol', 'Cost Adj.', 'S/T Profit', 'S/T Loss', 'L/T Profit', 'L/T Loss', 'Total', 'S/T Profit', 'S/T Loss', 'L/T Profit', 'L/T Loss', 'Total', 'Total', 'Code']); d.header(*d.head)
    d.line('Stocks')
    rows, T = [], [0] * 12
    for s in sorted([p[0] for p in POS] + list(realized)):
        re = realized.get(s, 0); un = r2((val.get(s, 0) - cost.get(s, 0)) * rate[cur.get(s, 'USD')])
        rows.append((s, [0, max(re, 0), min(re, 0), 0, 0, re, 0, 0, max(un, 0), min(un, 0), un, re + un]))
    for s, n in rows:
        T = [a + b for a, b in zip(T, n)]; d.row(xs, [s, *map(f, n), ''])
    d.row(xs, ['Total Stocks', *map(f, T), ''], True)
    d.line('Forex'); d.row(xs, ['USD', *['0.00'] * 5, '0.00', '0.00', '0.00', '0.00', '0.00', '0.00', '0.00', ''])
    d.row(xs, ['Total Forex', *['0.00'] * 12, ''])
    d.row(xs, ['Total (All Assets)', *map(f, T), ''], True)

    names = ['Symbol', *(['Open'] if lots else []), 'Quantity', 'Mult', 'Cost Price', 'Cost Basis', 'Close Price', 'Value', 'Unrealized P/L', *(['Unrealized P/L %'] if pct else []), 'Code']
    xs = [30, *([200] if lots else []), 270, 320, 400, 480, 550, 630, 710, *([775] if pct else []), 810]
    d.title('Open Positions', xs, names)
    d.line('Stocks - Held with Interactive Brokers Ireland Limited')
    for c in ('EUR', 'USD'):
        d.line(c)
        g = [p for p in POS if p[3] == c]
        P = lambda u, b: [f(u / b * 100) + '%'] if pct else []
        for s, _, _, _, Ls, p, *_ in g:
            q = sum(l[1] for l in Ls); one = lots and len(Ls) == 1
            d.row(xs, [s, *([(Ls[0][0] + ', 10:15:00') if one else '-'] if lots else []), f(q, 0), '1', f(cost[s] / q, 4), f(cost[s]), f(p, 4), f(val[s]), f(val[s] - cost[s]), *P(val[s] - cost[s], cost[s]), ''])
            if lots and not one:
                for dt, q, cp in Ls:
                    d.row(xs, [s, dt + ', 10:15:00', f(q, 0), '', f(cp, 4), f(q * cp), f(p, 4), f(q * p), f(q * p - q * cp), *P(p - cp, cp), ''])
        cb, v = sum(cost[p[0]] for p in g), sum(val[p[0]] for p in g)
        blank = [''] * (3 + lots)
        d.row(xs, ['Total', *blank, f(cb), '', f(v), f(v - cb), *P(v - cb, cb), ''], True)
        if c != 'EUR':
            d.row(xs, [f'Total in EUR', *blank, f(cb * USD), '', f(v * USD), f((v - cb) * USD), *P(v - cb, cb), ''], True)

    xs = [30, 200, 260, 330, 400, 480, 560, 640, 720, 790, 810]
    d.title('Trades', xs, ['Symbol', 'Date/Time', 'Quantity', 'T. Price', 'C. Price', 'Proceeds', 'Comm/Fee', 'Basis', 'Realized P/L', 'MTM P/L', 'Code'])
    d.line('Stocks'); d.line('USD')
    for s, c, dt, q, p, re in trades:
        pr = -q * p
        d.row(xs, [s, dt + ', 15:42:10', f(q, 0), f(p, 4), f(p, 4), f(pr), '-1.00', f(-(pr - 1 - re)), f(re), '0.00', 'O' if q > 0 else 'C'])
        d.row(xs, ['Total ' + s, '', f(q, 0), '', '', f(pr), '-1.00', f(-(pr - 1 - re)), f(re), '0.00', ''])

    def flow(title, groups):
        d.title(title)
        d.text(30, 'Date', bold=True); d.text(120, 'Description', bold=True); d.text(W - 40, 'Amount', True, True); d.nl()
        for c, rows in groups:
            d.line(c)
            for dt, desc, a in rows:
                d.text(30, dt); d.text(120, desc); d.text(W - 40, f(a), True); d.nl()
            t = sum(x[2] for x in rows)
            d.text(120, 'Total', bold=True); d.text(W - 40, f(t), True); d.nl()
            if c != 'EUR':
                d.text(120, 'Total in EUR', bold=True); d.text(W - 40, f(t * USD), True); d.nl()
    flow('Deposits & Withdrawals', [('EUR', dep)])
    flow('Dividends', [('USD', [(t, f'{s}({i}) Cash Dividend USD {a:.2f} per Share (Ordinary Dividend)', r2(a * q)) for t, s, i, a, q in divs])])
    flow('Withholding Tax', [('USD', [(t, f'{s}({i}) Cash Dividend USD {a:.2f} per Share - US Tax', -r2(a * q * .15)) for t, s, i, a, q in divs])])
    flow('Interest', [('EUR', interest)])
    d.title('Fees'); d.line('Other Fees'); d.line('EUR')
    d.text(30, '2025-06-03'); d.text(120, 'Market data subscription for Jun 2025'); d.text(W - 40, f(fee), True); d.nl()
    d.text(120, 'Total'); d.text(W - 40, f(fee), True); d.nl()

    xs = [30, 110, 400, 500, 620, 700, 780]
    d.title('Financial Instrument Information')
    for i, n in enumerate(['Symbol', 'Description', 'Conid', 'Security ID', 'Listing Exch', 'Multiplier', 'Type']):
        d.text(xs[i], n, bold=True)
    d.nl(); d.line('Stocks')
    for i, (s, n, t, *_) in enumerate(POS + [('INTC', 'INTEL CORP', 'COMMON'), ('NVDA', 'NVIDIA CORP', 'COMMON')]):
        for x, v in zip(xs, [s, n, str(10000001 + i), 'XX000000000' + str(i), EXCH[s], '1', t]):
            d.text(x, v)
        d.nl()
    d.title('Base Currency Exchange Rate')
    d.text(30, 'Currency', bold=True); d.text(120, 'Rate', bold=True); d.nl(); d.text(30, 'USD'); d.text(120, f(USD, 6)); d.nl()
    d.title('Codes'); d.line('Code  Meaning')
    d.nl(20); d.text(30, 'Generated: 2026-01-02, 12:00:00 EDT')
    d.foot(); d.c.save()


os.makedirs(OUT, exist_ok=True)
build('demo.pdf')
build('demo-lots.pdf', lots=True, pct=True)
