// Cash flow over the last twelve months for every company the baskets can
// hold: cash from operations, capital spending, dividends, buybacks, new
// shares sold, debt repaid and debt raised. Writes data-cashflow/.
//
// Yahoo serves these from the filed statements, one request per company, in
// the same form for US and foreign companies. Cached for 5 to 9 days, so after
// the first run a day's refresh is about a seventh of the list.
//
// Runs after build-screener.mjs and fetch-foreign.mjs.
// Usage: node fetch-cashflow.mjs [--force]
import { writeFileSync, mkdirSync } from 'fs';
import { yf, pool, fileFor, readJson, ageDays, lifeFor } from './yahoo-pool.mjs';

const DIR = new URL('./data-cashflow/', import.meta.url);
mkdirSync(DIR, { recursive: true });
const force = process.argv.includes('--force');
const US_MIN_CAP = 300e6;       // the screener's line between small and micro

const us = (readJson(new URL('./screener-rows.json', import.meta.url))?.rows || []).filter(r => r.marketCap >= US_MIN_CAP).map(r => r.sym);
const foreign = (readJson(new URL('./foreign.json', import.meta.url))?.rows || []).map(r => r.sym);
if (!us.length && !foreign.length) { console.log('cash flow: no company lists yet. Run build-screener.mjs and fetch-foreign.mjs first.'); process.exit(0); }
const all = [...new Set([...us, ...foreign])];
const need = all.filter(s => force || ageDays(fileFor(DIR, s)) > lifeFor(s, 5, 4));
console.log(`cash flow: ${all.length} companies (${us.length} US-listed, ${foreign.length} foreign), ${need.length} to fetch`);

const period1 = new Date(Date.now() - 2.2 * 365.25 * 86400e3).toISOString().slice(0, 10);
// Dates arrive as a Date, as text, or as seconds since 1970, depending on the request type.
const day = (d) => (d instanceof Date ? d : typeof d === 'number' || /^\d+$/.test(d) ? new Date(+d * 1000) : new Date(d)).toISOString().slice(0, 10);
const latest = (rows) => (rows || []).filter(r => r.operatingCashFlow != null).map(r => ({ ...r, day: day(r.date) })).sort((a, b) => a.day.localeCompare(b.day)).at(-1);

const failures = await pool(need, async (sym) => {
    const q = sym.replace(/\/|\.(?=[A-Z]$)/g, '-');       // BRK/B -> BRK-B. Leaves 7203.T alone.
    const ask = (type) => yf.fundamentalsTimeSeries(us.includes(sym) ? q : sym, { period1, type, module: 'cash-flow' }, { validateResult: false });
    let basis = 'last twelve months', r = latest(await ask('trailing'));
    if (!r) { basis = 'last fiscal year'; r = latest(await ask('annual')); }
    writeFileSync(fileFor(DIR, sym), JSON.stringify({
        sym, fetchedAt: new Date().toISOString(), basis: r ? basis : null, end: r?.day ?? null,
        ocf: r?.operatingCashFlow ?? null, capex: r?.capitalExpenditure ?? null, fcf: r?.freeCashFlow ?? null,
        dividends: r?.commonStockDividendPaid ?? r?.cashDividendsPaid ?? null,
        repurchased: r?.repurchaseOfCapitalStock ?? null, issued: r?.issuanceOfCapitalStock ?? null,
        debtRepaid: r?.repaymentOfDebt ?? null, debtRaised: r?.issuanceOfDebt ?? null, netDebt: r?.netIssuancePaymentsOfDebt ?? null,
    }));
}, { label: 'cash flow' });
const got = all.map(s => readJson(fileFor(DIR, s))).filter(j => j?.ocf != null);
console.log(`cash flow: ${got.length} of ${all.length} have a statement, ${got.filter(j => j.basis === 'last fiscal year').length} of those annual only, ${failures.length} requests failed`);
