// The real funds each basket is compared with: ten largest holdings, sector
// mix and price. Writes funds.json. One request per fund, cached 20 hours.
// Usage: node fetch-funds.mjs [--force]
import { writeFileSync } from 'fs';
import { yf, pool, readJson, ageDays } from './yahoo-pool.mjs';
import { BASKETS, MARKET } from './basket-rules.mjs';

const OUT = new URL('./funds.json', import.meta.url);
const syms = [...new Set([...BASKETS.map(b => b.fund).filter(Boolean), ...Object.values(MARKET)])];
const old = readJson(OUT, { funds: {} }).funds;
if (!process.argv.includes('--force') && ageDays(OUT) < 20 / 24 && syms.every(s => old[s])) { console.log('funds: cache is fresh'); process.exit(0); }
const funds = { ...old };
const failures = await pool(syms, async (sym) => {
    const q = await yf.quoteSummary(sym, { modules: ['price', 'topHoldings', 'fundProfile'] }, { validateResult: false });
    const top = (q.topHoldings?.holdings || []).map(h => ({ sym: h.symbol, name: h.holdingName, pct: (h.holdingPercent ?? 0) * 100 }));
    if (!(q.price?.regularMarketPrice > 0)) throw new Error('no price');
    funds[sym] = {
        name: q.price.longName || q.price.shortName || sym, price: q.price.regularMarketPrice,
        fee: q.fundProfile?.feesExpensesInvestment?.annualReportExpenseRatio ?? null,
        top: top.length ? top : (old[sym]?.top ?? []), fetchedAt: new Date().toISOString(),
    };
}, { conc: 2 });
writeFileSync(OUT, JSON.stringify({ fetchedAt: new Date().toISOString(), funds }, null, 1));
console.log(`funds: ${syms.length - failures.length} of ${syms.length} refreshed${failures.length ? ', failed: ' + failures.map(f => f.item).join(', ') : ''}`);
