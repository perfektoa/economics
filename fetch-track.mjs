// Measures each saved basket against the real fund and the market. Reads
// snapshots/baskets-YYYY-MM.json.gz, writes track.json.
//
// A basket is held from the snapshot that saved it until the next one. Returns
// run from the last close before the first date to the last close before the
// second, use prices adjusted for splits and dividends, and are in dollars.
// Finished months are kept as they are. The month in progress is worked out
// again on each run, about 1,500 requests, at most once every 20 hours.
// Usage: node fetch-track.mjs [--force]
import { readFileSync, writeFileSync, readdirSync, existsSync } from 'fs';
import { gunzipSync } from 'zlib';
import { yf, pool, readJson, ageDays, mainCcy } from './yahoo-pool.mjs';
import { MARKET } from './basket-rules.mjs';

const OUT = new URL('./track.json', import.meta.url), SNAPS = new URL('./snapshots/', import.meta.url);
const files = existsSync(SNAPS) ? readdirSync(SNAPS).filter(f => /^baskets-\d{4}-\d\d\.json\.gz$/.test(f)).sort() : [];
if (!files.length) { console.log('track: no saved baskets yet'); process.exit(0); }
const snaps = files.map(f => JSON.parse(gunzipSync(readFileSync(new URL(f, SNAPS)))));
const prior = readJson(OUT, { months: [] }).months;
if (!process.argv.includes('--force') && ageDays(OUT) < 20 / 24 && prior.filter(m => m.final).length >= snaps.length - 1) { console.log('track: cache is fresh'); process.exit(0); }

const today = new Date().toISOString().slice(0, 10);
const months = [];
for (let i = 0; i < snaps.length; i++) {
    const from = snaps[i].takenAt.slice(0, 10), final = i + 1 < snaps.length, to = final ? snaps[i + 1].takenAt.slice(0, 10) : today;
    const done = prior.find(m => m.from === from && m.to === to && m.final);
    if (done) { months.push(done); continue; }
    if (to <= from) { console.log(`track: the basket of ${from} was saved today, nothing to measure yet`); continue; }

    const held = new Map();
    for (const b of snaps[i].baskets) for (const h of b.held) held.set(h.s, mainCcy(h.ccy));
    const fundSyms = [...new Set([...snaps[i].baskets.map(b => b.fund).filter(Boolean), ...Object.values(MARKET)])];
    fundSyms.forEach(s => held.set(s, 'USD'));
    const ccys = [...new Set(held.values())].filter(c => c !== 'USD');

    // Last close before a date, from daily bars. Yahoo sends zero and empty bars, which are dropped.
    const start = new Date(Date.parse(from) - 12 * 86400e3), end = new Date(Date.parse(to) + 86400e3);
    const closes = async (sym) => {
        const c = await yf.chart(sym, { period1: start, period2: end, interval: '1d' }, { validateResult: false });
        const bars = (c.quotes || []).map(q => [new Date(q.date).toISOString().slice(0, 10), q.adjclose ?? q.close]).filter(b => b[1] > 0);
        const before = (d) => bars.filter(b => b[0] < d).at(-1);
        const a = before(from), z = before(to);
        return a && z ? z[1] / a[1] : null;
    };
    const fx = new Map([['USD', 1]]), growth = new Map();
    await pool(ccys, async (c) => { fx.set(c, await closes(c + 'USD=X')); }, { conc: 2 });
    const failures = await pool([...held.keys()], async (s) => { growth.set(s, await closes(s.replace(/\/|\.(?=[A-Z]$)/g, held.get(s) === 'USD' ? '-' : '.'))); }, { label: 'track' });
    const ret = (s) => { const g = growth.get(s), f = fx.get(held.get(s)); return g > 0 && f > 0 ? (g * f - 1) * 100 : null; };

    const baskets = {};
    for (const b of snaps[i].baskets) {
        let sum = 0, w = 0, missing = 0;
        for (const h of b.held) {
            const r = ret(h.s);
            // A stock up 300% or down 95% inside a month is far more often a bad bar than news.
            if (r == null || r > 300 || r < -95) { missing++; continue; }
            sum += h.w * r; w += h.w;
        }
        // With over a tenth of the basket unpriced the number would not describe it.
        baskets[b.id] = { ret: w >= 90 ? +(sum / w).toFixed(2) : null, missing };
    }
    const funds = Object.fromEntries(fundSyms.map(s => [s, ret(s) == null ? null : +ret(s).toFixed(2)]));
    months.push({ from, to, final, baskets, funds });
    console.log(`track: ${from} to ${to}${final ? '' : ' so far'}: ${held.size} prices, ${failures.length} failed`);
}
writeFileSync(OUT, JSON.stringify({ fetchedAt: new Date().toISOString(), months }, null, 1));
