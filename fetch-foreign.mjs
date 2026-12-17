// Companies listed on the home exchanges of 22 developed markets outside the
// US, worth $1 billion or more. Writes data-foreign/.
//
// Two kinds of request:
//   1. Yahoo's screener returns 250 companies at a time with price, market
//      value and 52-week return. A few dozen requests refresh every price, so
//      this part runs each time.
//   2. Headquarters country, returns, margins and debt need one request per
//      company. Those are cached for 5 to 9 days.
//
// Exchanges also carry foreign stocks: Apple trades in Frankfurt, Vienna and
// Zurich. A company is kept only if its headquarters are in one of these
// markets, and only once. The listing in its home country wins. Without one
// (Airbus: headquarters in the Netherlands, listed in Paris) the listing with
// the most trading wins.
// Usage: node fetch-foreign.mjs [--force]
import { writeFileSync, mkdirSync } from 'fs';
import { yf, wait, pool, fileFor, readJson, ageDays, lifeFor, fxRates, mainCcy, priceInMain } from './yahoo-pool.mjs';
import { DEVELOPED, nameKey } from './basket-rules.mjs';

const DIR = new URL('./data-foreign/', import.meta.url);
mkdirSync(DIR, { recursive: true });
const force = process.argv.includes('--force');
const MIN_CAP_USD = 1e9;

// Yahoo exchange code, region code, currency, headquarters country.
const MARKETS = [
    ['JPX', 'jp', 'JPY', 'Japan'], ['LSE', 'gb', 'GBP', 'United Kingdom'], ['PAR', 'fr', 'EUR', 'France'],
    ['GER', 'de', 'EUR', 'Germany'], ['EBS', 'ch', 'CHF', 'Switzerland'], ['AMS', 'nl', 'EUR', 'Netherlands'],
    ['STO', 'se', 'SEK', 'Sweden'], ['CPH', 'dk', 'DKK', 'Denmark'], ['OSL', 'no', 'NOK', 'Norway'],
    ['HEL', 'fi', 'EUR', 'Finland'], ['MIL', 'it', 'EUR', 'Italy'], ['MCE', 'es', 'EUR', 'Spain'],
    ['LIS', 'pt', 'EUR', 'Portugal'], ['BRU', 'be', 'EUR', 'Belgium'], ['VIE', 'at', 'EUR', 'Austria'],
    ['ISE', 'ie', 'EUR', 'Ireland'], ['ASX', 'au', 'AUD', 'Australia'], ['NZE', 'nz', 'NZD', 'New Zealand'],
    ['HKG', 'hk', 'HKD', 'Hong Kong'], ['SES', 'sg', 'SGD', 'Singapore'], ['TOR', 'ca', 'CAD', 'Canada'],
    ['TLV', 'il', 'ILS', 'Israel'],
];
// These carry hundreds of foreign stocks, so a company based elsewhere that
// turns up there is a side listing (Accenture in Vienna, NXP in Frankfurt).
// A side listing is used only when Yahoo's lists have no other (Fresenius,
// KBC), and never for a company the US screener already has.
const HOME_ONLY = new Set(['VIE', 'GER', 'EBS', 'TLV']);

const fx = await fxRates([...MARKETS.map(m => m[2]), 'CNY', 'TWD', 'KRW', 'BRL', 'MXN', 'INR', 'ZAR', 'PLN', 'CLP', 'ARS', 'PEN', 'COP', 'TRY', 'MYR', 'PHP', 'IDR', 'THB', 'VND', 'CZK', 'HUF', 'RUB', 'KZT', 'AED', 'SAR']);

// The screener needs Yahoo's session token, which the first ordinary call sets up.
await yf.quoteSummary('AAPL', { modules: ['price'] }, { validateResult: false });
const screen = (region, exchange, minCap, offset) => yf._fetch('https://${YF_QUERY_HOST}/v1/finance/screener',
    { lang: 'en-US', region: 'US', formatted: 'false' },
    { fetchOptions: { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({
        size: 250, offset, sortField: 'intradaymarketcap', sortType: 'DESC', quoteType: 'EQUITY',
        query: { operator: 'AND', operands: [
            { operator: 'eq', operands: ['region', region] },
            { operator: 'eq', operands: ['exchange', exchange] },
            { operator: 'gt', operands: ['intradaymarketcap', Math.round(minCap)] },
        ] }, userId: '', userIdType: 'guid',
    }) } }, 'json', true);

const listings = [], noCap = [];
for (const [exchange, region, ccy, country] of MARKETS) {
    if (!fx[ccy]) { console.log(`foreign: no exchange rate for ${ccy}, skipping ${country}`); continue; }
    let n = 0, total = Infinity;
    for (let offset = 0; offset < total && offset < 5000; offset += 250) {
        let page = null;
        for (let attempt = 0; attempt < 3 && !page; attempt++) {
            try { page = (await screen(region, exchange, MIN_CAP_USD / fx[ccy], offset)).finance.result[0]; }
            catch (e) { if (attempt === 2) console.log(`foreign: ${country} page ${offset / 250 + 1} failed: ${String(e.message).slice(0, 100)}`); else await wait(3000); }
        }
        if (!page) break;
        total = page.total ?? 0;
        for (const q of page.quotes || []) {
            const price = priceInMain(q.regularMarketPrice, q.currency), rate = fx[mainCcy(q.currency)];
            if (!(price > 0) || !rate) continue;
            // Codes like 0Y0Y.L are London's order book for shares listed elsewhere.
            if (exchange === 'LSE' && /^0[A-Z0-9]{3}\.L$/.test(q.symbol)) continue;
            // Yahoo filters London and Tel Aviv in hundredths, which lets small companies through.
            if (q.marketCap > 0 && q.marketCap * rate < MIN_CAP_USD) continue;
            (q.marketCap > 0 ? listings : noCap).push({
                sym: q.symbol, name: q.longName || q.shortName || q.symbol, exchange, market: country,
                ccy: mainCcy(q.currency), minor: mainCcy(q.currency) !== q.currency, finCcy: q.financialCurrency ?? null,
                price, priceUsd: price * rate, marketCap: q.marketCap ?? null, capUsd: q.marketCap > 0 ? q.marketCap * rate : null,
                w52: q.fiftyTwoWeekChangePercent ?? null, pe: q.trailingPE ?? null, fwdPe: q.forwardPE ?? null,
                divYield: q.dividendYield ?? null,
                traded: (q.averageDailyVolume3Month || 0) * price * rate,
            });
            n++;
        }
        await wait(250);
    }
    console.log(`foreign: ${country.padEnd(15)} ${n} listings over $1B`);
}
if (listings.length < 1500) { console.error(`foreign: only ${listings.length} listings came back. Keeping the old list.`); process.exit(1); }

// Yahoo leaves the market value off some home listings (Publicis in Paris, KBC
// in Brussels) and gives it for the same company in Vienna. Take it from there.
{
    const capOf = new Map();
    for (const l of listings) { const k = nameKey(l.name); if (k && !(capOf.get(k) > l.capUsd)) capOf.set(k, l.capUsd); }
    let filled = 0;
    for (const l of noCap) {
        const cap = capOf.get(nameKey(l.name));
        if (!cap) continue;
        listings.push({ ...l, capUsd: cap, marketCap: cap / fx[l.ccy] }); filled++;
    }
    console.log(`foreign: ${noCap.length} listings came without a market value, ${filled} filled in from another exchange`);
}

// ── one request per company: headquarters, returns, margins, debt ───────────
const PROFILE_OK = (sym) => { const f = fileFor(DIR, sym), j = readJson(f); return j && ('employees' in j || j.industry !== 'Asset Management') && ageDays(f) < (DEVELOPED.has(j.country) ? lifeFor(sym, 5, 4) : lifeFor(sym, 90, 60)); };
const need = listings.filter(l => force || !PROFILE_OK(l.sym));
console.log(`foreign: ${listings.length} listings, ${need.length} need fundamentals`);
const pct = (v) => v != null ? v * 100 : null;
const failures = await pool(need, async ({ sym }) => {
    const q = await yf.quoteSummary(sym, { modules: ['price', 'summaryDetail', 'financialData', 'defaultKeyStatistics', 'assetProfile'] }, { validateResult: false });
    const p = q.price || {}, sd = q.summaryDetail || {}, fd = q.financialData || {}, ks = q.defaultKeyStatistics || {}, ap = q.assetProfile || {};
    writeFileSync(fileFor(DIR, sym), JSON.stringify({
        sym, quoteType: p.quoteType ?? null, longName: p.longName ?? null,
        country: ap.country ?? null, sector: ap.sector ?? null, industry: ap.industry ?? null,
        employees: ap.fullTimeEmployees ?? null, isFundText: /closed-?end|investment trust|investment company/i.test(ap.longBusinessSummary ?? ''),
        finCcy: fd.financialCurrency ?? null,
        pb: ks.priceToBook ?? null, evEbitda: ks.enterpriseToEbitda ?? null, beta: ks.beta ?? sd.beta ?? null,
        roe: pct(fd.returnOnEquity), roa: pct(fd.returnOnAssets), grossM: pct(fd.grossMargins), opM: pct(fd.operatingMargins), margin: pct(fd.profitMargins),
        de: fd.debtToEquity ?? null, cash: fd.totalCash ?? null, debt: fd.totalDebt ?? null, ebitda: fd.ebitda ?? null,
        revG: pct(fd.revenueGrowth), earnG: pct(fd.earningsGrowth),
        fetchedAt: new Date().toISOString(),
    }));
}, { label: 'foreign' });

// ── one row per company ─────────────────────────────────────────────────────
const usNames = new Set((readJson(new URL('./screener-rows.json', import.meta.url))?.rows || []).map(r => nameKey(r.name)));
const groups = new Map();
let abroad = 0, noProfile = 0, trusts = 0;
for (const l of listings) {
    const f = readJson(fileFor(DIR, l.sym));
    if (!f) { noProfile++; continue; }
    if (f.quoteType && f.quoteType !== 'EQUITY') continue;
    if (!DEVELOPED.has(f.country)) { abroad++; continue; }
    const side = f.country !== l.market && HOME_ONLY.has(l.exchange);
    if (side && usNames.has(nameKey(f.longName || l.name))) { abroad++; continue; }
    // Investment trusts are funds that trade like stocks. London lists hundreds.
    if (f.industry === 'Asset Management' && (!f.employees || f.isFundText)) { trusts++; continue; }
    const row = { ...f, ...l, side, finCcy: f.finCcy ?? l.finCcy, name: f.longName || l.name };
    // SoftBank Corp and its parent SoftBank Group shorten to the same name. Two
    // names on one exchange with very different sizes are two companies.
    // Metro in Germany and Metro in Canada are two companies, so the country is part of the key.
    let key = (nameKey(row.name) || l.sym) + '|' + row.country;
    const other = (groups.get(key) || []).find(r => r.exchange === row.exchange && r.name.toLowerCase() !== row.name.toLowerCase() && Math.max(r.capUsd, row.capUsd) > 1.6 * Math.min(r.capUsd, row.capUsd));
    if (other) key = row.name.toLowerCase();
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
}
const uneven = [...groups.entries()].filter(([, l]) => Math.max(...l.map(r => r.capUsd)) > 2 * Math.min(...l.map(r => r.capUsd)));
if (uneven.length) console.log(`foreign: ${uneven.length} names whose listings disagree on size by 2x or more: ${uneven.slice(0, 8).map(([, l]) => l.map(r => r.sym + ' $' + (r.capUsd / 1e9).toFixed(1) + 'B').join(' / ')).join('; ')}`);
const rows = [...groups.values()].map(list => {
    const home = list.filter(r => r.market === r.country), main = list.filter(r => !r.side);
    return (home.length ? home : main.length ? main : list).sort((a, b) => b.traded - a.traded)[0];
});
writeFileSync(new URL('./foreign.json', import.meta.url), JSON.stringify({ fetchedAt: new Date().toISOString(), minCapUsd: MIN_CAP_USD, rows }));
const by = {};
for (const r of rows) by[r.country] = (by[r.country] || 0) + 1;
console.log(`foreign: ${rows.length} companies kept. ${abroad} listings belong to companies based elsewhere, ${trusts} are investment trusts, ${noProfile} have no profile, ${failures.length} requests failed`);
console.log('foreign: ' + Object.entries(by).sort((a, b) => b[1] - a[1]).map(([c, n]) => `${c} ${n}`).join(', '));
