// Every dividend since 2014 for the companies the dividend growers baskets can
// hold, plus how much each price swung over the last year. Writes
// data-dividends/.
//
// One chart request per company returns both. A dividend record changes a few
// times a year, so files are kept 14 to 28 days and a day's refresh is about a
// twentieth of the list.
//
// Runs after build-screener.mjs and fetch-foreign.mjs.
// Usage: node fetch-dividends.mjs [--force]
import { writeFileSync, mkdirSync } from 'fs';
import { yf, pool, fileFor, readJson, ageDays, lifeFor } from './yahoo-pool.mjs';

const DIR = new URL('./data-dividends/', import.meta.url);
mkdirSync(DIR, { recursive: true });
const force = process.argv.includes('--force');
const US_MIN_CAP = 500e6, FOREIGN_LARGEST = 1200;       // a little wider than the two rules need

const pays = (r) => r.divYield > 0;
const us = (readJson(new URL('./screener-rows.json', import.meta.url))?.rows || []).filter(r => r.marketCap >= US_MIN_CAP && pays(r)).map(r => r.sym);
const foreign = (readJson(new URL('./foreign.json', import.meta.url))?.rows || []).sort((a, b) => b.capUsd - a.capUsd).slice(0, FOREIGN_LARGEST).filter(pays).map(r => r.sym);
if (!us.length && !foreign.length) { console.log('dividends: no company lists yet. Run build-screener.mjs and fetch-foreign.mjs first.'); process.exit(0); }
const usSet = new Set(us), all = [...new Set([...us, ...foreign])];
const need = all.filter(s => force || ageDays(fileFor(DIR, s)) > lifeFor(s, 14, 14));
console.log(`dividends: ${all.length} payers (${us.length} US-listed, ${foreign.length} foreign), ${need.length} to fetch`);

// Yearly swing in percent, from the last 52 weekly price changes.
function volatility(quotes) {
    const p = quotes.map(q => q.close).filter(v => v > 0).slice(-53);
    if (p.length < 40) return null;
    const r = p.slice(1).map((v, i) => Math.log(v / p[i])), m = r.reduce((s, v) => s + v, 0) / r.length;
    return +(Math.sqrt(r.reduce((s, v) => s + (v - m) ** 2, 0) / (r.length - 1) * 52) * 100).toFixed(1);
}

const failures = await pool(need, async (sym) => {
    const q = usSet.has(sym) ? sym.replace(/\/|\.(?=[A-Z]$)/g, '-') : sym;       // BRK/B -> BRK-B. Leaves 7203.T alone.
    const c = await yf.chart(q, { period1: '2014-01-01', interval: '1wk', events: 'div|split' }, { validateResult: false });
    const paid = (c.events?.dividends || []).filter(d => d.amount > 0).map(d => [new Date(d.date).toISOString().slice(0, 10), +d.amount.toFixed(6)]).sort((a, b) => a[0].localeCompare(b[0]));
    writeFileSync(fileFor(DIR, sym), JSON.stringify({ sym, fetchedAt: new Date().toISOString(), ccy: c.meta?.currency ?? null, vol: volatility(c.quotes || []), paid }));
}, { label: 'dividends' });
const got = all.map(s => readJson(fileFor(DIR, s))).filter(j => j?.paid?.length);
console.log(`dividends: ${got.length} of ${all.length} have a record, ${failures.length} requests failed${failures.length ? ': ' + failures.slice(0, 10).map(f => f.item + ' ' + f.msg).join('; ') : ''}`);
