// One-company view for the screener. build-screener.mjs inlines this file into
// screener.html, so it runs in the browser and can use DATA, esc, fmt and cap
// from the page script.
//
// It puts each number beside the same number for the company's peers and says
// where the company ranks. It also prints the reasons a comparison can
// mislead, because a rank against the wrong group looks as exact as a rank
// against the right one.

// Fewer peers than this and the industry is too small to rank against.
// Keep equal to MIN_PEERS in build-screener.mjs, so the ranks in the table
// below agree with the ranks inside the grades.
var CARD_MIN_PEERS = 8;

// kind decides the wording and which direction counts as favourable.
var CARD_METRICS = [
    { head: 'Price' },
    { k: 'pe',       label: 'P/E',                kind: 'price', d: 1, none: 'no earnings' },
    { k: 'fwdPe',    label: 'Forward P/E',        kind: 'price', d: 1 },
    { k: 'evEbitda', label: 'EV/EBITDA',          kind: 'price', d: 1, notBank: true },
    { k: 'pb',       label: 'Price to book',      kind: 'price', d: 2 },
    { k: 'ps',       label: 'Price to sales',     kind: 'price', d: 1 },
    { k: 'fcfY',     label: 'Free cash flow yield', kind: 'yield', d: 1, unit: '%' },
    { k: 'ocfY',     label: 'Operating cash flow yield', kind: 'yield', d: 1, unit: '%' },
    { head: 'Profit' },
    { k: 'margin',   label: 'Net margin',         kind: 'profit', d: 1, unit: '%' },
    { k: 'opM',      label: 'Operating margin',   kind: 'profit', d: 1, unit: '%' },
    { k: 'grossM',   label: 'Gross margin',       kind: 'profit', d: 1, unit: '%', notFin: true },
    { k: 'roe',      label: 'Return on equity',   kind: 'profit', d: 1, unit: '%' },
    { k: 'roa',      label: 'Return on assets',   kind: 'profit', d: 1, unit: '%' },
    { k: 'revG',     label: 'Revenue growth',     kind: 'growth', d: 1, unit: '%' },
    { head: 'Debt and payout' },
    { k: 'de',       label: 'Debt to equity',     kind: 'debt', d: 2, unit: 'x', scale: 0.01, notFin: true },
    { k: 'divYield', label: 'Dividend yield',     kind: 'payout', d: 2, unit: '%' },
    { k: 'netBuyback', label: 'Net buybacks per year (fall in share count)', kind: 'payout', d: 1, unit: '%' },
    { k: 'payout',   label: 'Dividend + net buybacks', kind: 'payout', d: 1, unit: '%' },
    { head: 'Market' },
    { k: 'w52',      label: '52-week return',     kind: 'neutral', d: 1, unit: '%' },
    { k: 'shortPct', label: 'Short interest',     kind: 'short', d: 1, unit: '%' },
    { k: 'beta',     label: 'Beta',               kind: 'neutral', d: 2 }
];

// [word when higher than most, word when lower than most, +1 if high is good / -1 if low is good / 0 neutral]
var CARD_KINDS = {
    price:   ['pricier', 'cheaper', -1],
    'yield': ['more cash per dollar of price', 'less cash per dollar of price', 1],
    profit:  ['stronger', 'weaker', 1],
    growth:  ['faster', 'slower', 1],
    debt:    ['more debt', 'less debt', -1],
    payout:  ['returns more', 'returns less', 1],
    'short': ['more bets against it', 'fewer bets against it', -1],
    neutral: ['', '', 0]
};

var CARD_CYCLICAL = /oil|gas|coal|gold|silver|copper|steel|aluminum|mining|metals|shipping|semiconductor|residential construction|airlines|auto manufacturers|chemicals|agricultural inputs|lumber|paper/i;

// Banks, insurers and REITs. The build decides the group, so the card and the grades agree.
function cardIsFin(r) { return r.group === 'financial' || r.group === 'reit'; }

// Values of one metric across a peer list, sorted.
function cardVals(peers, k, positiveOnly) {
    var out = [];
    for (var i = 0; i < peers.length; i++) { var v = peers[i][k]; if (v != null && isFinite(v) && (!positiveOnly || v > 0)) out.push(v); }
    out.sort(function (a, b) { return a - b; });
    return out;
}
function cardQuant(sorted, p) { return sorted[Math.floor((sorted.length - 1) * p)]; }

// Share of peers with a lower value. Ties count as half.
function cardPct(sorted, v) {
    var below = 0, same = 0;
    for (var i = 0; i < sorted.length; i++) { if (sorted[i] < v) below++; else if (sorted[i] === v) same++; }
    return (below + same / 2) / sorted.length * 100;
}

function cardWarnings(r, indPeers, usingSector) {
    var w = [];
    if (r.burning) w.push(r.burnTip);
    if (usingSector) {
        w.push('Only ' + indPeers.length + ' companies share this industry, which is too few to rank against. The comparison uses the whole ' + (r.sector || 'sector') + ' sector instead. A sector is a loose group: inside Industrials the typical net margin runs from about 0% (waste services) to 27% (shipping).');
    }
    var withMargin = indPeers.filter(function (p) { return p.margin != null; });
    var losing = withMargin.filter(function (p) { return p.margin < 0; }).length;
    if (withMargin.length >= CARD_MIN_PEERS && losing / withMargin.length >= 0.4) {
        w.push(losing + ' of ' + withMargin.length + ' peers lose money. A company with no earnings has no P/E, so the P/E and EV/EBITDA rows rank this company against the profitable ones only.');
    }
    if (/^REIT/i.test(r.industry || '')) {
        w.push('This is a REIT. Accounting rules make property owners deduct depreciation on buildings that mostly hold their value, so reported profit is too low and P/E looks worse than the business is. The usual measure is funds from operations, which this page does not have. The value grade ranks operating cash flow against the share price in its place.');
    } else if (cardIsFin(r)) {
        w.push('This is a bank, insurer or other financial company. Borrowing is the business, so debt to equity, gross margin, EV/EBITDA and free cash flow do not mean what they mean elsewhere and are left out of the grades. Price to book and return on equity are the usual measures.');
    }
    if (r.group === 'utility') {
        w.push('This is a regulated utility. It borrows to build plant and earns a return the regulator sets, so free cash flow is below zero by design. The free cash flow measures are left out of its grade and its checks.');
    }
    if (CARD_CYCLICAL.test(r.industry || '')) {
        w.push('Profits in this industry rise and fall together with a commodity price or an order cycle. At the top of the cycle every company in the group shows high margins and a low P/E, so ranking well against peers says little about whether the stock is cheap.' + (r.cyc && r.cyc.tip ? ' ' + r.cyc.tip : ''));
    }
    if (/biotechnology/i.test(r.industry || '')) {
        w.push('Most biotechnology companies have little or no revenue. Margins and P/E mean little here. These companies are priced on what is in development, which no number on this page measures.');
    }
    if (r.negEq) {
        w.push('Book value is negative, so price to book, return on equity and debt to equity cannot be computed. This comes from years of large buybacks (McDonald\'s, Starbucks) or from accumulated losses. It is not a problem by itself, but those three rows are blank.');
    }
    if (r.fxSuspect) {
        w.push('This company reports in a foreign currency. Forward P/E, EV/EBITDA, price to sales and dividend yield came back wrong from the data source and are blank.');
    }
    return w;
}

function showCard(sym) {
    var host = document.getElementById('card');
    var r = null;
    for (var i = 0; i < DATA.length; i++) { if (DATA[i].sym === sym) { r = DATA[i]; break; } }
    if (!host) return;
    if (!r) { host.innerHTML = '<div class="cardbox">No company with the ticker ' + esc(sym) + ' is in the screener.</div>'; return; }

    var indPeers = DATA.filter(function (p) { return p.industry && p.industry === r.industry; });
    var secPeers = DATA.filter(function (p) { return p.sector && p.sector === r.sector; });
    var usingSector = indPeers.length < CARD_MIN_PEERS;
    var group = usingSector ? secPeers : indPeers;
    var groupName = usingSector ? (r.sector || 'its sector') : r.industry;
    var fin = cardIsFin(r);
    var reit = r.group === 'reit';

    var rows = '';
    for (var m = 0; m < CARD_METRICS.length; m++) {
        var M = CARD_METRICS[m];
        if (M.head) { rows += '<tr><td colspan="5" class="cardhead">' + M.head + '</td></tr>'; continue; }
        if (M.notFin && fin) continue;
        if (M.notBank && fin && !reit) continue;
        var sc = M.scale || 1, unit = M.unit || '';
        var show = function (v) { return fmt(v * sc, M.d) + unit; };
        var v = r[M.k];
        if (v == null || !isFinite(v)) {
            rows += '<tr><td class="l">' + M.label + '</td><td class="num">—</td><td colspan="3" class="l mut">' + (M.none && M.k === 'pe' ? M.none : 'no data') + '</td></tr>';
            continue;
        }
        // A price ratio below zero means a loss or negative book value. Sorted
        // with the rest it would land at the bottom and read as "cheapest".
        var pos = M.kind === 'price';
        if (pos && v <= 0) {
            rows += '<tr><td class="l">' + M.label + '</td><td class="num mut">' + show(v) + '</td><td colspan="3" class="l mut">negative, so it is not ranked' + (M.k === 'fwdPe' ? '. Analysts expect a loss next year' : '') + '</td></tr>';
            continue;
        }
        if (M.k === 'divYield' && v === 0) {
            var payers = group.filter(function (p) { return p.divYield > 0; }).length;
            rows += '<tr><td class="l">' + M.label + '</td><td class="num">none</td><td colspan="3" class="l mut">' + payers + ' of ' + group.length + ' peers pay a dividend</td></tr>';
            continue;
        }
        // Rank within the industry when enough peers report this number, else the sector.
        var vals = cardVals(group, M.k, pos), where = groupName;
        if (vals.length < CARD_MIN_PEERS && !usingSector) { vals = cardVals(secPeers, M.k, pos); where = r.sector + ' sector'; }
        if (vals.length < CARD_MIN_PEERS) {
            rows += '<tr><td class="l">' + M.label + '</td><td class="num">' + show(v) + '</td><td colspan="3" class="l mut">too few peers report this</td></tr>';
            continue;
        }
        var pct = cardPct(vals, v), K = CARD_KINDS[M.kind];
        var high = pct >= 50;
        var share = Math.round(high ? pct : 100 - pct);
        var words = (high ? 'higher than ' : 'lower than ') + share + '% of ' + vals.length + (where === groupName ? ' peers' : ' in the ' + where);
        var tag = high ? K[0] : K[1];
        // Favourable when the company sits in the good third, unfavourable in the bad third.
        var goodPct = K[2] > 0 ? pct : K[2] < 0 ? 100 - pct : 50;
        var tone = K[2] === 0 ? 'mut' : goodPct >= 67 ? 'good' : goodPct <= 33 ? 'bad' : 'mut';
        if (share < 60) { words = 'near the middle of ' + vals.length + (where === groupName ? ' peers' : ' in the ' + where); tag = ''; tone = 'mut'; }
        rows += '<tr><td class="l">' + M.label + '</td>' +
            '<td class="num"><b>' + show(v) + '</b></td>' +
            '<td class="num mut">' + show(cardQuant(vals, 0.5)) + '</td>' +
            '<td class="num mut">' + show(cardQuant(vals, 0.25)) + ' to ' + show(cardQuant(vals, 0.75)) + '</td>' +
            '<td class="l"><span class="cardbar"><span class="cardmark ' + tone + '" style="left:' + pct.toFixed(0) + '%"></span></span> ' +
            '<span class="' + tone + '">' + words + (tag ? ' · ' + tag : '') + '</span></td></tr>';
    }

    var warn = cardWarnings(r, indPeers, usingSector);
    // Grade lines start with the rank (0 to 100). Check lines start with PASS or fail.
    var lists = r.burning
        ? [['Checks for a company burning cash: ' + r.chk + ' of ' + r.chkN, r.chkTip], ['Momentum ' + r.m + ' of 3', r.mTip]]
        : [['Value grade ' + (r.val == null ? '—' : r.val), r.valTip], ['Quality grade ' + (r.qual == null ? '—' : r.qual), r.qualTip],
           ['Checks ' + r.chk + ' of ' + r.chkN, r.chkTip], ['Momentum ' + r.m + ' of 3', r.mTip]];
    var tests = lists.map(function (t) {
        var lines = String(t[1] || '').split(String.fromCharCode(10)).filter(Boolean).map(function (ln) {
            var g = parseInt(ln, 10);
            var cls = /^PASS/.test(ln) ? 'good' : /^fail/.test(ln) ? 'bad' : isNaN(g) ? 'mut' : g >= 67 ? 'good' : g <= 33 ? 'bad' : '';
            return '<div class="' + cls + '">' + esc(ln) + '</div>';
        }).join('');
        return '<div class="cardtests"><b>' + t[0] + '</b>' + lines + '</div>';
    }).join('');
    var headline = r.burning
        ? 'burning cash, ' + (r.runway == null ? 'years left unknown' : r.runway + ' years left')
        : 'value ' + (r.val == null ? '—' : r.val) + ' · quality ' + (r.qual == null ? '—' : r.qual) + ' · checks ' + r.chk + ' of ' + r.chkN;
    var flags = r.risk && r.risk.all ? String(r.risk.all).split(String.fromCharCode(10)).filter(Boolean) : [];

    host.innerHTML = '<div class="cardbox">' +
        '<div class="cardtop"><span><b class="cardsym">' + esc(r.sym) + '</b> ' + esc(r.name || '') +
        ' <span class="mut">· ' + esc(r.industry || 'no industry label') + ' · ' + esc(r.sector || '') + ' · ' + cap(r.marketCap) + ' · ' + headline + '</span></span>' +
        '<button id="cardclose">close</button></div>' +
        '<div class="mut" style="margin:4px 0 6px;">Each number is ranked against <b style="color:var(--ink)">' + group.length + ' companies in ' + esc(groupName) + '</b>. The bar shows where this company sits among them, lowest on the left.</div>' +
        (warn.length ? '<div class="cardwarn"><b>Read these before trusting the ranks</b>' + warn.map(function (x) { return '<div>• ' + esc(x) + '</div>'; }).join('') + '</div>' : '') +
        '<table class="cardtable"><thead><tr><th class="l">Measure</th><th>This company</th><th>Peer median</th><th>Middle half of peers</th><th class="l">Where it stands</th></tr></thead><tbody>' + rows + '</tbody></table>' +
        (flags.length ? '<div class="cardflags"><b>Flagged</b>' + flags.map(function (x) { return '<div>• ' + esc(x) + '</div>'; }).join('') + '</div>' : '') +
        '<div class="cardtestrow">' + tests + '</div>' +
        '<div class="mut" style="margin-top:6px;font-size:11px;">The industry label comes from Yahoo. A company that does two different things is ranked against only one set of peers. All figures cover the last twelve months and include one-off gains and charges. A grade is the average of the ranks listed under it, where 50 is the middle of the industry. A rank says how the company compares, not whether the price is right.</div>' +
        '</div>';
    document.getElementById('cardclose').addEventListener('click', function () { host.innerHTML = ''; if (location.hash) history.replaceState(null, '', location.pathname + location.search); });
    host.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

// Open from a click on a ticker, from Enter in the search box, or from a #TICKER link.
document.addEventListener('click', function (e) {
    var el = e.target.closest ? e.target.closest('[data-sym]') : null;
    if (!el) return;
    var s = el.getAttribute('data-sym');
    // Same ticker as the open card: the hash does not change, so open it directly.
    if (decodeURIComponent(location.hash.slice(1)) === s) showCard(s); else location.hash = s;
});
document.getElementById('q').addEventListener('keydown', function (e) {
    if (e.key !== 'Enter') return;
    var want = this.value.trim().toUpperCase();
    for (var i = 0; i < DATA.length; i++) { if (DATA[i].sym === want) { location.hash = want; return; } }
});
function cardFromHash() { var s = decodeURIComponent(location.hash.slice(1)); if (s) showCard(s); }
window.addEventListener('hashchange', cardFromHash);
cardFromHash();
