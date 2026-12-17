// Turns the fetched files into one list of companies with every figure in
// dollars, then applies a basket's rule to it. No network, no page.
import { readJson, fileFor } from './yahoo-pool.mjs';
import { DEVELOPED, nameKey, mainlandChinese, PART_OWNERS } from './basket-rules.mjs';
import { yearsPaid, fiveYearGrowth } from './dividend-record.mjs';

const at = (p) => new URL(p, import.meta.url);
const CASH_DIR = at('./data-cashflow/'), DIV_DIR = at('./data-dividends/');
const MAX_PART = 15, MAX_DEBT = 10;     // points of yield that dividends, buybacks and debt repaid may each add
// Where companies that are American in every other way register.
const REGISTERED_ABROAD = new Set([...DEVELOPED, 'Cayman Islands', 'Puerto Rico', 'Panama', 'Bahamas']);
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const round = (v, d = 2) => v == null || !isFinite(v) ? null : +v.toFixed(d);

export function loadCompanies() {
    const us = readJson(at('./screener-rows.json')), fo = readJson(at('./foreign.json'));
    const fx = readJson(at('./fx.json'), { rates: { USD: 1 } }).rates;
    const sec = readJson(at('./buybacks.json'), {}).bySym || {};
    const secKey = (s) => s.toUpperCase().replace(/[^A-Z0-9]/g, '');
    const out = [], alias = new Map();          // alias: a listing we dropped -> the one we kept
    const homeByName = new Map((fo?.rows || []).map(r => [nameKey(r.name), r]));

    // ── US-listed ───────────────────────────────────────────────────────────
    const kept = new Map();
    let emerging = 0;
    for (const r of [...(us?.rows || [])].sort((a, b) => a.sym.length - b.sym.length || a.sym.localeCompare(b.sym))) {
        if (!(r.marketCap > 0)) continue;
        const key = nameKey(r.name), home = homeByName.get(key);
        let from = null;
        if (r.country === 'United States' || r.country == null) from = 'us';
        else if (home) { home.usListing ??= r.sym; alias.set(r.sym, home.sym); continue; }      // held through its home listing
        else if (REGISTERED_ABROAD.has(r.country)) {
            // Accenture and Medtronic are Irish on paper. They report in dollars
            // under US accounting rules and trade only in the US, so they count
            // as American. Spotify (reports in euros) does not.
            const src = sec[secKey(r.sym)]?.src || '';
            from = (r.finCcy === 'USD' && /average|balance sheet/.test(src)) ? 'us' : DEVELOPED.has(r.country) ? 'foreign' : null;
        }
        if (!from || (from === 'foreign' && mainlandChinese(r))) { emerging++; continue; }
        // Alphabet has two share classes, each listed with the whole company's value.
        const twin = kept.get(key);
        if (twin && twin.industry === r.industry && Math.max(twin.capUsd, r.marketCap) / Math.min(twin.capUsd, r.marketCap) < 1.5) { alias.set(r.sym, twin.sym); continue; }
        const c = { ...r, from, capUsd: r.marketCap, priceUsd: r.price, ccy: 'USD', listedIn: 'United States' };
        kept.set(key, c); out.push(c);
    }

    // ── foreign home listings ───────────────────────────────────────────────
    for (const r of fo?.rows || []) {
        const c = { ...r, from: 'foreign', listedIn: r.market };
        if (mainlandChinese(c)) { emerging++; continue; }
        // London and Tel Aviv quote in hundredths while book value is in whole
        // units, so price to book arrives 100 times too high.
        if (c.minor && c.pb != null) c.pb /= 100;
        // When the accounts are in another currency, Yahoo converts book value
        // for most markets but not for Stockholm or Tel Aviv. Equity worked out
        // from debt and the debt-to-equity ratio settles it (checked on 278
        // companies). Banks have no such ratio, so theirs is taken as given.
        if (c.finCcy !== c.ccy) {
            const equity = c.de > 5 && c.debt > 0 && fx[c.finCcy] ? c.debt / (c.de / 100) * fx[c.finCcy] : null;
            c.pb = equity ? c.capUsd / equity : ['SEK', 'ILS'].includes(c.ccy) ? null : c.pb;
        }
        if (c.finCcy !== c.ccy && c.fwdPe > 0 && c.pe > 0 && (c.fwdPe / c.pe > 3 || c.fwdPe / c.pe < 1 / 3)) c.fwdPe = null;
        out.push(c);
    }

    for (const c of out) {
        c.notes = []; c.bad = null;
        if (c.pb != null && !(c.pb > 0 && c.pb < 200)) c.pb = null;
        if (c.pe != null && !(c.pe > 0)) c.pe = null;
        // Profit or loss over the last year. Yahoo leaves the P/E off some
        // profitable companies (Tokio Marine), so a blank P/E alone is not a loss.
        c.profit = c.pe > 0 ? 1 : c.margin || c.roe || c.roa || null;
        const rate = fx[c.finCcy ?? c.ccy] ?? null;
        const usd = (v) => v == null || rate == null ? null : v * rate;
        const cap = c.capUsd, part = (v) => v == null ? null : v / cap * 100;
        const debt = usd(c.debt) ?? 0, cash = usd(c.cash);
        c.evUsd = cash == null ? null : cap + debt - cash;

        const s = readJson(fileFor(CASH_DIR, c.sym));
        const old = s?.end && (Date.now() - Date.parse(s.end)) > 460 * 86400e3;
        const st = s?.ocf != null && !old && rate != null ? s : null;
        c.stmtEnd = st?.end ?? null; c.stmtBasis = st?.basis ?? null;
        c.ocfUsd = usd(st?.ocf); c.fcfUsd = usd(st?.fcf ?? (st?.ocf != null && st?.capex != null ? st.ocf - Math.abs(st.capex) : null));

        // Enterprise value far below market value means a pile of cash, usually
        // customers' money at a broker or health insurer. Dividing by what is
        // left gives a huge yield that means nothing.
        const evOk = c.evUsd != null && c.evUsd >= 0.25 * cap;
        c.fcfEv = evOk && c.fcfUsd != null ? round(c.fcfUsd / c.evUsd * 100) : null;
        c.ocfEv = evOk && c.ocfUsd != null && c.sector !== 'Financial Services' ? round(c.ocfUsd / c.evUsd * 100) : null;
        if (c.fcfUsd > 0 && c.evUsd != null && !evOk) c.badCash = 'cash is over three quarters of its market value plus debt, so the cash flow yield means nothing';
        if (c.fcfEv > 40) { c.badCash = `a free cash flow yield of ${Math.round(c.fcfEv)}% is almost certainly a data error or a one-off`; c.fcfEv = null; }

        // Dividends two ways: cash paid over the year, and the quoted yield.
        // A large gap is a special dividend, a cut, or an error. Keep the smaller.
        const paid = st ? part(Math.abs(usd(st.dividends) ?? 0)) : null, quoted = c.divYield ?? null;
        let div = paid && quoted ? (Math.abs(paid - quoted) > 4 ? Math.min(paid, quoted) : quoted) : (quoted || paid || 0);
        if (paid && quoted && Math.abs(paid - quoted) > 4) c.notes.push(`dividend yield is ${quoted.toFixed(1)}% as quoted and ${paid.toFixed(1)}% by cash paid, smaller one used`);
        if (div > 25) { c.notes.push(`quoted dividend yield of ${div.toFixed(0)}% ignored`); div = 0; }
        c.divY = round(div);
        c.divCover = c.fcfUsd != null && div > 0 && c.sector !== 'Financial Services' ? round(c.fcfUsd / (div / 100 * cap), 1) : null;

        // Buybacks in dollars, minus new shares sold. Shares handed to staff do
        // not appear here, which is why the share count is checked as well.
        const buy = st ? part(Math.abs(usd(st.repurchased) ?? 0) - Math.max(0, usd(st.issued) ?? 0)) : null;
        c.buyY = buy == null ? null : round(clamp(buy, -100, 100));
        // Mortgage REITs borrow and repay all year, as banks do.
        const fin = c.sector === 'Financial Services' || /mortgage/i.test(c.industry || '');
        const netRepaid = !st ? null : st.netDebt != null ? -usd(st.netDebt) : (st.debtRepaid != null || st.debtRaised != null) ? Math.abs(usd(st.debtRepaid) ?? 0) - Math.abs(usd(st.debtRaised) ?? 0) : 0;
        c.debtY = fin || netRepaid == null ? null : round(clamp(part(netRepaid), -100, 100));
        c.paidOut = c.buyY == null ? null : round(Math.min(c.divY, MAX_PART) + clamp(c.buyY, -MAX_PART, MAX_PART));
        c.shYield = c.paidOut == null ? null : round(c.paidOut + clamp(c.debtY ?? 0, -MAX_DEBT, MAX_DEBT));
        if (c.buyY > MAX_PART) c.notes.push(`bought back ${c.buyY.toFixed(0)}% of its market value, counted as ${MAX_PART}%`);
        if (c.debtY > MAX_DEBT) c.notes.push(`repaid debt worth ${c.debtY.toFixed(0)}% of its market value, counted as ${MAX_DEBT}%`);
        if (c.buyY >= 2 && c.shCagr >= 1) c.notes.push(`spent ${c.buyY.toFixed(1)}% of its market value on net buybacks, but the share count is rising ${c.shCagr}% a year`);
        if (st?.basis === 'last fiscal year') c.notes.push(`cash flow is for the fiscal year to ${st.end}, no later figures`);

        const ebitda = fin ? null : usd(c.ebitda);
        c.evEb = ebitda > 0 && c.evUsd > 0 ? round(c.evUsd / ebitda) : null;
        c.netDebtEbitda = ebitda > 0 && cash != null ? round((debt - cash) / ebitda) : null;
        c.pcf = !fin && c.ocfUsd > 0 ? round(cap / c.ocfUsd) : null;

        const d = readJson(fileFor(DIV_DIR, c.sym));
        c.divYears = d?.paid ? yearsPaid(d.paid) : null;
        c.divGrow = d?.paid ? fiveYearGrowth(d.paid) : null;
        c.vol = d?.vol ?? null;
        if (c.divGrow <= -1) c.notes.push(`regular dividend has shrunk ${Math.abs(c.divGrow)}% a year over five years`);
        // Cash flow against debt, in percent. No debt at all is the best score there is.
        c.ocfDebt = c.ocfUsd == null || c.debt == null ? null : debt > 0 ? round(clamp(c.ocfUsd / debt * 100, -1000, 1000), 0) : 1000;

        // Negative equity makes return on equity and debt to equity meaningless.
        // So does equity close to zero: HP shows a return of 2,680%.
        if (c.de != null && c.de < 0) { c.de = null; c.roe = null; }
        if (c.roe > 300) { c.notes.push(`return on equity of ${Math.round(c.roe).toLocaleString('en-US')}% ignored, because almost no equity is left`); c.roe = null; }
        if (c.w52 != null && c.w52 > 2000) { c.notes.push('52-week gain over 2,000% ignored'); c.w52 = null; }
        if (c.risk?.tone === 'bad' && c.risk.text) c.notes.push('screener: ' + c.risk.text);
    }
    out.sort((a, b) => b.capUsd - a.capUsd);
    return { companies: out, alias, emerging, usAt: us?.builtAt ?? null, foreignAt: fo?.fetchedAt ?? null };
}

// Share of the sector (or of the whole pool) with a lower value, 0 to 100. Ties count as half.
function ranks(pool, get, peers = (c) => c.sector) {
    const by = {};
    for (const c of pool) { const v = get(c); if (v != null && isFinite(v)) (by[peers(c)] ||= []).push(v); }
    for (const a of Object.values(by)) a.sort((x, y) => x - y);
    return (c) => {
        const v = get(c), a = by[peers(c)];
        if (v == null || !isFinite(v) || !a || a.length < 8) return null;
        let below = 0, same = 0;
        for (const x of a) { if (x < v) below++; else if (x === v) same++; else break; }
        return (below + same / 2) / a.length * 100;
    };
}
const mean = (a, min) => { const b = a.filter(v => v != null); return b.length >= min ? round(b.reduce((s, v) => s + v, 0) / b.length, 1) : null; };
const flip = (v) => v == null ? null : 100 - v;

// As weigh, with a limit on each sector too. Each pass trims whatever is over a
// limit and shares the excess among the companies and sectors still under theirs.
function weighSectors(list, kind, limit, sectorLimit) {
    let w = weigh(list, kind, limit);
    const max = Math.max(limit ?? 100, 100 / list.length);
    for (let pass = 0; pass < 500; pass++) {
        const sum = {};
        w.forEach((v, i) => { sum[list[i].sector] = (sum[list[i].sector] ?? 0) + v; });
        if (w.every(v => v <= max + 1e-6) && Object.values(sum).every(v => v <= sectorLimit + 1e-6)) break;
        w = w.map((v, i) => Math.min(max, sum[list[i].sector] > sectorLimit ? v * sectorLimit / sum[list[i].sector] : v));
        const left = 100 - w.reduce((s, v) => s + v, 0);
        const open = w.map((v, i) => v < max - 1e-9 && sum[list[i].sector] < sectorLimit - 1e-9), room = w.reduce((s, v, i) => s + (open[i] ? v : 0), 0);
        if (left < 1e-6 || !room) break;
        w = w.map((v, i) => open[i] ? v + left * v / room : v);
    }
    return w.map(v => round(v, 3));
}

// Weights in percent, with the excess over the limit shared among the rest.
export function weigh(list, kind, limit) {
    const raw = list.map(c => kind === 'equal' ? 1 : kind === 'fcf' ? c.fcfUsd : c.capUsd);
    const max = Math.max(limit ?? 100, 100 / list.length);
    const capped = new Set();
    for (;;) {
        const free = raw.reduce((s, v, i) => s + (capped.has(i) ? 0 : v), 0), room = 100 - capped.size * max;
        const w = raw.map((v, i) => capped.has(i) ? max : v / free * room);
        const over = w.findIndex((v, i) => !capped.has(i) && v > max + 1e-9);
        if (over < 0) return w.map(v => round(v, 3));
        w.forEach((v, i) => { if (v > max + 1e-9) capped.add(i); });
    }
}

// Applies one rule. why says, for each company not held, what stopped it.
export function pick(rule, companies) {
    const why = new Map();
    let pool = companies.filter(c => c.from === rule.from);
    const start = rule.smallerThan ?? 0, end = rule.largest ? start + rule.largest : Infinity;
    pool = pool.filter((c, i) => {
        if (i < start) { why.set(c.sym, `one of the ${start.toLocaleString('en-US')} largest`); return false; }
        if (i >= end || (rule.minCap && c.capUsd < rule.minCap)) { why.set(c.sym, 'too small for this basket'); return false; }
        return true;
    });
    const roe = ranks(pool, c => c.roe), de = ranks(pool, c => c.de);
    const fpe = ranks(pool, c => c.fwdPe > 0 ? c.fwdPe : null), pb = ranks(pool, c => c.pb), ocf = ranks(pool, c => c.ocfEv);
    const all = () => 'all', plain = ['pcf', 'pb', 'evEb', 'pe'].map(k => ranks(pool, c => c[k], all));
    const size = pool.length;
    pool = pool.map(c => ({ ...c,
        qualityRank: c.roe == null || (c.de == null && c.sector !== 'Financial Services') ? null : mean([roe(c), flip(de(c))], 1),
        valueRank: mean([flip(fpe(c)), flip(pb(c)), ocf(c)], 2),
        cheapness: mean(plain.map(f => flip(f(c))), 2),
    }));
    const errors = [];
    let ok = pool.filter(c => {
        const no = rule.reject?.(c);
        if (no) { why.set(c.sym, no); return false; }
        const part = PART_OWNERS[c.sym];
        if (part) { why.set(c.sym, part); errors.push({ sym: c.sym, name: c.name, why: part }); return false; }
        if (rule.weight === 'fcf' && c.badCash) { why.set(c.sym, c.badCash); errors.push({ sym: c.sym, name: c.name, why: c.badCash }); return false; }
        return true;
    });
    const qualified = ok.length;
    const stages = [];
    for (const s of rule.steps ?? []) {
        if (s.test) { ok = ok.filter(c => s.test(c) || (why.set(c.sym, s.why(c)), false)); stages.push(ok.length); continue; }
        if (s.rankOn) {     // average place among the companies still in, on several figures at once
            const places = s.rankOn.map(k => ranks(ok, c => c[k], () => 'all'));
            ok = ok.map(c => ({ ...c, [s.into]: mean(places.map(f => f(c)), s.rankOn.length - 1) }));
        }
        ok = ok.filter(c => s.by(c) != null && isFinite(s.by(c)) || (why.set(c.sym, 'missing a figure the rule ranks on'), false));
        const sorted = [...ok].sort((a, b) => s.by(b) - s.by(a) || b.capUsd - a.capUsd);
        const n = s.count ?? Math.ceil(sorted.length * s.share), line = s.by(sorted[Math.min(n, sorted.length) - 1] ?? {});
        const inSector = {}, inCountry = {};
        ok = [];
        for (const c of sorted) {
            const full = s.perSector && (inSector[c.sector] ?? 0) >= s.perSector ? 'sector' : s.perCountry && (inCountry[c.country] ?? 0) >= s.perCountry ? 'country' : null;
            if (ok.length >= n || full) { why.set(c.sym, s.why(c, line, ok.length < n ? full : null)); continue; }
            inSector[c.sector] = (inSector[c.sector] ?? 0) + 1; inCountry[c.country] = (inCountry[c.country] ?? 0) + 1;
            ok.push(c);
        }
        stages.push(ok.length);
    }
    ok = ok.filter(c => { if (rule.score(c) == null || !isFinite(rule.score(c))) { why.set(c.sym, 'missing a figure the rule ranks on'); return false; } return true; });
    ok.sort((a, b) => rule.score(b) - rule.score(a) || b.capUsd - a.capUsd);
    const held = ok.slice(0, rule.n), w = rule.maxSector ? weighSectors(held, rule.weight, rule.maxWeight, rule.maxSector) : weigh(held, rule.weight, rule.maxWeight);
    ok.slice(rule.n).forEach((c, i) => why.set(c.sym, `ranked ${rule.n + i + 1} of ${ok.length}, and the cut is ${rule.n}`));
    return { held: held.map((c, i) => ({ ...c, rank: i + 1, weight: w[i] })), why, size, qualified, errors, stages };
}
