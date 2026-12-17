// Shared helpers for the scripts that ask Yahoo about thousands of tickers:
// one client, a small worker pool with retries, and exchange rates.
import { readFileSync, writeFileSync, existsSync, statSync } from 'fs';
import YF from 'yahoo-finance2';

export const yf = new YF({ suppressNotices: ['yahooSurvey'] });
export const wait = (ms) => new Promise(r => setTimeout(r, ms));
export const fileFor = (dir, sym) => new URL(`./${sym.replace(/[^A-Za-z0-9.-]/g, '_')}.json`, dir);
export const readJson = (f, fallback = null) => { try { return JSON.parse(readFileSync(f, 'utf8')); } catch (_) { return fallback; } };
export const ageDays = (f) => existsSync(f) ? (Date.now() - statSync(f).mtimeMs) / 86400e3 : Infinity;

// Cache life in days, spread by ticker so a full set does not expire on one day.
export const lifeFor = (sym, base, spread) => {
    let h = 0;
    for (const c of sym) h = (h * 31 + c.charCodeAt(0)) >>> 0;
    return base + (h % 1000) / 1000 * spread;
};

// Runs job(item) over the list. A rate-limit reply waits a minute, anything
// else waits two seconds, then the item gets one more try.
export async function pool(items, job, { conc = 4, pause = 120, label = '' } = {}) {
    const queue = [...items], failures = [];
    let done = 0;
    async function worker() {
        for (;;) {
            const it = queue.shift();
            if (it === undefined) return;
            for (let attempt = 0; attempt < 2; attempt++) {
                try { await job(it); break; }
                catch (e) {
                    if (attempt === 1) failures.push({ item: it.sym ?? it, msg: String(e?.message || e).slice(0, 140) });
                    else await wait(/429|too many|rate/i.test(e?.message || '') ? 60000 : 2000);
                }
            }
            if (++done % 500 === 0) console.log(`  ${label} ${done}/${items.length}`);
            await wait(pause);
        }
    }
    await Promise.all(Array.from({ length: conc }, worker));
    return failures;
}

// Some exchanges quote in hundredths. Market value comes back in the main unit.
const MINOR = { GBp: ['GBP', 100], GBX: ['GBP', 100], ILA: ['ILS', 100], ZAc: ['ZAR', 100] };
export const mainCcy = (c) => MINOR[c]?.[0] ?? c;
export const priceInMain = (price, c) => price == null ? null : price / (MINOR[c]?.[1] ?? 1);

// Dollars per unit of each currency. Yahoo sometimes returns a garbage quote,
// so a rate that moved over 20% since the last run keeps its old value.
const FX_FILE = new URL('./fx.json', import.meta.url);
export async function fxRates(ccys) {
    const old = readJson(FX_FILE, { rates: {} }).rates;
    const out = { ...old, USD: 1 };
    const want = [...new Set(ccys.filter(Boolean).map(mainCcy))].filter(c => c !== 'USD');
    if (want.length) {
        const quotes = await yf.quote(want.map(c => c + 'USD=X'), {}, { validateResult: false });
        const got = new Map((quotes || []).map(q => [q.symbol.slice(0, 3), q.regularMarketPrice]));
        for (const c of want) {
            const v = got.get(c);
            if (!(v > 0)) { console.log(`fx: no rate for ${c}${old[c] ? ', keeping the old one' : ''}`); continue; }
            if (old[c] && Math.abs(v / old[c] - 1) > 0.2) { console.log(`fx: ${c} moved from ${old[c]} to ${v}, keeping the old rate`); continue; }
            out[c] = v;
        }
    }
    writeFileSync(FX_FILE, JSON.stringify({ fetchedAt: new Date().toISOString(), rates: out }, null, 1));
    return out;
}
