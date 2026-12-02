// Share-count change for every US filer, from SEC EDGAR. Writes buybacks.json.
//
// The "frames" endpoint returns one reported line item for every company in a
// single request, so three or four requests cover about 4,800 companies. The
// per-ticker Yahoo statement fetch (fetch-fts.mjs) covers about 800.
//
// What it measures: the change in diluted share count between two fiscal
// years. A falling count is a net buyback. This is the result of repurchases,
// not the announcement, and it already nets out shares granted to employees.
//
// Stock splits: the endpoint returns the most recently filed figure for each
// year, and companies restate prior years for splits in the comparison columns
// of their annual report. Checked on Chipotle (50-for-1), Netflix (10-for-1),
// NVIDIA (10-for-1) and Walmart (3-for-1): all four come back adjusted. That
// restatement only reaches back two years, so the lookback is two years.
//
// Not covered: foreign companies that file under IFRS (Shell, Petrobras). The
// screener keeps the Yahoo figure for those.
import { readFileSync, writeFileSync, existsSync, statSync } from 'fs';

const OUT = new URL('./buybacks.json', import.meta.url);
if (!process.argv.includes('--force') && existsSync(OUT) && (Date.now() - statSync(OUT).mtimeMs) < 6 * 24 * 3600 * 1000) {
    console.log('buybacks: cache is fresh (annual data, 6-day cache)'); process.exit(0);
}

// The SEC asks automated clients to identify themselves. Put your own contact
// in config.json as "secUserAgent" if you run this often.
let UA = 'economics-monitor personal research script';
try { UA = JSON.parse(readFileSync(new URL('./config.json', import.meta.url), 'utf8')).secUserAgent || UA; } catch (_) {}
const get = async (url) => {
    const r = await fetch(url, { headers: { 'User-Agent': UA, 'Accept-Encoding': 'gzip, deflate' } });
    if (!r.ok) return null;
    return r.json();
};
const wait = (ms) => new Promise(res => setTimeout(res, ms));
const frame = (concept, unit, year) => get(`https://data.sec.gov/api/xbrl/frames/us-gaap/${concept}/${unit}/CY${year}.json`);

const cur = new Date().getUTCFullYear();
const YEARS = [cur - 1, cur - 2, cur - 3, cur - 4];

// cik -> { year: diluted share count }
const shares = new Map();
for (const y of YEARS) {
    const j = await frame('WeightedAverageNumberOfDilutedSharesOutstanding', 'shares', y);
    if (!j?.data) { console.log(`buybacks: no share data for ${y} yet`); await wait(300); continue; }
    for (const d of j.data) {
        if (!(d.val > 0)) continue;
        if (!shares.has(d.cik)) shares.set(d.cik, {});
        shares.get(d.cik)[y] = d.val;
    }
    console.log(`buybacks: ${y} share counts for ${j.data.length} companies`);
    await wait(300);
}
if (shares.size < 1000) { console.error(`buybacks: only ${shares.size} companies returned. Keeping the old file.`); process.exit(1); }

// cik -> { year: dollars spent on repurchases }
const spent = new Map();
for (const y of [cur - 1, cur - 2]) {
    const j = await frame('PaymentsForRepurchaseOfCommonStock', 'USD', y);
    if (j?.data) for (const d of j.data) {
        if (!spent.has(d.cik)) spent.set(d.cik, {});
        spent.get(d.cik)[y] = d.val;
    }
    await wait(300);
}

const tick = await get('https://www.sec.gov/files/company_tickers.json');
if (!tick) { console.error('buybacks: ticker table unavailable. Keeping the old file.'); process.exit(1); }
const norm = (s) => String(s).toUpperCase().replace(/[^A-Z0-9]/g, '');

const bySym = {};
let used = 0, suspect = 0, stale = 0;
for (const t of Object.values(tick)) {
    const sh = shares.get(t.cik_str);
    if (!sh) continue;
    const have = Object.keys(sh).map(Number).sort((a, b) => b - a);
    const y1 = have[0];
    if (y1 < cur - 2) { stale++; continue; }           // stopped filing
    const y0 = sh[y1 - 2] ? y1 - 2 : (sh[y1 - 1] ? y1 - 1 : null);
    if (y0 == null) continue;
    const perYr = Math.pow(sh[y1] / sh[y0], 1 / (y1 - y0)) - 1;
    // A count that doubles or halves in a year is almost never a buyback or an
    // ordinary share issue. It is a split the filer did not restate, a merger,
    // or a unit error. Leave those blank instead of printing a wrong number.
    if (perYr > 1.0 || perYr < -0.5) { suspect++; continue; }
    const rep = spent.get(t.cik_str);
    const repYear = rep ? (rep[y1] != null ? y1 : (rep[y1 - 1] != null ? y1 - 1 : null)) : null;
    bySym[norm(t.ticker)] = {
        cik: t.cik_str, y0, y1, sh0: sh[y0], sh1: sh[y1],
        chgPerYr: +(perYr * 100).toFixed(1),
        repurchase: repYear ? rep[repYear] : null, repYear,
    };
    used++;
}
writeFileSync(OUT, JSON.stringify({ fetchedAt: new Date().toISOString(), source: 'SEC EDGAR XBRL frames', bySym }));
console.log(`buybacks: ${used} tickers written, ${suspect} left blank (count doubled or halved), ${stale} stopped filing`);
