// Share-count change for every company that files with the SEC. Writes buybacks.json.
//
// The "frames" endpoint returns one reported line item for every company in a
// single request, so a few dozen requests cover about 6,000 companies. The
// per-ticker Yahoo statement fetch (fetch-fts.mjs) covers about 800.
//
// What it measures: the change in share count over one or two years. A falling
// count is a net buyback. This is the result of repurchases, not the
// announcement, and it already nets out shares granted to employees.
//
// Companies report their share count under different names, so the script
// tries four sources in order and keeps the first one that has two usable years:
//   1. average diluted shares for the year (most US companies)
//   2. average basic shares for the year (Exxon, Arthur J. Gallagher)
//   3. shares outstanding on the balance sheet (KKR)
//   4. shares outstanding on the cover page of the filing (foreign companies
//      such as HSBC, Toyota and SAP, whose statements use IFRS names this
//      endpoint does not serve)
//
// Stock splits: for sources 1 and 2 the endpoint returns the most recently
// filed figure for each year, and companies restate prior years for splits in
// the comparison columns of their annual report. Checked on Chipotle
// (50-for-1), Netflix (10-for-1), NVIDIA (10-for-1) and Walmart (3-for-1): all
// four come back adjusted. That restatement only reaches back two years, so
// the lookback is two years. Sources 3 and 4 are counts on one date and are
// not always restated. A count that doubles or halves is left blank.
//
// Not covered: companies that report a separate count for each share class
// and no total (Visa, Berkshire Hathaway). The screener uses the Yahoo figure
// for those.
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

// One line item for several periods. Returns cik -> { period: value }.
async function load(taxonomy, concept, unit, periods) {
    const out = new Map();
    for (const p of periods) {
        const j = await get(`https://data.sec.gov/api/xbrl/frames/${taxonomy}/${concept}/${unit}/CY${p}.json`);
        if (j?.data) for (const d of j.data) {
            if (unit === 'shares' && !(d.val > 0)) continue;
            if (!out.has(d.cik)) out.set(d.cik, {});
            out.get(d.cik)[p] = d.val;
        }
        await wait(300);
    }
    return out;
}

const cur = new Date().getUTCFullYear();
const YEARS = [cur - 1, cur - 2, cur - 3, cur - 4];
// Quarter-end dates for the counts taken on one date: "2025Q4I" is 31 December 2025.
const QUARTERS = [];
for (const y of [cur, cur - 1, cur - 2, cur - 3]) for (const q of [4, 3, 2, 1]) QUARTERS.push(`${y}Q${q}I`);
const MONTH = { 1: 'Mar', 2: 'Jun', 3: 'Sep', 4: 'Dec' };

// The latest year and the year two before it (one before, if two is missing).
function yearPair(sh) {
    const have = Object.keys(sh).map(Number).sort((a, b) => b - a);
    const y1 = have[0];
    if (y1 < cur - 2) return 'stale';
    const y0 = sh[y1 - 2] ? y1 - 2 : (sh[y1 - 1] ? y1 - 1 : null);
    if (y0 == null) return null;
    return { sh0: sh[y0], sh1: sh[y1], span: y1 - y0, y0, y1, when: `fiscal ${y0} to ${y1}` };
}
// The latest quarter-end count and the count at the same quarter end two years (or one year) earlier.
function datePair(sh) {
    const latest = QUARTERS.find(k => sh[k]);
    if (!latest) return null;
    const y = +latest.slice(0, 4), q = +latest[5];
    if (y < cur - 1) return 'stale';
    const back = sh[`${y - 2}Q${q}I`] ? 2 : (sh[`${y - 1}Q${q}I`] ? 1 : 0);
    if (!back) return null;
    return { sh0: sh[`${y - back}Q${q}I`], sh1: sh[latest], span: back, y0: y - back, y1: y, when: `${MONTH[q]} ${y - back} to ${MONTH[q]} ${y}` };
}

const SOURCES = [
    { label: 'average diluted shares', pair: yearPair, map: await load('us-gaap', 'WeightedAverageNumberOfDilutedSharesOutstanding', 'shares', YEARS) },
    { label: 'average basic shares', pair: yearPair, map: await load('us-gaap', 'WeightedAverageNumberOfSharesOutstandingBasic', 'shares', YEARS) },
    { label: 'shares outstanding on the balance sheet', pair: datePair, map: await load('us-gaap', 'CommonStockSharesOutstanding', 'shares', QUARTERS) },
    { label: 'shares outstanding on the filing cover page', pair: datePair, map: await load('dei', 'EntityCommonStockSharesOutstanding', 'shares', QUARTERS) },
];
for (const s of SOURCES) console.log(`buybacks: ${s.label}: ${s.map.size} companies`);
if (SOURCES[0].map.size < 1000) { console.error(`buybacks: only ${SOURCES[0].map.size} companies returned. Keeping the old file.`); process.exit(1); }

// cik -> { year: dollars spent on repurchases }
const spent = await load('us-gaap', 'PaymentsForRepurchaseOfCommonStock', 'USD', [cur - 1, cur - 2]);

const tick = await get('https://www.sec.gov/files/company_tickers.json');
if (!tick) { console.error('buybacks: ticker table unavailable. Keeping the old file.'); process.exit(1); }
const norm = (s) => String(s).toUpperCase().replace(/[^A-Z0-9]/g, '');

const bySym = {};
let used = 0, suspect = 0, stale = 0;
const usedBy = SOURCES.map(() => 0);
for (const t of Object.values(tick)) {
    let found = null, sawStale = false;
    for (let i = 0; i < SOURCES.length && !found; i++) {
        const sh = SOURCES[i].map.get(t.cik_str);
        if (!sh) continue;
        const p = SOURCES[i].pair(sh);
        if (p === 'stale') { sawStale = true; continue; }
        if (p) found = { ...p, i };
    }
    if (!found) { if (sawStale) stale++; continue; }       // stopped filing, or one year only
    const perYr = Math.pow(found.sh1 / found.sh0, 1 / found.span) - 1;
    // A count that doubles or halves in a year is almost never a buyback or an
    // ordinary share issue. It is a split the filer did not restate, a merger,
    // or a unit error. Leave those blank instead of printing a wrong number.
    if (perYr > 1.0 || perYr < -0.5) { suspect++; continue; }
    const rep = spent.get(t.cik_str);
    const repYear = rep ? (rep[found.y1] != null ? found.y1 : (rep[found.y1 - 1] != null ? found.y1 - 1 : null)) : null;
    bySym[norm(t.ticker)] = {
        cik: t.cik_str, y0: found.y0, y1: found.y1, sh0: found.sh0, sh1: found.sh1,
        chgPerYr: +(perYr * 100).toFixed(1),
        src: `SEC filings, ${SOURCES[found.i].label}, ${found.when}`,
        repurchase: repYear ? rep[repYear] : null, repYear,
    };
    used++; usedBy[found.i]++;
}
writeFileSync(OUT, JSON.stringify({ fetchedAt: new Date().toISOString(), source: 'SEC EDGAR XBRL frames', bySym }));
console.log(`buybacks: ${used} tickers written (${SOURCES.map((s, i) => usedBy[i] + ' from ' + s.label).join(', ')}), ${suspect} left blank (count doubled or halved), ${stale} stopped filing`);
