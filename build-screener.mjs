// Builds screener.html from data-screener/.
//
// Every company gets two grades from 0 to 100, each the average of its ranks
// against its own industry (50 = the middle of the industry):
//   VALUE:    earnings yield · price to book · EV/EBITDA · free cash flow yield
//   QUALITY:  return on equity · return on assets · operating margin ·
//             gross margin · debt to equity · current ratio
// Beside the grades sit five yes-or-no CHECKS that mean the same in any
// industry: positive free cash flow · dividend plus net buybacks of 2% or
// more · share count not rising over 5% a year · earnings growing · revenue
// growing. They are counted, not averaged into the grades.
//   MOMENTUM (0-3): 52w return >0 · >10% · price within 10% of 52w high
//   MF# = Greenblatt-style rank (earnings yield + ROA).
//
// Some companies are asked different questions:
//   banks, insurers   no EV/EBITDA, free cash flow yield, gross margin, debt
//                     to equity or current ratio
//   REITs             operating cash flow yield in place of earnings yield
//   regulated utilities   no free cash flow measures
//   companies burning cash   no grades. Years of cash left and three checks.
// "No data" is never a fail: the measure is left out of the average.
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

// Check labels, shared by the page and the monthly snapshot.
const CHECKS = [
    'Positive free cash flow',
    'Dividend plus net buybacks of 2% or more',
    'Share count not rising over 5% a year',
    'Earnings growing',
    'Revenue growing',
];
// Asked in place of CHECKS when a company is burning cash.
const SURVIVAL = [
    'Cash for 2 or more years at the current burn',
    'Share count not rising over 5% a year',
    'Revenue growing',
];
const MOMENTUM = ['52w return positive', '52w return > 10%', 'Within 10% of 52w high'];
// "$1.2 billion", or "EUR 1.2 billion" when the company does not report in dollars.
const money = (v, ccy) => {
    if (v == null) return 'an unknown amount';
    const a = Math.abs(v);
    const s = a >= 1e12 ? (a / 1e12).toFixed(2) + ' trillion' : a >= 1e9 ? (a / 1e9).toFixed(1) + ' billion' : (a / 1e6).toFixed(0) + ' million';
    return ((!ccy || ccy === 'USD') ? '$' : ccy + ' ') + s;
};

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
            else { r.shCagr = bb.chgPerYr; r.shSrc = bb.src || ('SEC filings, fiscal ' + bb.y0 + ' to ' + bb.y1); }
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

        // ── which questions this company gets asked ─────────────────────────
        // Statement figures come in the reporting currency and market value in
        // the trading currency. A ratio of the two only means something when
        // the currencies match, and for about 290 foreign companies they do not.
        const sameCcy = !r.finCcy || !r.ccy || r.finCcy === r.ccy;
        r.fcfY = (sameCcy && r.fcf != null && r.marketCap > 0) ? +(r.fcf / r.marketCap * 100).toFixed(2) : null;
        r.ocfY = (sameCcy && r.ocf != null && r.marketCap > 0) ? +(r.ocf / r.marketCap * 100).toFixed(2) : null;
        const isReit = /REIT/i.test(r.industry || '');
        // Regulated utilities borrow to build plant and earn a return the
        // regulator sets, so free cash flow below zero is how the business
        // works, not a warning: 10 of 79 had it above zero.
        const isUtil = /^Utilities - (Regulated|Diversified)/i.test(r.industry || '');
        // Yahoo files exchanges, data vendors and insurance brokers under
        // Financial Services, but they sell services and do not lend or
        // underwrite, so they are asked the standard questions.
        const sellsServices = /^(Financial Data & Stock Exchanges|Insurance Brokers)$/i.test(r.industry || '');
        r.group = isReit ? 'reit' : (isFin && !sellsServices) ? 'financial' : isUtil ? 'utility' : 'standard';
        r.loss = !(r.pe > 0) && ((r.margin != null && r.margin < 0) || (r.roe != null && r.roe < 0) || (r.roa != null && r.roa < 0));
        // Burning cash: the business loses money, running it uses cash, and the
        // cash on hand would run out within ten years. An operating loss counts
        // even when a one-off gain turns the bottom line positive (IonQ shows a
        // P/E of 16 on an operating margin of -306%). With ten years of cash or
        // more, survival is not the question and the company is graded like
        // any other. Banks and insurers are left out because their operating
        // cash flow moves with deposits and claims, not with how the business
        // is doing.
        const losingMoney = r.loss || (r.opM != null && r.opM < 0);
        const usesCash = r.ocf != null ? r.ocf < 0 : (r.fcf != null && r.fcf < 0);
        const yearsOfCash = (r.ocf < 0 && r.cash != null) ? r.cash / -r.ocf : null;
        r.burning = losingMoney && usesCash && r.group !== 'financial' && !(yearsOfCash >= 10);
        r.runway = (r.burning && yearsOfCash != null) ? +yearsOfCash.toFixed(1) : null;
        if (r.burning) {
            r.burnTip = 'Loses money and used ' + money(r.ocf ?? r.fcf, r.finCcy) + ' of cash ' + (r.ocf != null ? 'running the business' : '(free cash flow)') + ' over the last twelve months.'
                + (r.runway != null ? ' Holds ' + money(r.cash, r.finCcy) + ' in cash and short-term investments, which lasts ' + r.runway + ' years at that rate.' : ' Cash on hand is not reported, so the years left cannot be worked out.')
                + ' No value or quality grade: with no profit and no cash coming in, those measures have nothing to rank. Debt is not counted here.';
        }

        // Yes-or-no checks: [label, true|false|null, why it is not asked].
        // These mean the same in any industry, so they are not ranked against
        // peers. null = no data or not asked, and it counts neither way.
        const T = (has, cond) => has ? cond : null;
        const shareCheck = [CHECKS[2], T(r.shCagr != null, r.shCagr <= 5)];
        const checks = r.burning ? [
            [SURVIVAL[0], T(r.runway != null, r.runway >= 2)],
            shareCheck,
            [SURVIVAL[2], T(r.revG != null, r.revG > 0)],
        ] : [
            isUtil ? [CHECKS[0], null, 'not asked of regulated utilities'] : [CHECKS[0], T(r.fcf != null, r.fcf > 0)],
            [CHECKS[1], returnsCash],
            shareCheck,
            [CHECKS[3], T(r.earnG != null, r.earnG > 0)],
            [CHECKS[4], T(r.revG != null, r.revG > 0)],
        ];
        const nearHigh = r.high52 != null && r.price != null ? r.price >= 0.9 * r.high52 : null;
        const mTests = [
            [MOMENTUM[0], T(r.w52 != null, r.w52 > 0)],
            [MOMENTUM[1], T(r.w52 != null, r.w52 > 10)],
            [MOMENTUM[2], nearHigh],
        ];
        const score = (t) => t.filter(x => x[1] === true).length;
        const answerable = (t) => t.filter(x => x[1] !== null).length;
        const codes = (t) => t.map(x => x[1] === null ? null : x[1] ? 1 : 0);
        const tip = (t) => t.map(x => (x[1] === null ? 'n/a   ' : x[1] ? 'PASS  ' : 'fail  ') + x[0] + (x[1] === null ? ': ' + (x[2] || 'no data') : '')).join('\n');
        rows.push({
            ...r, isFin,
            chk: score(checks), chkN: answerable(checks), chkFail: answerable(checks) - score(checks),
            chkTip: tip(checks), chkCodes: codes(checks),
            m: score(mTests), mTip: tip(mTests), mCodes: codes(mTests),
        });
    } catch (_) {}
}
if (warned.length) console.log(`data-quality warnings (${warned.length}): ${warned.slice(0, 12).join(', ')}${warned.length > 12 ? '…' : ''}`);
if (rows.length < 1000) console.log(`*** WARNING: only ${rows.length} rows — universe may have fallen back to S&P 500. Check data-screener/universe.json and failures.json. ***`);

// ── grades against the industry ────────────────────────────────────────────
// A fixed cutoff mostly reports which industry a company is in. The median
// P/E runs from 7 for oil refiners to 43 for chipmakers, so "P/E under 16.7"
// passed most refiners and failed most chipmakers, and none of 334 banks
// passed "return on assets of 5%". Each measure below is ranked against the
// company's own industry instead. A grade is the average of those ranks: 50
// is the middle of the industry and 100 the best in it.
//
// Peers are the industry when at least 8 of its companies report the number,
// and the sector otherwise. A higher minimum was tried and dropped: at 15, a
// quarter of the graded companies (railroads, grocers, hotels) were ranked
// against their whole sector, which brings back the problem the grades are
// here to remove. At 8, 93% are ranked against their own industry on every
// measure. A small group is coarse (one place in a group of 8 is 12 points),
// but a grade averages four to six ranks, so one place moves it 2 or 3 points.
//
// Where zero matters the rank has a floor. A company with no earnings scores
// 0 on earnings yield, and a negative return or margin scores 0 whatever its
// peers did. 84% of biotechnology companies lose money, and losing less than
// your peers is not quality.
//
// The yes-or-no checks stay out of the grades. Averaged in, they moved banks
// from none of the top 200 to 30% of it: a check passes about two times in
// three while a rank averages 50, and banks answer fewer ranked measures.
//
// A grade cannot see a whole industry being expensive. The cheapest third of
// an expensive industry still ranks well, so the page prints the industry's
// median P/E beside each company's own.
//
// Research basis: Asness, Porter and Stevens (2000) found value measures
// predict returns better against industry peers than as raw numbers.
const MIN_PEERS = 8;
const neg = (v) => v != null && v <= 0;
// get: the number to rank. dir: +1 when higher is better. than: wording for
// the hover text. skip: groups not asked. only: the one group asked.
// zero: a reason the company scores 0 without being ranked, or null.
const VALUE = [
    { k: 'ey', label: 'Earnings yield', dir: 1, than: 'cheaper than', skip: ['reit'],
      get: r => r.pe > 0 ? 100 / r.pe : null, zero: r => r.loss ? 'no earnings' : null },
    { k: 'ocfY', label: 'Operating cash flow yield', dir: 1, than: 'cheaper than', only: 'reit',
      get: r => r.ocfY, zero: r => neg(r.ocfY) ? 'operations use cash' : null },
    { k: 'pb', label: 'Price to book', dir: -1, than: 'cheaper than',
      get: r => r.pb > 0 ? r.pb : null },
    { k: 'evEbitda', label: 'EV/EBITDA', dir: -1, than: 'cheaper than', skip: ['financial'],
      get: r => r.evEbitda > 0 ? r.evEbitda : null, zero: r => neg(r.ebitda) ? 'no operating profit before depreciation' : null },
    { k: 'fcfY', label: 'Free cash flow yield', dir: 1, than: 'cheaper than', skip: ['financial', 'reit', 'utility'],
      get: r => r.fcfY, zero: r => neg(r.fcfY) ? 'free cash flow is negative' : null },
];
// Return on equity means nothing when equity is negative, so it is not asked then.
const negEquity = (r) => r.de != null && r.de < 0;
const QUALITY = [
    { k: 'roe', label: 'Return on equity', dir: 1, than: 'better than',
      get: r => negEquity(r) ? null : r.roe, zero: r => (!negEquity(r) && neg(r.roe)) ? 'negative' : null },
    { k: 'roa', label: 'Return on assets', dir: 1, than: 'better than',
      get: r => r.roa, zero: r => neg(r.roa) ? 'negative' : null },
    { k: 'opM', label: 'Operating margin', dir: 1, than: 'better than',
      get: r => r.opM, zero: r => neg(r.opM) ? 'negative' : null },
    { k: 'grossM', label: 'Gross margin', dir: 1, than: 'better than', skip: ['financial', 'reit'],
      get: r => (r.grossM == null || r.grossM === 0 || r.grossM === 100) ? null : r.grossM },
    { k: 'de', label: 'Debt to equity', dir: -1, than: 'less debt than', skip: ['financial', 'reit'],
      get: r => (r.de != null && r.de >= 0) ? r.de : null },
    { k: 'cr', label: 'Current ratio', dir: 1, than: 'better than', skip: ['financial', 'reit'],
      get: r => r.currentRatio },
];
const askedOf = (m, r) => (m.only ? m.only === r.group : true) && !(m.skip || []).includes(r.group);
{
    const cache = new Map();
    // Sorted values of one measure across the companies in an industry or sector that are asked it.
    const peerVals = (kind, name, m) => {
        const key = kind + '|' + name + '|' + m.k;
        if (!cache.has(key)) {
            const out = [];
            for (const p of rows) {
                if (p[kind] !== name || !askedOf(m, p)) continue;
                const v = m.get(p);
                if (v != null && isFinite(v)) out.push(v);
            }
            out.sort((a, b) => a - b);
            cache.set(key, out);
        }
        return cache.get(key);
    };
    const peersFor = (r, m) => {
        let vals = r.industry ? peerVals('industry', r.industry, m) : [], where = 'industry';
        if (vals.length < MIN_PEERS) { vals = r.sector ? peerVals('sector', r.sector, m) : []; where = 'sector'; }
        return vals.length < MIN_PEERS ? null : { vals, where };
    };
    // Share of peers with a lower value. Ties count as half.
    const pctOf = (sorted, v) => {
        let below = 0, same = 0;
        for (const x of sorted) { if (x < v) below++; else if (x === v) same++; else break; }
        return (below + same / 2) / sorted.length * 100;
    };
    // One grade: the average rank over the measures that could be answered.
    // ranks follows the order of the list, with null where a measure was not
    // asked or had no data.
    const grade = (r, list) => {
        let sum = 0, n = 0;
        const tip = [], ranks = [];
        for (const m of list) {
            if (!askedOf(m, r)) { ranks.push(null); continue; }
            const why = m.zero ? m.zero(r) : null;
            if (why) { n++; ranks.push(0); tip.push('  0  ' + m.label + ': ' + why); continue; }
            const v = m.get(r);
            if (v == null || !isFinite(v)) { ranks.push(null); tip.push('n/a  ' + m.label + ': no data'); continue; }
            const peers = peersFor(r, m);
            if (!peers) { ranks.push(null); tip.push('n/a  ' + m.label + ': too few peers'); continue; }
            const raw = pctOf(peers.vals, v);
            const g = Math.round(m.dir > 0 ? raw : 100 - raw);
            n++; sum += g; ranks.push(g);
            tip.push(String(g).padStart(3) + '  ' + m.label + ': ' + m.than + ' ' + g + '% of ' + peers.vals.length + ' in its ' + peers.where);
        }
        return { grade: n >= 2 ? Math.round(sum / n) : null, ranks, tip: tip.join('\n') };
    };
    for (const r of rows) {
        // The industry's median P/E, printed beside the company's own.
        const pePeers = askedOf(VALUE[0], r) ? peersFor(r, VALUE[0]) : null;
        if (pePeers) {
            const medianYield = pePeers.vals[Math.floor(pePeers.vals.length / 2)];
            r.pePeer = 'Median P/E in ' + (pePeers.where === 'industry' ? r.industry : 'the ' + r.sector + ' sector') + ': ' + (100 / medianYield).toFixed(1) + ', across ' + pePeers.vals.length + ' profitable companies';
        }
        if (r.burning) {
            r.val = r.qual = r.avg = null; r.valTip = r.qualTip = '';
            r.valRanks = VALUE.map(() => null); r.qualRanks = QUALITY.map(() => null);
            r.tier = 1;
            continue;
        }
        const v = grade(r, VALUE), q = grade(r, QUALITY);
        r.val = v.grade; r.valTip = v.tip; r.valRanks = v.ranks;
        r.qual = q.grade; r.qualTip = q.tip; r.qualRanks = q.ranks;
        r.avg = (r.val != null && r.qual != null) ? Math.round((r.val + r.qual) / 2) : null;
        // Tier 2: both grades and at least two checks answered. Tier 1: burning
        // cash, shown with years of cash left. Tier 0: too little data to grade.
        r.tier = (r.avg != null && r.chkN >= 2) ? 2 : 0;
    }
}

// Style tags. DEEP VALUE needs both readings: cheap in plain terms (P/E under
// 12, price to book under 1.5) and cheap for its own industry. A P/E of 9 in
// an industry where the typical P/E is 7 does not earn the tag.
for (const r of rows) {
    r.style = (r.val >= 67 && r.pe > 0 && r.pe < 12 && r.pb != null && r.pb < 1.5) ? 'DEEP VALUE'
        : (r.qual >= 80 && r.m >= 2 && r.val != null && r.val < 50) ? 'COMPOUNDER'
        : (r.qual >= 60 && r.peg != null && r.peg > 0 && r.peg < 1.5) ? 'GARP'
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

// Default order: graded companies by the average of the two grades, then the
// cash-burning companies by years of cash left, then rows too thin to grade.
rows.sort((a, b) => (b.tier - a.tier) || ((b.avg ?? -1) - (a.avg ?? -1)) || ((b.runway ?? -1) - (a.runway ?? -1)) || ((b.marketCap || 0) - (a.marketCap || 0)));
const sectors = [...new Set(rows.map(r => r.sector).filter(Boolean))].sort();
const asOf = new Date().toISOString().slice(0, 16).replace('T', ' ');
const capBucket = (c) => c == null ? '' : c >= 200e9 ? 'Mega' : c >= 10e9 ? 'Large' : c >= 2e9 ? 'Mid' : c >= 300e6 ? 'Small' : 'Micro';
rows.forEach(r => r.bucket = capBucket(r.marketCap));

// Concentration: when several top names share one industry, the list is
// showing one bet several times, not several ideas.
const topSlice = rows.filter(r => r.tier === 2 && r.chkFail <= 1).slice(0, 50);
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
    if (r.burning && r.runway != null && r.runway < 1) flags.push(['sev', `under a year of cash left at the current burn (${r.runway} years)`]);
    else if (r.burning) flags.push(['warn', r.runway != null ? `burning cash: ${r.runway} years left at the current burn` : 'burning cash, cash on hand not reported']);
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

// ── tonight's reading list ──────────────────────────────────────────────────
// Average grade a company needs to make the list.
const READ_MIN = 75;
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
const pool = rows.filter(r => r.tier === 2 && r.avg >= READ_MIN && r.chkFail <= 1 && r.note?.verdict !== 'avoid');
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
    .sort((a, b) => (a.pick.risk.tone === 'bad') - (b.pick.risk.tone === 'bad') || b.pick.avg - a.pick.avg)
    .slice(0, 8);

// Merge news scores if fetch-news.mjs has run
let NEWS = {};
try { NEWS = JSON.parse(readFileSync(new URL('./news.json', import.meta.url), 'utf8')); } catch (_) {}
rows.forEach(r => { const n = NEWS[r.sym]; if (n) { r.news = n.score; r.newsTip = n.tip; } });

const slim = rows.map(r => ({
    sym: r.sym, name: r.name, sector: r.sector, industry: r.industry, bucket: r.bucket,
    opM: r.opM ?? null, grossM: (r.grossM === 0 || r.grossM === 100) ? null : (r.grossM ?? null),
    roa: r.roa ?? null, revG: r.revG ?? null, ps: r.ps ?? null,
    fcfY: r.fcfY, ocfY: r.ocfY,
    negEq: r.bvps != null && r.bvps < 0,
    price: r.price, marketCap: r.marketCap, pe: r.pe, fwdPe: r.fwdPe, pb: r.pb, pePeer: r.pePeer ?? '',
    margin: r.margin ?? null, secMargin: r.secMargin ?? null,
    divYield: r.divYield, roe: r.roe, de: r.de, evEbitda: r.evEbitda, peg: r.peg,
    w52: r.w52, shortPct: r.shortPct, beta: r.beta,
    val: r.val, qual: r.qual, avg: r.avg, tier: r.tier, group: r.group,
    chk: r.chk, chkN: r.chkN, chkFail: r.chkFail, m: r.m, mf: r.mf ?? null,
    valTip: r.valTip, qualTip: r.qualTip, chkTip: r.chkTip, mTip: r.mTip,
    burning: r.burning, runway: r.runway, burnTip: r.burnTip ?? '',
    fxSuspect: r.fxSuspect ?? false, paysDiv: r.paysDiv ?? false, risk: r.risk,
    style: r.style,
    shCagr: r.shCagr, accrual: r.accrual,
    payout: r.payout ?? null, netBuyback: r.netBuyback ?? null, shSrc: r.shSrc ?? '',
    repurchase: r.repurchase ?? null, repYear: r.repYear ?? null,
    insBuys: r.insBuys ?? null, insSells: r.insSells ?? null, insNetPct: r.insNetPct ?? null,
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
body { background:var(--bg); color:var(--ink); font-family:Consolas,'Cascadia Mono',monospace; margin:0; padding:0; font-size:13px; }
/* The page itself scrolls sideways, so the scrollbar sits at the bottom of the
   window. .wrap grows to the width of the table. .pin holds everything else at
   the width of the window, so it stays put while the table moves. */
.wrap { width:max-content; min-width:100%; padding:14px 0; }
.pin { position:sticky; left:0; width:calc(100vw - 18px); max-width:1536px; padding:0 18px; }
h1 { font-size:18px; letter-spacing:1px; margin:0 0 4px; }
.sub { color:var(--muted); margin-bottom:12px; }
.controls { display:flex; gap:10px; flex-wrap:wrap; margin-bottom:10px; align-items:center; }
input,select { background:var(--panel); color:var(--ink); border:1px solid var(--line); border-radius:4px; padding:4px 8px; font:inherit; }
table { border-collapse:collapse; width:100%; font-size:12.5px; }
th,td { padding:4px 7px; border-bottom:1px solid var(--line); text-align:right; white-space:nowrap; }
th { color:var(--muted); text-transform:uppercase; font-size:10px; letter-spacing:.5px; cursor:pointer; user-select:none; position:sticky; top:0; background:var(--bg); }
th:hover { color:var(--accent); }
#grid { border-collapse:separate; border-spacing:0; min-width:100%; }
#grid th, #grid td { padding:4px 5px; }
#grid th { vertical-align:bottom; line-height:1.25; z-index:2; }
#grid td:nth-child(-n+3), #grid th:nth-child(-n+3) { text-align:left; }
#grid td:last-child, #grid th:last-child { padding-right:18px; }
/* Ticker and name stay in view while the other columns scroll under them.
   --c1 is the width of the ticker column, measured by freeze() below. */
#grid td:nth-child(-n+2), #grid th:nth-child(-n+2) { position:sticky; background:var(--bg); }
#grid td:nth-child(1), #grid th:nth-child(1) { left:0; padding-left:18px; }
#grid td:nth-child(2), #grid th:nth-child(2) { left:var(--c1, 80px); border-right:1px solid var(--line); }
#grid td:nth-child(-n+2) { z-index:1; }
#grid th:nth-child(-n+2) { z-index:3; }
#grid tbody tr:hover td { background:#262319; }
.tk { color:var(--accent); font-weight:700; cursor:pointer; }
.nm { width:176px; overflow:hidden; text-overflow:ellipsis; }
@media (max-width:760px) { #grid td:nth-child(2), #grid th:nth-child(2) { left:auto; } .nm { width:120px; } }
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
#grid .thin td:nth-child(-n+2) { opacity:1; color:#6f6a5b; } #grid .thin .tk { color:#806a34; }
.styletag { font-size:10px; padding:1px 5px; border-radius:3px; border:1px solid var(--line); }
.banner { background:var(--panel); border:1px solid var(--bad); border-radius:6px; padding:8px 12px; margin-bottom:10px; color:var(--ink); }
.clusterchip { color:var(--bad); font-size:10px; vertical-align:super; cursor:help; }
footer { color:var(--muted); margin-top:18px; font-size:11px; line-height:1.6; border-top:1px solid var(--line); padding-top:10px; }
.count { color:var(--muted); margin-left:auto; }
</style></head><body><div class="wrap"><div class="pin">
<h1>VALUE SCREENER <span style="color:var(--muted)">— real world</span></h1>
<div class="sub">${rows.length.toLocaleString()} US common stocks (mega → micro cap) · value and quality graded against each company's own industry · data ${asOf} UTC · <a href="dashboard.html" style="color:var(--accent)">economics monitor →</a> · <a href="baskets.html" style="color:var(--accent)">baskets →</a></div>
${clusterBanner ? `<div class="banner"><b style="color:var(--bad)">ONE BET, SEVERAL TICKERS:</b> ${clusterBanner}. Names in one industry rise and fall together — treat each group as a single idea, not independent picks.</div>` : ''}
${readingList.length ? `<div style="background:var(--panel);border:1px solid var(--line);border-radius:6px;padding:8px 12px;margin-bottom:10px;">
<div style="color:var(--accent);font-weight:700;margin-bottom:5px;">START HERE — one name per distinct bet, highest average grade, cleanest first</div>
<table style="font-size:12px;"><tbody>
${readingList.map(({ theme, pick, alts }) => `<tr>
  <td data-sym="${pick.sym}" title="Click for the one-page view" style="text-align:left;color:var(--accent);font-weight:700;width:60px;cursor:pointer;">${pick.sym}</td>
  <td style="text-align:left;color:var(--muted);width:170px;">${theme}${alts ? ` <span style="color:var(--line);">+${alts} alike</span>` : ''}</td>
  <td style="text-align:left;width:90px;">${pick.style ? `<span class="styletag" style="color:${pick.style === 'DEEP VALUE' ? '#4489c8' : pick.style === 'COMPOUNDER' ? '#4aa869' : '#bd8a1e'}">${pick.style}</span>` : ''}</td>
  <td style="text-align:left;width:130px;color:var(--muted);" title="Value grade and Quality grade, each 0 to 100 against its own industry">V${pick.val} Q${pick.qual} · P/E ${pick.pe == null ? '—' : pick.pe.toFixed(1)}</td>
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
  <select id="show" title="Avg is the average of the Value and Quality grades. 50 is the middle of an industry."><option value="60" selected>Avg ≥ 60</option><option value="50">Avg ≥ 50</option><option value="70">Avg ≥ 70</option><option value="80">Avg ≥ 80</option><option value="graded">All graded</option><option value="burning">Burning cash</option><option value="all">Everything</option></select>
  <select id="checks" title="How many of the yes-or-no checks a company may fail and still be listed."><option value="9">Any checks</option><option value="1" selected>At most one check failed</option><option value="0">No check failed</option></select>
  <span class="count" id="count"></span>
</div>
</div>
<table id="grid"><thead><tr>
  <th data-k="sym">Ticker</th><th data-k="name" title="Hover a cell for the full name and the industry.">Name</th><th data-k="sector" title="Sector, shortened. Hover a cell for the full sector, the industry and the size class.">Sector</th>
  <th data-k="style" title="DEEP VALUE = cheap in plain terms (P/E under 12, price to book under 1.5) and cheap for its own industry. COMPOUNDER = high quality for its industry with momentum, NOT cheap. GARP = growth at a reasonable price. A cheap tanker and an expensive chipmaker should not compete on one number.">Style</th>
  <th data-k="val" title="Value grade, 0 to 100: the average of the company's ranks inside its own industry on earnings yield, price to book, EV/EBITDA and free cash flow yield. 50 is the middle of the industry. A company with no earnings scores 0 on earnings yield. Banks and insurers are ranked on earnings yield and price to book only. REITs use operating cash flow in place of earnings. Hover a cell for each rank.">Value</th>
  <th data-k="qual" title="Quality grade, 0 to 100: the average of the company's ranks inside its own industry on return on equity, return on assets, operating margin, gross margin, debt to equity and current ratio. A negative return or margin scores 0. Banks, insurers and REITs are ranked on the two returns and operating margin only. Hover a cell for each rank.">Quality</th>
  <th data-k="avg" title="The average of the Value and Quality grades. The table starts sorted on it.">Avg</th>
  <th data-k="chkFail" title="Yes-or-no checks passed, out of those that could be answered: positive free cash flow, dividend plus net buybacks of 2% or more, share count not rising over 5% a year, earnings growing, revenue growing. They mean the same in any industry, so they are counted and not ranked. Companies burning cash get three different checks. Hover a cell for the list. Click to sort by fewest failed.">Checks</th>
  <th data-k="m" title="Momentum 0-3: 52w return >0, >10%, near 52w high">M</th>
  <th title="Everything flagged on this row, as a count. Red = something serious, amber = worth knowing, green tick = nothing flagged. Hover a cell for the full list in plain language.">⚑</th>
  <th title="Cycle context. PEAK?/TROUGH = commodity percentile for Energy/Materials. EPS↓ = analysts expect a big earnings drop, so the low P/E is peak-cycle and not cheapness. ACCR = profit not backed by operating cash.">Cycle</th>
  <th data-k="marketCap">Mkt Cap</th><th data-k="pe" title="Hover a cell for the median P/E of the company's industry. A grade ranks a company against its industry, so it cannot tell you when the whole industry is expensive.">P/E</th><th data-k="fwdPe" title="Price divided by FORECAST earnings for next year">fP/E</th>
  <th data-k="evEbitda">EV/<br>EBITDA</th><th data-k="pb">P/B</th><th data-k="divYield">Div</th>
  <th data-k="netBuyback" title="Net buybacks per year: how fast the share count is falling. +3% means the company retired 3% of its shares a year, after counting the shares it handed to employees. Green at 1% or more. A negative number means the count is growing (red past -5%): new stock, an acquisition paid in shares, or a recent IPO. Hover a cell for the source and the dollars spent.">Net<br>buybacks</th>
  <th data-k="payout" title="Dividend yield plus net buybacks. Green at 2% or more. Red when the share count grows faster than the dividend pays. Muted = dividend only, no share history. Hover for the parts.">Div +<br>buybacks</th>
  <th data-k="de" title="Debt to equity. Green under 0.5x, red above 2x.">D/E</th>
  <th data-k="margin" title="Net profit margin, coloured against the sector median: green above it, red below. Hover a cell for the median and the gap, because 8% is terrible for a bank and heroic for a grocer.">Net<br>margin</th>
  <th data-k="roe">ROE</th><th data-k="w52">52w</th>
  <th data-k="insNetPct" title="Insider net buying, last 6 months. Insider BUYING has real predictive power; selling mostly doesn't.">Ins</th>
  <th data-k="news" title="Crude keyword score of recent headlines (recency-weighted). Top-ranked companies only. Hover reads the actual headlines.">News</th>
  <th data-k="shortPct" title="Short interest as % of float">Short%</th>
  <th data-k="mf" title="Greenblatt-style rank: cheapest earnings yield + best ROA. 1 = best in universe.">MF#</th>
  <th data-k="peg">PEG</th><th data-k="beta">Beta</th>
</tr></thead><tbody id="tb"></tbody></table>
<div class="pin"><footer>
<b>Value</b> and <b>Quality</b> are grades from 0 to 100. Each is the average of the company's ranks inside its own industry: 50 is the middle of the industry and 100 the best in it. Peers are the industry when at least ${MIN_PEERS} of its companies report the number, and the sector otherwise.
Value ranks earnings yield, price to book, EV/EBITDA and free cash flow yield. Quality ranks return on equity, return on assets, operating margin, gross margin, debt to equity and current ratio.
A company with no earnings scores 0 on earnings yield, and a negative return or margin scores 0 whatever its peers did. A measure with no data is left out of the average.<br>
Some companies are asked different questions. Banks and insurers skip EV/EBITDA, free cash flow yield, gross margin, debt to equity and current ratio, which do not mean there what they mean elsewhere. REITs use operating cash flow in place of earnings, because depreciation on buildings makes reported profit too low. Regulated utilities skip the free cash flow measures, because they borrow to build plant by design.<br>
<b>Checks</b> are yes-or-no facts that mean the same in any industry: positive free cash flow · dividend plus net buybacks of 2% or more · share count not rising over 5% a year · earnings growing · revenue growing. They are counted beside the grades and not averaged into them.<br>
<b>Burning cash</b>: a company with no profit whose operations use cash gets no grades. Its row shows how many years the cash on hand lasts at the current burn, and three checks: two or more years of cash, share count not rising over 5% a year, revenue growing. That says whether the company can keep going, not whether it is cheap.<br>
<b>M</b>omentum 0-3 (52w return &gt;0 / &gt;10% / within 10% of high) · MF# = Greenblatt-style cheap+good rank.
A grade cannot tell you when a whole industry is expensive: the cheapest third of an expensive industry still ranks well. Hover a P/E for the industry's median.<br>
Share-count change (Net buybacks, and the buyback half of Div + buybacks) comes from SEC filings for US companies and most foreign ones, with Yahoo statements as the fallback. The ACCR flag comes from annual statements, fetched for top-ranked companies only.
Rows with too little data to grade are greyed and sorted last.
A high grade is a research candidate, not a recommendation: always ask WHY it's cheap. Educational tool; not investment advice.
</footer></div>
</div>
<script>
const DATA = ${JSON.stringify(slim).replace(/</g, '\\u003c')};
let sortK = 'avg', sortDir = -1;
const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const fmt = (v, d=1) => v == null || !isFinite(v) ? '—' : (+v).toLocaleString('en-US', {maximumFractionDigits:d, minimumFractionDigits:0});
const cap = (v) => v == null ? '—' : v >= 1e12 ? (v/1e12).toFixed(2)+'T' : v >= 1e9 ? (v/1e9).toFixed(1)+'B' : (v/1e6).toFixed(0)+'M';
// Grade colour: green in the best third of the industry, red in the worst third.
const gcol = (g) => g == null ? 'var(--muted)' : g >= 67 ? 'var(--good)' : g <= 33 ? 'var(--bad)' : 'var(--ink)';
// Short sector names for the table. The cell tooltip and the filter keep the full name.
const SECT = { 'Financial Services':'Financials', 'Consumer Cyclical':'Cons Cycl', 'Consumer Defensive':'Cons Def', 'Communication Services':'Comm Svcs', 'Basic Materials':'Materials' };
function render() {
  const q = document.getElementById('q').value.toLowerCase();
  const sec = document.getElementById('sector').value;
  const bk = document.getElementById('bucket').value;
  const st = document.getElementById('style').value;
  const show = document.getElementById('show').value;
  const maxFail = +document.getElementById('checks').value;
  let rows = DATA.filter(r => (!sec || r.sector === sec) && (!bk || r.bucket === bk) && (!st || r.style === st) &&
    (!q || r.sym.toLowerCase().includes(q) || (r.name||'').toLowerCase().includes(q)));
  // A search lists every match. The grade and check filters apply to the unsearched table only.
  if (!q) rows = rows.filter(r => {
    if (show === 'all') return true;
    if (show === 'burning') return r.burning;
    if (r.tier !== 2 || r.chkFail > maxFail) return false;
    return show === 'graded' || r.avg >= +show;
  });
  rows.sort((a,b) => {
    if (sortK === 'avg') return sortDir * ((a.tier - b.tier) || ((a.avg ?? -1) - (b.avg ?? -1)) || ((a.runway ?? -1) - (b.runway ?? -1)) || ((a.marketCap??0) - (b.marketCap??0)));
    const av = a[sortK], bv = b[sortK];
    if ((av == null) !== (bv == null)) return av == null ? 1 : -1;      // blanks last in either direction
    if (typeof av === 'string' || typeof bv === 'string') return sortDir * String(av??'').localeCompare(String(bv??''));
    return (sortDir * ((av??0) - (bv??0))) || ((b.marketCap??0) - (a.marketCap??0));
  });
  document.getElementById('count').textContent = rows.length.toLocaleString() + ' companies';
  document.getElementById('tb').innerHTML = rows.slice(0, 800).map(r => '<tr' + (r.tier === 0 ? ' class="thin" title="Too little data to grade this company"' : '') + '>' +
    '<td data-sym="' + esc(r.sym) + '" title="Click for the one-page view" class="tk">' + esc(r.sym) +
    (r.cluster ? '<span class="clusterchip" title="One of ' + r.cluster.n + ' ' + esc(r.cluster.ind) + ' names near the top — these move together; treat the group as ONE bet. Highest-ranked of the group: ' + esc(r.cluster.best) + '">×' + r.cluster.n + '</span>' : '') + '</td>' +
    '<td title="' + esc((r.name || '') + ' · ' + (r.industry || '')) + '"><div class="nm">' + esc(r.name || '') + '</div></td>' +
    '<td style="color:var(--muted)" title="' + esc((r.sector || '') + ' · ' + (r.industry || '') + ' · ' + r.bucket + ' cap') + '">' + esc(SECT[r.sector] || r.sector || '') + '</td>' +
    '<td>' + (r.style ? '<span class="styletag" style="color:' + (r.style === 'DEEP VALUE' ? '#4489c8' : r.style === 'COMPOUNDER' ? '#4aa869' : '#bd8a1e') + '">' + r.style + '</span>' : '') +
      (r.fxSuspect ? ' <span class="clusterchip" title="Reports earnings in a foreign currency against a dollar share price, so forward P/E, EV/EBITDA and dividend yield came back several times too low. Those four are blanked rather than shown wrong. Trailing P/E, P/B and ROE are ratios of like-for-like figures and remain trustworthy.">FX</span>' : '') + '</td>' +
    (r.burning
      ? '<td colspan="3" class="sc" style="color:' + (r.runway == null ? 'var(--muted)' : r.runway < 1 ? 'var(--bad)' : r.runway < 2 ? 'var(--accent)' : 'var(--ink)') + '" title="' + esc(r.burnTip) + '">burning · ' + (r.runway == null ? 'unknown' : fmt(r.runway) + ' yrs') + '</td>'
      : '<td class="sc" style="color:' + gcol(r.val) + '" title="' + esc(r.valTip) + '">' + (r.val ?? '—') + '</td>' +
        '<td class="sc" style="color:' + gcol(r.qual) + '" title="' + esc(r.qualTip) + '">' + (r.qual ?? '—') + '</td>' +
        '<td class="sc total">' + (r.avg ?? '—') + '</td>') +
    '<td class="sc" style="color:' + (r.chkN === 0 ? 'var(--muted)' : r.chkFail === 0 ? 'var(--good)' : r.chkFail >= 2 ? 'var(--bad)' : 'var(--ink)') + '" title="' + esc(r.chkTip) + '">' + r.chk + '/' + r.chkN + '</td>' +
    '<td class="sc mm" title="' + esc(r.mTip) + '">' + r.m + '</td>' +
    // Flags as a count, with the full list in the tooltip. They sit beside the
    // grades because they say whether a good grade can be trusted.
    (r.risk.tone === 'good' || !r.risk.all ? '<td style="color:var(--good)">✓</td>' :
      '<td class="sc" style="color:var(--' + (r.risk.tone === 'bad' ? 'bad' : 'accent') + ');font-weight:700;white-space:nowrap" title="' + esc(r.risk.all) + '">' +
      (r.risk.tone === 'bad' ? '●' : '◐') + ' ' + (r.risk.all.split('\\n').filter(Boolean).length) + '</td>') +
    ((r.cyc == null && r.cyc2 == null && !r.accrual) ? '<td>—</td>' : '<td class="sc">' +
        (r.cyc ? '<span style="color:var(--' + (r.cyc.tone === 'bad' ? 'bad' : r.cyc.tone === 'good' ? 'good' : 'muted') + ')" title="' + esc(r.cyc.tip) + '">' + r.cyc.flag + '</span>' : '') +
        (r.cyc2 ? ' <span style="color:var(--' + (r.cyc2.tone === 'bad' ? 'bad' : r.cyc2.tone === 'good' ? 'good' : 'muted') + ')" title="' + esc(r.cyc2.tip) + '">' + r.cyc2.flag + '</span>' : '') +
        (r.accrual ? ' <span style="color:var(--bad)" title="Reported profit is not backed by operating cash flow (cash < 80% of net income) — earnings quality warning (Sloan 1996)">ACCR</span>' : '') + '</td>') +
    '<td class="num">' + cap(r.marketCap) + '</td>' +
    '<td class="num' + (r.pePeer ? ' sc" title="' + esc(r.pePeer) : '') + '">' + fmt(r.pe) + '</td><td class="num">' + fmt(r.fwdPe) + '</td>' +
    '<td class="num">' + fmt(r.evEbitda) + '</td><td class="num">' + fmt(r.pb,2) + '</td>' +
    '<td class="num">' + (r.divYield ? fmt(r.divYield,2)+'%' : '—') + '</td>' +
    (r.netBuyback == null ? '<td class="sc" title="' + esc(r.shSrc || 'No share count for this company in SEC filings or Yahoo statements.') + '">—</td>'
      : '<td class="num sc" style="color:' + (r.netBuyback >= 1 ? 'var(--good)' : r.netBuyback <= -5 ? 'var(--bad)' : 'var(--muted)') + '" title="Share count ' + (r.shCagr > 0 ? 'rising ' + fmt(r.shCagr) : r.shCagr < 0 ? 'falling ' + fmt(-r.shCagr) : 'flat, 0') + '% a year. ' + esc(r.shSrc) + '.' + (r.repurchase > 0 ? ' Spent $' + cap(r.repurchase) + ' on repurchases in ' + r.repYear + '.' : '') + (r.netBuyback <= -5 ? ' A count rising this fast means new stock, an acquisition paid in shares, or a recent IPO.' : '') + '">' + (r.netBuyback > 0 ? '+' : '') + fmt(r.netBuyback) + '%</td>') +
    (r.fxSuspect ? '<td>—</td>' : r.payout != null
      ? '<td class="num sc" style="color:' + (r.payout >= 2 ? 'var(--good)' : r.payout < 0 ? 'var(--bad)' : 'var(--ink)') + '" title="Dividend ' + fmt(r.divYield || 0, 2) + '% + net buybacks ' + (r.netBuyback > 0 ? '+' : '') + fmt(r.netBuyback) + '% a year = ' + fmt(r.payout) + '%.' + (r.netBuyback < 0 ? ' The share count is rising, which takes away from what the dividend pays.' : '') + '">' + fmt(r.payout) + '%</td>'
      : '<td class="num sc" style="color:var(--muted)" title="Dividend only. No share history for this company, so buybacks are not counted.">' + (r.divYield ? fmt(r.divYield, 2) + '%' : '—') + '</td>') +
    (r.de == null ? '<td>—</td>' : '<td class="num" style="color:' + (r.de <= 50 ? 'var(--good)' : r.de >= 200 ? 'var(--bad)' : 'var(--ink)') + '">' + (r.de/100).toFixed(2) + 'x</td>') +
    (r.margin == null ? '<td>—</td>' : '<td class="num sc" style="color:' + (r.secMargin != null ? (r.margin >= r.secMargin ? 'var(--good)' : 'var(--bad)') : 'var(--ink)') + '" title="' +
        (r.secMargin != null ? esc(r.sector) + ' median ' + fmt(r.secMargin) + '% — this company ' + (r.margin >= r.secMargin ? '+' : '') + fmt(r.margin - r.secMargin) + ' points ' + (r.margin >= r.secMargin ? 'above' : 'below') : 'no sector median') + '">' +
        fmt(r.margin) + '%</td>') +
    '<td class="num">' + fmt(r.roe) + '%</td>' +
    '<td class="num" style="color:' + (r.w52 > 0 ? 'var(--good)' : 'var(--bad)') + '">' + fmt(r.w52) + '%</td>' +
    (r.insNetPct == null || (r.insBuys === 0 && r.insSells === 0) ? '<td>—</td>' : '<td class="num sc" style="color:' + (r.insNetPct > 0 ? 'var(--good)' : r.insNetPct < 0 ? 'var(--bad)' : 'var(--muted)') + '" title="' + r.insBuys + ' insider buys, ' + r.insSells + ' sells in 6 months; net change in insider holdings ' + fmt(r.insNetPct) + '%">' + (r.insNetPct > 0 ? 'buy' : r.insNetPct < 0 ? 'sell' : 'flat') + '</td>') +
    (r.news == null ? '<td>—</td>' : '<td class="num sc" style="color:' + (r.news > 0 ? 'var(--good)' : r.news < 0 ? 'var(--bad)' : 'var(--muted)') + '" title="' + esc(r.newsTip) + '">' + (r.news > 0 ? '+' : '') + r.news + '</td>') +
    '<td class="num">' + fmt(r.shortPct) + '%</td>' +
    '<td class="num">' + (r.mf ?? '—') + '</td>' +
    '<td class="num">' + fmt(r.peg,2) + '</td><td class="num">' + fmt(r.beta,2) + '</td></tr>').join('');
  freeze();
}
// Tell the stylesheet how wide the ticker column came out, so the name column
// stays in view right beside it.
function freeze() {
  const w = document.querySelector('#grid th').getBoundingClientRect().width;
  document.documentElement.style.setProperty('--c1', Math.floor(w) + 'px');
}
window.addEventListener('resize', freeze);
document.querySelectorAll('th[data-k]').forEach(th => th.addEventListener('click', () => {
  const k = th.dataset.k;
  const asc = ['sym','name','sector','mf','style','chkFail'];
  sortDir = (sortK === k) ? -sortDir : (asc.includes(k) ? 1 : -1);
  sortK = k; render();
}));
['q','sector','bucket','style','show','checks'].forEach(id => document.getElementById(id).addEventListener('input', render));
render();
${CARD_JS}
</script></body></html>`;

writeFileSync(new URL('./screener.html', import.meta.url), html);

// ── monthly snapshot ───────────────────────────────────────────────────────
// One file per month holding every company's inputs, grades and price, so the
// grades can be checked later against what the stocks went on to do. The page
// holds only today's numbers, and testing today's fundamentals against past
// returns runs the experiment backwards.
//
// The first build of a month writes the file. Later builds leave it alone: a
// snapshot records what was known on that date. Companies that delist stay in
// the old files, which keeps the later test from counting survivors only.
// Nothing from notes.json goes in, so the files are safe to publish.
//
// The raw inputs are all here, so any other scoring rule can be worked out
// from an old file, including the fixed cutoffs this page used before.
{
    const dir = new URL('./snapshots/', import.meta.url);
    mkdirSync(dir, { recursive: true });
    const ym = new Date().toISOString().slice(0, 7);
    const file = new URL('./screener-' + ym + '.json.gz', dir);
    if (!existsSync(file) && rows.length > 1000) {
        const num = (v) => (v == null || !isFinite(v)) ? null : +(+v).toFixed(3);
        const snap = {
            takenAt: new Date().toISOString(),
            format: 2,
            note: 'Grades and inputs as they stood on takenAt. val and qual run 0 to 100 and are the average of the ranks in g.v and g.q, which follow the order of tests.value and tests.quality (null = not asked or no data). c holds the checks: 1 = pass, 0 = fail, null = not answerable, in the order of tests.checks, or of tests.survival when burning is true. m follows tests.momentum. Money fields (fcf, ocf, cash, debt, ebitda) are in finCcy.',
            tests: { value: VALUE.map(m => m.label), quality: QUALITY.map(m => m.label), checks: CHECKS, survival: SURVIVAL, momentum: MOMENTUM, minPeers: MIN_PEERS },
            rows: rows.map(r => ({
                sym: r.sym, name: r.name, sector: r.sector, industry: r.industry, bucket: r.bucket, group: r.group,
                price: num(r.price), marketCap: r.marketCap ?? null,
                pe: num(r.pe), fwdPe: num(r.fwdPe), pb: num(r.pb), ps: num(r.ps), evEbitda: num(r.evEbitda),
                divYield: num(r.divYield), payout: num(r.payout), shCagr: num(r.shCagr),
                de: num(r.de), roe: num(r.roe), roa: num(r.roa), margin: num(r.margin), grossM: num(r.grossM), opM: num(r.opM),
                currentRatio: num(r.currentRatio), revG: num(r.revG), earnG: num(r.earnG),
                fcf: r.fcf ?? null, ocf: r.ocf ?? null, cash: r.cash ?? null, debt: r.debt ?? null, ebitda: r.ebitda ?? null, finCcy: r.finCcy ?? null,
                fcfY: num(r.fcfY), ocfY: num(r.ocfY),
                w52: num(r.w52), high52: num(r.high52), shortPct: num(r.shortPct), beta: num(r.beta), insNetPct: num(r.insNetPct),
                val: r.val, qual: r.qual, avg: r.avg, chk: r.chk, chkN: r.chkN, m: r.m, tier: r.tier,
                burning: !!r.burning, runway: r.runway ?? null,
                style: r.style || null, fx: !!r.fxSuspect, accrual: r.accrual ?? null,
                cyc: r.cyc?.flag ?? null, cyc2: r.cyc2?.flag ?? null,
                g: { v: r.valRanks, q: r.qualRanks }, c: r.chkCodes, mt: r.mCodes,
            })),
        };
        const gz = gzipSync(JSON.stringify(snap));
        writeFileSync(file, gz);
        console.log('snapshot written: snapshots/screener-' + ym + '.json.gz, ' + rows.length + ' companies, ' + Math.round(gz.length / 1024) + ' KB');
    }
}
// Cleaned rows for the Baskets page (build-baskets.mjs reads this).
writeFileSync(new URL('./screener-rows.json', import.meta.url), JSON.stringify({ builtAt: new Date().toISOString(), rows: rows.map(r => ({
    sym: r.sym, name: r.longName || r.name, listName: r.name, country: r.country ?? null, sector: r.sector, industry: r.industry, group: r.group,
    price: r.price, marketCap: r.marketCap ?? null, ccy: r.ccy ?? null, finCcy: r.finCcy ?? null,
    pe: r.pe ?? null, fwdPe: r.fwdPe ?? null, pb: r.pb ?? null, divYield: r.divYield ?? null,
    roe: r.roe ?? null, roa: r.roa ?? null, de: r.de ?? null, grossM: r.grossM ?? null, opM: r.opM ?? null,
    margin: r.margin ?? null, cash: r.cash ?? null, debt: r.debt ?? null, ebitda: r.ebitda ?? null, w52: r.w52 ?? null, beta: r.beta ?? null,
    shCagr: r.shCagr ?? null,
    val: r.val ?? null, qual: r.qual ?? null, mf: r.mf ?? null, burning: !!r.burning, risk: r.risk,
})) }));
// Top-ranked companies for the news scorer (fetch-news.mjs reads this — keep format)
const leaders = rows.filter(r => r.tier === 2 && r.chkFail <= 1);
writeFileSync(new URL('./top-list.json', import.meta.url), JSON.stringify(leaders.slice(0, 150).map(r => r.sym)));
// Statement history (fetch-fts.mjs): the grade leaders, the best MF ranks, and
// large companies with no share count in the SEC file (Visa and Berkshire
// report one count per share class and no total).
const ftsSet = new Set(leaders.slice(0, 300).map(r => r.sym));
for (const r of mfEligible.slice(0, 300)) ftsSet.add(r.sym);
for (const r of rows) if ((r.marketCap || 0) >= 10e9 && !BUYBACKS[normSym(r.sym)]) ftsSet.add(r.sym);
writeFileSync(new URL('./fts-list.json', import.meta.url), JSON.stringify([...ftsSet]));
{
    const graded = rows.filter(r => r.tier === 2);
    console.log(`screener.html written — ${rows.length} companies: ${graded.length} graded, ${rows.filter(r => r.tier === 1).length} burning cash, ${rows.filter(r => r.tier === 0).length} too thin to grade; `
        + `Avg>=60: ${graded.filter(r => r.avg >= 60).length}, of which at most one check failed: ${graded.filter(r => r.avg >= 60 && r.chkFail <= 1).length}; `
        + `clusters: ${clusters.length ? clusters.map(([i, l]) => `${i} x${l.length}`).join(', ') : 'none'}; MF top: ${mfEligible.slice(0, 5).map(r => r.sym).join(', ')}`);
}
