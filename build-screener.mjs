// Builds screener.html from data-screener/ — three factor scores + composite.
// Grounded in the factor literature (value + quality + momentum combos beat
// single factors; Piotroski-style quality checks; Greenblatt magic formula):
//   VALUE (0-7):    EY>=6% · P/B<1.5 · dividend · D/E<1x · ROE>=12% · FCF+ · not diluting
//   QUALITY (0-6):  ROA>=5% · gross margin>=30% · op margin>=10% ·
//                   current ratio>=1.2 · earnings growing · revenue growing
//   MOMENTUM (0-3): 52w return >0 · >10% · price within 10% of 52w high
//   TOTAL = passes. Cov = how many tests had data. "No data" is NOT a fail:
//   it doesn't score, and thin-coverage rows are greyed and sorted below.
//   MF# = Greenblatt-style rank (earnings yield + ROA).
// Educational display, not investment advice.
import { readFileSync, writeFileSync, readdirSync, existsSync, mkdirSync } from 'fs';
import { gzipSync } from 'zlib';

// ── commodity cycle context (real, inflation-adjusted percentiles) ──────────
// A low P/E on an energy/materials company means something very different at
// the top of the commodity cycle (peak earnings = cyclical trap) than at the
// bottom (trough earnings = hidden cheapness). Computed from the macro cache.
const MACRO_DIR = new URL('./data/', import.meta.url);
function loadMonthly(id) {
    const f = new URL(`./${id}.json`, MACRO_DIR);
    if (!existsSync(f)) return null;
    const obs = JSON.parse(readFileSync(f, 'utf8')).obs;
    const out = [];
    for (const o of obs) {
        const m = o.d.slice(0, 7);
        if (out.length && out[out.length - 1][0] === m) out[out.length - 1][1] = o.v;
        else out.push([m, o.v]);
    }
    return out;
}
function realPctile(id) {
    const cpi = loadMonthly('CPIAUCSL'), px = loadMonthly(id);
    if (!cpi || !px) return null;
    const cpiMap = new Map(cpi), cpiLast = cpi[cpi.length - 1][1];
    const real = px.map(([m, v]) => cpiMap.get(m) ? v * cpiLast / cpiMap.get(m) : null).filter(v => v != null);
    if (real.length < 24) return null;
    const last = real[real.length - 1];
    return Math.round(100 * real.filter(v => v <= last).length / real.length);
}
const oilRealP = realPctile('DCOILWTICO');
const copperRealP = realPctile('PCOPPUSDM');
const goldRealP = realPctile('YH_GOLD');
// Keyed on INDUSTRY, not sector. "Basic Materials" also contains cement,
// fertiliser and chemicals, whose earnings have nothing to do with the gold
// price — CPAC (Peruvian cement) was being flagged as a peaked gold play.
const cycleFor = (r) => {
    const ind = r.industry || '', sector = r.sector || '';
    let p = null, driver = '';
    if (/oil|gas|petroleum|refin|drilling/i.test(ind) || (/energy/i.test(sector) && !ind)) { p = oilRealP; driver = 'real oil'; }
    else if (/gold|silver|precious/i.test(ind)) { p = goldRealP; driver = 'real gold'; }
    else if (/copper|industrial metals|steel|aluminum|aluminium|mining/i.test(ind)) { p = copperRealP; driver = 'real copper'; }
    if (p == null) return null;
    if (p >= 85) return { flag: 'PEAK?', tone: 'bad', tip: `${driver} at the ${p}th percentile of inflation-adjusted history — earnings may be cyclically peaked; a low P/E here is the classic cyclical trap.` };
    if (p <= 15) return { flag: 'TROUGH', tone: 'good', tip: `${driver} at the ${p}th percentile of real history — earnings likely depressed; a high P/E here can mask trough-cycle cheapness.` };
    return { flag: 'mid', tone: 'muted', tip: `${driver} mid-range (${p}th real percentile) — commodity cycle not distorting valuations much.` };
};

// Earnings cliff: forward P/E far above trailing P/E means analysts expect
// profits to fall hard — the low trailing P/E is peak-cycle, not cheapness.
// Works for every sector (tankers on war rates, not just commodities).
// Thresholds calibrated against the universe's own distribution of fwdPe/pe
// (2,070 companies with both figures): 5th pct 0.20 · 25th 0.49 · MEDIAN 0.72
// · 75th 0.87 · 95th 1.41. Analysts are systematically optimistic, so a forward
// P/E below trailing is the NORM and means nothing. Only the tails are signal:
// 1.4 sits at the 95th percentile, 0.35 near the 12th.
const cliffFor = (r) => {
    if (!(r.pe > 0 && r.fwdPe > 0 && r.pe < 200 && r.fwdPe < 200)) return null;
    const ratio = r.fwdPe / r.pe;
    const dropPct = Math.round((1 - r.pe / r.fwdPe) * 100);
    if (ratio >= 2.0) return { flag: 'EPS↓↓', tone: 'bad', tip: `Trailing P/E ${r.pe.toFixed(1)} but forward P/E ${r.fwdPe.toFixed(1)} — analysts expect earnings to fall ~${dropPct}%. The low P/E is almost certainly peak-cycle earnings, not cheapness.` };
    if (ratio >= 1.4) return { flag: 'EPS↓', tone: 'bad', tip: `Trailing P/E ${r.pe.toFixed(1)} but forward P/E ${r.fwdPe.toFixed(1)} — analysts expect earnings to fall ~${dropPct}%. Treat the trailing P/E with suspicion. Only ~5% of companies show a gap this wide.` };
    if (ratio <= 0.35) return { flag: 'EPS↑', tone: 'good', tip: `Forward P/E ${r.fwdPe.toFixed(1)} against trailing ${r.pe.toFixed(1)} — analysts expect earnings to GROW ~${Math.round((r.pe / r.fwdPe - 1) * 100)}%. Possible trough-cycle: cheaper than the trailing P/E suggests. Note the median company sits at 0.72, so mild optimism is normal and only this tail is unusual.` };
    return null;
};

// ── statement history (top candidates only, from fetch-fts.mjs) ─────────────
// ── share counts from SEC filings (fetch-buybacks.mjs) ─────────────────────
// Covers most US filers in a few requests. Keyed by ticker with punctuation
// removed, because the SEC writes BRK-B where the screener writes BRK.B.
let BUYBACKS = {};
try { BUYBACKS = JSON.parse(readFileSync(new URL('./buybacks.json', import.meta.url), 'utf8')).bySym || {}; } catch (_) {}
const normSym = (s) => String(s).toUpperCase().replace(/[^A-Z0-9]/g, '');

// Client code for the one-company view. Kept in its own file so it is plain
// JavaScript instead of text inside the page template below.
const CARD_JS = readFileSync(new URL('./screener-card.js', import.meta.url), 'utf8');

const FTS_DIR = new URL('./data-screener/fts/', import.meta.url);
function ftsFor(sym) {
    const f = new URL(`./${sym.replace(/[^A-Za-z0-9.-]/g, '_')}.json`, FTS_DIR);
    if (!existsSync(f)) return null;
    try { return JSON.parse(readFileSync(f, 'utf8')); } catch (_) { return null; }
}

const DIR = new URL('./data-screener/', import.meta.url);
const rows = [];
const warned = [];
for (const f of readdirSync(DIR)) {
    if (!f.endsWith('.json') || f === 'universe.json' || f === 'failures.json') continue;
    try {
        const r = JSON.parse(readFileSync(new URL(`./${f}`, DIR), 'utf8'));
        if (!r.sym || r.price == null) continue;
        // Drop data older than 4 days (symbols that left the universe stop refreshing)
        if (r.fetchedAt && (Date.now() - Date.parse(r.fetchedAt)) > 4 * 86400e3) continue;
        // Prefer Yahoo's sector/industry over the frequently-wrong NASDAQ labels
        r.sector = r.ySector || r.sector;
        // Non-common-stock listings: ETFs, mutual funds, anything Yahoo says isn't equity
        if (r.quoteType && r.quoteType !== 'EQUITY') continue;
        // Closed-end funds: Yahoo files them under Asset Management with no
        // employees and a "closed-end" description. Real managers (BLK) have staff.
        if (r.industry === 'Asset Management' && ((r.employees == null || r.employees === 0) || r.isCefText)) continue;
        // Old heuristic, demoted to a warning so no bank ever silently vanishes:
        if (r.grossM === 100 || ((r.grossM === 0 || r.grossM == null) && !(r.opM > 0))) {
            if (r.industry == null) { warned.push(r.sym); continue; }   // no profile data to overrule it — keep old behavior
            // has a real industry -> trust the profile, keep the row
        }
        // Corrupted ratios: cross-check P/B against price ÷ book-value-per-share
        // (catches 10x unit errors that land inside the plausible range), then
        // magnitude bounds as a backstop. Same for EV/Revenue vs marketCap/revenue.
        if (r.pb != null && r.bvps > 0) {
            const computed = r.price / r.bvps;
            const ratio = Math.max(r.pb, computed) / Math.min(r.pb, computed);
            if (ratio > 1.5) { warned.push(`${r.sym}:pb`); r.pb = computed > 0 && computed < 200 ? +computed.toFixed(2) : null; }
        }
        if (r.pb != null && (r.pb > 200 || r.pb < 0)) r.pb = null;
        if (r.ps != null && r.totalRev > 0 && r.marketCap > 0) {
            const computed = r.marketCap / r.totalRev;
            if (Math.max(r.ps, computed) / Math.min(r.ps, computed) > 10) { warned.push(`${r.sym}:ps`); r.ps = null; }
        }
        if (r.ps != null && (r.ps > 200 || r.ps < 0)) r.ps = null;
        if (r.evEbitda != null && (r.evEbitda > 500 || r.evEbitda < 0)) r.evEbitda = null;
        if (r.divYield > 25) r.divYield = 0;      // Yahoo occasionally returns fraction/percent mixups
        // Yahoo reports a net margin of exactly 0 when it could not compute one:
        // no revenue, or a loss many times larger than revenue. 679 rows had it.
        // Counted as real zeros they pulled the Healthcare sector median to 0.0%.
        if (r.margin === 0) r.margin = null;
        // Foreign issuers report earnings in their home currency while the price
        // is quoted in dollars, so any ratio dividing a dollar price by a
        // local-currency figure comes out several times too low. Verified on PAGS:
        // reported forward P/E 1.00 and yield 10.9% against real values of ~6.2
        // and ~1.3%. A forward P/E under 2 would mean the company earns half its
        // market value next year — that is always the artifact, never a forecast,
        // and left alone it produces a FALSE "earnings about to soar" flag.
        const fxSuspect = r.fwdPe != null && r.fwdPe > 0 && r.fwdPe < 2;
        r.paysDiv = (r.divYield || 0) > 0;        // the boolean survives; the yield number does not
        if (fxSuspect) {
            warned.push(`${r.sym}:fx`);
            r.fxSuspect = true;
            r.fwdPe = null; r.evEbitda = null; r.ps = null; r.divYield = null;
        }
        // Same artifact seen alone: an enterprise worth less than one year of its
        // own cash earnings. Meaningless whether it is an error or not.
        if (r.evEbitda != null && r.evEbitda < 1) { warned.push(`${r.sym}:evEbitda`); r.evEbitda = null; }

        // Statement history (top candidates only): dilution + earnings quality
        const fts = ftsFor(r.sym);
        r.shCagr = null; r.accrual = null;
        let yh2 = null;
        const isFin = /financial services/i.test(r.sector || '') || /REIT/i.test(r.industry || '');
        if (fts?.years?.length) {
            const sh = fts.years.filter(y => y.shares > 0);
            if (sh.length >= 2) {
                const span = (Date.parse(sh[sh.length - 1].date) - Date.parse(sh[0].date)) / (365.25 * 86400e3);
                if (span >= 1.5) r.shCagr = +((Math.pow(sh[sh.length - 1].shares / sh[0].shares, 1 / span) - 1) * 100).toFixed(1);
                // The same measure over the last two years only, to compare with the SEC figure.
                if (sh.length >= 3) {
                    const a = sh[sh.length - 3], b = sh[sh.length - 1];
                    const sp2 = (Date.parse(b.date) - Date.parse(a.date)) / (365.25 * 86400e3);
                    if (sp2 >= 1.5 && sp2 <= 2.6) yh2 = (Math.pow(b.shares / a.shares, 1 / sp2) - 1) * 100;
                }
            }
            if (!isFin) {
                const last = [...fts.years].reverse().find(y => y.ocf != null && y.ni != null && y.ni > 0);
                if (last) r.accrual = last.ocf < 0.8 * last.ni;
            }
        }

        // Share count: SEC filings first (wide coverage), Yahoo statements as the
        // fallback for foreign filers. The SEC figure is a weighted average over
        // each year, so it lags: shares issued late in a year for an acquisition
        // (ONEOK, Newmont) or converted at an IPO show up a year late and look
        // like fresh dilution. Yahoo's figure is the count at each year end, which
        // is the truer measure. Where both exist and differ by more than 5 points
        // a year, keep Yahoo's. The exception is a Yahoo figure showing the count
        // falling faster than 15% a year: that is its dual-class miscount
        // (Brown-Forman), so both are left blank.
        r.shSrc = r.shCagr != null ? 'Yahoo statements, about 4 years' : null;
        r.repurchase = null; r.repYear = null;
        const bb = BUYBACKS[normSym(r.sym)];
        if (bb) {
            if (yh2 != null && Math.abs(bb.chgPerYr - yh2) > 5) {
                if (r.shCagr != null && r.shCagr > -15) r.shSrc = 'Yahoo statements, about 4 years (the SEC figure differs)';
                else { r.shCagr = null; r.shSrc = 'SEC and Yahoo disagree, left blank'; }
            }
            else { r.shCagr = bb.chgPerYr; r.shSrc = 'SEC filings, fiscal ' + bb.y0 + ' to ' + bb.y1; }
            r.repurchase = bb.repurchase ?? null; r.repYear = bb.repYear ?? null;
        }
        // Payout: dividend yield plus the yearly fall in share count. A dividend
        // alone is half the picture: US companies have spent more on buybacks
        // than on dividends since the late 1990s. Share count is used instead of
        // dollars spent because many repurchases only cancel out stock grants.
        const divKnown = !r.fxSuspect;
        r.netBuyback = r.shCagr != null ? +(-r.shCagr).toFixed(1) : null;
        r.payout = (divKnown && r.netBuyback != null) ? +((r.divYield || 0) + r.netBuyback).toFixed(1) : null;
        // With no share history the test can pass on the dividend alone but
        // never fail, because buybacks nobody measured could lift it over 2%.
        const returnsCash = r.payout != null ? r.payout >= 2
            : r.netBuyback != null ? (r.netBuyback >= 2 ? true : null)
            : (divKnown && (r.divYield || 0) >= 2 ? true : null);

        // Tri-state tests: [label, true|false|null] — null = no data, not counted.
        // Banks/insurers/REITs: gross margin, current ratio and D/E are reporting
        // conventions, not quality signals (Piotroski excluded financials too).
        const T = (has, cond) => has ? cond : null;
        const vTests = [
            ['Earnings yield >= 6%', T(r.pe != null, r.pe > 0 && (100 / r.pe) >= 6)],
            ['P/B < 1.5', T(r.pb != null, r.pb > 0 && r.pb < 1.5)],
            ['Returns cash: dividend + net buybacks >= 2%', returnsCash],
            ['Debt/Equity < 1x (positive equity)', isFin ? null : T(r.de != null, r.de >= 0 && r.de < 100)],
            ['ROE >= 12% (real equity)', T(r.roe != null, r.roe >= 12 && (r.de == null || r.de >= 0))],
            ['Positive free cash flow', T(r.fcf != null, r.fcf > 0)],
            ['Not diluting >5%/yr', T(r.shCagr != null, r.shCagr <= 5)],
        ];
        const qTests = [
            ['ROA >= 5%', T(r.roa != null, r.roa >= 5)],
            ['Gross margin >= 30%', isFin ? null : T(r.grossM != null && r.grossM !== 0 && r.grossM !== 100, r.grossM >= 30)],
            ['Operating margin >= 10%', T(r.opM != null, r.opM >= 10)],
            ['Current ratio >= 1.2', isFin ? null : T(r.currentRatio != null, r.currentRatio >= 1.2)],
            ['Earnings growing', T(r.earnG != null, r.earnG > 0)],
            ['Revenue growing', T(r.revG != null, r.revG > 0)],
        ];
        const nearHigh = r.high52 != null && r.price != null ? r.price >= 0.9 * r.high52 : null;
        const mTests = [
            ['52w return positive', T(r.w52 != null, r.w52 > 0)],
            ['52w return > 10%', T(r.w52 != null, r.w52 > 10)],
            ['Within 10% of 52w high', nearHigh],
        ];
        const score = (t) => t.filter(x => x[1] === true).length;
        const answerable = (t) => t.filter(x => x[1] !== null).length;
        const tip = (t) => t.map(x => (x[1] === null ? 'n/a   ' : x[1] ? 'PASS  ' : 'fail  ') + x[0]).join('\n');
        const v = score(vTests), q = score(qTests), m = score(mTests);
        rows.push({
            ...r, v, q, m,
            vTip: tip(vTests), qTip: tip(qTests), mTip: tip(mTests),
            total: v + q + m,
            cov: answerable(vTests) + answerable(qTests) + answerable(mTests),
            covOk: (answerable(vTests) + answerable(qTests) + answerable(mTests)) >= 9,
            isFin,
        });
    } catch (_) {}
}
if (warned.length) console.log(`data-quality warnings (${warned.length}): ${warned.slice(0, 12).join(', ')}${warned.length > 12 ? '…' : ''}`);
if (rows.length < 1000) console.log(`*** WARNING: only ${rows.length} rows — universe may have fallen back to S&P 500. Check data-screener/universe.json and failures.json. ***`);

// Style tags: a P/E-4 deep-value name and a P/E-60 quality compounder are
// different animals; the tag makes the two populations visibly distinct.
for (const r of rows) {
    r.style = (r.v >= 5 && r.pe > 0 && r.pe < 12 && r.pb != null && r.pb < 1.5) ? 'DEEP VALUE'
        : (r.q >= 5 && r.m >= 2 && r.roe >= 15 && (r.pe == null || r.pe >= 15)) ? 'COMPOUNDER'
        : (r.q >= 4 && r.peg != null && r.peg > 0 && r.peg < 1.5) ? 'GARP'
        : '';
}

// Greenblatt-style rank: cheap (earnings yield) + good (ROA as ROIC proxy)
const mfEligible = rows.filter(r => r.pe > 0 && r.roa != null && (r.marketCap || 0) >= 50e6);
const byEy = [...mfEligible].sort((a, b) => a.pe - b.pe);              // lowest P/E = highest earnings yield; stable for ties
const byRoa = [...mfEligible].sort((a, b) => b.roa - a.roa || a.pe - b.pe);
const eyRank = new Map(byEy.map((r, i) => [r.sym, i + 1]));
const roaRank = new Map(byRoa.map((r, i) => [r.sym, i + 1]));
mfEligible.sort((a, b) => (eyRank.get(a.sym) + roaRank.get(a.sym)) - (eyRank.get(b.sym) + roaRank.get(b.sym)) || a.pe - b.pe);
mfEligible.forEach((r, i) => r.mf = i + 1);

// Default order: full-coverage rows first, then Total, then size — a sparse
// 6-of-8 must never outrank a solid 11-of-15.
rows.sort((a, b) => (b.covOk - a.covOk) || (b.total - a.total) || ((b.marketCap || 0) - (a.marketCap || 0)));
const sectors = [...new Set(rows.map(r => r.sector).filter(Boolean))].sort();
const asOf = new Date().toISOString().slice(0, 16).replace('T', ' ');
const capBucket = (c) => c == null ? '' : c >= 200e9 ? 'Mega' : c >= 10e9 ? 'Large' : c >= 2e9 ? 'Mid' : c >= 300e6 ? 'Small' : 'Micro';
rows.forEach(r => r.bucket = capBucket(r.marketCap));

// Concentration: when several top names share one industry, the list is
// showing one bet several times, not several ideas.
const topSlice = rows.filter(r => r.covOk && r.total >= 10).slice(0, 50);
const byInd = new Map();
for (const r of topSlice) {
    if (!r.industry) continue;
    if (!byInd.has(r.industry)) byInd.set(r.industry, []);
    byInd.get(r.industry).push(r);
}
const clusters = [...byInd.entries()].filter(([, list]) => list.length >= 3)
    .sort((a, b) => b[1].length - a[1].length);
const clusterOf = new Map();
for (const [ind, list] of clusters) for (const r of list) clusterOf.set(r.sym, { ind, n: list.length, best: list[0].sym });
rows.forEach(r => { r.cluster = clusterOf.get(r.sym) ?? null; });
const clusterBanner = clusters.length
    ? clusters.map(([ind, list]) => `${list.length} of the top ${topSlice.length} are ${ind} (${list.map(x => x.sym).join(', ')})`).join(' · ')
    : '';

// Cycle flags must exist on the row before the risk verdict reads them.
// Both can be true at once and each says something different, so keep both
// rather than letting one hide the other (a PEAK? on CPAC was masking an
// EPS↓↓ that mattered far more).
rows.forEach(r => {
    const c = cycleFor(r);
    r.cyc = (c && c.flag !== 'mid') ? c : (cliffFor(r) ?? c);
    r.cyc2 = (c && c.flag !== 'mid') ? cliffFor(r) : null;
});

// ── manual research notes ───────────────────────────────────────────────────
// The screener reads numbers. Pending takeovers, expiring contracts, lawsuits
// and accounting problems live in sentences, and three of this week's traps
// were invisible to every column here. notes.json is where those findings get
// written down so the tool stops re-recommending something already ruled out.
let NOTES = {};
try { NOTES = JSON.parse(readFileSync(new URL('./notes.json', import.meta.url), 'utf8')).notes || {}; } catch (_) {}
rows.forEach(r => { r.note = NOTES[r.sym] || null; });

// ── one-line risk verdict ───────────────────────────────────────────────────
// The table has ten numeric columns. This compresses the warnings into a single
// readable phrase so a row can be judged without reading across.
function riskOf(r) {
    const flags = [];
    // A researched finding outranks anything the numbers say.
    if (r.note?.verdict === 'avoid') return { tone: 'bad', text: 'RESEARCHED: ' + r.note.text, all: r.note.detail || r.note.text, researched: true };
    if (r.cyc?.flag === 'EPS↓↓' || r.cyc2?.flag === 'EPS↓↓') flags.push(['sev', 'earnings set to halve']);
    else if (r.cyc?.flag === 'EPS↓' || r.cyc2?.flag === 'EPS↓') flags.push(['sev', 'earnings set to fall']);
    if (r.shCagr != null && r.shCagr >= 5) flags.push(['sev', `share count +${r.shCagr}%/yr (new stock, a stock-paid acquisition, or a recent IPO)`]);
    if (r.accrual) flags.push(['sev', 'profit not cash-backed']);
    if (r.cyc?.flag === 'PEAK?') flags.push(['warn', 'commodity at a peak']);
    if (r.shortPct != null && r.shortPct >= 15) flags.push(['warn', `${r.shortPct.toFixed(0)}% shorted`]);
    if (r.de != null && r.de >= 200) flags.push(['warn', `debt ${(r.de / 100).toFixed(1)}x equity`]);
    if (r.cluster) flags.push(['warn', `crowded: ${r.cluster.n} similar names`]);
    if (r.note?.verdict === 'watch') flags.push(['warn', 'RESEARCHED: ' + r.note.text]);
    if (!flags.length) {
        if (r.cyc?.flag === 'EPS↑') return { tone: 'good', text: 'earnings set to rise' };
        return { tone: 'muted', text: 'nothing flagged — but nothing researched either' };
    }
    const sev = flags.filter(f => f[0] === 'sev');
    const shown = (sev.length ? sev : flags).map(f => f[1]);
    const all = flags.map(f => f[1]).join('\n') + (r.note?.detail ? '\n\n' + r.note.detail : '');
    return { tone: sev.length ? 'bad' : 'warn', text: shown.slice(0, 2).join(' · '), all, researched: !!r.note };
}
rows.forEach(r => { r.risk = riskOf(r); });

// Sector median net margin, so a row's profitability reads RELATIVE at a
// glance — 8% margin is terrible for a bank and heroic for a grocer, and the
// absolute number alone keeps sending the eye to the wrong companies.
{
    const bySec = {};
    for (const r of rows) if (r.margin != null && isFinite(r.margin) && r.sector) (bySec[r.sector] ||= []).push(r.margin);
    const med = {};
    for (const [s, a] of Object.entries(bySec)) { a.sort((x, y) => x - y); med[s] = a[Math.floor(a.length / 2)]; }
    for (const r of rows) r.secMargin = med[r.sector] ?? null;
}

// ── industry-relative score ────────────────────────────────────────────────
// The absolute tests pass at very different rates by sector. P/B under 1.5
// passes for 62% of financial companies and 22% of technology companies, and
// Energy is 5% of the universe but 20% of the top 200 by Total. Part of Total
// measures which industry a company is in.
//
// Rel asks about the same 16 things a different way: does the company rank in
// the better third of its own industry? Both scores stay on the page, because
// each sees something the other cannot. An entire industry can be expensive,
// and only the absolute score notices. A good company in a low-margin
// industry never passes the absolute margin tests, and only Rel notices.
//
// Peers are the company's industry when at least 8 of them report the number,
// and its sector otherwise. Research basis: Asness, Porter and Stevens (2000)
// found value and momentum predict returns better measured against industry
// peers than as raw numbers.
{
    const fin = (r) => /financial services/i.test(r.sector || '') || /REIT/i.test(r.industry || '');
    // [label, value, +1 if higher is better or -1 if lower is, skip for financials, rank needed to pass]
    const REL = [
        ['Earnings yield', r => r.pe > 0 ? 100 / r.pe : null, 1, false, 66.7],
        ['Price to book', r => r.pb > 0 ? r.pb : null, -1, false, 66.7],
        ['Payout', r => r.payout, 1, false, 66.7],
        ['Debt to equity', r => (r.de != null && r.de >= 0) ? r.de : null, -1, true, 66.7],
        ['Return on equity', r => r.roe, 1, false, 66.7],
        ['Free cash flow yield', r => (r.fcf != null && r.marketCap > 0) ? r.fcf / r.marketCap * 100 : null, 1, false, 66.7],
        ['Share count change', r => r.shCagr, -1, false, 66.7],
        ['Return on assets', r => r.roa, 1, false, 66.7],
        ['Gross margin', r => (r.grossM == null || r.grossM === 0 || r.grossM === 100) ? null : r.grossM, 1, true, 66.7],
        ['Operating margin', r => r.opM, 1, false, 66.7],
        ['Current ratio', r => r.currentRatio, 1, true, 66.7],
        ['Earnings growth', r => r.earnG, 1, false, 66.7],
        ['Revenue growth', r => r.revG, 1, false, 66.7],
        ['52-week return (top half)', r => r.w52, 1, false, 50],
        ['52-week return (top third)', r => r.w52, 1, false, 66.7],
        ['Closeness to 52-week high', r => (r.price > 0 && r.high52 > 0) ? r.price / r.high52 * 100 : null, 1, false, 66.7],
    ];
    const MIN_PEERS = 8;
    const cache = new Map();
    const peerVals = (kind, name, i) => {
        const key = kind + '|' + name + '|' + i;
        if (!cache.has(key)) {
            const out = [];
            for (const p of rows) {
                if (p[kind] !== name) continue;
                if (REL[i][3] && fin(p)) continue;
                const v = REL[i][1](p);
                if (v != null && isFinite(v)) out.push(v);
            }
            out.sort((a, b) => a - b);
            cache.set(key, out);
        }
        return cache.get(key);
    };
    // Share of peers with a lower value. Ties count as half.
    const pctOf = (sorted, v) => {
        let below = 0, same = 0;
        for (const x of sorted) { if (x < v) below++; else if (x === v) same++; else break; }
        return (below + same / 2) / sorted.length * 100;
    };
    for (const r of rows) {
        let pass = 0, cov = 0;
        const tip = [];
        REL.forEach(([label, get, dir, notFin, mark], i) => {
            if (notFin && fin(r)) { tip.push('n/a   ' + label + ': not asked of financial companies'); return; }
            const v = get(r);
            if (v == null || !isFinite(v)) { tip.push('n/a   ' + label + ': no data'); return; }
            let peers = r.industry ? peerVals('industry', r.industry, i) : [], where = 'industry';
            if (peers.length < MIN_PEERS) { peers = r.sector ? peerVals('sector', r.sector, i) : []; where = 'sector'; }
            if (peers.length < MIN_PEERS) { tip.push('n/a   ' + label + ': too few peers'); return; }
            const raw = pctOf(peers, v);
            const good = dir > 0 ? raw : 100 - raw;
            const ok = good >= mark;
            cov++; if (ok) pass++;
            tip.push((ok ? 'PASS  ' : 'fail  ') + label + ': better than ' + Math.round(good) + '% of ' + peers.length + ' in its ' + where);
        });
        r.rel = pass; r.relCov = cov; r.relOk = cov >= 9; r.relTip = tip.join('\n');
    }
}

// ── tonight's reading list ──────────────────────────────────────────────────
// The point of a screener is to turn 4,300 companies into a handful worth
// reading about. One name per distinct bet, best-scoring, clean risk first —
// so the top of the page answers "what should I look at?" without scanning.
const themeOf = (r) => {
    const i = (r.industry || '') + ' ' + (r.name || '');
    if (/shipping|marine|tanker/i.test(i)) return 'Shipping';
    if (/gold|silver|precious/i.test(i)) return 'Gold miners';
    if (/oil|gas|petroleum|refin|drilling/i.test(i)) return 'Oil & gas';
    if (/machinery|industrial distribution|tools|specialty industrial/i.test(i)) return 'Industrial machinery';
    if (/bank|insurance|capital markets|credit|mortgage/i.test(i)) return 'Financials';
    if (/semiconductor/i.test(i)) return 'Semiconductors';
    if (/reit|real estate/i.test(i)) return 'Real estate';
    return r.industry || 'Other';
};
const pool = rows.filter(r => r.covOk && r.total >= 13 && r.note?.verdict !== 'avoid');
const seenTheme = new Map();
for (const r of pool) {
    const t = themeOf(r);
    if (!seenTheme.has(t)) seenTheme.set(t, []);
    seenTheme.get(t).push(r);
}
const readingList = [...seenTheme.entries()]
    .map(([theme, list]) => {
        // prefer a name with no severe flag; fall back to the best-scoring
        const clean = list.filter(x => x.risk.tone !== 'bad');
        const pick = (clean.length ? clean : list)[0];
        return { theme, pick, alts: list.length - 1 };
    })
    .sort((a, b) => (a.pick.risk.tone === 'bad') - (b.pick.risk.tone === 'bad') || b.pick.total - a.pick.total)
    .slice(0, 8);

// Merge news scores if fetch-news.mjs has run
let NEWS = {};
try { NEWS = JSON.parse(readFileSync(new URL('./news.json', import.meta.url), 'utf8')); } catch (_) {}
rows.forEach(r => { const n = NEWS[r.sym]; if (n) { r.news = n.score; r.newsTip = n.tip; } });

const slim = rows.map(r => ({
    sym: r.sym, name: r.name, sector: r.sector, industry: r.industry, bucket: r.bucket,
    opM: r.opM ?? null, grossM: (r.grossM === 0 || r.grossM === 100) ? null : (r.grossM ?? null),
    roa: r.roa ?? null, revG: r.revG ?? null, ps: r.ps ?? null,
    fcfY: (r.fcf != null && r.marketCap > 0) ? +(r.fcf / r.marketCap * 100).toFixed(1) : null,
    negEq: r.bvps != null && r.bvps < 0,
    price: r.price, marketCap: r.marketCap, pe: r.pe, fwdPe: r.fwdPe, pb: r.pb,
    margin: r.margin ?? null, secMargin: r.secMargin ?? null,
    divYield: r.divYield, roe: r.roe, de: r.de, evEbitda: r.evEbitda, peg: r.peg,
    w52: r.w52, shortPct: r.shortPct, beta: r.beta,
    v: r.v, q: r.q, m: r.m, total: r.total, cov: r.cov, covOk: r.covOk, mf: r.mf ?? null,
    rel: r.rel, relCov: r.relCov, relOk: r.relOk, relTip: r.relTip,
    fxSuspect: r.fxSuspect ?? false, paysDiv: r.paysDiv ?? false, risk: r.risk,
    style: r.style,
    shCagr: r.shCagr, accrual: r.accrual,
    payout: r.payout ?? null, netBuyback: r.netBuyback ?? null, shSrc: r.shSrc ?? '',
    repurchase: r.repurchase ?? null, repYear: r.repYear ?? null,
    insBuys: r.insBuys ?? null, insSells: r.insSells ?? null, insNetPct: r.insNetPct ?? null,
    vTip: r.vTip, qTip: r.qTip, mTip: r.mTip,
    news: r.news ?? null, newsTip: r.newsTip ?? '',
    cyc: r.cyc, cyc2: r.cyc2,
    cluster: r.cluster,
}));

const html = `<!doctype html>
<html><head><meta charset="utf-8"><title>Value Screener — Real World</title>
<style>
:root { --bg:#16150f; --panel:#1e1c14; --line:#37331f; --ink:#e6e1d3; --muted:#9d9683;
  --accent:#e8b23c; --good:#4aa869; --bad:#d65344; }
* { box-sizing:border-box; }
body { background:var(--bg); color:var(--ink); font-family:Consolas,'Cascadia Mono',monospace; margin:0; padding:18px; font-size:13px; }
.wrap { max-width:1500px; margin:0 auto; }
h1 { font-size:18px; letter-spacing:1px; margin:0 0 4px; }
.sub { color:var(--muted); margin-bottom:12px; }
.controls { display:flex; gap:10px; flex-wrap:wrap; margin-bottom:10px; align-items:center; }
input,select { background:var(--panel); color:var(--ink); border:1px solid var(--line); border-radius:4px; padding:4px 8px; font:inherit; }
table { border-collapse:collapse; width:100%; font-size:12.5px; }
th,td { padding:4px 7px; border-bottom:1px solid var(--line); text-align:right; white-space:nowrap; }
th { color:var(--muted); text-transform:uppercase; font-size:10px; letter-spacing:.5px; cursor:pointer; user-select:none; position:sticky; top:0; background:var(--bg); }
th:hover { color:var(--accent); }
td:nth-child(-n+4),th:nth-child(-n+4) { text-align:left; }
.sc { font-weight:700; cursor:help; }
.cardbox { border:1px solid var(--accent); border-radius:6px; background:var(--panel); padding:10px 12px; margin:10px 0; }
.cardtop { display:flex; justify-content:space-between; align-items:baseline; gap:10px; }
.cardsym { color:var(--accent); font-size:16px; }
#cardclose { background:none; border:1px solid var(--line); color:var(--muted); border-radius:4px; padding:1px 10px; font:inherit; font-size:12px; cursor:pointer; }
.cardwarn { border-left:2px solid #bd8a1e; background:rgba(189,138,30,0.08); padding:6px 9px; margin:6px 0; font-size:12px; color:var(--ink); }
.cardwarn b { color:#bd8a1e; } .cardwarn div { margin-top:3px; }
.cardtable { width:100%; font-size:12px; border-collapse:collapse; }
.cardtable td, .cardtable th { padding:2px 8px; border-bottom:1px solid var(--line); text-align:right; white-space:nowrap; }
.cardtable .l { text-align:left; } .cardtable td.l:last-child { white-space:normal; }
.cardtable td.cardhead { text-align:left; color:var(--accent); font-weight:700; padding-top:9px; border-bottom:1px solid var(--accent); text-transform:uppercase; letter-spacing:.06em; font-size:11px; }
.cardbar { display:inline-block; position:relative; width:110px; height:6px; background:var(--line); border-radius:3px; vertical-align:middle; margin-right:6px; }
.cardmark { position:absolute; top:-3px; width:4px; height:12px; margin-left:-2px; border-radius:2px; background:var(--muted); }
.cardmark.good { background:var(--good); } .cardmark.bad { background:var(--bad); }
.cardbox .good { color:var(--good); } .cardbox .bad { color:var(--bad); } .cardbox .mut { color:var(--muted); }
.cardflags { margin-top:6px; font-size:12px; } .cardflags b { color:var(--bad); }
.cardtestrow { display:flex; gap:22px; flex-wrap:wrap; margin-top:8px; font-size:11px; } .cardtests b { color:var(--ink); display:block; margin-bottom:2px; }
.v { color:#4489c8; } .qq { color:#4aa869; } .mm { color:#bd8a1e; }
.total { color:var(--accent); font-size:14px; }
.num { font-variant-numeric:tabular-nums; }
.thin td { opacity:0.45; }
.styletag { font-size:10px; padding:1px 5px; border-radius:3px; border:1px solid var(--line); }
.banner { background:var(--panel); border:1px solid var(--bad); border-radius:6px; padding:8px 12px; margin-bottom:10px; color:var(--ink); }
.clusterchip { color:var(--bad); font-size:10px; vertical-align:super; cursor:help; }
footer { color:var(--muted); margin-top:18px; font-size:11px; line-height:1.6; border-top:1px solid var(--line); padding-top:10px; }
.count { color:var(--muted); margin-left:auto; }
</style></head><body><div class="wrap">
<h1>VALUE SCREENER <span style="color:var(--muted)">— real world</span></h1>
<div class="sub">${rows.length.toLocaleString()} US common stocks (mega → micro cap) · Value + Quality + Momentum scores · data ${asOf} UTC · <a href="dashboard.html" style="color:var(--accent)">economics monitor →</a></div>
${clusterBanner ? `<div class="banner"><b style="color:var(--bad)">ONE BET, SEVERAL TICKERS:</b> ${clusterBanner}. Names in one industry rise and fall together — treat each group as a single idea, not independent picks.</div>` : ''}
${readingList.length ? `<div style="background:var(--panel);border:1px solid var(--line);border-radius:6px;padding:8px 12px;margin-bottom:10px;">
<div style="color:var(--accent);font-weight:700;margin-bottom:5px;">START HERE — one name per distinct bet, highest scoring, cleanest first</div>
<table style="font-size:12px;"><tbody>
${readingList.map(({ theme, pick, alts }) => `<tr>
  <td data-sym="${pick.sym}" title="Click for the one-page view" style="text-align:left;color:var(--accent);font-weight:700;width:60px;cursor:pointer;">${pick.sym}</td>
  <td style="text-align:left;color:var(--muted);width:170px;">${theme}${alts ? ` <span style="color:var(--line);">+${alts} alike</span>` : ''}</td>
  <td style="text-align:left;width:90px;">${pick.style ? `<span class="styletag" style="color:${pick.style === 'DEEP VALUE' ? '#4489c8' : pick.style === 'COMPOUNDER' ? '#4aa869' : '#bd8a1e'}">${pick.style}</span>` : ''}</td>
  <td style="text-align:left;width:80px;color:var(--muted);">T${pick.total} · P/E ${pick.pe == null ? '—' : pick.pe.toFixed(1)}</td>
  <td style="text-align:left;color:var(--${pick.risk.tone === 'bad' ? 'bad' : pick.risk.tone === 'warn' ? 'accent' : pick.risk.tone === 'good' ? 'good' : 'muted'});">${pick.risk.text}</td>
</tr>`).join('')}
</tbody></table>
<div style="font-size:11px;color:var(--muted);margin-top:5px;">The screener can only read numbers. It cannot see a pending takeover, an expiring licence, or a lawsuit — three of the traps found this week were invisible to every column here. Findings from actual reading go in <span style="color:var(--accent);">notes.json</span>, which overrides these columns and removes ruled-out names from this list${Object.keys(NOTES).length ? ` (${Object.keys(NOTES).length} recorded so far)` : ''}. Treat this as a reading list, not a verdict.</div>
</div>` : ''}
<div id="card"></div>
<div class="controls">
  <input id="q" placeholder="search, or ticker + Enter" title="Type to filter the table. Type an exact ticker and press Enter for the one-page view. Clicking a ticker in the table does the same." style="width:190px">
  <select id="sector"><option value="">All sectors</option>${sectors.map(s => `<option>${s}</option>`).join('')}</select>
  <select id="bucket"><option value="">All caps</option><option>Mega</option><option>Large</option><option>Mid</option><option>Small</option><option>Micro</option></select>
  <select id="style"><option value="">All styles</option><option>DEEP VALUE</option><option>COMPOUNDER</option><option>GARP</option></select>
  <select id="minTotal"><option value="0">Total ≥ 0</option><option value="8">Total ≥ 8</option><option value="10" selected>Total ≥ 10</option><option value="12">Total ≥ 12</option></select>
  <span class="count" id="count"></span>
</div>
<div style="overflow-x:auto;">
<table><thead><tr>
  <th data-k="sym">Ticker</th><th data-k="name">Name</th><th data-k="sector">Sector</th><th data-k="bucket">Cap</th>
  <th data-k="style" title="DEEP VALUE = genuinely cheap on earnings and book. COMPOUNDER = high-quality with momentum, NOT cheap. GARP = growth at a reasonable price. A cheap tanker and an expensive chipmaker should not compete on one number.">Style</th>
  <th data-k="v" title="Value 0-7: earnings yield, P/B, payout (dividend + net buybacks), D/E, ROE, FCF, not diluting">V</th>
  <th data-k="q" title="Quality 0-6: ROA, gross margin, op margin, current ratio, earnings growth, revenue growth. Gross margin / current ratio / D/E not asked of financials.">Q</th>
  <th data-k="m" title="Momentum 0-3: 52w return >0, >10%, near 52w high">M</th>
  <th data-k="total" title="Passes across all tests (max 16). These are fixed cutoffs, the same for every company.">Total</th>
  <th data-k="rel" title="The same 16 measures, asked a different way: does the company rank in the better third of its own industry? Total favours industries that pass fixed cutoffs easily (banks, energy). Rel does not. Hover a cell for each rank. Grey = fewer than 9 measures could be ranked.">Rel</th>
  <th data-k="marketCap">Mkt Cap</th><th data-k="pe">P/E</th><th data-k="fwdPe" title="Price divided by FORECAST earnings for next year">fP/E</th>
  <th data-k="evEbitda">EV/EBITDA</th><th data-k="pb">P/B</th><th data-k="divYield">Div</th>
  <th data-k="payout" title="Dividend yield plus net buybacks, where net buybacks is the yearly fall in share count. Green at 2% or more. Red when the share count grows faster than the dividend pays. Muted = dividend only, no share history. Hover for the parts.">Payout</th>
  <th data-k="de" title="Debt to equity. Green under 0.5x, red above 2x.">D/E</th>
  <th data-k="margin" title="Net profit margin, coloured against the SECTOR MEDIAN — green if above it, red if below. Hover shows the sector's median, because 8% is terrible for a bank and heroic for a grocer.">NetM vs sector</th>
  <th data-k="roe">ROE</th><th data-k="w52">52w</th>
  <th title="Everything flagged on this row, compressed. Red = something serious, amber = worth knowing, green tick = nothing flagged. HOVER for the full plain-language list — the text lives in the tooltip now instead of eating the table.">⚑</th>
  <th title="Cycle context. PEAK?/TROUGH = commodity percentile for Energy/Materials. EPS↓ = analysts expect a big earnings drop — the low P/E is peak-cycle, not cheapness. ACCR = profit not backed by operating cash.">Cycle</th>
  <th data-k="insNetPct" title="Insider net buying, last 6 months. Insider BUYING has real predictive power; selling mostly doesn't.">Ins</th>
  <th data-k="news" title="Crude keyword score of recent headlines (recency-weighted). Top composite scorers only. Hover reads the actual headlines.">News</th>
  <th data-k="shCagr" title="Share count change per year. Negative (green) = net buybacks. Above +5%/yr (red) = the count is growing: new stock, an acquisition paid in shares, or a recent IPO. Hover a cell for its source.">ΔSh/yr</th>
  <th data-k="shortPct" title="Short interest as % of float">Short%</th>
  <th data-k="mf" title="Greenblatt-style rank: cheapest earnings yield + best ROA. 1 = best in universe.">MF#</th>
  <th data-k="cov" title="How many of the 16 tests had data. Rows with fewer than 9 answerable are greyed and sorted below.">Cov</th>
  <th data-k="peg">PEG</th><th data-k="beta">Beta</th>
</tr></thead><tbody id="tb"></tbody></table>
</div>
<footer>
Scores: <b>V</b>alue 0-7 (earnings yield ≥6%, P/B&lt;1.5, returns cash (dividend yield plus net buybacks of 2% or more), debt/equity&lt;1× with positive equity, ROE≥12%, positive free cash flow, not diluting &gt;5%/yr) ·
<b>Q</b>uality 0-6 (ROA≥5%, gross margin≥30%, op margin≥10%, current ratio≥1.2, earnings &amp; revenue growing — margin/liquidity/leverage tests are not asked of banks, insurers or REITs, where they are reporting conventions rather than quality signals) ·
<b>M</b>omentum 0-3 (52w return &gt;0 / &gt;10% / within 10% of high) · MF# = Greenblatt-style cheap+good rank.
"No data" no longer counts as a failed test: Cov shows how many tests were answerable, and thin-data rows (Cov &lt; 9) are greyed and sorted below full-coverage rows.
Share-count change (ΔSh/yr, and the buyback half of Payout) comes from SEC filings over two fiscal years for most US companies, with Yahoo statements as the fallback for foreign filers. The ACCR flag comes from annual statements, fetched for top candidates only.
Factor research finds combined value+quality+momentum portfolios historically beat single-factor picks — that's what Total approximates.
<b>Rel</b> counts how many of the same 16 measures put the company in the better third of its own industry (its sector when the industry has fewer than 8 companies). Total uses fixed cutoffs, so it favours industries that clear them easily. Rel does not, but it cannot tell you when a whole industry is expensive. Read both.
A high score is a research candidate, not a recommendation: always ask WHY it's cheap. Educational tool; not investment advice.
</footer>
</div>
<script>
const DATA = ${JSON.stringify(slim).replace(/</g, '\\u003c')};
let sortK = 'total', sortDir = -1;
const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const fmt = (v, d=1) => v == null || !isFinite(v) ? '—' : (+v).toLocaleString('en-US', {maximumFractionDigits:d, minimumFractionDigits:0});
const cap = (v) => v == null ? '—' : v >= 1e12 ? (v/1e12).toFixed(2)+'T' : v >= 1e9 ? (v/1e9).toFixed(1)+'B' : (v/1e6).toFixed(0)+'M';
function render() {
  const q = document.getElementById('q').value.toLowerCase();
  const sec = document.getElementById('sector').value;
  const bk = document.getElementById('bucket').value;
  const st = document.getElementById('style').value;
  const min = +document.getElementById('minTotal').value;
  let rows = DATA.filter(r => r.total >= min && (!sec || r.sector === sec) && (!bk || r.bucket === bk) && (!st || r.style === st) &&
    (!q || r.sym.toLowerCase().includes(q) || (r.name||'').toLowerCase().includes(q)));
  rows.sort((a,b) => {
    if (sortK === 'total') return sortDir * ((a.covOk - b.covOk) || (a.total - b.total) || ((a.marketCap??0) - (b.marketCap??0)));
    if (sortK === 'rel') return sortDir * ((a.relOk - b.relOk) || (a.rel - b.rel) || (a.total - b.total) || ((a.marketCap??0) - (b.marketCap??0)));
    const av = a[sortK], bv = b[sortK];
    if (typeof av === 'string' || typeof bv === 'string') return sortDir * String(av??'').localeCompare(String(bv??''));
    return sortDir * (((av==null)-(bv==null)) || (av??0) - (bv??0));
  });
  document.getElementById('count').textContent = rows.length.toLocaleString() + ' companies';
  document.getElementById('tb').innerHTML = rows.slice(0, 800).map(r => '<tr' + (r.covOk ? '' : ' class="thin" title="Fewer than 9 of 16 tests had data — the score is not comparable with full-coverage rows"') + '>' +
    '<td data-sym="' + esc(r.sym) + '" title="Click for the one-page view" style="color:var(--accent);font-weight:700;cursor:pointer">' + esc(r.sym) +
    (r.cluster ? '<span class="clusterchip" title="One of ' + r.cluster.n + ' ' + esc(r.cluster.ind) + ' names near the top — these move together; treat the group as ONE bet. Highest-scored of the group: ' + esc(r.cluster.best) + '">×' + r.cluster.n + '</span>' : '') + '</td>' +
    '<td title="' + esc(r.industry || '') + '">' + esc((r.name||'').slice(0,32)) + '</td><td style="color:var(--muted)">' + esc(r.sector||'') + '</td>' +
    '<td style="color:var(--muted)">' + esc(r.bucket) + '</td>' +
    '<td>' + (r.style ? '<span class="styletag" style="color:' + (r.style === 'DEEP VALUE' ? '#4489c8' : r.style === 'COMPOUNDER' ? '#4aa869' : '#bd8a1e') + '">' + r.style + '</span>' : '') +
      (r.fxSuspect ? ' <span class="clusterchip" title="Reports earnings in a foreign currency against a dollar share price, so forward P/E, EV/EBITDA and dividend yield came back several times too low. Those four are blanked rather than shown wrong. Trailing P/E, P/B and ROE are ratios of like-for-like figures and remain trustworthy.">FX</span>' : '') + '</td>' +
    '<td class="sc v" title="' + esc(r.vTip) + '">' + r.v + '</td>' +
    '<td class="sc qq" title="' + esc(r.qTip) + '">' + r.q + '</td>' +
    '<td class="sc mm" title="' + esc(r.mTip) + '">' + r.m + '</td>' +
    '<td class="sc total">' + r.total + '</td>' +
    '<td class="sc" style="font-size:14px;color:' + (r.relOk ? 'var(--ink)' : 'var(--muted)') + '" title="' + esc(r.relTip) + '">' + r.rel + '</td>' +
    '<td class="num">' + cap(r.marketCap) + '</td>' +
    '<td class="num">' + fmt(r.pe) + '</td><td class="num">' + fmt(r.fwdPe) + '</td>' +
    '<td class="num">' + fmt(r.evEbitda) + '</td><td class="num">' + fmt(r.pb,2) + '</td>' +
    '<td class="num">' + (r.divYield ? fmt(r.divYield,2)+'%' : '—') + '</td>' +
    (r.fxSuspect ? '<td>—</td>' : r.payout != null
      ? '<td class="num sc" style="color:' + (r.payout >= 2 ? 'var(--good)' : r.payout < 0 ? 'var(--bad)' : 'var(--ink)') + '" title="Dividend ' + fmt(r.divYield || 0, 2) + '% + net buybacks ' + (r.netBuyback > 0 ? '+' : '') + fmt(r.netBuyback) + '% a year = ' + fmt(r.payout) + '%. Share count from ' + esc(r.shSrc) + '.' + (r.repurchase > 0 ? ' Spent $' + cap(r.repurchase) + ' on repurchases in ' + r.repYear + '.' : '') + (r.netBuyback < 0 ? ' The share count is rising: new stock, an acquisition paid in shares, or a recent IPO.' : '') + '">' + fmt(r.payout) + '%</td>'
      : '<td class="num sc" style="color:var(--muted)" title="Dividend only. No share history for this company, so buybacks are not counted.">' + (r.divYield ? fmt(r.divYield, 2) + '%' : '—') + '</td>') +
    (r.de == null ? '<td>—</td>' : '<td class="num" style="color:' + (r.de <= 50 ? 'var(--good)' : r.de >= 200 ? 'var(--bad)' : 'var(--ink)') + '">' + (r.de/100).toFixed(2) + 'x</td>') +
    (r.margin == null ? '<td>—</td>' : '<td class="num sc" style="color:' + (r.secMargin != null ? (r.margin >= r.secMargin ? 'var(--good)' : 'var(--bad)') : 'var(--ink)') + '" title="' +
        (r.secMargin != null ? esc(r.sector) + ' median ' + fmt(r.secMargin) + '% — this company ' + (r.margin >= r.secMargin ? '+' : '') + fmt(r.margin - r.secMargin) + ' points ' + (r.margin >= r.secMargin ? 'above' : 'below') : 'no sector median') + '">' +
        fmt(r.margin) + '%' + (r.secMargin != null ? ' <span style="opacity:0.65;font-size:10px">(' + (r.margin >= r.secMargin ? '+' : '') + fmt(r.margin - r.secMargin) + ')</span>' : '') + '</td>') +
    '<td class="num">' + fmt(r.roe) + '%</td>' +
    '<td class="num" style="color:' + (r.w52 > 0 ? 'var(--good)' : 'var(--bad)') + '">' + fmt(r.w52) + '%</td>' +
    // Flags, compressed to a chip: severity count with the full plain-language
    // list in the tooltip. The prose column ate half the screen and pushed
    // every actual metric off the right edge.
    (r.risk.tone === 'good' || !r.risk.all ? '<td style="color:var(--good)">✓</td>' :
      '<td class="sc" style="color:var(--' + (r.risk.tone === 'bad' ? 'bad' : 'accent') + ');font-weight:700;white-space:nowrap" title="' + esc(r.risk.all) + '">' +
      (r.risk.tone === 'bad' ? '●' : '◐') + ' ' + (r.risk.all.split('\\n').filter(Boolean).length) + '</td>') +
    ((r.cyc == null && r.cyc2 == null && !r.accrual) ? '<td>—</td>' : '<td class="sc">' +
        (r.cyc ? '<span style="color:var(--' + (r.cyc.tone === 'bad' ? 'bad' : r.cyc.tone === 'good' ? 'good' : 'muted') + ')" title="' + esc(r.cyc.tip) + '">' + r.cyc.flag + '</span>' : '') +
        (r.cyc2 ? ' <span style="color:var(--' + (r.cyc2.tone === 'bad' ? 'bad' : r.cyc2.tone === 'good' ? 'good' : 'muted') + ')" title="' + esc(r.cyc2.tip) + '">' + r.cyc2.flag + '</span>' : '') +
        (r.accrual ? ' <span style="color:var(--bad)" title="Reported profit is not backed by operating cash flow (cash < 80% of net income) — earnings quality warning (Sloan 1996)">ACCR</span>' : '') + '</td>') +
    (r.insNetPct == null || (r.insBuys === 0 && r.insSells === 0) ? '<td>—</td>' : '<td class="num sc" style="color:' + (r.insNetPct > 0 ? 'var(--good)' : r.insNetPct < 0 ? 'var(--bad)' : 'var(--muted)') + '" title="' + r.insBuys + ' insider buys, ' + r.insSells + ' sells in 6 months; net change in insider holdings ' + fmt(r.insNetPct) + '%">' + (r.insNetPct > 0 ? 'buy' : r.insNetPct < 0 ? 'sell' : 'flat') + '</td>') +
    (r.news == null ? '<td>—</td>' : '<td class="num sc" style="color:' + (r.news > 0 ? 'var(--good)' : r.news < 0 ? 'var(--bad)' : 'var(--muted)') + '" title="' + esc(r.newsTip) + '">' + (r.news > 0 ? '+' : '') + r.news + '</td>') +
    (r.shCagr == null ? '<td' + (r.shSrc ? ' class="sc" title="' + esc(r.shSrc) + '"' : '') + '>—</td>' : '<td class="num sc" title="' + esc(r.shSrc) + '" style="color:' + (r.shCagr <= -1 ? 'var(--good)' : r.shCagr >= 5 ? 'var(--bad)' : 'var(--muted)') + '">' + (r.shCagr > 0 ? '+' : '') + fmt(r.shCagr) + '%</td>') +
    '<td class="num">' + fmt(r.shortPct) + '%</td>' +
    '<td class="num">' + (r.mf ?? '—') + '</td>' +
    '<td class="num" style="color:' + (r.covOk ? 'var(--muted)' : 'var(--bad)') + '">' + r.cov + '/16</td>' +
    '<td class="num">' + fmt(r.peg,2) + '</td><td class="num">' + fmt(r.beta,2) + '</td></tr>').join('');
}
document.querySelectorAll('th[data-k]').forEach(th => th.addEventListener('click', () => {
  const k = th.dataset.k;
  const asc = ['sym','name','sector','bucket','mf','style'];
  sortDir = (sortK === k) ? -sortDir : (asc.includes(k) ? 1 : -1);
  sortK = k; render();
}));
['q','sector','bucket','style','minTotal'].forEach(id => document.getElementById(id).addEventListener('input', render));
render();
${CARD_JS}
</script></body></html>`;

writeFileSync(new URL('./screener.html', import.meta.url), html);

// ── monthly snapshot ───────────────────────────────────────────────────────
// One file per month holding every company's inputs, test results and price,
// so the scores can be checked later against what the stocks went on to do.
// The page holds only today's numbers, and testing today's fundamentals
// against past returns runs the experiment backwards.
//
// The first build of a month writes the file. Later builds leave it alone: a
// snapshot records what was known on that date. Companies that delist stay in
// the old files, which keeps the later test from counting survivors only.
// Nothing from notes.json goes in, so the files are safe to publish.
{
    const dir = new URL('./snapshots/', import.meta.url);
    mkdirSync(dir, { recursive: true });
    const ym = new Date().toISOString().slice(0, 7);
    const file = new URL('./screener-' + ym + '.json.gz', dir);
    if (!existsSync(file) && rows.length > 1000) {
        const codes = (tip) => String(tip || '').split('\n').filter(Boolean).map(l => l.startsWith('PASS') ? 1 : l.startsWith('fail') ? 0 : null);
        const labels = (tip) => String(tip || '').split('\n').filter(Boolean).map(l => l.slice(6).split(':')[0]);
        const num = (v) => (v == null || !isFinite(v)) ? null : +(+v).toFixed(3);
        const first = rows[0];
        const snap = {
            takenAt: new Date().toISOString(),
            note: 'Scores and inputs as they stood on takenAt. Test arrays hold 1 = pass, 0 = fail, null = not answerable, in the order given in tests.',
            tests: { v: labels(first.vTip), q: labels(first.qTip), m: labels(first.mTip), rel: labels(first.relTip) },
            rows: rows.map(r => ({
                sym: r.sym, name: r.name, sector: r.sector, industry: r.industry, bucket: r.bucket,
                price: num(r.price), marketCap: r.marketCap ?? null,
                pe: num(r.pe), fwdPe: num(r.fwdPe), pb: num(r.pb), ps: num(r.ps), evEbitda: num(r.evEbitda),
                divYield: num(r.divYield), payout: num(r.payout), shCagr: num(r.shCagr),
                de: num(r.de), roe: num(r.roe), roa: num(r.roa), margin: num(r.margin), grossM: num(r.grossM), opM: num(r.opM),
                currentRatio: num(r.currentRatio), revG: num(r.revG), earnG: num(r.earnG), fcf: r.fcf ?? null,
                w52: num(r.w52), high52: num(r.high52), shortPct: num(r.shortPct), beta: num(r.beta), insNetPct: num(r.insNetPct),
                v: r.v, q: r.q, m: r.m, total: r.total, cov: r.cov, rel: r.rel, relCov: r.relCov,
                style: r.style ?? null, fx: !!r.fxSuspect, accrual: r.accrual ?? null,
                cyc: r.cyc?.flag ?? null, cyc2: r.cyc2?.flag ?? null,
                t: { v: codes(r.vTip), q: codes(r.qTip), m: codes(r.mTip), rel: codes(r.relTip) },
            })),
        };
        const gz = gzipSync(JSON.stringify(snap));
        writeFileSync(file, gz);
        console.log('snapshot written: snapshots/screener-' + ym + '.json.gz, ' + rows.length + ' companies, ' + Math.round(gz.length / 1024) + ' KB');
    }
}
// Top candidates for the news scorer (fetch-news.mjs reads this — keep format)
writeFileSync(new URL('./top-list.json', import.meta.url),
    JSON.stringify(rows.filter(r => r.covOk && r.total >= 9).slice(0, 150).map(r => r.sym)));
// Top candidates for statement history (fetch-fts.mjs): score leaders + best MF ranks
const ftsSet = new Set(rows.filter(r => r.covOk && r.total >= 9).slice(0, 300).map(r => r.sym));
for (const r of mfEligible.slice(0, 300)) ftsSet.add(r.sym);
writeFileSync(new URL('./fts-list.json', import.meta.url), JSON.stringify([...ftsSet]));
console.log(`screener.html written — ${rows.length} companies; Total>=10: ${rows.filter(r => r.total >= 10).length}, >=12: ${rows.filter(r => r.total >= 12).length}; clusters: ${clusters.length ? clusters.map(([i, l]) => `${i} x${l.length}`).join(', ') : 'none'}; MF top: ${mfEligible.slice(0, 5).map(r => r.sym).join(', ')}`);
