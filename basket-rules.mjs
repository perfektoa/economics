// The rules behind each basket on baskets.html. One entry per basket, so
// adding one means adding an entry here and nothing else.
//
//   from      'us' or 'foreign'
//   largest   start from this many of the largest companies
//   smallerThan   skip this many of the largest first
//   minCap    smallest market value, in dollars
//   reject    the reason a company is left out, or null if it qualifies
//   steps     cuts made in order before ranking: keep a share, a count, or whatever passes a test
//   score     the number to rank on, highest first. null = cannot be ranked
//   n         how many to hold
//   weight    'equal', 'cap' (market value) or 'fcf' (free cash flow)
//   maxWeight largest share any one company may have, in percent
//   maxSector largest share any one sector may have, in percent
//   fund      the real fund to compare with
//   show      columns printed beside each holding
//   rule, differs   plain-language text for the page

// IDEV covers the same 22 foreign markets as our list. VEA and SCHF add South Korea.
export const MARKET = { us: 'SPY', foreign: 'IDEV' };

// Markets that count as developed outside the US, plus the small places where
// companies from those markets register.
export const DEVELOPED = new Set(['Japan', 'United Kingdom', 'France', 'Germany', 'Switzerland', 'Netherlands', 'Sweden', 'Denmark',
    'Norway', 'Finland', 'Italy', 'Spain', 'Portugal', 'Belgium', 'Austria', 'Ireland', 'Australia', 'New Zealand', 'Hong Kong',
    'Singapore', 'Canada', 'Israel', 'Luxembourg', 'Bermuda', 'Jersey', 'Guernsey', 'Isle of Man', 'Macau', 'Monaco',
    'Liechtenstein', 'Malta', 'Gibraltar', 'Faroe Islands']);

// Mainland Chinese companies with a head office elsewhere, mostly Hong Kong.
// Index makers count them as China. Accounts kept in yuan give most of them
// away (PDD, registered in Ireland). The names below keep theirs in other
// currencies. Hand-made, so not complete.
const CHINESE = /\b(china|citic|cosco|cssc|cgn|guotai|guangdong|shanghai|shougang|zijin|lenovo|genscript|kingboard|tcl|mobvista|jinhai|jiaxin|tongguan|insilico|grand pharmaceutical|gofintech|zcloud|wh group|futu|trip com)\b/;
export const mainlandChinese = (c) => c.finCcy === 'CNY' || (['Hong Kong', 'Singapore', 'Macau', 'Bermuda'].includes(c.country)
    && (CHINESE.test(String(c.name).toLowerCase().replace(/[^a-z0-9]+/g, ' ')) && !/hong kong and china gas|mgm china/i.test(c.name)));

// "Airbus SE" and "AIRBUS SE" are one company. So are a company's ordinary and
// preference shares, which Yahoo gives the same name.
export const nameKey = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/&/g, ' and ').replace(/\(publ\)|\(the\)/g, ' ').replace(/[^a-z0-9 ]/g, ' ')
    .replace(/\b(the|plc|ag|se|sa|nv|n v|s a|ab|asa|as|a s|oyj|spa|s p a|ltd|limited|inc|incorporated|corp|corporation|co|company|group|holding|holdings|kgaa|publ)\b/g, ' ')
    .replace(/\s+/g, ' ').trim();

// Holding companies whose accounts include all of a business they only partly
// own. Dividing the whole business's cash flow by their own market value makes
// them look several times cheaper than they are. Hand-made, so not complete.
export const PART_OWNERS = {
    PAGP: 'its accounts include all of Plains All American, which it only partly owns',
    'CDI.PA': 'its accounts include all of LVMH, which it only partly owns',
    'HEIO.AS': 'its accounts include all of Heineken, which it only partly owns',
};

// Banks and insurers hold customers' money, so free cash flow and debt mean
// something else there.
const financial = (c) => c.sector === 'Financial Services' ? 'a financial company' : null;
const losing = (c) => c.profit == null ? 'no profit figure' : c.profit <= 0 ? 'lost money over the last year' : (c.fwdPe != null && c.fwdPe <= 0) ? 'analysts expect a loss' : null;

const cashCows = (o) => ({
    reject: (c) => financial(c) || losing(c) || (c.fcfUsd == null ? 'no cash flow statement' : c.fcfUsd <= 0 ? 'free cash flow is negative' : null),
    score: (c) => c.fcfEv, n: 100, weight: 'fcf', maxWeight: 2,
    show: ['fcfEv', 'fcfUsd', 'pe'], ...o,
});
// The steps Cambria publishes for SYLD and FYLD, in order. It does not publish
// the cutoffs inside steps 2 to 4, so those are ours.
const shareholderYield = (o) => ({
    reject: (c) => c.paidOut == null ? 'no cash flow statement' : null,
    steps: [
        { by: (c) => c.paidOut, share: 0.2, why: (c, line) => `paid out ${c.paidOut.toFixed(1)}%, and the top fifth starts at ${line.toFixed(1)}%` },
        { by: (c) => c.cheapness, share: 2 / 3, why: () => 'among the most expensive third of the big payers' },
        { test: (c) => !(c.roa < 0) && !(c.netDebtEbitda > 6 && !/REIT|Utilities/.test(c.industry || '')), why: (c) => c.roa < 0 ? 'loses money on its assets' : 'net debt is over six years of operating profit' },
        { by: (c) => c.shYield, count: 160, why: () => 'not in the top 160 once debt repaid is added' },
        { by: (c) => c.w52, count: 100, perSector: 25, perCountry: o.from === 'foreign' ? 25 : null, why: (c, line, full) => full ? `its ${full} already has 25 holdings` : 'weaker 52-week price change than the 100 held' },
    ],
    score: (c) => c.shYield, n: 100, weight: 'equal',
    show: ['shYield', 'divY', 'buyY', 'debtY', 'cheapness', 'w52'], ...o,
});

// Schwab's prospectuses for SCHD and SCHY give the ten-year test, the four
// figures and the weight limits. They do not say how many of the highest
// yielders go through to the ranking, so the half is ours.
const partnership = (c) => /\bL\.? ?P\.?$|\bpartners\b.*\bL\.?P/i.test(c.longName || c.name || '');
const dividendGrowers = (o) => ({
    reject: (c) => !(c.divY > 0) ? 'pays no dividend' : /REIT/.test(c.industry || '') ? 'a real estate trust' : partnership(c) ? 'a partnership'
        : c.divYears == null ? 'no dividend record' : c.divYears < 10 ? `has paid a dividend for ${c.divYears} full year${c.divYears === 1 ? '' : 's'} in a row, and the rule wants 10` : null,
    n: 100, weight: 'cap', maxWeight: 4,
    show: ['growScore', 'divY', 'divGrow', 'roe', 'ocfDebt'], ...o,
    steps: [
        { by: (c) => c.divY, share: 0.5, why: (c, line) => `yields ${c.divY.toFixed(2)}%, and the top half starts at ${line.toFixed(2)}%` },
        { rankOn: ['ocfDebt', 'roe', 'divY', 'divGrow'], into: 'growScore', by: (c) => c.growScore, count: o.shortlist ?? 100, why: (c, line) => `scores ${c.growScore.toFixed(1)} on the four figures, and the cut is ${line.toFixed(1)}` },
        ...(o.shortlist ? [{ by: (c) => c.vol == null ? null : -c.vol, count: 100, why: (c, line) => `its price swings ${c.vol.toFixed(0)}% a year, and the cut is ${(-line).toFixed(0)}%` }] : []),
    ],
    score: (c) => c.growScore,
});

export const BASKETS = [
    cashCows({
        id: 'cows-us', name: 'Cash Cows US', from: 'us', largest: 1000, fund: 'COWZ',
        rule: 'From the 1,000 largest US companies, leave out financials and anything losing money. Rank the rest on free cash flow over the last twelve months divided by enterprise value (market value plus debt minus cash). Hold the top 100, weighted by free cash flow, none over 2%.',
        differs: 'COWZ also drops companies whose free cash flow or earnings are forecast to be negative over the next two years. We only have the earnings forecast.',
    }),
    cashCows({
        id: 'cows-small', name: 'Cash Cows US Small', from: 'us', smallerThan: 1000, largest: 1500, fund: 'CALF',
        rule: 'The same rule as Cash Cows US, applied to the next 1,500 companies by size.',
        differs: 'CALF is a loose comparison. Despite its name, its largest holdings include companies worth over $20 billion, bigger than anything in this basket.',
    }),
    cashCows({
        id: 'cows-foreign', name: 'Cash Cows Foreign', from: 'foreign', largest: 1000, fund: 'ICOW',
        rule: 'The same rule as Cash Cows US, applied to the 1,000 largest companies in 22 developed markets outside the US.',
        differs: 'ICOW picks from the FTSE Developed ex-US index, which counts South Korea as developed. Our 22 markets follow MSCI, which does not.',
    }),
    shareholderYield({
        id: 'yield-us', name: 'Shareholder Yield US', from: 'us', minCap: 300e6, fund: 'SYLD',
        rule: 'Start with US companies worth $300 million or more. Take the fifth that paid out the most: dividends plus buybacks, minus new shares sold, as a share of market value. Drop the most expensive third of those, then companies losing money or deep in debt. Add debt repaid and keep the top 160. Hold the 100 of those with the best 52-week price change, in equal amounts, with no more than 25 from one sector.',
        differs: 'These are the steps Cambria publishes for SYLD. It does not publish the cutoffs, so apart from the top fifth they are ours. Dividends and buybacks count for at most 15 points each and debt repaid for at most 10, so a one-off sale of a division cannot carry a company in.',
    }),
    shareholderYield({
        id: 'yield-foreign', name: 'Shareholder Yield Foreign', from: 'foreign', minCap: 1e9, fund: 'FYLD',
        rule: 'The same steps as Shareholder Yield US, applied to companies worth $1 billion or more in 22 developed markets outside the US, with no more than 25 from one country.',
        differs: 'These are the steps Cambria publishes for FYLD. It does not publish the cutoffs, so apart from the top fifth they are ours.',
    }),
    {
        id: 'quality-us', name: 'Quality US', from: 'us', largest: 600, fund: 'QUAL',
        reject: losing, score: (c) => c.qualityRank, n: 125, weight: 'cap', maxWeight: 5, show: ['qualityRank', 'roe', 'de'],
        rule: 'From the 600 largest US companies, rank each against its own sector on return on equity (high) and debt to equity (low). Hold the top 125, weighted by market value, none over 5%.',
        differs: 'QUAL also scores how steady earnings have been over five years, which we do not store.',
    },
    {
        id: 'quality-foreign', name: 'Quality Foreign', from: 'foreign', largest: 800, fund: 'IQLT',
        reject: losing, score: (c) => c.qualityRank, n: 250, weight: 'cap', maxWeight: 5, show: ['qualityRank', 'roe', 'de'],
        rule: 'The same rule as Quality US, applied to the 800 largest companies in 22 developed markets outside the US. Holds 250.',
        differs: 'IQLT also scores how steady earnings have been over five years, which we do not store.',
    },
    {
        id: 'value-us', name: 'Value US', from: 'us', largest: 600, fund: 'VLUE',
        reject: losing, score: (c) => c.valueRank, n: 150, weight: 'cap', maxWeight: 5, show: ['valueRank', 'fwdPe', 'pb', 'ocfEv'],
        rule: 'From the 600 largest US companies, rank each against its own sector on forward P/E (low), price to book (low) and operating cash flow divided by enterprise value (high). Hold the top 150, weighted by market value, none over 5%.',
        differs: 'VLUE also holds each sector at its share of the whole market. Ours lets the sector mix fall where it falls.',
    },
    {
        id: 'value-foreign', name: 'Value Foreign', from: 'foreign', largest: 800, fund: 'IVLU',
        reject: losing, score: (c) => c.valueRank, n: 250, weight: 'cap', maxWeight: 5, show: ['valueRank', 'fwdPe', 'pb', 'ocfEv'],
        rule: 'The same rule as Value US, applied to the 800 largest companies in 22 developed markets outside the US. Holds 250.',
        differs: 'IVLU also holds each sector at its share of the whole market.',
    },
    {
        id: 'momentum-us', name: 'Momentum US', from: 'us', largest: 600, fund: 'MTUM',
        score: (c) => c.w52, n: 125, weight: 'cap', maxWeight: 5, show: ['w52', 'pe'],
        rule: 'From the 600 largest US companies, hold the 125 whose price rose the most over 52 weeks, weighted by market value, none over 5%.',
        differs: 'MTUM blends 6-month and 12-month gains, skips the latest month, and divides by how much the price swings. We only store the 52-week change.',
    },
    {
        id: 'momentum-foreign', name: 'Momentum Foreign', from: 'foreign', largest: 800, fund: 'IMTM',
        score: (c) => c.w52, n: 250, weight: 'cap', maxWeight: 5, show: ['w52', 'pe'],
        rule: 'The same rule as Momentum US, applied to the 800 largest companies in 22 developed markets outside the US. Holds 250. Gains are in each stock\'s own currency.',
        differs: 'IMTM blends 6-month and 12-month gains, skips the latest month, and divides by how much the price swings.',
    },
    {
        id: 'dividend-us', name: 'High Dividend US', from: 'us', largest: 500, fund: 'SPYD',
        reject: (c) => c.divY > 0 ? null : 'pays no dividend', score: (c) => c.divY, n: 80, weight: 'equal', show: ['divY', 'divCover', 'pe'],
        rule: 'From the 500 largest US companies, hold the 80 with the highest dividend yield in equal amounts.',
        differs: 'SPYD picks from the S&P 500 itself, whose member list is close to the 500 largest but not the same.',
    },
    dividendGrowers({
        id: 'growers-us', name: 'Dividend Growers US', from: 'us', minCap: 500e6, fund: 'SCHD', maxSector: 25,
        rule: 'Start with US companies worth $500 million or more that have paid a dividend every year for at least ten years. No real estate trusts or partnerships. Keep the half with the highest yield. Rank those on four figures counted equally: operating cash flow against debt, return on equity, dividend yield, and dividend growth over five years. Hold the top 100, weighted by market value, none over 4% and no sector over 25%.',
        differs: 'SCHD\'s prospectus gives the ten years, the four figures and the limits. It does not say how many of the highest yielders get ranked, so the half is ours. SCHD picks once a year and then mostly holds, so its list lags ours.',
    }),
    dividendGrowers({
        id: 'growers-foreign', name: 'Dividend Growers Foreign', from: 'foreign', largest: 1000, fund: 'SCHY', maxSector: 15, shortlist: 200,
        show: ['growScore', 'divY', 'divGrow', 'roe', 'ocfDebt', 'vol'],
        rule: 'The same steps as Dividend Growers US, applied to the 1,000 largest companies in 22 developed markets outside the US. Keep the 200 best on the four figures, then hold the 100 of those whose prices swung least over the last year. Weighted by market value, none over 4% and no sector over 15%.',
        differs: 'SCHY starts from a larger list that includes emerging markets, up to 15% of the fund, and keeps 400 before the price-swing test. With a smaller list, we keep 200.',
    }),
    {
        id: 'steady-us', name: 'Low Beta US', from: 'us', largest: 500, fund: 'SPLV',
        reject: (c) => c.beta > 0 ? null : 'no usable beta', score: (c) => -c.beta, n: 100, weight: 'equal', show: ['beta', 'divY', 'pe'],
        rule: 'From the 500 largest US companies, hold the 100 with the lowest beta in equal amounts. Beta of 0.5 means the stock has moved about half as much as the market.',
        differs: 'SPLV ranks on how much each price swings by itself, and weights the steadiest most. Beta measures movement with the market.',
    },
    {
        id: 'magic-us', name: 'Magic Formula', from: 'us', minCap: 300e6, fund: null,
        reject: (c) => financial(c) || (c.sector === 'Utilities' ? 'a utility' : c.mf == null ? 'no profit' : null), score: (c) => -c.mf, n: 30, weight: 'equal', show: ['pe', 'roa', 'mf'],
        rule: 'Joel Greenblatt\'s rule: rank every US company on cheapness (earnings yield) and on profitability (return on assets), add the two ranks, and hold the best 30 in equal amounts. No financials or utilities.',
        differs: 'No fund follows this rule, so it is compared with SPY only. Greenblatt uses operating profit and tangible capital. We use P/E and return on assets.',
    },
];
