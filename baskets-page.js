// Client code for baskets.html. DATA is written in above this by build-baskets.mjs.
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const num = (v, d = 1) => v == null || !isFinite(v) ? '—' : (+v).toLocaleString('en-US', { maximumFractionDigits: d });
const pct = (v, d = 1) => v == null || !isFinite(v) ? '—' : num(v, d) + '%';
const signed = (v) => v == null ? '—' : (v > 0 ? '+' : '') + num(v, 1) + '%';
const tone = (v) => v == null ? 'mut' : v > 0 ? 'good' : v < 0 ? 'bad' : '';
const usd = (v) => v == null ? '—' : Math.abs(v) >= 1e12 ? '$' + (v / 1e12).toFixed(2) + 'T' : Math.abs(v) >= 1e9 ? '$' + (v / 1e9).toFixed(1) + 'B' : '$' + (v / 1e6).toFixed(0) + 'M';

const COLS = {
  fcfEv: ['FCF yield', 'Free cash flow over the last twelve months divided by enterprise value (market value plus debt minus cash).', v => pct(v)],
  fcfUsd: ['FCF', 'Free cash flow over the last twelve months, in dollars.', usd],
  shYield: ['Total', 'Dividends, net buybacks and debt repaid, as a share of market value. Dividends and buybacks count for at most 15 points each, debt for at most 10.', v => pct(v)],
  divY: ['Dividend', 'Dividend yield.', v => pct(v)],
  buyY: ['Net buybacks', 'Spent on buybacks minus raised by selling new shares, over twelve months, as a share of market value.', v => pct(v)],
  debtY: ['Debt repaid', 'Debt repaid minus debt raised over twelve months, as a share of market value. Blank for banks and insurers.', v => pct(v)],
  pe: ['P/E', 'Price divided by earnings over the last twelve months.', v => num(v)],
  fwdPe: ['Fwd P/E', 'Price divided by forecast earnings.', v => num(v)],
  pb: ['P/B', 'Price to book.', v => num(v, 2)],
  ocfEv: ['Op. cash yield', 'Operating cash flow divided by enterprise value. Blank for banks and insurers.', v => pct(v)],
  roe: ['ROE', 'Return on equity.', v => pct(v)],
  roa: ['ROA', 'Return on assets.', v => pct(v)],
  de: ['D/E', 'Debt to equity.', v => v == null ? '—' : (v / 100).toFixed(2) + 'x'],
  qualityRank: ['Quality', 'Average rank inside its own sector on return on equity and debt to equity. 50 is the middle, 100 the best.', v => num(v, 0)],
  valueRank: ['Value', 'Average rank inside its own sector on forward P/E, price to book and operating cash yield. 50 is the middle, 100 the cheapest.', v => num(v, 0)],
  cheapness: ['Cheapness', 'Average rank among all companies in the size range on price to cash flow, price to book, EV/EBITDA and P/E. 100 is the cheapest.', v => num(v, 0)],
  growScore: ['Score', 'Average place among the high yielders on cash flow to debt, return on equity, dividend yield and five-year dividend growth. 100 is best.', v => num(v, 0)],
  divGrow: ['Div growth', 'Growth a year in the regular dividend over five years. One-off specials are left out.', v => pct(v)],
  ocfDebt: ['Cash / debt', 'Operating cash flow over twelve months as a share of total debt. 100% means one year of cash flow would repay all of it.', v => v >= 1000 ? 'no debt' : pct(v, 0)],
  vol: ['Swing', 'How much the price moved around over the last year, as a yearly percentage. Lower is steadier.', v => pct(v, 0)],
  w52: ['52 weeks', 'Price change over 52 weeks, in the stock\'s own currency.', v => signed(v)],
  beta: ['Beta', 'How much the stock moves for each 1% move in the market.', v => num(v, 2)],
  divCover: ['Cover', 'Free cash flow divided by the dividend. Under 1 means the dividend costs more than the cash coming in. Blank for banks and insurers.', v => v == null ? '—' : v.toFixed(1) + 'x'],
  mf: ['MF rank', 'Magic Formula rank across every US company in the screener.', v => num(v, 0)],
};
let sortK = 'rank', sortDir = 1, openId = null;

function bars(list, label) {
  const max = Math.max(...list.map(x => x[1]), 1);
  return '<div class="bars"><h3>' + label + '</h3>' + list.map(([k, v]) =>
    '<div class="bar" title="' + esc(k) + ': ' + pct(v) + ' of the basket"><span class="bl">' + esc(k) + '</span><span class="bt"><i style="width:' + (v / max * 100).toFixed(1) + '%"></i></span><span class="bv">' + pct(v, 0) + '</span></div>').join('') + '</div>';
}

function overview() {
  openId = null;
  const row = (b) => '<tr data-open="' + b.id + '"><td class="l tk">' + esc(b.name) + '</td><td class="l mut">' + (b.fund ? esc(b.fund) : 'none') + '</td><td>' + b.held.length + '</td>' +
    '<td>' + (b.fundTop.length ? b.fundTop.filter(x => x.rank).length + ' of ' + b.fundTop.length : '—') + '</td>' +
    '<td>' + num(b.stats.pe) + '</td><td>' + pct(b.stats.divY) + '</td><td>' + pct(b.stats.paidOut) + '</td><td>' + signed(b.stats.w52) + '</td>' +
    '<td class="l">' + esc(b.sectors[0][0]) + ' ' + pct(b.sectors[0][1], 0) + '</td>' + trackCells(b) + '</tr>';
  const group = (from, title) => '<tr><td class="grp" colspan="12">' + title + '</td></tr>' + DATA.baskets.filter(b => b.from === from).map(row).join('');
  $('view').innerHTML = '<table class="grid"><thead><tr><th class="l">Basket</th><th class="l" title="The real fund that follows a similar rule.">Compare</th><th>Holds</th>' +
    '<th title="How many of the real fund\'s ten largest holdings are in our basket.">Fund\'s top 10 held</th><th title="Median of the holdings.">P/E</th><th title="Weighted average.">Dividend</th>' +
    '<th title="Dividends plus net buybacks, weighted average.">Div + buybacks</th><th title="Median price change of the holdings over 52 weeks. These stocks were picked today, so this says how they got here. It is not a return anyone earned.">52 weeks</th><th class="l">Largest sector</th>' +
    '<th title="Since tracking began, with dividends, in dollars.">Basket</th><th title="The real fund over the same days.">Fund</th><th title="SPY for US baskets, IDEV for foreign ones.">Market</th></tr></thead><tbody>' +
    group('us', 'US') + group('foreign', 'Foreign: 22 developed markets') + '</tbody></table>' +
    '<p class="mut">' + esc(DATA.trackNote) + '</p>';
  document.querySelectorAll('[data-open]').forEach(tr => tr.addEventListener('click', () => go(tr.dataset.open)));
}
function trackCells(b) {
  const t = b.track;
  if (!t) return '<td class="mut">—</td><td class="mut">—</td><td class="mut">—</td>';
  return ['basket', 'fund', 'market'].map(k => '<td class="' + tone(t[k]) + '">' + signed(t[k]) + '</td>').join('');
}

function detail(b) {
  const show = b.show, foreign = b.from === 'foreign';
  const held = [...b.held].sort((x, y) => {
    const a = x[sortK], c = y[sortK];
    if ((a == null) !== (c == null)) return a == null ? 1 : -1;
    return sortDir * (typeof a === 'string' ? a.localeCompare(c) : a - c) || x.rank - y.rank;
  });
  const th = (k, label, tip, left) => '<th data-k="' + k + '"' + (left ? ' class="l"' : '') + (tip ? ' title="' + esc(tip) + '"' : '') + '>' + label + (sortK === k ? (sortDir > 0 ? ' ▲' : ' ▼') : '') + '</th>';
  const inFund = b.fundTop.filter(x => x.rank).length;
  $('view').innerHTML =
    '<div class="panel"><h2>' + esc(b.name) + '</h2><p>' + esc(b.rule) + '</p>' +
    '<p class="mut">' + b.size.toLocaleString() + ' companies in the size range, ' + b.qualified.toLocaleString() + ' qualified, ' + (b.stages.length ? 'and the cuts left ' + b.stages.map(n => n.toLocaleString()).join(', then ') + '. ' : b.held.length + ' held. ') + esc(b.differs) + '</p></div>' +
    '<div class="cols">' + bars(b.sectors, 'Sectors') + (foreign ? bars(b.countries, 'Countries') : '') +
    (b.fund ? '<div class="bars wide"><h3>' + esc(b.fund) + '\'s ten largest</h3>' + (b.fundTop.length ? '<p class="mut">' + inFund + ' of ' + b.fundTop.length + ' are in our basket. ' + esc(b.fundName) + (b.fundFee ? ' charges ' + num(b.fundFee * 100, 2) + '% a year.' : '') + '</p><table class="mini">' +
      b.fundTop.map(x => '<tr><td class="l tk">' + esc(x.sym) + '</td><td class="l nm2" title="' + esc(x.name) + '">' + esc(x.name) + '</td><td>' + pct(x.pct) + '</td><td class="l why ' + (x.rank ? 'good' : 'mut') + '">' + (x.rank ? '✓ held, #' + x.rank : esc(x.why)) + '</td></tr>').join('') + '</table>' : '<p class="mut">Yahoo has no holdings for this fund.</p>') + '</div>' : '') + '</div>' +
    (b.months.length ? '<div class="panel"><h3>Month by month, with dividends, in dollars</h3><table class="mini"><tr><th class="l">From</th><th class="l">To</th><th>Basket</th>' + (b.fund ? '<th>' + esc(b.fund) + '</th>' : '') + '<th>' + esc(b.market) + '</th></tr>' +
      b.months.map(m => '<tr><td class="l">' + m.from + '</td><td class="l">' + m.to + (m.final ? '' : ' (so far)') + '</td><td class="' + tone(m.basket) + '">' + signed(m.basket) + '</td>' + (b.fund ? '<td class="' + tone(m.fund) + '">' + signed(m.fund) + '</td>' : '') + '<td class="' + tone(m.market) + '">' + signed(m.market) + '</td></tr>').join('') + '</table></div>' : '') +
    (b.errors.length ? '<details class="panel"><summary>' + b.errors.length + ' left out because the numbers look wrong</summary>' + b.errors.map(e => '<div><b>' + esc(e.sym) + '</b> ' + esc(e.name) + ': ' + esc(e.why) + '.</div>').join('') + '</details>' : '') +
    '<table class="grid"><thead><tr>' + th('rank', '#') + th('sym', 'Ticker', '', 1) + (foreign ? th('usListing', 'US ticker', 'The company\'s own listing on a US exchange, where it has one.', 1) : '') + th('name', 'Name', '', 1) + (foreign ? th('country', 'Country', 'Headquarters.', 1) : '') + th('sector', 'Sector', '', 1) + th('weight', 'Weight') + th('capUsd', 'Mkt cap') +
    show.map(k => th(k, COLS[k][0], COLS[k][1])).join('') + th('also', 'Also in', 'How many of the other baskets hold it.') + th('flags', 'Flags', 'Hover for the reasons.') + '</tr></thead><tbody>' +
    held.map(c => '<tr><td class="mut">' + c.rank + '</td><td class="l tk">' + esc(c.sym) + '</td>' + (foreign ? '<td class="l">' + esc(c.usListing || '') + '</td>' : '') + '<td class="l nm" title="' + esc(c.name + ' · ' + (c.industry || '')) + '">' + esc(c.name) + '</td>' + (foreign ? '<td class="l mut">' + esc(c.country) + '</td>' : '') + '<td class="l mut">' + esc(c.sector) + '</td><td>' + pct(c.weight, 2) + '</td><td>' + usd(c.capUsd) + '</td>' +
      show.map(k => '<td>' + COLS[k][2](c[k]) + '</td>').join('') + '<td class="mut">' + (c.also || '') + '</td>' +
      '<td class="' + (c.notes.length ? 'warn help' : 'mut') + '" title="' + esc(c.notes.join('\n')) + '">' + (c.notes.length ? '⚑ ' + c.notes.length : '') + '</td></tr>').join('') + '</tbody></table>';
  document.querySelectorAll('#view th[data-k]').forEach(el => el.addEventListener('click', () => {
    const k = el.dataset.k;
    sortDir = sortK === k ? -sortDir : ['rank', 'sym', 'usListing', 'name', 'country', 'sector', 'pe', 'fwdPe', 'pb', 'de', 'beta', 'mf'].includes(k) ? 1 : -1;
    sortK = k; detail(b);
  }));
}

function several() {
  const section = (from, title) => {
    const list = DATA.several.filter(s => s.from === from);
    return '<tr><td class="grp" colspan="6">' + title + '</td></tr>' + list.map(s => '<tr><td class="l tk">' + esc(s.sym) + '</td><td class="l nm">' + esc(s.name) + '</td><td class="l mut">' + esc(s.sector) + '</td><td>' + usd(s.capUsd) + '</td><td>' + s.baskets.length + '</td><td class="l">' +
      s.baskets.map(x => '<a href="#' + x.id + '">' + esc(x.name) + '</a> <span class="mut">#' + x.rank + '</span>').join(' · ') + '</td></tr>').join('');
  };
  $('view').innerHTML = '<div class="panel"><h2>In several baskets</h2><p>Stocks that at least three rules pick. Cash Cows, Shareholder Yield and Value all favour cheap companies, so a stock in those three has passed one test three ways. A stock in Value and Momentum has passed two different tests.</p></div>' +
    '<table class="grid"><thead><tr><th class="l">Ticker</th><th class="l">Name</th><th class="l">Sector</th><th>Mkt cap</th><th>Baskets</th><th class="l">Which, with its rank there</th></tr></thead><tbody>' + section('us', 'US') + section('foreign', 'Foreign') + '</tbody></table>';
}

function go(id) { location.hash = id; }
function route() {
  const id = location.hash.slice(1), b = DATA.baskets.find(x => x.id === id);
  if (b && openId !== id) { sortK = 'rank'; sortDir = 1; }
  document.querySelectorAll('#tabs a').forEach(a => a.classList.toggle('on', a.getAttribute('href') === '#' + id || (!id && a.getAttribute('href') === '#')));
  if (b) { openId = id; detail(b); } else if (id === 'several') several(); else overview();
}
window.addEventListener('hashchange', () => { route(); window.scrollTo(0, 0); });
const tab = (id, name) => '<a href="#' + id + '">' + esc(name) + '</a>';
$('tabs').innerHTML = '<div>' + tab('', 'All baskets') + tab('several', 'In several baskets') + '</div>' +
  ['us', 'foreign'].map(f => '<div><span class="mut">' + (f === 'us' ? 'US' : 'Foreign') + '</span>' + DATA.baskets.filter(b => b.from === f).map(b => tab(b.id, b.name.replace(/ (US|Foreign)\b/, ''))).join('') + '</div>').join('');
route();
