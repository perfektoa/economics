// Builds baskets.html: rule-based stock baskets in the style of well-known
// ETFs, for the US and for 22 foreign developed markets. The rules live in
// basket-rules.mjs and the arithmetic in basket-engine.mjs.
//
// The first build of a month also saves every basket to
// snapshots/baskets-YYYY-MM.json.gz. fetch-track.mjs measures those saved
// baskets against the real funds. Nothing is ever tested on past prices with
// today's numbers, because that would be picking winners after the race.
// Educational display, not investment advice.
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'fs';
import { gzipSync } from 'zlib';
import { readJson } from './yahoo-pool.mjs';
import { BASKETS, MARKET, nameKey } from './basket-rules.mjs';
import { loadCompanies, pick } from './basket-engine.mjs';

const at = (p) => new URL(p, import.meta.url);
const { companies, alias, emerging, usAt, foreignAt } = loadCompanies();
const nUs = companies.filter(c => c.from === 'us').length, nFo = companies.length - nUs;
if (!nUs && !nFo) { console.log('baskets: no data yet. Run screener.ps1 first.'); process.exit(0); }
const withCash = (from, min) => { const l = companies.filter(c => c.from === from && c.capUsd >= min); return l.length ? l.filter(c => c.ocfUsd != null).length / l.length : 0; };
const covUs = withCash('us', 300e6), covFo = withCash('foreign', 1e9);
const funds = readJson(at('./funds.json'), { funds: {} }).funds;
const track = readJson(at('./track.json'), { months: [] });

const bySym = new Map(companies.map(c => [c.sym, c]));
const byName = new Map(companies.map(c => [c.from + nameKey(c.name), c]));
// A fund's holding, as Yahoo writes it, matched to one of our companies.
const findHolding = (h, from) => {
    const s = h.sym || '', forms = [s, s.replace('-', '/'), s.replace('-', '.')];
    for (const f of forms) { const c = bySym.get(f) || bySym.get(alias.get(f)); if (c) return c; }
    return byName.get(from + nameKey(h.name)) || null;
};
const mix = (held, key) => {
    const m = {};
    for (const c of held) m[c[key] || 'Unknown'] = (m[c[key] || 'Unknown'] || 0) + c.weight;
    const all = Object.entries(m).sort((a, b) => b[1] - a[1]).map(([k, v]) => [k, +v.toFixed(1)]);
    return all.length <= 11 ? all : [...all.slice(0, 10), ['Other', +all.slice(10).reduce((s, x) => s + x[1], 0).toFixed(1)]];
};
const median = (a) => { a = a.filter(v => v != null && isFinite(v)).sort((x, y) => x - y); return a.length ? a[a.length >> 1] : null; };
const wavg = (held, k) => { const l = held.filter(c => c[k] != null), w = l.reduce((s, c) => s + c.weight, 0); return w ? +(l.reduce((s, c) => s + c.weight * c[k], 0) / w).toFixed(2) : null; };
const chain = (months, k) => { const l = months.map(m => m[k]); return l.length && l.every(v => v != null) ? +((l.reduce((p, v) => p * (1 + v / 100), 1) - 1) * 100).toFixed(2) : null; };

const where = new Map();
const baskets = BASKETS.map(rule => {
    const r = pick(rule, companies);
    r.held.forEach(c => { if (!where.has(c.sym)) where.set(c.sym, []); where.get(c.sym).push({ id: rule.id, name: rule.name, rank: c.rank }); });
    return { rule, ...r };
}).map(({ rule, held, why, size, qualified, errors, stages }) => {
    const rankOf = new Map(held.map(c => [c.sym, c.rank])), fund = funds[rule.fund];
    const fundTop = (fund?.top || []).map(h => {
        const c = findHolding(h, rule.from);
        if (!c) return { ...h, why: /XX$/.test(h.sym || '') ? 'cash' : 'not in our data' };
        return { ...h, rank: rankOf.get(c.sym) ?? null, why: rankOf.has(c.sym) ? '' : c.from !== rule.from ? (c.from === 'us' ? 'counted as a US company here' : 'counted as foreign here') : why.get(c.sym) ?? 'not picked' };
    });
    const months = track.months.filter(m => m.baskets[rule.id]).map(m => ({ from: m.from, to: m.to, final: m.final, basket: m.baskets[rule.id].ret, fund: rule.fund ? m.funds[rule.fund] ?? null : null, market: m.funds[MARKET[rule.from]] ?? null }));
    return {
        id: rule.id, name: rule.name, from: rule.from, rule: rule.rule, differs: rule.differs, show: rule.show,
        fund: rule.fund, fundName: fund?.name ?? rule.fund, fundFee: fund?.fee ?? null, fundTop, market: MARKET[rule.from],
        size, qualified, errors, stages,
        stats: { pe: median(held.map(c => c.pe)), divY: wavg(held, 'divY'), paidOut: wavg(held, 'paidOut'), w52: median(held.map(c => c.w52)) },
        sectors: mix(held, 'sector'), countries: mix(held, 'country'),
        months, track: months.length ? { basket: chain(months, 'basket'), fund: chain(months, 'fund'), market: chain(months, 'market') } : null,
        held: held.map(c => ({
            rank: c.rank, sym: c.sym, name: c.name, usListing: c.usListing ?? (c.from === 'foreign' && c.listedIn === 'United States' ? c.sym : null),
            country: c.country, sector: c.sector, industry: c.industry, weight: c.weight, capUsd: Math.round(c.capUsd),
            ...Object.fromEntries(rule.show.map(k => [k, c[k] ?? null])),
            also: where.get(c.sym).length - 1, notes: c.notes, flags: c.notes.length,
        })),
    };
});
const several = [...where.entries()].filter(([, l]) => l.length >= 3)
    .map(([sym, l]) => { const c = bySym.get(sym); return { sym, name: c.name, from: c.from, sector: c.sector, capUsd: Math.round(c.capUsd), baskets: l }; })
    .sort((a, b) => b.baskets.length - a.baskets.length || b.capUsd - a.capUsd);

// ── monthly snapshot ────────────────────────────────────────────────────────
// Written once a month, and only from complete data: a basket saved while half
// the cash flow statements were missing would be measured for a month.
const ready = nUs >= 2500 && nFo >= 1200 && covUs >= 0.85 && covFo >= 0.85;
const ym = new Date().toISOString().slice(0, 7), snapFile = at(`./snapshots/baskets-${ym}.json.gz`);
mkdirSync(at('./snapshots/'), { recursive: true });
if (!existsSync(snapFile) && ready) {
    const snap = { takenAt: new Date().toISOString(), format: 1, note: 'Each basket as it stood on takenAt. w is the weight in percent, p the price in ccy.',
        baskets: baskets.map(b => ({ id: b.id, name: b.name, from: b.from, fund: b.fund, rule: b.rule, held: b.held.map(h => { const c = bySym.get(h.sym); return { s: h.sym, w: h.weight, p: c.price, ccy: c.ccy }; }) })) };
    writeFileSync(snapFile, gzipSync(JSON.stringify(snap)));
    console.log(`snapshot written: snapshots/baskets-${ym}.json.gz`);
} else if (!ready) console.log(`baskets: no monthly snapshot, data incomplete (US ${nUs}, foreign ${nFo}, cash flow ${Math.round(covUs * 100)}% and ${Math.round(covFo * 100)}%)`);

const first = track.months[0]?.from, last = track.months.at(-1)?.to;
const DATA = { baskets, several, trackNote: first
    ? `Basket, Fund and Market are returns from ${first} to ${last}, with dividends, in dollars. Each basket is saved once a month and held until the next one. Trading costs are not counted. The fund's return is after its fee.`
    : 'Returns appear here after the first trading day. Each basket is saved once a month, held until the next one, and measured against the real fund.' };

const day = (d) => d ? d.slice(0, 16).replace('T', ' ') + ' UTC' : 'never';
const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Baskets — Real World</title>
<style>
:root { --bg:#16150f; --panel:#1e1c14; --line:#37331f; --ink:#e6e1d3; --muted:#9d9683; --accent:#e8b23c; --good:#4aa869; --bad:#d65344; --bar:#4489c8; }
* { box-sizing:border-box; }
body { background:var(--bg); color:var(--ink); font-family:Consolas,'Cascadia Mono',monospace; margin:0; padding:14px 18px; font-size:13px; }
h1 { font-size:18px; letter-spacing:1px; margin:0 0 4px; } h2 { font-size:15px; margin:0 0 6px; color:var(--accent); } h3 { font-size:11px; margin:0 0 8px; color:var(--muted); text-transform:uppercase; letter-spacing:.06em; }
a { color:var(--accent); text-decoration:none; } a:hover { text-decoration:underline; }
p { margin:0 0 8px; line-height:1.5; max-width:150ch; }
.sub { color:var(--muted); margin-bottom:12px; }
#tabs { margin-bottom:14px; } #tabs div { display:flex; flex-wrap:wrap; gap:6px; align-items:center; margin-bottom:6px; } #tabs div > .mut { width:56px; }
#tabs a { border:1px solid var(--line); border-radius:4px; padding:3px 9px; color:var(--ink); background:var(--panel); } #tabs a:hover { text-decoration:none; border-color:var(--accent); } #tabs a.on { border-color:var(--accent); color:var(--accent); }
.panel { background:var(--panel); border:1px solid var(--line); border-radius:6px; padding:10px 12px; margin-bottom:12px; } .panel p:last-child { margin-bottom:0; } summary { cursor:pointer; color:var(--accent); } details div { margin-top:5px; color:var(--muted); }
.cols { display:flex; flex-wrap:wrap; gap:12px; margin-bottom:12px; } .bars { background:var(--panel); border:1px solid var(--line); border-radius:6px; padding:10px 12px; flex:1 1 320px; min-width:0; overflow-x:auto; }
.bar { display:flex; align-items:center; gap:8px; height:20px; font-size:12px; } .bl { width:160px; flex:none; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; } .bt { flex:1; } .bt i { display:block; height:10px; min-width:2px; background:var(--bar); border-radius:0 4px 4px 0; } .bv { width:36px; text-align:right; color:var(--muted); }
table { border-collapse:collapse; } .scroll { overflow-x:auto; } .grid { width:100%; font-size:12.5px; } .mini { font-size:12px; width:100%; }
th,td { padding:4px 8px; border-bottom:1px solid var(--line); text-align:right; white-space:nowrap; font-variant-numeric:tabular-nums; }
th { color:var(--muted); text-transform:uppercase; font-size:10px; letter-spacing:.5px; } .grid th { position:sticky; top:0; background:var(--bg); } th[data-k] { cursor:pointer; user-select:none; } th[data-k]:hover { color:var(--accent); }
.l { text-align:left; } .tk { color:var(--accent); font-weight:700; } .nm,.nm2 { max-width:240px; overflow:hidden; text-overflow:ellipsis; } .nm2 { max-width:170px; } .mini td.why { white-space:normal; } .bars.wide { flex-grow:1.6; }
tr[data-open] { cursor:pointer; } .grid tbody tr:hover td { background:#262319; } .grid td.grp { text-align:left; color:var(--muted); padding-top:12px; text-transform:uppercase; font-size:11px; letter-spacing:.06em; }
.mut { color:var(--muted); } .good { color:var(--good); } .bad { color:var(--bad); } .warn { color:var(--accent); } .help { cursor:help; }
footer { color:var(--muted); margin-top:18px; font-size:11px; line-height:1.6; border-top:1px solid var(--line); padding-top:10px; }
@media (max-width:760px) { body { padding:10px; } #view { overflow-x:auto; } .bl { width:120px; } }
</style></head><body>
<h1>BASKETS <span class="mut">— real world</span></h1>
<div class="sub">${baskets.length} rule-based baskets in the style of well-known ETFs · ${nUs.toLocaleString('en-US')} US and ${nFo.toLocaleString('en-US')} foreign companies · US data ${day(usAt)}, foreign ${day(foreignAt)} · <a href="dashboard.html">economics monitor →</a> · <a href="screener.html">value screener →</a></div>
<nav id="tabs"></nav>
<main id="view"></main>
<footer>
Every basket is a fixed rule applied to the same data, with no judgment added. Prices and statements come from Yahoo Finance, share counts from SEC filings.
Foreign companies are those with headquarters in 22 developed markets outside the US and a market value of $1 billion or more, held through their home listing. Figures are converted to dollars at today's rates.
Companies based in emerging markets such as China, Taiwan and Brazil are in neither group: ${emerging} with a US listing were left out.
A company registered abroad counts as American when it reports in dollars under US accounting rules and trades only in the US (Accenture, Medtronic).
Educational tool; not investment advice.
</footer>
<script>
const DATA = ${JSON.stringify(DATA).replace(/</g, '\\u003c')};
${readFileSync(at('./baskets-page.js'), 'utf8')}
</script></body></html>`;
writeFileSync(at('./baskets.html'), html);
console.log(`baskets.html written: ${nUs} US and ${nFo} foreign companies, cash flow for ${Math.round(covUs * 100)}% and ${Math.round(covFo * 100)}%`);
for (const b of baskets) console.log(`  ${b.name.padEnd(26)} ${String(b.held.length).padStart(3)} of ${b.qualified}  ${b.fund ? b.fund + ' top ten held: ' + b.fundTop.filter(x => x.rank).length : 'no fund'}`);
