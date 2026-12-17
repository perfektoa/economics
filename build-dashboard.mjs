// Builds dashboard.html from the cached FRED data.
// Usage: node build-dashboard.mjs
//
// Educational tool: displays conditions and documented historical tendencies.
// It does not recommend trades and is not investment advice.
import { readFileSync, writeFileSync, existsSync } from 'fs';
import { SERIES } from './series.mjs';

const DATA_DIR = new URL('./data/', import.meta.url);
const load = (id) => {
    const f = new URL(`./${id}.json`, DATA_DIR);
    return existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')).obs : null;
};

// ── transforms ──────────────────────────────────────────────────────────────
const ym = (d) => d.slice(0, 7);
function toMonthly(obs) {
    // last observation per calendar month → [ [ 'YYYY-MM', value ], ... ]
    const out = [];
    for (const o of obs) {
        const m = ym(o.d);
        if (out.length && out[out.length - 1][0] === m) out[out.length - 1][1] = o.v;
        else out.push([m, o.v]);
    }
    return out;
}
function yoy(monthly) {
    const idx = new Map(monthly.map(([m, v]) => [m, v]));
    const out = [];
    for (const [m, v] of monthly) {
        const prev = idx.get(`${+m.slice(0, 4) - 1}${m.slice(4)}`);
        if (prev != null && prev !== 0) out.push([m, (v / prev - 1) * 100]);
    }
    return out;
}
const monthsBetween = (a, b) => (+b.slice(0, 4) - +a.slice(0, 4)) * 12 + (+b.slice(5, 7) - +a.slice(5, 7));

// ── assemble series ─────────────────────────────────────────────────────────
const NOW_YM = new Date().toISOString().slice(0, 7);
const STALE_DROP_MONTHS = 30, STALE_FLAG_MONTHS = 6;

const built = {}; const dropped = [];
for (const s of SERIES) {
    if (s.group === 'meta') continue;
    const obs = load(s.id);
    if (!obs || obs.length < 13) { dropped.push(`${s.label} (no data)`); continue; }
    let pts = toMonthly(obs);
    if (s.kind === 'yoy') pts = yoy(pts);
    if (s.scale) pts = pts.map(([m, v]) => [m, v * s.scale]);
    if (pts.length < 2) { dropped.push(`${s.label} (too short)`); continue; }
    const lastYm = pts[pts.length - 1][0];
    const staleMonths = monthsBetween(lastYm, NOW_YM);
    // Staleness must be judged against how often the series PUBLISHES. A flat
    // 30-month cutoff silently dropped every annual series 2.5 years into its
    // normal publication cycle — the WID wealth shares, the Gini, real median
    // income — all current data that simply arrives once a year with a lag.
    // Allow 3x the series' own typical observation gap, floored at the flat
    // cutoff so fast series keep the strict rule.
    const gaps = pts.slice(-6).map((p, i, a) => i ? monthsBetween(a[i - 1][0], p[0]) : 0).filter(Boolean).sort((a, b) => a - b);
    const typGap = gaps[Math.floor(gaps.length / 2)] || 1;
    const allow = Math.max(STALE_DROP_MONTHS, typGap * 3);
    if (staleMonths > allow) { dropped.push(`${s.label} (stale: ends ${lastYm})`); continue; }
    if (s.fallbackFor && built[s.fallbackFor]) continue;
    built[s.id] = {
        id: s.id, label: s.label, unit: s.unit, dec: s.dec, group: s.group,
        pts, latest: pts[pts.length - 1][1], asOf: lastYm,
        stale: staleMonths > STALE_FLAG_MONTHS,
        d3: delta(pts, 3), d12: delta(pts, 12),
        p: pctile(pts), since: pts[0][0].slice(0, 4),
    };
}
// Percentile of the latest value within the series' own full history
function pctile(pts) {
    const vals = pts.map(p => p[1]);
    const last = vals[vals.length - 1];
    const below = vals.filter(v => v <= last).length;
    return Math.round(100 * below / vals.length);
}

// Series published by the Bureau of Labor Statistics. Flagged because the
// agency's measurement capacity is documented as degraded: CPI collection was
// dropped in three metro areas with a 15% sample cut across the other 72 (July
// 2026), 350 PPI industry indexes were discontinued (May 2026), the October
// 2025 household survey was lost entirely to the shutdown, and response rates
// keep falling. At current sample sizes a swing of fewer than 50 survey
// responses moves the headline unemployment rate by 0.1 point. Separately, the
// BLS commissioner was fired in August 2025 after a weak jobs report the
// president called "rigged"; career staff and former commissioners across both
// parties reject the falsification claim, and the sampling problem is the
// better-evidenced concern. Treat single-month moves in these series as noise
// until confirmed by a second month or by an independent series.
// Consumer sentiment is University of Michigan, not BLS — it was wrongly
// flagged here at first. Jobless claims are Department of Labor, also not BLS.
const BLS_SOURCED = new Set([
    'CPIAUCSL', 'CPILFESL', 'UNRATE', 'PAYEMS', 'CES0500000003', 'CUSR0000SEHA',
    'PAY25R', 'PAY50R',
]);
const BLS_NOTE = 'Published by the BLS. Sample sizes have been cut and response rates are falling — a swing of under 50 survey responses can move the unemployment rate by 0.1 point. Single-month moves in this series are weak evidence on their own.';

// Plain-English explanation of what each indicator IS, and what pushes it each
// way. Shown on forecast questions so answering one does not require already
// knowing the jargon.
const PLAIN = {
    MARGINGDP: ['Money people have borrowed from their brokers to buy stocks, measured against the size of the whole economy. FINRA publishes the debt monthly; dividing by GDP makes different eras comparable.',
        'It rises when investors borrow more to chase a rising market, and falls when they get margin calls and are forced to sell. That forced selling is the point: this is the one kind of debt that MUST unwind when prices fall, so a high reading means any decline gets amplified. Prior peaks: 2.8% at the 2000 top, 2.6% in 2007, 3.8% in 2021 — each within months of a major market top. The growth rate matters more than the level: both 2000 and 2021 topped within months of the year-over-year growth running above 50%.'],
    T10Y2Y: ['The gap between what the government pays to borrow for 10 years and for 2 years, in percentage points.',
        'Normally lending for longer earns more, so the gap is positive. It NARROWS when short rates rise or long rates fall, and WIDENS when the Fed cuts (which pulls the 2-year down) or when investors demand more for long-term inflation risk. Below zero is "inverted", which has preceded every US recession since the 1970s.'],
    DFEDTARU: ['The top of the Fed\'s target range for overnight lending between banks — the rate everything else is priced off.',
        'It only moves when the Fed votes to move it, at eight scheduled meetings a year. Higher means tightening, lower means easing.'],
    CPIAUCSL: ['The Consumer Price Index: the cost of a fixed basket of goods and services. Inflation is how much it rose versus a year earlier.',
        'Pushed up by energy, rent and wages; pulled down by falling commodity prices and weak demand. Rent alone is about a third of the basket.'],
    T5YIFR: ['What bond markets expect inflation to average over five years, starting five years from now — the market\'s view of long-run inflation.',
        'It is a measure of credibility rather than current prices: it moves when investors change their mind about whether inflation gets controlled eventually.'],
    UNRATE: ['The share of people who want a job and cannot find one. It counts only those actively looking — people who give up stop counting.',
        'It drifts down slowly during expansions and jumps violently in recessions. A flat reading is common: about a quarter of months show no change at all.'],
    ICSA: ['How many people filed for unemployment benefits for the first time last week — the fastest read on layoffs there is.',
        'Rising claims mean firing is picking up. Very low claims mean almost nobody is being let go. It is weekly and noisy, so single prints mislead.'],
    YH_SPX: ['The S&P 500 — the 500 largest US listed companies, weighted by size.',
        'Historically rises in about 60% of any given three-month window. Currently the largest five companies are a fifth of the whole index, so it is less diversified than it looks.'],
    YH_NDX: ['The Nasdaq Composite — heavily weighted toward technology.',
        'More volatile than the S&P 500 in both directions, because it is concentrated in fewer, faster-growing companies.'],
    YH_GOLD: ['The price of an ounce of gold.',
        'Historically rises when inflation-adjusted interest rates fall, when governments look fiscally strained, and when people distrust currencies. It pays no income, so it competes badly when safe rates are high.'],
    YH_SILVER: ['The price of an ounce of silver.',
        'Follows gold but moves further in both directions, because roughly half of demand is industrial rather than monetary.'],
    PCOPPUSDM: ['The price of a tonne of copper — nicknamed "Dr. Copper" for tracking global industrial activity.',
        'Rises with construction, electrification and manufacturing demand; falls when global growth slows. Supply is slow to respond, so shortages persist.'],
    DCOILWTICO: ['The price of a barrel of US crude oil.',
        'Driven by supply disruptions and global demand. Acts as a tax on consumers when it spikes, and eventually kills its own demand.'],
    BAMLH0A0HYM2: ['The extra interest that risky, low-rated companies must pay over what the US government pays — the market\'s price for corporate default risk.',
        'It NARROWS when lenders feel safe and WIDENS fast when they get scared. Currently near record tights, meaning almost no cushion if sentiment turns.'],
    VIXCLS: ['How much price movement options traders expect in the S&P 500 over the next month. Often called the fear gauge.',
        'Grinds lower during calm stretches and spikes on shocks. Spikes are usually short-lived; it reverts toward the mid-to-high teens.'],
    HOUST: ['How many new homes builders began construction on, at an annual rate.',
        'Very sensitive to mortgage rates, and one of the earliest indicators to turn before a recession. Also extremely noisy month to month.'],
    MORTGAGE30US: ['The average rate on a 30-year fixed mortgage.',
        'Tracks the 10-year Treasury yield rather than the Fed\'s rate directly, so Fed cuts do not automatically bring it down.'],
    DTWEXBGS: ['The dollar measured against a basket of trading partners\' currencies, weighted by trade volume.',
        'Rises when US rates are relatively high or when investors want safety; falls when the Fed eases more than others do.'],
    YH_USDJPY: ['How many yen one dollar buys. Higher means a weaker yen.',
        'Driven by the gap between US and Japanese interest rates. When it gets stretched, unwinds can be sudden and violent — August 2024 forced global selling.'],
    YH_BTC: ['The price of one bitcoin.',
        'Trades mostly on liquidity and risk appetite. Far more volatile than any other asset here.'],
    UMCSENT: ['A survey asking households how they feel about their finances and the economy.',
        'Tracks prices at the pump and the supermarket more than it tracks unemployment. Historically a contrarian marker: troughs have preceded above-average stock returns.'],
};

// Directionality: is a HIGH value good, bad, or not a moral question?
const DIR = {
    GDPNOW: 'good', A191RL1Q225SBEA: 'good', PAYEMS: 'good', INDPRO: 'good', UMCSENT: 'good', HOUST: 'good',
    CPIAUCSL: 'bad', CPILFESL: 'bad', UNRATE: 'bad', ICSA: 'bad', BAMLH0A0HYM2: 'bad', VIXCLS: 'bad', MORTGAGE30US: 'bad',
    NFCI: 'bad', DRCCLACBS: 'bad', DRSFRMACBS: 'bad', BREADTH: 'good',
    WFRBST01134: 'bad', WFRBSB50215: 'good', PRS85006173: 'good', MEHOINUSA672N: 'good',
    SIPOVGINIUSA: 'bad', WEALTHGAP: 'bad', GFDEGDQ188S: 'bad', FYOIGDA188S: 'bad',
    WFRBSTP1300: 'bad', WFRBST01122: 'bad', A006RE1Q156NBEA: 'good', WEALTHGDP: 'bad',
    RENTWAGE: 'bad', BETA: 'bad', CAPSHARE: 'bad', PUBWEALTH: 'good',
    MARGINGDP: 'bad',
    PAY25R: 'good', PAY50R: 'good', LABORSHARE: 'good', BENWEEKS: 'bad', JOBSPER100: 'good',
    DWA_EA_T10: 'bad', DWA_DE_T10: 'bad', DWA_FR_T10: 'bad', DWA_IT_T10: 'bad', DWA_ES_T10: 'bad', DWA_NL_T10: 'bad',
    DWA_EA_B50: 'good', DWA_DE_B50: 'good', DWA_FR_B50: 'good', DWA_IT_B50: 'good', DWA_ES_B50: 'good', DWA_NL_B50: 'good',
    DWA_DE_MED: 'good', DWA_FR_MED: 'good', DWA_IT_MED: 'good', DWA_ES_MED: 'good',
    CAN_T20: 'bad', CAN_B20: 'good', CAN_TINC20: 'bad', CAN_MEAN: 'good',
    WID_GB_T1: 'bad', WID_GB_T10: 'bad', WID_JP_T1: 'bad', WID_JP_T10: 'bad', WID_AU_T1: 'bad', WID_AU_T10: 'bad',
};

// Historical tendencies at extremes — study prompts with base rates, not signals.
// playHigh/playLow: how investors have historically positioned at these levels.
// Hypothetical educational framing, NOT recommendations.
const EXTREME_NOTES = {
    MARGINGDP: { high: 'Borrowed money in brokerage accounts is at a record share of the economy — above the 2.8% of 2000, the 2.6% of 2007 and the 3.8% of 2021, each of which came within months of a major top. This debt is secured by the stocks themselves, so a falling market forces selling, which forces more falling. It measures fragility, not timing: the level was already at records a year before this reading.', low: 'Stock-market leverage is low relative to the economy — declines have less forced selling behind them.',
        playHigh: 'Historically: high margin-debt eras rewarded reducing leverage INTO strength rather than after the break — when the unwind comes, everything liquid gets sold at once, including the good positions. The unwind itself (debt falling 20%+ from its peak) has historically marked the late innings of the decline, not the start.', playLow: 'Historically: low-leverage markets fell more slowly in drawdowns; margin debt rebuilding from a trough accompanied durable early-cycle rallies.' },
    T10Y2Y: { low: 'Deep inversion has preceded every recession since the late 70s (6-24mo lead) — and the recession usually arrived around UN-inversion, not inversion.', high: 'A steep curve is early-cycle: historically among the better environments for risk assets and banks.',
        playLow: 'Historically: not an equity sell signal by itself (markets often rallied post-inversion); duration longs start accumulating; the de-risk trigger is UN-inversion + claims turning up.', playHigh: 'Historically: early-cycle longs — banks, small caps, cyclicals — historically did best from steep-curve starts.' },
    VIXCLS: { high: 'VIX spikes above the 90th percentile historically clustered near panic LOWS in stocks, not tops — fear peaks late.', low: 'Multi-year VIX lows = complacency; forward returns from here were historically mediocre.',
        playHigh: 'Historically: contrarian longs scale into equities during VIX spikes (never all at once — spikes can double); vol sellers wait for the backwardation to break.', playLow: 'Historically: cheap-vol regimes are where hedges/protective puts are bought, not sold; momentum longs ride but tighten stops.' },
    BAMLH0A0HYM2: { high: 'Credit spreads at crisis extremes (2008, 2020) historically preceded strong multi-year bond AND stock returns — max pessimism gets priced.', low: 'Spreads this tight leave no cushion; historically preceded below-average returns.',
        playHigh: 'Historically: crisis spreads were the generational long in credit — buying quality junk at 8-10% spreads paid for years.', playLow: 'Historically: up-in-quality rotation — swap junk for investment grade/treasuries; the asymmetric short is credit protection, but carry bleeds while you wait.' },
    UNRATE: { high: 'Unemployment peaks historically came at or after recession END — extreme highs were early-cycle buy zones in hindsight.', low: 'Multi-decade unemployment lows are late-cycle by definition; little labor slack left to fuel growth.',
        playHigh: 'Historically: maximum-pain unemployment prints were historically when early-cycle equity longs began.', playLow: 'Historically: late-cycle posture — trim leverage, favor quality, keep the shopping list ready.' },
    UMCSENT: { low: 'Consumer-sentiment troughs are a famous contrarian marker: forward 12m equity returns from sentiment lows were historically well above average.', high: 'Euphoric sentiment historically preceded modest forward returns.',
        playLow: 'Historically: one of the better-documented contrarian LONG prompts — misery troughs historically beat euphoria for forward returns. Shorting despair has been the losing side.', playHigh: 'Historically: euphoria = trim, rebalance, raise cash slowly.' },
    ICSA: { low: 'Claims at generational lows = tightest labor market; watch for the upturn — a sustained +15-20% rise off the low historically led recessions.', high: 'Claims spikes mark recessions in progress; the PEAK historically came near the stock market bottom.',
        playLow: 'Historically: stay long but define the exit NOW — the tradable signal is the sustained upturn off the low, not the low itself.', playHigh: 'Historically: claims peaking = historically near the equity bottom; contrarian longs watched for the rollover.' },
    CPIAUCSL: { high: 'Inflation extremes forced Fed tightening cycles (1974, 1980, 2022) — the playbook regime where cash/short bonds beat risk until the break.', low: 'Deflation-adjacent readings historically meant easy money ahead.',
        playHigh: 'Historically: inflation regimes favored real assets/energy longs and SHORT long-duration bonds until the Fed wins; the turn (CPI rolling over) flips it to duration longs.', playLow: 'Historically: disinflation = duration longs and growth-equity tailwinds.' },
    HOUST: { low: 'Housing-start collapses historically marked the depth of recessions — and the rebound led the recovery.', high: 'Construction booms at extremes preceded the 2006-type overhangs.',
        playLow: 'Historically: homebuilder longs from start-collapse extremes were among the great early-cycle trades (2011-12).', playHigh: 'Historically: supply overhang building — the eventual short thesis writes itself, but timing needed rate pressure too.' },
    DCOILWTICO: { high: 'Oil price extremes acted as a consumer tax — 1974/1980/2008 spikes preceded recessions and their own demand-destruction crash.', low: 'Oil collapses (1986, 2015, 2020) squeezed producers but acted as a consumer stimulus with a lag.',
        playHigh: 'Historically: ride energy longs with stops, rotate OUT of transports/consumers; the spike eventually kills its own demand — fade only after the trend breaks.', playLow: 'Historically: consumer/transport longs benefit; energy-producer longs waited for capex cuts to bite supply.' },
    FEDFUNDS: { high: 'Peak policy rates historically marked the best long-bond entry points of each cycle.', low: 'Rates at generational lows = cheap-money era; historically inflated valuations and preceded hiking cycles.',
        playHigh: 'Historically: when rates peak, long-term bonds bought at those yields have historically been the standout trade, because their prices rise as rates come back down.', playLow: 'Historically: lock in cheap fixed borrowing while it lasts; bonds have little left to gain from here, and protection against rates rising is cheap.' },
    PCOPPUSDM: { high: 'Copper at record extremes historically reflected demand booms or supply crunches — "Dr. Copper" ran hot before overheating episodes.', low: 'Copper collapses tracked global recessions (2008, 2015, 2020).',
        playHigh: 'Historically: momentum longs respect all-time highs (shorting records = squeeze bait); miners as the levered expression; the exit cue is growth data rolling over.', playLow: 'Historically: copper capitulation lows were early-cycle entry markers for industrial/EM longs.' },
    YH_GOLD: { high: 'Gold at the 90th+ percentile historically meant falling real rates, policy distrust, or crisis hedging (1979-80, 2011, 2020).', low: 'Gold at multi-year lows accompanied strong-dollar, high-real-rate regimes.',
        playHigh: 'Historically: a high price is not by itself a reason to bet against gold — that has bankrupted people for years at a stretch. Those who stayed with the trend used a rule to exit rather than a price target, and waited for inflation-adjusted rates to turn up before betting the other way.', playLow: 'Historically: gold lows during rate-cutting cycles were where long-term holders accumulated.' },
    YH_SILVER: { high: 'Silver extremes ride gold + industrial demand — historically spikier and faster to reverse than gold (1980, 2011).', low: 'Silver washouts tracked industrial recessions.',
        playHigh: 'Historically: same as gold but with tighter risk control — silver retraces harder; parabolic moves historically gave back 30-50% within two years.', playLow: 'Historically: high-beta metal recovery long once gold trend confirms.' },
    CP0000EZ19M086NEST: { high: 'Eurozone inflation extremes force ECB hawkishness.', low: 'EZ disinflation historically brought ECB easing.',
        playHigh: 'Historically: European duration shorts / EUR rate-hike positioning until the print rolls over.', playLow: 'Historically: European duration longs.' },
    YH_CL: { high: 'Front-month crude at extremes — same consumer-tax mechanics as spot WTI, but this is the live traded price.', low: 'Crude futures collapsed — producer pain, consumer stimulus with a lag.',
        playHigh: 'Historically: energy longs ride with stops; transports/consumer shorts are the pair; fade only after trend break — demand destruction is the eventual assassin.', playLow: 'Historically: consumer/transport longs; energy-producer longs wait for supply capitulation (capex cuts, rig counts falling).' },
    YH_HG: { high: 'Copper futures at extremes — "Dr. Copper" pricing either a demand boom or a supply crunch.', low: 'Copper futures washouts tracked global recessions.',
        playHigh: 'Historically: momentum respects records (shorting them = squeeze bait); miners (XME) as the levered vehicle; exit cue = growth data rolling over.', playLow: 'Historically: capitulation lows were early-cycle industrial entry points.' },
    YH_ZW: { high: 'Wheat at real-term extremes = food inflation pressure — historically fed headline CPI and EM instability.', low: 'Cheap grain eased food inflation.',
        playHigh: 'Historically: agricultural exposure follows the trend, while packaged-food companies get squeezed, because grain is their raw material and they cannot always raise prices fast enough.', playLow: 'Historically: cheap grain is a cost tailwind for food processors and consumer staples.' },
    YH_ZC: { high: 'Corn at real-term extremes — same food-inflation channel as wheat, plus ethanol/fuel linkage.', low: 'Cheap corn = feed/food cost relief.',
        playHigh: 'Historically: as wheat — ag trend longs, processor margin caution.', playLow: 'Historically: protein producers (feed costs) and staples benefit.' },
    NFCI: { high: 'Financial conditions at tight extremes — credit crunches (2008, 2020) live here.', low: 'Conditions at historic ease — cheap money everywhere, historically fuel for bubbles.',
        playHigh: 'Historically: tight-conditions extremes were scale-in points for quality risk assets — max tightness clusters near bottoms.', playLow: 'Historically: ride the liquidity but tighten stops; conditions this easy eventually invite the tightening that ends the party.' },
    YH_USDJPY: { high: 'Yen at extreme weakness — the global carry trade (borrow cheap yen, buy everything else) at maximum stretch. The Aug 2024 unwind started exactly here.', low: 'Yen extremely strong — carry trades unwinding, global risk assets typically under pressure.',
        playHigh: 'Historically: enjoy risk assets but know the tripwire — a fast 5%+ yen RALLY from extremes historically forced global deleveraging (carry unwind).', playLow: 'Historically: yen-strength spikes accompany the panic phase — a scale-in signal for risk, not a sell signal.' },
    BREADTH: { high: 'Broad participation — the average stock keeping up with the index. Historically the healthy configuration.', low: 'Narrow market — a few giants carrying a sagging average stock. The fragile configuration.',
        playHigh: 'Historically: broad rallies forgave mistakes; cyclical and small-cap longs historically worked.', playLow: 'Historically: narrow leadership late in cycles favored quality/index positions over stock-picking; breadth troughs that TURN UP marked durable bottoms.' },
    DRCCLACBS: { high: 'Card delinquencies at extremes = household stress no sentiment survey can spin.', low: 'Cleanest consumer credit in decades.',
        playHigh: 'Historically: consumer-lender and subprime shorts were the asymmetric side; discounters outperform.', playLow: 'Historically: consumer credit this clean supported lenders and consumer cyclicals — until claims turn.' },
    WFRBST01134: { high: 'Wealth concentration at record extremes — the economy runs on asset prices: the wealth effect does the spending, and policy risk (taxes, tariffs, transfers) stops being a tail scenario.', low: 'Wealth growth broadly shared — consumption tracks wages more than markets.',
        playHigh: 'Historically: consumption follows the S&P more than paychecks — equity drawdowns transmit to spending with a short lag; the luxury+discount barbell beats the middle; populist policy shifts get priced as base case.', playLow: 'Historically: wage-driven cycle — broad consumer cyclicals work evenly.' },
    WFRBSB50215: { low: 'Bottom-half wealth share at record lows — the paycheck economy has no buffer: small shocks (gas, rates, layoffs) transmit to delinquencies fast.', high: 'Bottom-half balance sheets unusually healthy (the 2020-21 stimulus era was the modern peak).',
        playLow: 'Historically: discount retail over mid-tier; subprime credit is the early-warning short when claims turn; transfer-heavy fiscal responses become the base case in any downturn.', playHigh: 'Historically: broad consumer resilience — the median-consumer basket works.' },
    PRS85006173: { low: 'Labor share of output near historic lows — capital is taking a record slice: corporate margins are fat but politically exposed (minimum-wage pushes, unionization, tax shifts).', high: 'Labor share elevated — wages eating into margins; historically a late-cycle profit-squeeze marker.',
        playLow: 'Historically: fat-margin regimes support equities until labor or policy claws it back — the turn signals are wage prints accelerating and unionization waves.', playHigh: 'Historically: margin-compression era — favor pricing power over labor-heavy business models.' },
    COMPU5MUSA: { high: 'Apartments are being finished at a rate rarely seen. New supply is what actually slows rent growth, and 2024 saw the most completions since 1974, alongside rent inflation falling from 8.3% to under 3%.', low: 'Very little new supply arriving, which historically let rents run.',
        playHigh: 'Historically: heavy completions favour renters and squeeze landlord pricing power, concentrated in whichever metros did the building. Watch starts for what comes next, because completions follow starts by about two years.', playLow: 'Historically: thin supply has historically meant rent growth reaccelerating with a lag.' },
    HOUST5F: { low: 'Few apartments are being started, which sets supply roughly two years out. Weak starts today are the reason for a rent squeeze later, long after everyone has stopped talking about it.', high: 'Heavy building underway; the supply lands in about two years.',
        playLow: 'Historically: a thin pipeline is the leading indicator for the next round of rent pressure, and it usually appears while rent inflation still looks tame.', playHigh: 'Historically: a full pipeline caps future rent growth in the metros doing the building.' },
    BETA: { high: 'Piketty\'s central ratio at a modern record: private wealth is worth nearly seven years of national income. Europe before 1914 ran near seven; the wars and postwar policy crushed it to three; the climb back started around 1980. High beta means society\'s past (accumulated, inherited wealth) weighs more against its present (what work produces this year).', low: 'Wealth low relative to income — the mid-century configuration, when work out-earned ownership.',
        playHigh: 'Historically: high-beta eras favour owning assets over selling labour, right up until they end — and they have historically ended through policy, inflation or catastrophe rather than markets.', playLow: 'Historically: low-beta eras were when wages could actually buy into the asset base — the years the middle class was built.' },
    CAPSHARE: { high: 'Capital\'s slice of national income near its postwar record: of every dollar the economy generates, more goes to owners of assets and less to people doing work. This is the same story as the labor-share chart, seen from the other side.', low: 'Labour taking the larger slice — the 1970s configuration.',
        playHigh: 'Historically: fat capital shares support profits and equities but build political pressure; the reversals came through unionisation, tax policy and tight labour markets, not through markets correcting themselves.', playLow: 'Historically: labour-heavy splits squeezed margins and equities but supported broad consumption.' },
    RETCAP: { low: 'The measured return on each dollar of capital is near its record LOW — not because owners earn less in total (their share is at a high) but because the wealth pile has grown faster than the income it throws off. This is Marx\'s falling rate of profit, visible in the data — it fell from ~10% postwar to under 6% — but it stabilised instead of collapsing to zero, which is why his end-state never arrived.', high: 'Each dollar of capital earning historically fat returns — the postwar configuration.',
        playLow: 'Historically: when r compresses, owners reach for yield — leverage, buybacks, private credit, exotic assets. Compressed r with rising asset prices is the signature of paying more for the same income stream.', playHigh: 'Historically: fat returns on capital made simply owning productive assets the whole game.' },
    PUBWEALTH: { low: 'The state owns less than it owes: public net worth is negative. In 1980 the public sector was worth +38% of a year\'s national income; it is now around −40%. Piketty\'s point: rich countries are rich — the wealth did not vanish, it moved from public balance sheets to private ones, via deficits (private holders own the debt) and privatisation.', high: 'The state a net owner — the postwar configuration that funded infrastructure from a position of strength.',
        playLow: 'Historically: negative public wealth constrains what states can do without taxing or inflating, and both eventually reach for whichever is politically cheaper. Bondholders and top-bracket taxpayers are the parties at that table.', playHigh: 'Historically: solvent states could build; the era of negative public wealth is the era of user fees and asset sales.' },
    RENTWAGE: { high: 'Rent is taking more hours of work to cover than at almost any point in the series. This is the cost-of-living squeeze in the form people actually experience it, and it does not show up in the headline inflation rate once rent stops accelerating.', low: 'Rent unusually cheap relative to pay.',
        playHigh: 'Historically: when housing costs outrun pay, discretionary spending gets crowded out with a lag, and the pressure shows up first at discount retailers and in credit card balances rather than in aggregate spending data. Note also that subsidies aimed at renters historically raised rents where supply was fixed, because the landlord captures them.', playLow: 'Historically: cheap housing relative to wages freed up discretionary spending.' },
    WEALTHGDP: { high: 'The value of everything households own is at a near-record multiple of what the economy produces in a year. It was 3.5x in 1985. When claims grow faster than output, the gap is paid for by higher prices on the same assets rather than by more production, which is why owning assets has beaten earning wages.', low: 'Asset values low relative to the economy, which historically preceded strong long-run returns.',
        playHigh: 'Historically: high starting valuations relative to the economy have historically meant weaker long-run returns and a bigger role for policy, since the wealth is concentrated and marked to prices that must keep rising to hold. It also means asset prices, not wages, drive spending.', playLow: 'Historically: buying when claims are cheap relative to output was historically the better entry.' },
    M2V: { low: 'Each dollar is changing hands less often than almost ever. Read this carefully: the long decline is mostly an artifact of the Fed creating money faster than the economy grew, not proof that people are hoarding.', high: 'Money circulating fast, which historically accompanied inflationary booms.',
        playLow: 'Historically: slow-circulating money has usually meant inflation stays contained despite large money supplies, because the money is sitting still. Watch for the turn: velocity rising while the money supply is already large is the combination that produced inflation.', playHigh: 'Historically: fast money plus a large money supply is the inflationary configuration.' },
    A006RE1Q156NBEA: { low: 'A small share of the economy is going into building things: factories, equipment, housing. Historically that meant slower future growth, and it is one of the fingerprints of capital preferring existing assets over new ones.', high: 'Heavy investment in productive capacity, which historically supported future growth but sometimes built the overcapacity behind the next bust.',
        playLow: 'Historically: when capital buys existing assets rather than building new ones, asset prices rise faster than the economy does, which is how prices detach from earnings.', playHigh: 'Historically: investment booms supported industrials and materials, until the capacity turned out to be too much.' },
    WFRBSTP1300: { high: 'The wealthiest 1 in 1,000 households hold a near-record share of everything. This is the sharpest end of concentration and it moves before the broader top-1% number does.', low: 'Concentration at the very top unusually low.',
        playHigh: 'Historically: at this end of the distribution, spending is almost entirely discretionary and driven by asset prices, so the wealth effect dominates and the political response becomes a live risk.', playLow: 'Historically: broader-based ownership historically meant more stable consumption.' },
    WEALTHGAP: { high: 'The gap at record width — a two-track economy: aggregate consumer stats are top-decile spending in disguise, and the bottom half lives in a different economy than the index.', low: 'Gap narrowing — wage gains outrunning asset gains (rare: late 1990s, 2020-21).',
        playHigh: 'Historically: K-shape positioning — luxury + discounters over the middle; equities become the LEADING consumer indicator (drawdowns hit spending within a quarter); political-risk premium on every policy calendar.', playLow: 'Historically: broad-based cycles favor small caps and the median consumer.' },
    GFDEGDQ188S: { high: 'Debt/GDP at war-era extremes. The post-WW2 exit from 106% was growth (biggest), financial repression (inflation above capped rates quietly taxing bondholders), and primary surpluses held up by 91%-top-rate-era taxation — a package deal that also drove the Great Compression in the wealth charts above.', low: 'Fiscal headroom — countercyclical capacity intact.',
        playHigh: 'Historically: repression-era assets — gold and real assets carry a structural bid; long NOMINAL bonds are the structurally handicapped asset (T-bills reprice with inflation, 30-year bonds eat it). The historical loser of high-debt eras was the long-bond holder, not the stockholder.', playLow: 'Historically: duration is safe; fiscal expansions from low debt fund early-cycle booms.' },
    FYOIGDA188S: { high: 'Interest is eating the budget — the 1980s-90s bond-vigilante era lived here; crowding-out becomes the political story and deficits become self-feeding (borrowing to pay interest).', low: 'Debt service trivially cheap — the 2010s free-money configuration.',
        playHigh: 'Historically: term-premium regimes — short duration + inflation-protected (TIPS) over long nominals; ends when primary deficits actually shrink, not when politicians promise they will.', playLow: 'Historically: cheap service costs let duration and equities both work.' },
    FORSHARE: { high: 'Foreigners fund an outsized slice of the debt — the "kindness of strangers" regime: the dollar and Treasury market are load-bearing walls of the same building.', low: 'Foreign share at generational lows — the debt is being absorbed domestically (Fed, banks, funds, households): the Japan path.',
        playHigh: 'Historically: sensitive to dollar shocks — foreign selling shows up as simultaneous bond+dollar weakness (the 2022 UK gilt lesson at scale).', playLow: 'Historically: domestic-absorption eras rhyme with financial repression — institutions get nudged into holding government paper, and gold historically caught the quiet bid.' },
};

function delta(pts, months) {
    const [lm, lv] = pts[pts.length - 1];
    for (let i = pts.length - 2; i >= 0; i--) {
        if (monthsBetween(pts[i][0], lm) >= months) return lv - pts[i][1];
    }
    return null;
}
// Percent change over a real calendar span. Never count array entries: several
// series (gold, the FX pairs) are missing scattered months, so "13 entries back"
// can be 16 months back and quietly mislabel the column.
function pctDelta(pts, months) {
    if (!pts || pts.length < 2) return null;
    const [lm, lv] = pts[pts.length - 1];
    for (let i = pts.length - 2; i >= 0; i--) {
        if (monthsBetween(pts[i][0], lm) >= months) {
            return pts[i][1] ? (lv / pts[i][1] - 1) * 100 : null;
        }
    }
    return null;
}
const g = (id) => built[id] || null;

// ── real (inflation-adjusted) prices: deflate by CPI to today's dollars ─────
// realPrice(m) = price(m) × CPI_latest / CPI(m). Makes 1980 oil comparable to
// today's, exposes when a "record high" is only mid-range in real terms.
const cpiRawObs = load('CPIAUCSL');
const cpiIdx = cpiRawObs ? new Map(toMonthly(cpiRawObs)) : new Map();
const cpiLatest = cpiRawObs ? toMonthly(cpiRawObs).slice(-1)[0][1] : null;
const REAL_IDS = ['DCOILWTICO', 'YH_GOLD', 'YH_SILVER', 'PCOPPUSDM', 'YH_ZW', 'YH_ZC', 'YH_SPX'];
if (cpiLatest) {
    for (const id of REAL_IDS) {
        const src = built[id];
        if (!src) continue;
        const rpts = src.pts
            .map(([m, v]) => { const c = cpiIdx.get(m); return c ? [m, v * cpiLatest / c] : null; })
            .filter(Boolean);
        if (rpts.length < 24) continue;
        built[id + '_R'] = {
            id: id + '_R', label: `${src.label} (real, today's $)`, unit: src.unit, dec: src.dec,
            group: 'real', pts: rpts, latest: rpts[rpts.length - 1][1], asOf: src.asOf,
            stale: src.stale, d3: delta(rpts, 3), d12: delta(rpts, 12),
            p: pctile(rpts), since: rpts[0][0].slice(0, 4),
        };
    }
}
const pReal = (id) => built[id + '_R']?.p ?? null;

// ── breadth: equal-weight ÷ cap-weight S&P, indexed to 100 ──────────────────
{
    const rspObs = load('YH_RSP');
    const spx = built['YH_SPX'];
    if (rspObs && spx) {
        const rsp = new Map(toMonthly(rspObs));
        const ratio = spx.pts.map(([m, v]) => rsp.get(m) ? [m, rsp.get(m) / v] : null).filter(Boolean);
        if (ratio.length > 24) {
            const base = ratio[0][1];
            const pts = ratio.map(([m, v]) => [m, v / base * 100]);
            built['BREADTH'] = {
                id: 'BREADTH', label: 'Breadth: Equal÷Cap-weight S&P (idx)', unit: '', dec: 1, group: 'idx',
                derived: true, pts, latest: pts[pts.length - 1][1], asOf: spx.asOf, stale: false,
                d3: delta(pts, 3), d12: delta(pts, 12), p: pctile(pts), since: pts[0][0].slice(0, 4),
            };
        }
    }
}

// ── rent measured in hours of work ──────────────────────────────────────────
// Rent index divided by average hourly earnings, indexed to 100 at the start.
// Rising = rent is taking more work to cover, whatever the headline CPI says.
{
    const rentObs = load('CUSR0000SEHA'), wageObs = load('CES0500000003');
    if (rentObs && wageObs) {
        const w = new Map(toMonthly(wageObs));
        const raw = toMonthly(rentObs).map(([m, v]) => w.get(m) ? [m, v / w.get(m)] : null).filter(Boolean);
        if (raw.length > 24) {
            const base = raw[0][1];
            const pts = raw.map(([m, v]) => [m, v / base * 100]);
            built['RENTWAGE'] = {
                id: 'RENTWAGE', label: 'Rent ÷ Hourly Wages (indexed)', unit: '', dec: 1, group: 'ineq',
                derived: true, pts, latest: pts[pts.length - 1][1], asOf: pts[pts.length - 1][0], stale: false,
                d3: delta(pts, 3), d12: delta(pts, 12), p: pctile(pts), since: pts[0][0].slice(0, 4),
            };
        }
    }
}

// ── wealth as a multiple of output ──────────────────────────────────────────
// Household net worth ($M) divided by annual GDP ($B). If claims on the economy
// grow faster than the economy, prices are rising for reasons other than more
// production. 3.5x in 1985; the ratio is the cleanest financialisation measure.
{
    const nwObs = load('TNWBSHNO'), gdpObs = load('GDP');
    if (nwObs && gdpObs) {
        const g = new Map(toMonthly(gdpObs));
        const pts = toMonthly(nwObs).map(([m, v]) => g.get(m) ? [m, v / 1000 / g.get(m)] : null).filter(Boolean);
        if (pts.length > 24) {
            built['WEALTHGDP'] = {
                id: 'WEALTHGDP', label: 'Household Wealth ÷ GDP', unit: 'x', dec: 2, group: 'ineq',
                derived: true, pts, latest: pts[pts.length - 1][1], asOf: pts[pts.length - 1][0], stale: false,
                d3: delta(pts, 3), d12: delta(pts, 12), p: pctile(pts), since: pts[0][0].slice(0, 4),
            };
        }
    }
}

// ── Piketty's ratios ────────────────────────────────────────────────────────
// From Capital in the Twenty-First Century. Everything is measured against
// NATIONAL INCOME rather than GDP, which is Piketty's denominator throughout.
//
//   beta  = private wealth / national income. The book's central variable. It
//           ran near 700% in pre-1914 Europe, collapsed to 200-300% by 1950 as
//           two wars, inflation and expropriation destroyed capital, and has
//           been climbing back ever since.
//   alpha = capital's share of national income = 1 - labour's share.
//   r     = alpha / beta. Piketty's own derivation of the return on capital.
//   g     = real growth. When r exceeds g, existing wealth compounds faster
//           than the economy grows, so inherited capital pulls away from wages.
//           Marx expected r to fall to zero and it did not; Piketty's data shows
//           it sitting around 4-5% for two centuries.
{
    const ni = load('NICUR');                 // $bn, quarterly
    const nw = load('TNWBSHNO');              // $m
    const coe = load('COE');                  // $bn
    const fed = load('FGNETWQ027S');          // $m
    const sl = load('SLGTPAQ027S');           // $m
    if (ni && nw) {
        const niMap = new Map(toMonthly(ni));
        const pts = toMonthly(nw).map(([m, v]) => niMap.get(m) ? [m, (v / 1000) / niMap.get(m) * 100] : null).filter(Boolean);
        if (pts.length > 24) {
            built['BETA'] = {
                id: 'BETA', label: 'Private Wealth ÷ National Income (β)', unit: '%', dec: 0, group: 'ineq',
                derived: true, pts, latest: pts[pts.length - 1][1], asOf: pts[pts.length - 1][0], stale: false,
                d3: delta(pts, 3), d12: delta(pts, 12), p: pctile(pts), since: pts[0][0].slice(0, 4),
            };
        }
        // Public wealth: what the state owns minus what it owes. Piketty's point
        // is that this has gone to zero or below across the rich world while
        // private wealth soared — the same assets, transferred.
        if (fed && sl) {
            const slMap = new Map(toMonthly(sl));
            const pub = toMonthly(fed).map(([m, v]) => slMap.get(m) != null && niMap.get(m) ? [m, ((v + slMap.get(m)) / 1000) / niMap.get(m) * 100] : null).filter(Boolean);
            if (pub.length > 24) {
                built['PUBWEALTH'] = {
                    id: 'PUBWEALTH', label: 'Public Wealth ÷ National Income', unit: '%', dec: 0, group: 'ineq',
                    derived: true, pts: pub, latest: pub[pub.length - 1][1], asOf: pub[pub.length - 1][0], stale: false,
                    d3: delta(pub, 3), d12: delta(pub, 12), p: pctile(pub), since: pub[0][0].slice(0, 4),
                };
            }
        }
        // r = alpha / beta, where alpha = 1 - (compensation / national income)
        if (coe) {
            const coeMap = new Map(toMonthly(coe));
            const betaMap = new Map(pts);
            const rr = [...betaMap.keys()].map(m => {
                const c = coeMap.get(m), n = niMap.get(m), b = betaMap.get(m);
                if (c == null || !n || !b) return null;
                const alpha = 1 - c / n;
                return [m, alpha / (b / 100) * 100];       // percent per year
            }).filter(Boolean);
            if (rr.length > 24) {
                built['RETCAP'] = {
                    id: 'RETCAP', label: 'Return on Capital (r = α ÷ β)', unit: '%', dec: 1, group: 'ineq',
                    derived: true, pts: rr, latest: rr[rr.length - 1][1], asOf: rr[rr.length - 1][0], stale: false,
                    d3: delta(rr, 3), d12: delta(rr, 12), p: pctile(rr), since: rr[0][0].slice(0, 4),
                };
            }
            // Capital's share of national income, displayed in its own right
            const al = [...coeMap.keys()].map(m => { const n = niMap.get(m); return n ? [m, (1 - coeMap.get(m) / n) * 100] : null; }).filter(Boolean);
            if (al.length > 24) {
                built['CAPSHARE'] = {
                    id: 'CAPSHARE', label: 'Capital Share of Income (α)', unit: '%', dec: 1, group: 'ineq',
                    derived: true, pts: al, latest: al[al.length - 1][1], asOf: al[al.length - 1][0], stale: false,
                    d3: delta(al, 3), d12: delta(al, 12), p: pctile(al), since: al[0][0].slice(0, 4),
                };
            }
        }
    }
}

// ── gold priced in other currencies ─────────────────────────────────────────
// The "is it the thing, or is it the ruler?" test. If gold rises only in dollars
// it is a currency story; if it rises in every currency it is real gold demand.
{
    const gold = built['YH_GOLD'];
    const fx = [
        ['YH_EURUSD', 'EUR', 'div'],  // EURUSD = dollars per euro
        ['YH_USDJPY', 'JPY', 'mul'],  // JPY=X   = yen per dollar
        ['YH_GBPUSD', 'GBP', 'div'],
    ];
    if (gold) {
        for (const [fxId, code, op] of fx) {
            const f = built[fxId];
            if (!f) continue;
            const fmap = new Map(f.pts);
            const pts = gold.pts.map(([m, v]) => {
                const r = fmap.get(m);
                if (!r) return null;
                return [m, op === 'div' ? v / r : v * r];
            }).filter(Boolean);
            if (pts.length < 24) continue;
            built['GOLD_' + code] = {
                id: 'GOLD_' + code, label: `Gold priced in ${code}`, unit: '', dec: 0, group: 'mkt',
                derived: true, pts, latest: pts[pts.length - 1][1], asOf: gold.asOf, stale: false,
                d3: delta(pts, 3), d12: delta(pts, 12), p: pctile(pts), since: pts[0][0].slice(0, 4),
            };
        }
    }
}

// ── wealth gap: top 1% share ÷ bottom 50% share of net worth ────────────────
// One number for the two-track economy. ~6.5x in 1989; the climb since is the
// structural story behind the K-SHAPED ECONOMY theme.
{
    const t1 = built['WFRBST01134'], b50 = built['WFRBSB50215'];
    if (t1 && b50) {
        const b50Map = new Map(b50.pts);
        const pts = t1.pts.map(([m, v]) => { const b = b50Map.get(m); return b ? [m, v / b] : null; }).filter(Boolean);
        if (pts.length > 12) {
            built['WEALTHGAP'] = {
                id: 'WEALTHGAP', label: 'Wealth Gap: Top 1% ÷ Bottom 50%', unit: 'x', dec: 1, group: 'ineq',
                derived: true, pts, latest: pts[pts.length - 1][1], asOf: t1.asOf, stale: t1.stale,
                d3: delta(pts, 3), d12: delta(pts, 12), p: pctile(pts), since: pts[0][0].slice(0, 4),
            };
        }
    }
}

// ── who holds US federal debt: foreign & Fed shares of the total ────────────
// GFDEBTN is $millions; FDHB* are $billions — hence the ×1000.
{
    const tot = load('GFDEBTN');
    if (tot) {
        const t = new Map(toMonthly(tot));
        const shareOf = (id, key, label) => {
            const obs = load(id);
            if (!obs) return;
            const pts = toMonthly(obs).map(([m, v]) => t.get(m) ? [m, v * 1000 / t.get(m) * 100] : null).filter(Boolean);
            if (pts.length < 24) return;
            built[key] = {
                id: key, label, unit: '%', dec: 1, group: 'debt', derived: true,
                pts, latest: pts[pts.length - 1][1], asOf: pts[pts.length - 1][0], stale: false,
                d3: delta(pts, 3), d12: delta(pts, 12), p: pctile(pts), since: pts[0][0].slice(0, 4),
            };
        };
        shareOf('FDHBFIN', 'FORSHARE', 'Foreign-Held Share of US Debt');
        shareOf('FDHBFRBN', 'FEDSHARE', 'Fed-Held Share of US Debt');
    }
}

// recession bands from USREC
const recObs = load('USREC') || [];
const recBands = [];
{
    let start = null;
    for (const o of recObs) {
        if (o.v === 1 && start === null) start = ym(o.d);
        if (o.v === 0 && start !== null) { recBands.push([start, ym(o.d)]); start = null; }
    }
    if (start !== null) recBands.push([start, NOW_YM]);
}

// ── for workers: pay, labor's share, and how hard it is to get hired ────────
// The economy label measures output and prices. These five series measure who
// gets the output and whether a person without a job can find one. They feed
// the second header readout and get their own cells and charts.
//
// Sources. Pay by level is the BLS household survey deflated by CPI, so both
// halves carry the BLS sampling warning. Nothing outside BLS publishes pay by
// level through an API. The other three avoid BLS surveys: labor share is BEA
// (employee compensation divided by national income), weeks on benefits is a
// count from state unemployment offices, and jobs per 100 residents is ADP
// paychecks divided by the Census population.
{
    const add = (id, label, unit, dec, pts) => {
        if (pts.length < 8) return;
        built[id] = {
            id, label, unit, dec, group: 'work', derived: true, pts,
            latest: pts[pts.length - 1][1], asOf: pts[pts.length - 1][0], stale: false,
            d3: delta(pts, 3), d12: delta(pts, 12), p: pctile(pts), since: pts[0][0].slice(0, 4),
        };
    };

    // Pay after inflation: change from the same quarter a year earlier. The pay
    // series is not seasonally adjusted, so the same quarter is the only fair
    // comparison. CPI is averaged over the quarter. October 2025 has no CPI
    // (the shutdown), so two months of three are accepted.
    const cpiQ = (m) => {
        const y = +m.slice(0, 4), mo = +m.slice(5, 7);
        const v = [];
        for (let k = 0; k < 3; k++) {
            const c = cpiIdx.get(y + '-' + String(mo + k).padStart(2, '0'));
            if (c != null) v.push(c);
        }
        return v.length >= 2 ? v.reduce((a, b) => a + b, 0) / v.length : null;
    };
    const realPayYoY = (id) => {
        const obs = load(id);
        if (!obs) return [];
        const pts = toMonthly(obs), idx = new Map(pts), out = [];
        for (const [m, v] of pts) {
            const pm = (+m.slice(0, 4) - 1) + m.slice(4);
            const prev = idx.get(pm), c1 = cpiQ(m), c0 = cpiQ(pm);
            if (prev && c1 && c0) out.push([m, ((v / prev) / (c1 / c0) - 1) * 100]);
        }
        return out;
    };
    add('PAY25R', 'Bottom-Quarter Weekly Pay, After Inflation (YoY)', '%', 1, realPayYoY('LEU0252911300Q'));
    add('PAY50R', 'Median Weekly Pay, After Inflation (YoY)', '%', 1, realPayYoY('LEU0252881500Q'));

    // Labor share: what employees are paid, as a share of national income.
    const coe = load('COE'), ni = load('NICUR');
    if (coe && ni) {
        const n = new Map(toMonthly(ni));
        add('LABORSHARE', 'Labor Share of National Income (BEA)', '%', 1,
            toMonthly(coe).map(([m, v]) => n.get(m) ? [m, v / n.get(m) * 100] : null).filter(Boolean));
    }

    // Weeks on benefits: people still drawing unemployment benefits divided by
    // people filing a new claim, each averaged over 13 weeks. Roughly how long
    // a laid-off worker stays on benefits before finding work. It reads LOW at
    // the start of a layoff wave, because new claims jump before the rolls do.
    const ic = load('ICSA'), cc = load('CCSA');
    if (ic && cc) {
        const icAt = new Map(ic.map((o, i) => [o.d, i]));
        const avg13 = (a, i) => { let s = 0; for (let k = i - 12; k <= i; k++) s += a[k].v; return s / 13; };
        const weekly = [];
        for (let i = 12; i < cc.length; i++) {
            const j = icAt.get(cc[i].d);
            if (j == null || j < 12) continue;
            weekly.push({ d: cc[i].d, v: avg13(cc, i) / avg13(ic, j) });
        }
        add('BENWEEKS', 'Weeks on Unemployment Benefits', ' wks', 1, toMonthly(weekly));
    }

    // Private jobs per 100 residents. Nobody has to say whether they are
    // looking for work, so a person who gave up counts as without a job, which
    // the unemployment rate does not do. Population posts a month or two after
    // ADP, so it is extended up to three months at its latest monthly growth.
    // Holding it flat instead would overstate the ratio a little every month.
    const adp = load('ADPMNUSNERSA'), pop = load('POPTHM');
    if (adp && pop && pop.length > 2) {
        const popPts = toMonthly(pop), p = new Map(popPts);
        const [lastPopM, lastPop] = popPts[popPts.length - 1];
        const popGrowth = lastPop / popPts[popPts.length - 2][1];
        const popAt = (m) => {
            if (p.has(m)) return p.get(m);
            const ahead = monthsBetween(lastPopM, m);
            return ahead > 0 && ahead <= 3 ? lastPop * Math.pow(popGrowth, ahead) : null;
        };
        add('JOBSPER100', 'Private Jobs per 100 Residents (ADP)', '', 2,
            toMonthly(adp).map(([m, v]) => popAt(m) ? [m, v / (popAt(m) * 1000) * 100] : null).filter(Boolean));
    }
}

// ── regime + risk chips ─────────────────────────────────────────────────────
const growth = g('GDPNOW')?.latest ?? g('A191RL1Q225SBEA')?.latest ?? null;
// Inflation is the HIGHER of core and headline CPI. Core alone strips out
// energy: in late 2026 headline ran 3.7% on a $97 oil price while core sat at
// 2.6%, and a core-only rule printed "Goldilocks" on a page flagging an oil shock.
const coreInfl = g('CPILFESL')?.latest ?? null;
const headInfl = g('CPIAUCSL')?.latest ?? null;
const infl = coreInfl == null ? headInfl : headInfl == null ? coreInfl : Math.max(coreInfl, headInfl);
const curve = g('T10Y2Y')?.latest ?? null;
const ff = g('FEDFUNDS');
const fedDelta6 = ff ? delta(ff.pts, 6) : null;

// Each input falls into a band: growth low / mid / high, inflation ok / hot.
// An input must cross a cutoff by the buffer before its band changes. GDPNow
// swings by more than a point inside a quarter, and without the buffer a 0.1
// revision around 2.5 flips the label back and forth. The previous bands come
// from the last snapshot.json; with no snapshot the plain cutoffs apply.
const GROWTH_CUTS = [0.5, 2.5], GROWTH_BUF = 0.25;
const INFL_CUTS = [3.0], INFL_BUF = 0.15;
function band(v, cuts, buf, prev) {
    const adj = cuts.map((c, j) => prev == null ? c : (j >= prev ? c + buf : c - buf));
    return adj.filter(c => v >= c).length;
}
let prevBands = null;
try { prevBands = JSON.parse(readFileSync(new URL('./snapshot.json', import.meta.url), 'utf8')).regimeBands ?? null; } catch (_) {}
const growthBand = growth == null ? null : band(growth, GROWTH_CUTS, GROWTH_BUF, prevBands?.growth ?? null);
const inflBand = infl == null ? null : band(infl, INFL_CUTS, INFL_BUF, prevBands?.infl ?? null);

function regime() {
    if (growthBand == null || inflBand == null) return ['AWAITING DATA', 'muted'];
    const hot = inflBand === 1;
    if (growthBand === 0) return hot ? ['STAGFLATION WATCH', 'bad'] : ['RECESSION WATCH', 'bad'];
    if (growthBand === 2) return hot ? ['RUNNING HOT', 'warn'] : ['GOLDILOCKS EXPANSION', 'good'];
    return hot ? ['STICKY-INFLATION SLOWDOWN', 'warn'] : ['MODERATE EXPANSION', 'good'];
}
const [regimeLabel, regimeTone] = regime();

// The two numbers behind the label, shown beside it so the reader can see how
// close it is to changing.
const growthSrc = g('GDPNOW') ? 'GDPNow' : 'real GDP';
const inflWhich = infl == null ? '' : (headInfl != null && infl === headInfl ? 'headline' : 'core');
const inflAsOf = (inflWhich === 'headline' ? g('CPIAUCSL') : g('CPILFESL'))?.asOf ?? '';
const regimeInputs = (growth == null || infl == null) ? '' :
    `growth ${growth.toFixed(1)}% · inflation ${infl.toFixed(1)}%`;
const regimeTip = (growth == null || infl == null) ? 'Waiting for growth and inflation data.' :
    `Growth is ${growthSrc}, ${growth.toFixed(2)}%. Cutoffs: under 0.5 is weak, 2.5 or more is strong. ` +
    `Inflation is the higher of headline CPI (${headInfl != null ? headInfl.toFixed(2) + '%' : 'n/a'}) and core CPI (${coreInfl != null ? coreInfl.toFixed(2) + '%' : 'n/a'}), year over year, as of ${inflAsOf}. Cutoff: 3.0. ` +
    `Right now the ${inflWhich} number is the higher one. ` +
    `An input has to pass a cutoff by ${GROWTH_BUF} (growth) or ${INFL_BUF} (inflation) before the label changes, so small revisions do not flip it.`;

// ── second readout: how workers are doing ───────────────────────────────────
// Growth and inflation say nothing about who gets the output. Labor share is
// kept out of the growth label on purpose: it ROSE in five of the last six
// recessions, because profits fall faster than pay, so inside the growth label
// it would read a recession as good news. It gets its own readout instead.
//
// Five checks. Each counts for workers (+1), against them (-1) or neither (0):
//   pay after inflation, 25th percentile   below 0 against, 1% or more for
//   pay after inflation, median            below 0 against, 1% or more for
//   labor share of national income         under 62.5% against, 65% or more for
//   weeks on unemployment benefits         8 or more against, under 7 for
//   jobs per 100 residents, 12-month change   down 0.1 against, up 0.1 for
// The labor-share and weeks cutoffs split each series' own history into thirds.
//
// One override. When jobs per 100 residents falls 0.3 or more in a year the
// label reads JOBS BEING LOST whatever the count says. The pay series covers
// full-time workers only, so a layoff wave removes low-paid people from the
// count and pay RISES on paper: without the override, spring 2020 scored as a
// good time for workers. Weeks on benefits also reads low when a wave starts.
//
// Each check uses the same band-with-buffer rule as the economy label, with the
// previous bands read from snapshot.json.
let prevWork = {};
try { prevWork = JSON.parse(readFileSync(new URL('./snapshot.json', import.meta.url), 'utf8')).workerBands ?? {}; } catch (_) {}
const freshSeries = (id, maxAgeMonths) => { const s = g(id); return s && monthsBetween(s.asOf, NOW_YM) <= maxAgeMonths ? s : null; };
const wPay25 = freshSeries('PAY25R', 10), wPay50 = freshSeries('PAY50R', 10), wShare = freshSeries('LABORSHARE', 10);
const wWeeks = freshSeries('BENWEEKS', 3), wJobs = freshSeries('JOBSPER100', 4);
const workBand = (key, v, cuts, buf) => (v == null || !isFinite(v)) ? null : band(v, cuts, buf, prevWork[key] ?? null);
const workBands = {
    pay25: workBand('pay25', wPay25?.latest, [0, 1], 0.25),
    pay50: workBand('pay50', wPay50?.latest, [0, 1], 0.25),
    share: workBand('share', wShare?.latest, [62.5, 65], 0.2),
    weeks: workBand('weeks', wWeeks?.latest, [7, 8], 0.1),
    jobs: workBand('jobs', wJobs?.d12, [-0.1, 0.1], 0.03),
};
// band 0 / 1 / 2 becomes -1 / 0 / +1. Weeks on benefits runs the other way.
const workTone = (b, highIsGood = true) => b == null ? null : (b - 1) * (highIsGood ? 1 : -1);
const workTones = {
    pay25: workTone(workBands.pay25), pay50: workTone(workBands.pay50), share: workTone(workBands.share),
    weeks: workTone(workBands.weeks, false), jobs: workTone(workBands.jobs),
};
const workKnown = Object.values(workTones).filter(t => t != null);
const workNet = workKnown.reduce((a, b) => a + b, 0);
const JOBS_LOST_CUT = -0.3;
function workers() {
    if (workKnown.length < 3) return ['AWAITING DATA', 'muted'];
    if (wJobs?.d12 != null && wJobs.d12 <= JOBS_LOST_CUT) return ['JOBS BEING LOST', 'bad'];
    if (workNet >= 2) return ['GAINING GROUND', 'good'];
    if (workNet <= -4) return ['LOSING GROUND', 'bad'];
    if (workNet <= -2) return ['SQUEEZED', 'warn'];
    return ['MIXED', 'muted'];
}
const [workLabel, workLabelTone] = workers();

const signed = (v, dec) => (v > 0 ? '+' : v < 0 ? '−' : '') + Math.abs(v).toFixed(dec);
const quarterName = (m) => 'Q' + (Math.floor((+m.slice(5, 7) - 1) / 3) + 1) + ' ' + m.slice(0, 4);
const rankWords = (s, unit) => s.p >= 50
    ? 'higher than ' + s.p + '% of all ' + unit + ' since ' + s.since
    : 'lower than ' + (100 - s.p) + '% of all ' + unit + ' since ' + s.since;
const PAY_LIMITS = 'Source: BLS household survey, deflated by CPI, so the BLS sampling warning applies twice. It covers full-time workers only: when low-paid people lose their jobs they leave the count and this number rises.';
const workItems = [
    wPay25 && { tone: workTones.pay25, bls: true, text: 'bottom-quarter pay ' + signed(wPay25.latest, 1) + '%',
        tip: 'Weekly pay at the 25th percentile of full-time workers (a quarter of them earn less), ' + quarterName(wPay25.asOf) + ' against the same quarter a year earlier, after inflation. Below 0 counts against workers: pay lost ground to prices. 1% or more counts for them. ' + PAY_LIMITS },
    wPay50 && { tone: workTones.pay50, bls: true, text: 'median pay ' + signed(wPay50.latest, 1) + '%',
        tip: 'Weekly pay of the median full-time worker (half earn less), ' + quarterName(wPay50.asOf) + ' against the same quarter a year earlier, after inflation. Below 0 counts against workers. 1% or more counts for them. ' + PAY_LIMITS },
    wShare && { tone: workTones.share, text: 'labor share ' + wShare.latest.toFixed(1) + '%',
        tip: 'Employee pay as a share of national income: ' + wShare.latest.toFixed(1) + '% in ' + quarterName(wShare.asOf) + ', ' + rankWords(wShare, 'quarters') + '. Under 62.5% counts against workers and 65% or more counts for them. Those cutoffs split its history into thirds. Source: Bureau of Economic Analysis. It rises in most recessions, because profits fall faster than pay, which is why it is not part of the economy label.' },
    wWeeks && { tone: workTones.weeks, text: wWeeks.latest.toFixed(1) + ' weeks on benefits',
        tip: 'People still drawing unemployment benefits divided by people filing a new claim, each averaged over 13 weeks: roughly how long a laid-off worker stays on benefits before finding work. ' + wWeeks.latest.toFixed(1) + ' weeks as of ' + wWeeks.asOf + ', ' + rankWords(wWeeks, 'months') + '. 8 weeks or more counts against workers, under 7 counts for them. Source: state unemployment offices through the Department of Labor. It is a count, not a survey. It leaves out people who never qualified and people whose benefits ran out, so the real wait is longer.' },
    wJobs && { tone: workTones.jobs, text: wJobs.latest.toFixed(2) + ' jobs per 100 residents',
        tip: 'Private-sector jobs that paid a wage (ADP payroll records) for every 100 US residents (Census): ' + wJobs.latest.toFixed(2) + ' as of ' + wJobs.asOf + (wJobs.d12 != null ? ', ' + signed(wJobs.d12, 2) + ' over 12 months' : '') + '. Up 0.1 or more over the year counts for workers, down 0.1 or more counts against. Down 0.3 or more turns the whole label to JOBS BEING LOST. Nobody is asked whether they are looking for work, so people who gave up count as without a job. It counts jobs, so a person with two counts twice, and it leaves out government workers and the self-employed.' },
].filter(Boolean);
const workCount = (t) => workKnown.filter(x => x === t).length;
const workTip = workKnown.length < 3 ? 'Waiting for data: fewer than three of the five checks have a current number.' :
    'Five checks, each scored for workers, against them, or neither: pay after inflation for the bottom quarter and for the median worker, labor share of national income, weeks spent on unemployment benefits, and private jobs per 100 residents. ' +
    'Today: ' + workCount(1) + ' for, ' + workCount(-1) + ' against, ' + workCount(0) + ' neither. ' +
    'Two more against than for reads SQUEEZED. Four more reads LOSING GROUND. Two more for than against reads GAINING GROUND. Anything between reads MIXED. ' +
    'If jobs per 100 residents fell 0.3 or more over the year the label reads JOBS BEING LOST whatever the count says, because pay figures rise on paper when low-paid workers lose their jobs. ' +
    'A check has to pass its cutoff by a small margin before it changes. Hover each number for its cutoffs and source.';

const oil = g('DCOILWTICO'); const oilYoY = oil ? delta(oil.pts, 12) : null;
const chips = [
    ['Curve inverted', curve != null && curve < 0,
     'The 10Y-2Y spread below zero has preceded every US recession since the late 1970s by roughly 6-24 months, with one debated false alarm (1998). It is an early warning, not a timer.'],
    ['Credit stress', (g('BAMLH0A0HYM2')?.latest ?? 0) > 5,
     'High-yield spreads above ~5% mean bond investors are pricing meaningful default risk. Spikes above 8-10% marked 2008 and March 2020.'],
    ['Vol elevated', (g('VIXCLS')?.latest ?? 0) > 25,
     'VIX above 25 = options markets bracing for large swings. Above 40 has historically marked panic lows more often than tops.'],
    [`Fed: ${fedDelta6 == null ? '?' : fedDelta6 > 0.4 ? 'TIGHTENING' : fedDelta6 < -0.4 ? 'EASING' : 'ON HOLD'}${fedDelta6 != null ? ` (${fedDelta6 > 0 ? '+' : ''}${fedDelta6.toFixed(2)}/6m)` : ''}`,
     fedDelta6 != null && fedDelta6 > 0.4,
     'Fed stance from the 6-month change in Fed funds. Hiking cycles preceded most postwar recessions (12-24 month lag) — that is the red-flag case. Rapid cuts historically accompany trouble already arriving; slow cuts accompany soft landings.'],
    ['Oil shock', oilYoY != null && oil && oilYoY / (oil.latest - oilYoY) > 0.5,
     'Oil up >50% year-over-year. Preceded or accompanied the recessions of 1974, 1980, 1990 and 2008 - an effective tax on transport and consumers.'],
];

// ── rule cards (tendencies, with base rates — not laws, not advice) ────────
const RULES = [
    ['Rates and valuations', 'When interest rates rise, investors will pay less for each dollar a company earns, because safe bonds now compete for their money. Falling rates do the reverse. The exception is when growth surprises to the upside strongly enough to overwhelm it, as in the late 1990s.'],
    ['The curve leads, slowly', 'When the 10-year Treasury yields less than the 2-year, a recession has followed nearly every time since the 1970s. It is also famously early. Markets often rallied for months afterward, and the recession usually arrived one to two years later, around the time the curve went back to normal.'],
    ['Oil is a tax', 'Sustained oil spikes squeeze transport, autos and household budgets, and then overall growth. Oil collapses (1986, 2014) put money back in consumers pockets but crushed energy producers.'],
    ['Gold follows real rates and fear', 'Gold has tended to rise when inflation-adjusted interest rates fall and when confidence in government policy drops, as in the 1970s, 2008-11 and 2019-20. It reverts on no schedule, and betting against it because it looks too high has been a losing position for years at a time.'],
    ['Housing turns first', 'Homebuilding is a small part of the economy but an outsized part of its turning points. Housing starts rolled over before most postwar recessions, because mortgage rates bite there before anywhere else.'],
    ['Breadth and credit confirm', 'Lasting stock market advances usually come with most stocks participating and with lenders relaxed. Rallies carried by a handful of giant companies while lenders grow nervous have historically been fragile.'],
    ['These are tendencies, not rules', 'Everything here describes what usually happened, with real exceptions every time. Nobody gets to read the source code of the economy. Sizing positions carefully and waiting does the work that certainty cannot.'],
];

// ── historical analogs ──────────────────────────────────────────────────────
// Score every month since the mid-70s against today across ~11 normalized
// features (levels AND directions). Educational pattern-study, not prediction.
const ymAdd = (m, k) => {
    const t = (+m.slice(0, 4)) * 12 + (+m.slice(5, 7)) - 1 + k;
    return `${String(Math.floor(t / 12)).padStart(4, '0')}-${String(t % 12 + 1).padStart(2, '0')}`;
};
const pmap = (id) => built[id] ? new Map(built[id].pts) : new Map();
const FM = {
    cpi: pmap('CPIAUCSL'), core: pmap('CPILFESL'), ff: pmap('FEDFUNDS'), un: pmap('UNRATE'),
    curve: pmap('T10Y2Y'), ind: pmap('INDPRO'), pay: pmap('PAYEMS'), m2: pmap('M2SL'), mort: pmap('MORTGAGE30US'),
};
const featVec = (m) => {
    const ff6 = FM.ff.get(m) != null && FM.ff.get(ymAdd(m, -6)) != null ? FM.ff.get(m) - FM.ff.get(ymAdd(m, -6)) : null;
    const un12 = FM.un.get(m) != null && FM.un.get(ymAdd(m, -12)) != null ? FM.un.get(m) - FM.un.get(ymAdd(m, -12)) : null;
    const v = [FM.cpi.get(m), FM.core.get(m), FM.ff.get(m), ff6, FM.un.get(m), un12,
               FM.curve.get(m), FM.ind.get(m), FM.pay.get(m), FM.m2.get(m), FM.mort.get(m)];
    return v.every(x => x != null && isFinite(x)) ? v : null;
};
const allMonths = (built['FEDFUNDS']?.pts || []).map(p => p[0]);
const vecs = new Map(allMonths.map(m => [m, featVec(m)]).filter(([, v]) => v));
const months = [...vecs.keys()];
const analog = { pts: [], top: [] };
if (months.length > 120) {
    const todayM = months[months.length - 1];
    const dim = 11;
    const mean = Array(dim).fill(0), sd = Array(dim).fill(0);
    for (const m of months) vecs.get(m).forEach((x, i) => mean[i] += x / months.length);
    for (const m of months) vecs.get(m).forEach((x, i) => sd[i] += (x - mean[i]) ** 2 / months.length);
    sd.forEach((x, i) => sd[i] = Math.sqrt(x) || 1);
    const tv = vecs.get(todayM);
    const dists = months.map(m => {
        const v = vecs.get(m);
        let d = 0;
        for (let i = 0; i < dim; i++) d += ((v[i] - tv[i]) / sd[i]) ** 2;
        return [m, Math.sqrt(d / dim)];
    });
    const med = [...dists.map(x => x[1])].sort((a, b) => a - b)[Math.floor(dists.length / 2)] || 1;
    // Median month scores 50. The trailing two years are dropped for the same
    // reason the table below drops them: this measures distance from the LATEST
    // month, so that month scores exactly 100 against itself and its neighbours
    // score near it — every single build, forever. Left in, the curve ends on a
    // permanent all-time high and reads as "conditions have never matched today
    // more closely," which is not a finding, it is the definition. What is left
    // is the only part that carries information: how today compares to a past
    // far enough away to be a genuine comparison.
    analog.pts = dists.filter(([m]) => monthsBetween(m, todayM) > 24)
        .map(([m, d]) => [m, Math.max(0, 100 * Math.exp(-0.693 * d / med))]);
    // top analogs: exclude the last 24 months, keep picks >=18 months apart
    const cand = dists.filter(([m]) => monthsBetween(m, todayM) > 24).sort((a, b) => a[1] - b[1]);
    for (const [m, d] of cand) {
        if (analog.top.length >= 5) break;
        if (analog.top.some(t => Math.abs(monthsBetween(m, t.m)) < 18)) continue;
        const sim = Math.max(0, 100 * Math.exp(-0.693 * d / med));
        const within = recObs.some(o => o.v === 1 && (() => { const k = monthsBetween(m, ym(o.d)); return k > 0 && k <= 18; })());
        const fwd = (map, k) => { const a = map.get(m), b = map.get(ymAdd(m, k)); return (a != null && b != null) ? b - a : null; };
        analog.top.push({
            m, sim,
            then: { ff: FM.ff.get(m), cpi: FM.cpi.get(m), un: FM.un.get(m), curve: FM.curve.get(m) },
            next: { ff: fwd(FM.ff, 12), cpi: fwd(FM.cpi, 12), un: fwd(FM.un, 12) },
            rec: within,
        });
    }
}
const ERAS = [
    ['1976-01', '1979-09', 'Post-OPEC recovery; inflation quietly rebuilding'],
    ['1979-10', '1982-12', 'Volcker shock — rates to 20% to kill inflation; double-dip recessions'],
    ['1983-01', '1989-12', 'Long 80s expansion (1987 crash was a blip in the data)'],
    ['1990-01', '1991-12', 'S&L crisis + Gulf War oil spike recession'],
    ['1992-01', '1994-12', 'Jobless recovery, then the 1994 bond-market massacre'],
    ['1995-01', '1996-12', 'The famous soft landing'],
    ['1997-01', '2000-03', 'Dot-com boom; Asia crisis and LTCM scares along the way'],
    ['2000-04', '2002-12', 'Dot-com bust'],
    ['2003-01', '2007-06', 'Housing boom, cheap money'],
    ['2007-07', '2009-06', 'Global Financial Crisis'],
    ['2009-07', '2015-12', 'QE era — zero rates, slow healing'],
    ['2016-01', '2019-12', 'Late-cycle expansion, trade wars'],
    ['2020-01', '2020-12', 'COVID crash and reopening whiplash'],
    ['2021-01', '2022-02', 'Post-COVID inflation surge'],
    ['2022-03', '2023-12', 'Fastest hiking cycle since Volcker'],
    ['2024-01', '2026-12', 'Normalization and easing'],
];
const eraOf = (m) => (ERAS.find(([a, b]) => m >= a && m <= b) || [null, null, 'era unlabeled'])[2];
const realOilMap = new Map(built['DCOILWTICO_R']?.pts || []);
const realGoldMap = new Map(built['YH_GOLD_R']?.pts || []);
const realThen = (m) => {
    const parts = [];
    const ro = realOilMap.get(m), rg = realGoldMap.get(m);
    if (ro != null) parts.push(`real oil $${ro.toFixed(0)}`);
    if (rg != null) parts.push(`real gold $${rg.toFixed(0)}`);
    return parts.length ? ' · ' + parts.join(' · ') : '';
};

// ── payload for client-side charts ──────────────────────────────────────────
const payload = {
    rec: recBands,
    series: [
        ...SERIES.filter(s => built[s.id]).map(s => built[s.id]),
        ...Object.values(built).filter(s => s.derived), // BREADTH, WEALTHGAP
        ...Object.values(built).filter(s => s.group === 'real'),
    ],
};
// Margin-debt chart carries the three prior cycle peaks as vertical marks, so
// the current reading is always seen against what the same level preceded.
if (built['MARGINGDP']) {
    built['MARGINGDP'].marks = [
        { m: '2000-03', t: '2.8%' },
        { m: '2007-07', t: '2.6%' },
        { m: '2021-10', t: '3.8%' },
    ];
}
if (analog.pts.length) {
    payload.series.unshift({
        id: 'ANALOG', label: 'Similarity to today (100 = identical conditions)', unit: '', dec: 0, group: 'analogx',
        pts: analog.pts, latest: analog.pts[analog.pts.length - 1][1], asOf: analog.pts[analog.pts.length - 1][0],
        d3: null, d12: null,
    });
}

const esc = (t) => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;');
const escA = (t) => esc(t).replace(/"/g, '&quot;'); // for attribute values

// ── auto desk note: rule-based synthesis ────────────────────────────────────
// Frozen reasoning: detects named macro "themes" from combinations of signals,
// flags the contradictions between them, and describes what has usually worked
// with tripwires. Blind to news and novelty by construction.
const S = (id) => built[id] || null;
const sectorChg = {};
for (const s of Object.values(built)) {
    if (s.group !== 'sector') continue;
    sectorChg[s.label] = { m1: pctDelta(s.pts, 1), m3: pctDelta(s.pts, 3) };
}
const sec1mRank = Object.entries(sectorChg).sort((a, b) => (b[1].m1 ?? -99) - (a[1].m1 ?? -99)).map(([k]) => k);
const inTop3_1m = (name) => sec1mRank.slice(0, 3).includes(name);
// Percent change over k months for any built series — lets the desk note check
// DIRECTION, not just how extreme a level is. A price can be historically high
// and falling at the same time; those need different words.
const chgOf = (id, k) => built[id] ? pctDelta(built[id].pts, k) : null;
const trendWord = (c) => c == null ? 'flat' : c > 3 ? 'rising' : c < -3 ? 'falling' : 'flat';
const rankOf = (name) => { const i = sec1mRank.indexOf(name); return i < 0 ? '—' : `${i + 1} of ${sec1mRank.length}`; };
// 1st/2nd/3rd/4th — percentiles appear in prose constantly.
const ord = (n) => {
    if (n == null) return '—';
    const v = Math.round(n), t = v % 100;
    if (t >= 11 && t <= 13) return `${v}th`;
    return `${v}${['th', 'st', 'nd', 'rd'][v % 10] || 'th'}`;
};

function theme(name, conds) {
    const met = conds.filter(c => c[1]);
    return { name, conds, met, score: conds.length ? met.length / conds.length : 0, active: met.length >= 2 && met.length / conds.length >= 0.5 };
}
const pOf = (id) => S(id)?.p ?? null;
// Live value for use inside signal labels — every line names its own number.
const V = (id, dec = 1, pre = '', post = '') => { const v = S(id)?.latest; return v == null ? '—' : pre + v.toFixed(dec) + post; };
const arrow = (d) => d == null ? '' : Math.abs(d) < 1e-9 ? '→' : d > 0 ? '▲' : '▼';
const fmtD = (d, dec) => d == null ? '—' : `${d > 0 ? '+' : ''}${d.toFixed(dec)}`;
const themes = [
    // Labels state the TEST plus the current reading, so they read correctly
    // whether they appear under the met list or the NOT YET list.
    theme('INFLATION IMPULSE', [
        [`gold in the top 10% of its own history after inflation — now ${ord(pReal('YH_GOLD') ?? pOf('YH_GOLD'))} percentile at ${V('YH_GOLD', 0, '$')}, ${fmtD(chgOf('YH_GOLD', 3), 0)}% over 3 months`, (pReal('YH_GOLD') ?? pOf('YH_GOLD')) >= 90],
        [`silver in the top 10% — now ${ord(pReal('YH_SILVER') ?? pOf('YH_SILVER'))} percentile at ${V('YH_SILVER', 1, '$')}, ${fmtD(chgOf('YH_SILVER', 3), 0)}% over 3 months`, (pReal('YH_SILVER') ?? pOf('YH_SILVER')) >= 90],
        [`copper in the top 10% — now ${ord(pReal('PCOPPUSDM') ?? pOf('PCOPPUSDM'))} percentile at ${V('PCOPPUSDM', 0, '$')}/tonne, ${fmtD(chgOf('PCOPPUSDM', 3), 0)}% over 3 months`, (pReal('PCOPPUSDM') ?? pOf('PCOPPUSDM')) >= 90],
        [`oil in the top 20% of its history — now only ${ord(pReal('DCOILWTICO') ?? pOf('DCOILWTICO'))} percentile at ${V('DCOILWTICO', 0, '$')}`, (pReal('DCOILWTICO') ?? pOf('DCOILWTICO')) >= 80],
        [`wheat or corn in the top 15% after inflation (food-price pressure) — now wheat ${ord(pReal('YH_ZW'))}, corn ${ord(pReal('YH_ZC'))}`, Math.max(pReal('YH_ZW') ?? -1, pReal('YH_ZC') ?? -1) >= 85],
        [`long-run inflation expectations in the top 20% — now ${V('T5YIFR', 2)}%, the ${ord(pOf('T5YIFR'))} percentile`, pOf('T5YIFR') >= 80],
        [`Eurozone inflation in the top 15% — now ${V('CP0000EZ19M086NEST')}%`, pOf('CP0000EZ19M086NEST') >= 85],
        [`energy among the 3 best sectors this month — now ranked ${rankOf('Energy')}`, inTop3_1m('Energy')],
        [`CPI inflation accelerating over the past year — now ${V('CPIAUCSL')}%, ${fmtD(S('CPIAUCSL')?.d12, 1)} points versus a year ago`, (S('CPIAUCSL')?.d12 ?? 0) > 0.3],
    ]),
    theme('TIGHT ECONOMY', [
        [`jobless claims among the lowest 15% on record — now ${V('ICSA', 0, '', 'k')} a week`, pOf('ICSA') != null && pOf('ICSA') <= 15],
        [`unemployment among the lowest 25% — now ${V('UNRATE')}%`, pOf('UNRATE') != null && pOf('UNRATE') <= 25],
        [`economy growing at least 3% — now ${V('GDPNOW')}% (Atlanta Fed estimate)`, (S('GDPNOW')?.latest ?? 0) >= 3],
        [`payrolls growing faster than 1.5% a year — now ${V('PAYEMS')}%`, (S('PAYEMS')?.latest ?? 0) > 1.5],
    ]),
    theme('COMPLACENT PRICING', [
        [`junk borrowing gap among the lowest 15% since 1996 — now ${V('BAMLH0A0HYM2', 2)}% over Treasuries, the ${ord(pOf('BAMLH0A0HYM2'))} percentile`, pOf('BAMLH0A0HYM2') != null && pOf('BAMLH0A0HYM2') <= 15],
        [`VIX among the calmest 30% of its history — now ${V('VIXCLS')}, the ${ord(pOf('VIXCLS'))} percentile, so not especially calm`, pOf('VIXCLS') != null && pOf('VIXCLS') <= 30],
        [`10-year minus 2-year Treasury yield not inverted — now ${V('T10Y2Y', 2)}%`, (S('T10Y2Y')?.latest ?? 0) >= 0],
    ]),
    theme('CONSUMER SQUEEZE', [
        [`sentiment among the lowest 10% since 1978 — now ${V('UMCSENT')}, the ${ord(pOf('UMCSENT'))} percentile`, pOf('UMCSENT') != null && pOf('UMCSENT') <= 10],
        [`...while unemployment stays among the lowest 35% — now ${V('UNRATE')}%`, pOf('UNRATE') != null && pOf('UNRATE') <= 35],
        [`30-year mortgage in the top 40% of its history — now ${V('MORTGAGE30US', 2)}%`, pOf('MORTGAGE30US') >= 60],
    ]),
    theme('CREDIT / VOL STRESS', [
        [`junk borrowing gap in the top 20% (lenders demanding much more) — now ${V('BAMLH0A0HYM2', 2)}%, the ${ord(pOf('BAMLH0A0HYM2'))} percentile`, pOf('BAMLH0A0HYM2') >= 80],
        [`VIX in the top 15% (fear spiking) — now ${V('VIXCLS')}, the ${ord(pOf('VIXCLS'))} percentile`, pOf('VIXCLS') >= 85],
        [`utilities or consumer staples among the 3 best sectors this month — now ranked ${rankOf('Utilities')} and ${rankOf('Consumer Staples')}`, inTop3_1m('Consumer Staples') || inTop3_1m('Utilities')],
    ]),
    theme('EASY MONEY', [
        [`Fed has cut more than 0.4 points over six months — actual change ${fmtD(fedDelta6, 2)} points, to ${V('FEDFUNDS', 2)}%`, (ff && fedDelta6 != null) ? fedDelta6 < -0.4 : false],
        [`Fed funds below its historical middle — now ${V('FEDFUNDS', 2)}%, the ${ord(pOf('FEDFUNDS'))} percentile`, pOf('FEDFUNDS') != null && pOf('FEDFUNDS') <= 50],
        [`money supply growth accelerating — now ${V('M2SL')}% a year, ${fmtD(S('M2SL')?.d12, 1)} points versus a year ago`, (S('M2SL')?.d12 ?? 0) > 1],
    ]),
    theme('LATE-CYCLE ROTATION', [
        [`tech down over the past month — actual ${fmtD(sectorChg['Technology']?.m1, 1)}%`, (sectorChg['Technology']?.m1 ?? 0) < 0],
        [`energy or banks among the 3 best sectors — now ranked ${rankOf('Energy')} and ${rankOf('Financials')}`, inTop3_1m('Energy') || inTop3_1m('Financials')],
        [`tech still up more than 5% across three months (so the shift is recent) — actual ${fmtD(sectorChg['Technology']?.m3, 1)}%`, (sectorChg['Technology']?.m3 ?? -99) > 5],
    ]),
    theme('FISCAL DOMINANCE', [
        [`federal debt in the top 10% of its own history — now ${V('GFDEGDQ188S')}% of GDP`, pOf('GFDEGDQ188S') >= 90],
        [`interest costs in the top 25% since 1940 — now ${V('FYOIGDA188S', 2)}% of GDP, the ${ord(pOf('FYOIGDA188S'))} percentile`, pOf('FYOIGDA188S') >= 75],
        [`Fed cutting rates while debt sits at extremes — Fed funds ${V('FEDFUNDS', 2)}%, six-month change ${fmtD(fedDelta6, 2)}`, pOf('GFDEGDQ188S') >= 90 && (ff && fedDelta6 != null ? fedDelta6 < 0 : false)],
        [`gold in the top 10% (distrust of currencies) — now ${ord(pReal('YH_GOLD') ?? pOf('YH_GOLD'))} percentile at ${V('YH_GOLD', 0, '$')}`, (pReal('YH_GOLD') ?? pOf('YH_GOLD')) >= 90],
        [`foreign-held share of US debt falling over the past year — actual change ${fmtD(S('FORSHARE')?.d12, 1)} points, now ${V('FORSHARE')}%`, (S('FORSHARE')?.d12 ?? 0) < -0.5],
    ]),
    theme('K-SHAPED ECONOMY', [
        [`top 1% wealth share in the top 10% of its history — now ${V('WFRBST01134')}%, the ${ord(pOf('WFRBST01134'))} percentile`, pOf('WFRBST01134') >= 90],
        [`bottom 50% share among its lowest 10% — now ${V('WFRBSB50215')}%, the ${ord(pOf('WFRBSB50215'))} percentile`, pOf('WFRBSB50215') != null && pOf('WFRBSB50215') <= 10],
        [`the gap between them in the top 10% of its history — now the top 1% hold ${V('WEALTHGAP')} times the entire bottom half, the ${ord(pOf('WEALTHGAP'))} percentile`, pOf('WEALTHGAP') >= 90],
        [`workers' share of output among its lowest 15% since 1947 — now ${V('PRS85006173')} (2017 = 100)`, pOf('PRS85006173') != null && pOf('PRS85006173') <= 15],
        [`stocks near highs while sentiment near lows — S&P at ${V('YH_SPX', 0)} (${ord(pOf('YH_SPX'))} percentile), sentiment ${V('UMCSENT')} (${ord(pOf('UMCSENT'))})`, pOf('YH_SPX') >= 85 && pOf('UMCSENT') != null && pOf('UMCSENT') <= 15],
        [`card delinquencies high while lenders stay relaxed — now ${V('DRCCLACBS', 2)}% delinquent (${ord(pOf('DRCCLACBS'))} percentile) against a ${V('BAMLH0A0HYM2', 2)}% lending gap`, pOf('DRCCLACBS') >= 60 && pOf('BAMLH0A0HYM2') != null && pOf('BAMLH0A0HYM2') <= 15],
    ]),
];
const active = themes.filter(t => t.active).sort((a, b) => b.score - a.score);
const has = (n) => active.some(t => t.name === n);

// Each entry writes its own sentence using today's actual numbers — name the
// indicator and its value, then the history, including the political events
// that mattered as much as the monetary ones.
const N = (id, dec = 1) => { const v = S(id)?.latest; return v == null ? '—' : v.toFixed(dec); };
const P = (id) => pOf(id) ?? '—';
const TENSIONS = [
    ['INFLATION IMPULSE', 'COMPLACENT PRICING', () =>
        `The high-yield credit spread is ${N('BAMLH0A0HYM2', 2)}% — that is the extra interest junk-rated companies pay over Treasuries, and it sits at the ${P('BAMLH0A0HYM2')}th percentile of its history since 1996, meaning lenders see almost no risk. At the same time gold is at $${N('YH_GOLD', 0)} (${P('YH_GOLD')}th percentile) and copper at the ${P('PCOPPUSDM')}th. Commodity buyers are paying up for protection against inflation; bond lenders are pricing calm. Spreads this tight in 1998, 2007 and 2019 all preceded blowouts where the spread went from under 4% to over 10% within months.`],
    ['CONSUMER SQUEEZE', 'TIGHT ECONOMY', () =>
        `Unemployment is ${N('UNRATE')}% and weekly jobless claims are ${N('ICSA', 0)}k, both near historic lows — yet consumer sentiment is ${N('UMCSENT')}, the ${P('UMCSENT')}th percentile since 1978. CPI inflation is running ${N('CPIAUCSL')}% and the 30-year mortgage is ${N('MORTGAGE30US', 2)}%. That combination usually means the problem is the cost of living, not unemployment: people have jobs but rent, groceries and borrowing cost more than their raises. It happened in 2022, and more severely in 1979-80, when unemployment was under 6% and sentiment hit its all-time low because CPI was 14%.`],
    ['EASY MONEY', 'INFLATION IMPULSE', () =>
        `The Fed has cut to ${N('FEDFUNDS', 2)}% while CPI runs ${N('CPIAUCSL')}% and gold sits at the ${P('YH_GOLD')}th percentile. The 1970s went the same way and it is worth being precise about what followed, because the monetary part is only half the story. Nixon ended the dollar's link to gold in 1971 and imposed wage-price controls; oil embargoes hit in 1973 and 1979; Arthur Burns's Fed cut from 13% to under 5% by 1976 with inflation near 5%, and inflation then ran to 14.8% by 1980. Volcker took rates to 20% and unemployment to 10.8% to break it. Then came the part that shaped the next forty years: the top income tax rate went from 70% to 50% in 1981 and to 28% by 1986, the air traffic controllers' strike was broken in 1981 and private-sector union membership fell from about 24% to 6%, and median wages stopped tracking productivity — which is where the wealth concentration in the charts above starts climbing. Gold went from $35 to $850 across that decade, but the durable change was who ended up owning the economy.`],
    ['LATE-CYCLE ROTATION', 'COMPLACENT PRICING', () =>
        `Technology stocks are down over the past month while energy and banks lead, but the high-yield spread is still ${N('BAMLH0A0HYM2', 2)}% and the VIX is ${N('VIXCLS')}. Stock investors are rotating toward safety; bond lenders have not moved. In 2000 and 2007 the sector rotation showed up months before credit spreads widened, so the stock market noticed first both times.`],
    ['FISCAL DOMINANCE', 'COMPLACENT PRICING', () =>
        `Federal debt is ${N('GFDEGDQ188S')}% of GDP and interest payments are ${N('FYOIGDA188S', 2)}% of GDP, the ${P('FYOIGDA188S')}th percentile since 1940 — yet the high-yield spread is ${N('BAMLH0A0HYM2', 2)}% and long-term Treasury yields carry little extra compensation for that risk. Bond markets ignore debt for years and then move all at once. In 1994 the Fed doubled rates from 3% to 6% and the bond market had its worst year on record, bankrupting Orange County. In September 2022 the UK announced unfunded tax cuts, gilt yields spiked so fast that pension funds faced collapse, and the Bank of England had to intervene within days.`],
    ['FISCAL DOMINANCE', 'INFLATION IMPULSE', () =>
        `Debt is ${N('GFDEGDQ188S')}% of GDP with CPI at ${N('CPIAUCSL')}%. Inflation is historically how debts this size actually shrink, because it reduces what the debt is worth in real terms while wages and tax receipts rise with prices. After 1946 the US owed 106% of GDP and never defaulted: the economy grew, inflation ran above the interest rates bondholders were being paid, and the top income tax rate stayed at 91% until 1964. All three did the work together. Worth doubting anyone who says the Fed will simply bring inflation back to 2% and keep it there while the debt math looks like this.`],
    ['K-SHAPED ECONOMY', 'TIGHT ECONOMY', () =>
        `Unemployment is ${N('UNRATE')}%, but the richest 1% hold ${N('WFRBST01134')}% of all wealth while the bottom half hold ${N('WFRBSB50215')}%, and credit card delinquencies are ${N('DRCCLACBS', 2)}%. A low unemployment rate says people have jobs; it says nothing about whether those jobs cover their costs. When national spending data looks healthy in this configuration, it is mostly measuring households that own assets.`],
    ['K-SHAPED ECONOMY', 'CONSUMER SQUEEZE', () =>
        `Sentiment is ${N('UMCSENT')} while the top 1% hold ${N('WFRBST01134')}% of wealth and stocks sit near record highs. In the first quarter of 2026 the top 20% of earners increased their spending 6.5% while the bottom 80% managed 2.6%, which is below inflation — four-fifths of the country is buying less in real terms each year. Total spending can therefore hold up on high earners alone while everyone else cuts back. What has historically ended the split is layoffs, because they take income from the people already stretched. Watch jobless claims, currently ${N('ICSA', 0)}k.`],
];
const tensions = TENSIONS.filter(([a, b]) => has(a) && has(b)).map(([a, b, fn]) => [a, b, fn()]);

// Live tripwire levels computed from current values
const claimsNow = S('ICSA')?.latest;                          // thousands
const claimsTrig = claimsNow ? Math.round(claimsNow * 1.18) : null;
const hyNow = S('BAMLH0A0HYM2')?.latest;
const hyTrig = hyNow != null ? (hyNow + 1).toFixed(1) : null;
const sentNow = S('UMCSENT')?.latest;
const sentTrig = sentNow != null ? Math.round(sentNow + 10) : null;
const ffNow = S('FEDFUNDS')?.latest;

const PLAYS = [];
if (has('INFLATION IMPULSE')) {
    // A commodity only "confirms" if it is BOTH historically expensive AND still
    // rising. Vehicles are only named if the ETF itself is holding up — miners
    // falling while the metal is high is a warning, not an entry.
    const conf = (id) => (pReal(id) ?? pOf(id) ?? 0) >= 85 && (chgOf(id, 3) ?? -99) > -3;
    const metalsOn = conf('YH_GOLD') || conf('YH_SILVER') || conf('PCOPPUSDM');
    const oilOn = (pReal('DCOILWTICO') ?? pOf('DCOILWTICO') ?? 0) >= 70 && (chgOf('DCOILWTICO', 3) ?? -99) > -3;
    const grainsOn = conf('YH_ZW') || conf('YH_ZC');
    const vehicleOk = (id) => (chgOf(id, 3) ?? -99) > -3;
    const vehicles = [
        metalsOn && (vehicleOk('YH_XME') || vehicleOk('YH_GDX') || vehicleOk('YH_XLB'))
            ? 'mining and materials shares: ' + [['YH_XME', 'XME'], ['YH_GDX', 'GDX'], ['YH_XLB', 'XLB']].filter(([id]) => vehicleOk(id)).map(([, t]) => t).join(', ') : null,
        oilOn && (vehicleOk('YH_XLE') || vehicleOk('YH_XOP')) ? 'energy shares: XLE, XOP' : null,
        grainsOn ? 'agriculture exposure' : null,
    ].filter(Boolean).join('; ');
    // Where the shares disagree with the commodity, say so plainly.
    const divergences = [
        (pReal('YH_GOLD') ?? 0) >= 85 && (chgOf('YH_GDX', 3) ?? 0) < -5
            ? `gold is historically expensive but gold-mining shares (GDX) are down ${Math.abs(chgOf('YH_GDX', 3)).toFixed(0)}% over three months and ${Math.abs(chgOf('YH_GDX', 6) ?? 0).toFixed(0)}% over six, so equity investors are betting the metal price does not hold` : null,
        (pReal('PCOPPUSDM') ?? 0) >= 85 && (chgOf('YH_XME', 3) ?? 0) < -5
            ? `copper is still climbing while mining shares (XME) are down ${Math.abs(chgOf('YH_XME', 3)).toFixed(0)}% over three months, which usually means rising costs or doubt about the price lasting` : null,
    ].filter(Boolean).join('; ');
    // Same yardstick for every commodity: inflation-adjusted level percentile
    // and inflation-adjusted 12-month change, so the comparison is visibly fair.
    const realChg12 = (id) => built[id + '_R'] ? pctDelta(built[id + '_R'].pts, 12) : null;
    // Both windows, because a 3-month reading can call something "falling" when
    // it bottomed weeks ago and has already turned.
    const turns = [];
    const scoreboard = [['YH_GOLD', 'gold'], ['YH_SILVER', 'silver'], ['PCOPPUSDM', 'copper'], ['DCOILWTICO', 'oil'], ['YH_ZW', 'wheat'], ['YH_ZC', 'corn']]
        .map(([id, name]) => {
            const p = pReal(id), c3 = chgOf(id, 3), c1 = chgOf(id, 1);
            if (p == null) return null;
            if (c3 != null && c1 != null && c3 < -3 && c1 > 3) turns.push(`${name} has turned back up (${fmtD(c1, 0)}% in the past month after ${fmtD(c3, 0)}% over three)`);
            return `${name}: ${ord(p)} percentile on price, ${fmtD(c3, 0)}% over 3 months, ${fmtD(c1, 0)}% over the past month`;
        }).filter(Boolean).join('; ');
    const anyConfirmed = metalsOn || oilOn || grainsOn;
    PLAYS.push([anyConfirmed ? 'Own only the commodities that are expensive AND still climbing' : 'Commodities are expensive but no longer climbing — that is not the same thing',
        `When money is losing value, physical things have historically held value better than cash. But "historically expensive" and "going up right now" are two different measurements, and mixing them up is how people buy the top. Both are shown below: how the price compares with its own full history after adjusting for inflation, and which way it has actually moved, over three months and over the past month. ${scoreboard}. ${turns.length ? 'RECENTLY TURNED: ' + turns.join('; ') + '. A three-month number can call something falling when it bottomed weeks ago, so treat the shorter window as the newer information. ' : ''}${divergences ? 'WORTH NOTICING: ' + divergences + '. When mining shares fall while the metal stays high, the shares have historically been the better predictor of where the metal goes next, because miners live or die on the price they will get next year rather than today. ' : ''}Ways to own the ones still working: ${vehicles || 'none right now, because the shares tied to these commodities are all falling'}. Ordinary stock ETFs avoid the borrowed-money risk of futures contracts. ONE LIMITATION: this uses monthly averages, so a sharp move in the last week or two shows up late. Check the live prices in Commodities above if something is happening in the news. SIGNS THIS IS OVER: technology and consumer stocks lead the market two weeks running, or the metals drop below the top 10% of their own inflation-adjusted history.`]);
}
if (has('COMPLACENT PRICING')) PLAYS.push(['Get paid to wait, and buy protection while it is cheap',
    `Junk-rated companies currently pay only ${hyNow != null ? hyNow.toFixed(2) + '%' : '—'} more than the government to borrow. When that gap has been this small, the following few years delivered below-average returns, because investors were being paid almost nothing for taking risk. What has usually worked is to keep most money in short-term Treasuries or a money-market fund${ffNow != null ? `, currently paying about ${ffNow.toFixed(1)}%` : ''}, and put a small amount in longer-term government bonds, which tend to rise when stocks fall. To be precise about who is calm here: it is lenders, not stock traders. That ${hyNow != null ? hyNow.toFixed(2) + '%' : ''} lending gap is at the ${ord(pOf('BAMLH0A0HYM2'))} percentile since 1996, meaning bond investors see almost no chance of companies defaulting, while the VIX at ${S('VIXCLS') ? S('VIXCLS').latest.toFixed(1) : '—'} sits around the middle of its own range, so the stock market is not unusually relaxed. Protection against a credit event is priced cheaply precisely because lenders have stopped worrying. WHAT WOULD SAY MOVE MORE MONEY TO THE SAFE SIDE: weekly jobless claims above ${claimsTrig ?? '—'}k, versus ${claimsNow != null ? Math.round(claimsNow) + 'k' : '—'} now (that is the level where past labor markets had genuinely turned)${hyTrig ? `, or the lending gap widening past ${hyTrig}%, because that means lenders have started pricing real default risk` : ''}. SEPARATELY, WHAT WOULD SAY TAKE MORE RISK: consumer sentiment climbing above ${sentTrig ?? '—'} from ${sentNow != null ? sentNow.toFixed(1) : '—'}, since gloom lifting while people still have jobs has historically been a good time to own stocks.`]);
if (has('CREDIT / VOL STRESS')) PLAYS.push(['Buy into the panic gradually, never all at once',
    'Fear spikes and credit blowups have historically happened near market bottoms, not tops. What has usually worked is a written schedule (set dates, set amounts) buying broad, high-quality investments such as S&P 500 index funds and investment-grade bond funds. The reason to spread purchases out is simple: panics often get worse before they end, and nobody calls the bottom.']);
if (has('CONSUMER SQUEEZE') && !has('CREDIT / VOL STRESS')) PLAYS.push(['A terrible mood alone has not been a reason to hide',
    `When people felt this bad but the job market was still intact, buying a fixed amount of a broad index every month historically worked better than sitting out, because the gloom was already reflected in prices. A reason to move faster would be sentiment turning up${sentTrig ? ` (above roughly ${sentTrig})` : ''} while jobless claims stay low.`]);
if (has('FISCAL DOMINANCE')) PLAYS.push(['How governments have actually worked off debts this large',
    `Debt is ${S('GFDEGDQ188S') ? S('GFDEGDQ188S').latest.toFixed(0) + '% of GDP' : 'at extremes'} and interest costs ${S('FYOIGDA188S') ? S('FYOIGDA188S').latest.toFixed(2) + '% of GDP' : 'are high'}. After World War 2 the US owed 106% of GDP and never defaulted or cut spending sharply. Three things did the work: the economy grew fast, inflation ran above the interest rates bondholders were paid (which quietly transferred money from lenders to the government), and the top income tax rate stayed at 91% until 1964 while corporate taxes funded roughly a third of federal revenue. Debt fell to 23% by 1974. If something similar plays out now, the lessons are: gold and real assets tend to do well, short-term Treasuries handle inflation far better than long-term bonds because they reprice every few months while a 30-year bond eats the loss, inflation-protected Treasuries beat regular ones, and confident claims that the Fed will return inflation to 2% and hold it there deserve doubt. Note what is different this time: the top tax rate is 37%, not 91%, so either the tax side eventually changes or inflation and growth carry more of the load. SIGNS THIS IS OVER: the deficit genuinely shrinking, or interest costs falling for two years or more.`]);
if (has('K-SHAPED ECONOMY')) PLAYS.push(['Watch the stock market to predict consumer spending',
    `The richest 1% hold ${S('WFRBST01134') ? S('WFRBST01134').latest.toFixed(1) + '%' : 'a record share'} of US wealth, and high earners do a disproportionate share of the spending. The cleanest measure of that is the growth gap rather than any level estimate: in the first quarter of 2026, spending by the top 20% of earners rose 6.5% while spending by the bottom 80% rose 2.6%, which is less than inflation — so in real terms four-fifths of the country is buying LESS each year. (Level estimates are disputed: Moody's puts the top 10% near 49% of all spending, critics using government survey data argue 35% or even 20%. Every method agrees the share far exceeds their share of the population and is rising.) That flips the usual logic: the stock market becomes an early warning for consumer spending, because when portfolios fall those households cut back within a few months. It also means headlines about a resilient consumer, built on national averages, mostly describe people who own assets. Worth watching: expensive brands and deep-discount chains hold up better than mid-market retailers, and credit card delinquencies (${S('DRCCLACBS') ? S('DRCCLACBS').latest.toFixed(2) + '%' : 'tracked above'}) give the earliest sign that lower-income households are breaking. History says concentration this extreme eventually produces a political response rather than continuing indefinitely: the last comparable peak was 1929, and what followed was the New Deal, top tax rates above 90%, and mass unionization. The reversal after 1980 came the same way, through policy — the top rate falling from 70% to 28% and union membership collapsing. So tariffs, transfers and tax changes belong in the base case, not the tail. SIGNS THIS IS OVER: workers' share of output rising and the wealth gap narrowing for two quarters or more.`]);
if (has('EASY MONEY') && !has('INFLATION IMPULSE')) PLAYS.push(['The friendly setup: rate cuts without inflation',
    'Rate cuts when inflation is not a problem is historically the easiest environment for investors. What has typically led from here: longer-term government bonds, and the stocks most helped by cheaper borrowing, such as banks, regional banks, and homebuilders. All of those are tracked in the Industries table below.']);
if (!PLAYS.length) PLAYS.push(['Nothing worth doing right now',
    'No strong pattern in the data at the moment. The answer for that is boring on purpose: stay broadly invested, keep cash earning interest, and wait until the numbers actually say something.']);
const deskPlays = PLAYS.slice(0, 2);

// Value color: judged against the series' OWN history (percentile), with
// direction from DIR. Neutral series stay amber. Extremes get a ◆ marker.
const valColor = (s) => {
    const d = DIR[s.id];
    if (!d || s.p == null) return 'var(--accent)';
    const highSide = s.p >= 70, lowSide = s.p <= 30;
    if (!highSide && !lowSide) return 'var(--accent)';
    const isBad = (d === 'bad') === highSide;
    return isBad ? 'var(--bad)' : 'var(--good)';
};
const extreme = (s) => s.p != null && (s.p >= 90 || s.p <= 10);

const cells = (group) => payload.series.filter(s => s.group === group).map(s => `
    <div class="cell" style="${extreme(s) ? 'box-shadow:inset 0 0 0 1px var(--warn);' : ''}" title="${esc(s.label)} — latest ${s.latest.toFixed(s.dec)}${s.unit}, 3-month change ${fmtD(s.d3, s.dec)}, 12-month change ${fmtD(s.d12, s.dec)}. ${s.p != null ? `At the ${ord(s.p)} percentile of its own history since ${s.since}.` : ''} As of ${s.asOf}.">
        <div class="cell-label">${esc(s.label)}${BLS_SOURCED.has(s.id) ? ` <span style="color:var(--warn);cursor:help;" title="${escA(BLS_NOTE)}">⚑</span>` : ''}${s.stale ? ' <span class="stale">as of ' + s.asOf + '</span>' : ''}</div>
        <div class="cell-value" style="color:${valColor(s)};">${s.unit === '$' ? '$' : ''}${s.latest.toFixed(s.dec)}${s.unit !== '$' ? s.unit : ''}${s.p != null ? ` <span style="font-size:11px;font-weight:400;color:${extreme(s) ? 'var(--warn)' : 'var(--muted)'};">${extreme(s) ? '◆' : ''}${ord(s.p)}</span>` : ''}
            <span class="trend">${arrow(s.d3)}3m ${arrow(s.d12)}12m</span></div>
    </div>`).join('');

const html = `<!doctype html>
<html><head><meta charset="utf-8"><meta http-equiv="refresh" content="1800"><title>Economics Monitor</title>
<style>
:root { --bg:#16150f; --panel:#1e1c14; --panel2:#232013; --line:#37331f; --ink:#e6e1d3;
  --muted:#9d9683; --accent:#e8b23c; --good:#4aa869; --bad:#d65344; --warn:#bd8a1e; --chart:#4489c8; }
* { box-sizing:border-box; }
body { background:var(--bg); color:var(--ink); font-family:Consolas,'Cascadia Mono',monospace; margin:0; padding:18px; font-size:13px; }
.wrap { max-width:1200px; margin:0 auto; }
h1 { font-size:18px; letter-spacing:1px; margin:0; }
.hdr { display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px; margin-bottom:14px; }
.regime { border:1px solid; padding:2px 12px; border-radius:10px; font-weight:700; }
.regime.good{color:var(--good);border-color:var(--good);} .regime.warn{color:var(--warn);border-color:var(--warn);}
.regime.bad{color:var(--bad);border-color:var(--bad);} .regime.muted{color:var(--muted);border-color:var(--muted);}
.readouts { display:grid; grid-template-columns:auto auto 1fr; gap:8px 12px; align-items:center; margin:-4px 0 12px; font-size:12px; }
.ro-k { color:var(--muted); text-transform:uppercase; letter-spacing:1px; font-size:11px; white-space:nowrap; }
.ro-c .regime { display:inline-block; white-space:nowrap; cursor:help; }
.ro-d { color:var(--muted); line-height:1.7; }
.ro-i { color:var(--ink); cursor:help; border-bottom:1px dotted var(--muted); white-space:nowrap; }
.ro-i.good { color:var(--good); } .ro-i.bad { color:var(--bad); }
.ro-d a { color:var(--muted); text-decoration:none; } .ro-d a.ro-i { color:var(--ink); }
@media (max-width:760px) { .readouts { grid-template-columns:auto 1fr; } .ro-d { grid-column:1 / -1; } }
h2 { font-size:12px; letter-spacing:2px; color:var(--accent); text-transform:uppercase; border-bottom:1px solid var(--line); padding-bottom:4px; margin:22px 0 8px; }
.cells { display:grid; grid-template-columns:repeat(auto-fill,minmax(190px,1fr)); gap:1px; background:var(--line); border-radius:6px; overflow:hidden; }
.cell { background:var(--panel); padding:7px 10px; cursor:help; }
.cell-label { color:var(--muted); font-size:11px; text-transform:uppercase; letter-spacing:.4px; }
.cell-value { color:var(--accent); font-weight:700; font-size:15px; }
.trend { color:var(--muted); font-weight:400; font-size:11px; margin-left:6px; }
.stale { color:var(--bad); text-transform:none; }
.chips { display:flex; flex-wrap:wrap; gap:8px; }
.chip { border:1px solid var(--line); color:var(--muted); border-radius:6px; padding:4px 10px; cursor:help; }
.chip.on { border-color:var(--bad); color:var(--bad); font-weight:700; }
.range { margin-left:auto; display:flex; gap:4px; }
.range button { background:var(--panel2); color:var(--muted); border:1px solid var(--line); border-radius:4px; padding:2px 10px; font:inherit; cursor:pointer; }
.range button.on { color:var(--accent); border-color:var(--accent); }
.charts { display:grid; grid-template-columns:repeat(auto-fill,minmax(360px,1fr)); gap:10px; }
.card { background:var(--panel); border:1px solid var(--line); border-radius:6px; padding:8px 10px 4px; }
.card h3 { margin:0 0 2px; font-size:12px; color:var(--ink); font-weight:600; }
.card .sub { color:var(--muted); font-size:11px; }
.rules { display:grid; grid-template-columns:repeat(auto-fill,minmax(340px,1fr)); gap:10px; }
.rule { background:var(--panel); border:1px solid var(--line); border-radius:6px; padding:8px 12px; }
.rule b { color:var(--accent); display:block; margin-bottom:3px; }
.rule p { margin:0; color:var(--ink); line-height:1.5; font-size:12px; }
svg { display:block; width:100%; }
.tip { position:fixed; pointer-events:none; background:#000; border:1px solid var(--accent); color:var(--ink);
  padding:3px 8px; border-radius:4px; font-size:12px; display:none; z-index:9; }
table { border-collapse:collapse; width:100%; font-size:12px; }
th,td { border-bottom:1px solid var(--line); padding:4px 8px; text-align:right; }
th { color:var(--muted); text-transform:uppercase; font-size:10px; letter-spacing:.5px; }
td:first-child,th:first-child { text-align:left; }
footer { color:var(--muted); margin-top:24px; font-size:11px; line-height:1.6; border-top:1px solid var(--line); padding-top:10px; }
details summary { cursor:pointer; color:var(--muted); margin:14px 0 6px; }
</style></head><body><div class="wrap">
<div class="hdr">
  <h1>ECONOMICS MONITOR <span style="color:var(--muted)">— real world · <a href="screener.html" style="color:var(--accent)">value screener →</a> · <a href="baskets.html" style="color:var(--accent)">baskets →</a></span></h1>
  <span id="built" style="font-size:11px;color:var(--muted);" title="When this page was last rebuilt. Green = fresh (hourly task healthy). Red = the task may have stopped — run run.ps1 or: schtasks /run /tn MacroMonitor"></span>
</div>
<div class="readouts">
  <span class="ro-k">The economy</span>
  <span class="ro-c"><span class="regime ${regimeTone}" title="${escA(regimeTip)}">${esc(regimeLabel)}</span></span>
  <span class="ro-d">${regimeInputs ? `<span class="ro-i" title="${escA(regimeTip)}">${esc(regimeInputs)}</span>` : ''}${active.length ? ` &nbsp;|&nbsp; <a href="#desk-note" title="The strongest patterns in the Auto Desk Note below, with how many of each pattern's signs are present. Click to jump there.">desk note:</a> ${active.slice(0, 3).map(t => `<a href="#desk-note" class="ro-i" title="${escA(t.met.length + ' of ' + t.conds.length + ' signs present:\n' + t.met.map(c => '- ' + c[0]).join('\n'))}">${esc(t.name.toLowerCase())} ${t.met.length}/${t.conds.length}</a>`).join(' · ')}` : ''}</span>
  <a class="ro-k" href="#for-workers" style="text-decoration:none;" title="Jump to the five series behind this label.">For workers</a>
  <span class="ro-c"><span class="regime ${workLabelTone}" title="${escA(workTip)}">${esc(workLabel)}</span></span>
  <span class="ro-d">${workItems.map(i => `<span class="ro-i ${i.tone > 0 ? 'good' : i.tone < 0 ? 'bad' : ''}" title="${escA(i.tip)}">${esc(i.text)}${i.bls ? ' <span style="color:var(--warn);">⚑</span>' : ''}</span>`).join(' · ')}</span>
</div>
<div class="chips">
  ${chips.map(([label, on, tip]) => `<span class="chip ${on ? 'on' : ''}" title="${esc(tip)}">${on ? '● ' : '○ '}${esc(label)}</span>`).join('')}
</div>
<div style="color:var(--muted);font-size:11px;margin:8px 0 10px;">
  The small grey number beside each reading is its percentile against its own full history: 50th is typical, 90th means higher than 90% of all months on record, 10th means lower than 90% of them.
  A ◆ and a border mark the top or bottom 10%. Colour shows whether high is good or bad for that particular series.
</div>
<div style="background:var(--panel);border:1px solid var(--warn);border-radius:6px;padding:7px 12px;margin-bottom:10px;font-size:12px;">
  <b style="color:var(--warn);">⚑ MEASUREMENT WARNING ON BLS SERIES</b>
  <span style="color:var(--ink);">Inflation, unemployment, payrolls, wages and rent all come from the Bureau of Labor Statistics, whose measurement capacity is documented as degraded: CPI collection dropped in three metro areas with a 15% sample cut across the other 72 (July 2026), 350 producer-price indexes discontinued (May 2026), the October 2025 household survey lost entirely to the shutdown, and falling response rates throughout. <b>At current sample sizes a swing of fewer than 50 survey responses moves the headline unemployment rate by 0.1 point</b> — which is the size of the move most monthly commentary is built on.</span>
  <span style="color:var(--muted);">Separately, the BLS commissioner was fired in August 2025 after a weak jobs report the president called "rigged", and the June 2026 report drew open scepticism from analysts for internal inconsistencies. Career staff and former commissioners of both parties reject the falsification claim; the sampling problem is the better-evidenced concern and the more corrosive one. Practical rule: treat a single month's move in a flagged series as noise until a second month or an independent series agrees.</span>
</div>
${(() => {
    const ex = payload.series.filter(s => ['us', 'mkt', 'world'].includes(s.group) && extreme(s))
        .sort((a, b) => Math.min(a.p, 100 - a.p) - Math.min(b.p, 100 - b.p));
    const note = (s) => {
        const n = EXTREME_NOTES[s.id];
        if (!n) return 'No canned note for this one — that itself is a research prompt.';
        return s.p >= 90 ? (n.high || 'Historically rare highs.') : (n.low || 'Historically rare lows.');
    };
    const play = (s) => {
        const n = EXTREME_NOTES[s.id];
        if (!n) return null;
        return s.p >= 90 ? (n.playHigh || null) : (n.playLow || null);
    };
    return `<h2>Extremes Watch <span style="color:var(--muted);text-transform:none;letter-spacing:0;">— indicators in the top/bottom 10% of their own history. The green lines describe how investors have historically positioned at these levels — educational framing, not recommendations.</span></h2>
<div style="background:var(--panel);border:1px solid var(--line);border-radius:6px;">
${ex.length === 0 ? '<div style="padding:8px 12px;color:var(--muted);">Nothing at historical extremes today — a mid-range macro month. The unusual will announce itself here.</div>'
    : ex.map(s => `<div style="padding:6px 12px;border-bottom:1px solid var(--line);">
        <div style="display:flex;gap:10px;align-items:baseline;">
            <span style="color:var(--warn);font-weight:700;white-space:nowrap;">◆ ${ord(s.p)} pctile</span>
            <span style="color:var(--ink);white-space:nowrap;font-weight:600;">${esc(s.label)} = ${s.latest.toFixed(s.dec)}${esc(s.unit)}</span>
            <span style="color:var(--muted);">${s.p >= 90 ? 'higher' : 'lower'} than ${s.p >= 90 ? s.p : 100 - s.p}% of every month since ${s.since}. ${esc(note(s))}${built[s.id + '_R'] ? ` INFLATION-ADJUSTED: ${ord(built[s.id + '_R'].p)} percentile of real history — ${built[s.id + '_R'].p >= 85 ? 'extreme even in today\'s dollars.' : built[s.id + '_R'].p >= 60 ? 'elevated but not unprecedented in real terms.' : 'ordinary in real terms — the nominal record is mostly inflation.'}` : ''}</span>
        </div>
        ${play(s) ? `<div style="margin:3px 0 1px 24px;color:var(--good);font-size:12px;">${esc(play(s))}</div>` : ''}
    </div>`).join('')}
</div>`;
})()}
<h2 id="desk-note">Auto Desk Note <span style="color:var(--muted);text-transform:none;letter-spacing:0;">— what everything on this page adds up to, worked out by fixed rules. It only sees the numbers above: no news, no headlines, nothing that happened today. Educational, not advice.</span></h2>
<div style="background:var(--panel);border:1px solid var(--line);border-radius:6px;padding:4px 0;">
${active.length === 0 ? '<div style="padding:8px 12px;color:var(--muted);">No strong macro theme detected — a mid-regime board.</div>' : ''}
${active.map(t => {
    const missing = t.conds.filter(c => !c[1]);
    return `<div style="padding:5px 12px;border-bottom:1px solid var(--line);">
    <span style="color:var(--accent);font-weight:700;">${esc(t.name)}</span>
    <span style="color:var(--muted);"> (${t.met.length}/${t.conds.length} signals)</span>
    <span style="color:var(--ink);"> — ${t.met.map(c => esc(c[0])).join('; ')}</span>
    ${missing.length ? `<div style="color:#6f6a5a;margin-top:2px;">NOT YET: ${missing.map(c => esc(c[0])).join('; ')}</div>` : ''}
</div>`; }).join('')}
${(() => {
    const dormant = themes.filter(t => !t.active);
    if (!dormant.length) return '';
    return `<div style="padding:5px 12px;border-bottom:1px solid var(--line);color:#6f6a5a;">
    <span style="font-weight:700;">NOT FIRING</span> — ${dormant.map(t => `${esc(t.name)} (${t.met.length}/${t.conds.length})`).join(', ')}. These need at least half their signals to appear above.</div>`;
})()}
${tensions.map(([a, b, txt]) => `<div style="padding:5px 12px;border-bottom:1px solid var(--line);">
    <div><span style="color:var(--bad);font-weight:700;">DOESN'T ADD UP</span>
    <span style="color:var(--muted);"> ${esc(a)} vs ${esc(b)}</span></div>
    <div style="color:var(--ink);">${esc(txt)}</div>
</div>`).join('')}
${deskPlays.map(([title, body], i) => `<div style="padding:6px 12px;${i < deskPlays.length - 1 ? 'border-bottom:1px solid var(--line);' : ''}">
    <span style="color:var(--good);font-weight:700;">WHAT USUALLY WORKED ${i + 1}: ${esc(title)}</span>
    <div style="color:var(--ink);margin-top:2px;">${esc(body)}</div>
</div>`).join('')}
</div>
<h2>US Economy</h2><div class="cells">${cells('us')}</div>
${payload.series.some(s => s.group === 'work') ? `<h2 id="for-workers">For Workers <span style="color:var(--muted);text-transform:none;letter-spacing:0;">— the five numbers behind the second label at the top: pay against prices, labor's share of income, and how hard it is to get hired. The two pay figures are BLS survey data. The other three are counts from other agencies.</span></h2>
<div class="cells">${cells('work')}</div>` : ''}
${payload.series.some(s => s.group === 'ineq') ? `<h2>Wealth &amp; Inequality — United States <span style="color:var(--muted);text-transform:none;letter-spacing:0;">— the slow structural dials: who holds the wealth shapes how every fast indicator behaves. All US data (Federal Reserve / BEA); international comparison below.</span></h2>
<div class="cells">${cells('ineq')}</div>` : ''}
${payload.series.some(s => s.group === 'ineqw') ? `<h2>Wealth &amp; Inequality — International <span style="color:var(--muted);text-transform:none;letter-spacing:0;">— the same dials from other countries' central-bank equivalents of the Fed data above: the ECB's Distributional Wealth Accounts (quarterly since 2011) and Statistics Canada's household economic accounts (quarterly since 2010, annual before 2020). The ECB publishes nothing finer than the top 5% and Canada publishes QUINTILES — top 20%, not top 10% — so compare each country with its own past, not number-for-number across countries. The UK, Japan and Australia publish no official machine-readable equivalent, so their series are annual World Inequality Database estimates via Our World in Data — marked (WID), and the UK line reaches back to 1820.</span></h2>
<div class="cells">${cells('ineqw')}</div>` : ''}
${(() => {
    // International counterpart to the US-only cells above. Uses the OECD wealth
    // shares — top 1% / top 10% / bottom 40% — because those are the measure
    // Piketty argues for and the direct analogue of the Fed's WFRB* series,
    // rather than a Gini that would compress the same information into one
    // number and hide which end of the distribution moved.
    let cmp = null;
    try { cmp = JSON.parse(readFileSync(new URL('./compare.json', import.meta.url), 'utf8')); } catch (_) {}
    const rows = (cmp?.oecdWealth || []).filter(c => c.top1Wealth != null).sort((a, b) => b.top1Wealth - a.top1Wealth);
    if (rows.length < 5) return '';
    const usRank = rows.findIndex(c => c.iso === 'USA') + 1;
    const us = rows.find(c => c.iso === 'USA');
    const top10Rank = [...rows].filter(c => c.top10Wealth != null).sort((a, b) => b.top10Wealth - a.top10Wealth).findIndex(c => c.iso === 'USA') + 1;
    const tr = (c, i) => {
        const isUS = c.iso === 'USA';
        return `<tr${isUS ? ' style="background:rgba(232,178,60,0.12);font-weight:700;"' : ''}>
        <td style="text-align:right;color:var(--muted);">${i + 1}</td>
        <td style="text-align:left;${isUS ? 'color:var(--accent);' : ''}">${esc(c.name || c.iso)}</td>
        <td>${c.top1Wealth.toFixed(1)}%</td>
        <td>${c.top10Wealth != null ? c.top10Wealth.toFixed(1) + '%' : '—'}</td>
        <td style="color:${c.bottom40Wealth != null && c.bottom40Wealth < 2 ? 'var(--bad)' : 'inherit'};">${c.bottom40Wealth != null ? c.bottom40Wealth.toFixed(1) + '%' : '—'}</td>
        <td style="color:var(--muted);">${c.top1WealthYear || ''}</td></tr>`;
    };
    return `<h3 style="margin:14px 0 6px;font-size:13px;letter-spacing:0.08em;text-transform:uppercase;color:var(--muted);">Wealth concentration, international — ${rows.length} OECD countries</h3>
<div class="tablewrap" style="border:1px solid var(--line);border-radius:6px;background:var(--panel);overflow-x:auto;">
<table><thead><tr><th>#</th><th style="text-align:left;">Country</th><th>Top 1%</th><th>Top 10%</th><th>Bottom 40%</th><th>Year</th></tr></thead>
<tbody>${rows.map(tr).join('')}</tbody></table>
<div style="padding:6px 10px;font-size:11px;color:var(--muted);">
Share of all household wealth held by each group. These are Piketty's preferred measure rather than a Gini, because they say WHICH end of the distribution moved — a single index cannot. ${us ? `The United States ranks <b style="color:var(--accent);">${usRank} of ${rows.length}</b> on the top 1% share at ${us.top1Wealth.toFixed(1)}%, and <b style="color:var(--accent);">${top10Rank === 1 ? 'first' : '#' + top10Rank}</b> on the top 10% share at ${us.top10Wealth.toFixed(1)}% — the highest in the OECD. Its bottom 40% hold ${us.bottom40Wealth.toFixed(1)}% of national wealth.` : ''}
A negative bottom-40% figure means that group owes more than it owns in aggregate; Denmark and the Netherlands show this because large mortgage debt is counted against modest measured assets, which inflates their apparent concentration. Years differ by country because each reports on its own survey cycle.
</div></div>`;
})()}
${(() => {
    // Assumptions worth checking: pairs of country-level indicators where the
    // relationship most people assume is not the one in the data. Each pair
    // declares its source block and NEVER crosses them — World Bank and Eurostat
    // both publish a "Gini" that differ by 4+ points for the same country, so a
    // cross-source correlation would be measuring methodology, not the world.
    let cmp = null;
    try { cmp = JSON.parse(readFileSync(new URL('./compare.json', import.meta.url), 'utf8')); } catch (_) {}
    if (!cmp) return '';
    // Hand-written context for outliers whose position has a historical cause the
    // numbers cannot show — Eastern Europe's 90% ownership is a 1990s giveaway,
    // not a housing market. A note only attaches to panels whose axes it claims
    // to be about, so a housing note never lands on the health panel.
    let cnotes = [];
    try { cnotes = JSON.parse(readFileSync(new URL('./country-notes.json', import.meta.url), 'utf8')).notes || []; } catch (_) {}
    const notesFor = (p) => cnotes.filter(n => n.keys.includes(p.x) || n.keys.includes(p.y));
    const flagged = (p) => new Set(notesFor(p).flatMap(n => n.iso2));
    const corr = (rows, a, b) => {
        const p = rows.filter(r => r[a] != null && r[b] != null);
        if (p.length < 8) return null;
        const ma = p.reduce((s, r) => s + r[a], 0) / p.length, mb = p.reduce((s, r) => s + r[b], 0) / p.length;
        let n = 0, da = 0, db = 0;
        for (const r of p) { n += (r[a] - ma) * (r[b] - mb); da += (r[a] - ma) ** 2; db += (r[b] - mb) ** 2; }
        return { r: n / Math.sqrt(da * db), n: p.length, pts: p };
    };
    const PAIRS = [
        { src: 'eurostat', x: 'homeownership', y: 'wealthGini',
          xl: 'Homeownership rate (%)', yl: 'WEALTH inequality (Gini)',
          assume: 'A nation of homeowners is a more equal nation — owning property is how ordinary families build wealth.',
          scope: 'EU countries, Eurostat',
          note: 'This one holds. Housing is the main asset of the middle class, while the wealthiest hold diversified financial portfolios — so widespread ownership spreads the single biggest asset further down the distribution. Germany is the clearest case IN FAVOUR, not against: lowest homeownership in Europe at 47%, and the HIGHEST wealth inequality at 72.' },
        { src: 'eurostat', x: 'homeownership', y: 'incomeGini',
          xl: 'Homeownership rate (%)', yl: 'INCOME inequality (Gini)',
          assume: 'Same belief, measured against income instead of wealth.',
          scope: 'EU countries, Eurostat',
          note: 'Same question, same countries, opposite answer — because "inequality" is two different things. Owning a home changes what you OWN, not what you EARN, so it moves the wealth measure and leaves the income measure alone. Quote whichever number suits the argument and you can prove either case. The two measures only correlate 0.36 with each other.' },
        { src: 'worldBank', x: 'gdpPerCapita', y: 'gini',
          xl: 'GDP per capita ($)', yl: 'Inequality (Gini)',
          assume: 'Rich countries are more equal — growth lifts everyone.',
          scope: 'All countries, World Bank' },
        { src: 'worldBank', x: 'healthSpend', y: 'lifeExpectancy',
          xl: 'Health spending (% of GDP)', yl: 'Life expectancy (years)',
          assume: 'Spending more on healthcare buys longer lives.',
          scope: 'All countries, World Bank', rich: true },
        { src: 'worldBank', x: 'urbanPct', y: 'gini',
          xl: 'Urban population (%)', yl: 'Inequality (Gini)',
          assume: 'Urbanisation concentrates wealth and drives inequality up.',
          scope: 'All countries, World Bank' },
    ];
    const strength = (r) => { const a = Math.abs(r);
        return a < 0.2 ? ['NO RELATIONSHIP', 'var(--bad)'] : a < 0.4 ? ['WEAK', 'var(--warn)'] : a < 0.7 ? ['MODERATE', 'var(--good)'] : ['STRONG', 'var(--good)']; };
    const cards = PAIRS.map(p => {
        const rows = cmp[p.src] || [];
        const c = corr(rows, p.x, p.y);
        if (!c) return '';
        const [word, colour] = strength(c.r);
        // Scatter. Log the x-axis for GDP per capita — otherwise 170 countries pile
        // into the left tenth and the plot shows nothing.
        const logX = p.x === 'gdpPerCapita';
        const xv = (r) => logX ? Math.log10(Math.max(1, r[p.x])) : r[p.x];
        const W = 260, H = 150, L = 34, R = 8, T = 8, B = 22;
        const xs = c.pts.map(xv), ys = c.pts.map(r => r[p.y]);
        const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
        const X = (v) => L + (v - x0) / ((x1 - x0) || 1) * (W - L - R);
        const Y = (v) => T + (y1 - v) / ((y1 - y0) || 1) * (H - T - B);
        const marked = flagged(p);
        const isFlagged = (r) => marked.has(r.iso2) || marked.has(r.iso === 'USA' ? 'US' : r.iso);
        const dots = c.pts.map(r => {
            const us = r.iso === 'USA' || r.iso2 === 'US';
            const note = isFlagged(r);
            // Annotated countries get a hollow warn-coloured ring so the eye can
            // see, before reading a word, that those points have a story.
            return `<circle cx="${X(xv(r)).toFixed(1)}" cy="${Y(r[p.y]).toFixed(1)}" r="${us || note ? 4 : 2.5}" fill="${us ? 'var(--accent)' : note ? 'none' : 'var(--chart)'}"${note && !us ? ' stroke="var(--warn)" stroke-width="1.5"' : ''} opacity="${us || note ? 1 : 0.6}"><title>${esc(r.name)}: ${r[p.x].toFixed(1)} / ${r[p.y].toFixed(1)}${note ? ' — see note below' : ''}</title></circle>`;
        }).join('');
        const noteBlocks = notesFor(p).map(n => {
            const present = c.pts.filter(r => n.iso2.includes(r.iso2) || n.iso2.includes(r.iso === 'USA' ? 'US' : r.iso));
            if (!present.length) return '';
            return `<div style="margin-top:5px;padding:5px 7px;border-left:2px solid var(--warn);background:rgba(189,138,30,0.07);">
        <b style="color:var(--warn);">${esc(n.label)}</b>
        <span style="color:var(--muted);"> — ${present.map(r => esc(r.name)).join(', ')}</span>
        <div style="color:var(--ink);margin-top:2px;">${esc(n.text)}</div>
        ${n.source ? `<div style="color:var(--muted);font-size:10px;margin-top:2px;">Source: ${esc(n.source)}</div>` : ''}
    </div>`;
        }).join('');
        // Least-squares fit line, drawn so the eye can judge the claim.
        const mx = xs.reduce((s, v) => s + v, 0) / xs.length, my = ys.reduce((s, v) => s + v, 0) / ys.length;
        let num = 0, den = 0;
        for (let i = 0; i < xs.length; i++) { num += (xs[i] - mx) * (ys[i] - my); den += (xs[i] - mx) ** 2; }
        const slope = den ? num / den : 0, icpt = my - slope * mx;
        const fit = `<line x1="${X(x0)}" y1="${Y(slope * x0 + icpt)}" x2="${X(x1)}" y2="${Y(slope * x1 + icpt)}" stroke="${colour}" stroke-width="1.5" stroke-dasharray="4,3" opacity="0.8"/>`;
        const richNote = p.rich ? (() => {
            const rich = rows.filter(r => r.gdpPerCapita > 35000);
            const rc = corr(rich, p.x, p.y);
            return rc ? ` Among the ${rc.n} richest countries alone it turns <b>negative (${rc.r.toFixed(2)})</b> — past a certain point, more spending goes with shorter lives, and the United States is the extreme case: the highest health spending in the world at ${rows.find(r => r.iso === 'USA')?.healthSpend.toFixed(1)}% of GDP and a life expectancy of ${rows.find(r => r.iso === 'USA')?.lifeExpectancy.toFixed(1)} years, below every other rich country here.` : '';
        })() : '';
        return `<div style="border:1px solid var(--line);border-radius:6px;background:var(--panel);padding:8px 10px;">
    <div style="color:var(--muted);font-size:11px;">${esc(p.scope)} · n=${c.n}</div>
    <div style="color:var(--ink);margin:3px 0;"><b style="color:var(--muted);">Common belief:</b> ${esc(p.assume)}</div>
    <div style="margin:4px 0;"><span style="color:${colour};font-weight:700;">${word}</span>
        <span style="color:var(--muted);"> — correlation ${c.r.toFixed(2)}</span></div>
    <svg viewBox="0 0 ${W} ${H}" style="width:100%;height:auto;">
        <line x1="${L}" y1="${T}" x2="${L}" y2="${H - B}" stroke="var(--line)"/>
        <line x1="${L}" y1="${H - B}" x2="${W - R}" y2="${H - B}" stroke="var(--line)"/>
        ${fit}${dots}
        <text x="${L}" y="${H - 6}" fill="var(--muted)" font-size="8">${logX ? '$' + Math.round(10 ** x0).toLocaleString() : x0.toFixed(0)}</text>
        <text x="${W - R}" y="${H - 6}" fill="var(--muted)" font-size="8" text-anchor="end">${logX ? '$' + Math.round(10 ** x1).toLocaleString() : x1.toFixed(0)}</text>
        <text x="${L - 4}" y="${T + 8}" fill="var(--muted)" font-size="8" text-anchor="end">${y1.toFixed(0)}</text>
        <text x="${L - 4}" y="${H - B}" fill="var(--muted)" font-size="8" text-anchor="end">${y0.toFixed(0)}</text>
    </svg>
    <div style="color:var(--muted);font-size:11px;">${esc(p.xl)} (across) vs ${esc(p.yl)} (up).${c.pts.some(r => r.iso === 'USA') ? ' Amber dot = United States.' : ' EU only — the US is not in this dataset.'}${richNote}${p.note ? ' ' + esc(p.note) : ''}${marked.size ? ' Ringed points have a note below.' : ''}</div>
    ${noteBlocks}
</div>`;
    }).filter(Boolean).join('');
    if (!cards) return '';
    return `<h2>Assumptions Worth Checking <span style="color:var(--muted);text-transform:none;letter-spacing:0;">— relationships people take for granted, measured</span></h2>
<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(300px,1fr));gap:8px;">${cards}</div>
<div style="padding:6px 10px;margin-top:6px;font-size:11px;color:var(--muted);background:var(--panel);border:1px solid var(--line);border-radius:6px;">
Correlation runs from −1 to +1. Zero means knowing one number tells you nothing about the other. Below about 0.2 in either direction there is no usable relationship, whatever the story says. These are correlations across countries at one moment, not proof of cause — a country differs from another in a thousand ways at once. What they DO settle is the weaker claim people usually make without checking: that the relationship exists at all and points a particular way. Each panel stays inside one source, because World Bank and Eurostat both publish a "Gini" that disagree by four points for the same country.
</div>`;
})()}
${(() => {
    // Where the federal budget actually goes, by share, across sixty years.
    // Shares rather than dollars because dollars grow with everything else and
    // hide the only thing worth seeing: defense went from about half the budget
    // to about an eighth while health went from nearly nothing to the largest
    // single line. Prisons are shown federal + state/local together because over
    // 90% of that money is state and local — the federal line on its own reads
    // as a rounding error and gives exactly the wrong impression.
    const FN = [
        ['G160461A027NBEA', 'Defense'], ['G160661A027NBEA', 'Health'],
        ['G160721A027NBEA', 'Income security'], ['G160681A027NBEA', 'Education'],
        ['G160481A027NBEA', 'Police'], ['G160511A027NBEA', 'Prisons'],
    ];
    const yearMap = (id) => { const o = load(id); if (!o) return null;
        return new Map(o.filter(x => x.v != null).map(x => [x.d.slice(0, 4), x.v])); };
    const tot = yearMap('AFEXPND'), gdpA = yearMap('GDPA');
    if (!tot) return '';
    const fn = FN.map(([id, label]) => [label, yearMap(id)]).filter(([, m]) => m);
    if (fn.length < 4) return '';
    const slPris = yearMap('G160881A027NBEA'), fedPris = yearMap('G160511A027NBEA');
    // The total runs a year ahead of the by-function detail, so the newest row
    // must be the last year BOTH have — otherwise it renders as a row of dashes.
    const newest = [...tot.keys()].filter(y => fn.every(([, m]) => m.has(y))).sort().pop();
    const years = ['1959', '1970', '1980', '1990', '2000', '2010', '2020']
        .concat([newest]).filter((y, i, a) => y && tot.has(y) && a.indexOf(y) === i);
    if (years.length < 4) return '';
    const pct = (v, t) => v == null || !t ? '—' : (v / t * 100).toFixed(1) + '%';
    const rows = years.map(y => {
        const t = tot.get(y);
        return `<tr><td style="text-align:left;color:var(--accent);font-weight:700;">${y}</td>
        <td>$${(t / 1000).toFixed(1)}T</td>
        ${fn.map(([, m]) => `<td>${pct(m.get(y), t)}</td>`).join('')}</tr>`;
    }).join('');
    // Prisons as a share of the whole economy, both levels of government — the
    // only honest way to show it, since the money sits in state budgets.
    const prisonRow = (slPris && gdpA) ? years.map(y => {
        const s = slPris.get(y), f = fedPris?.get(y) ?? 0, g = gdpA.get(y);
        return (s == null || !g) ? null : `${y} ${((s + f) / g * 100).toFixed(2)}%`;
    }).filter(Boolean).join(' · ') : '';
    return `<h2>Where Federal Money Goes <span style="color:var(--muted);text-transform:none;letter-spacing:0;">— share of federal spending by function, BEA, back to 1959</span></h2>
<div class="tablewrap" style="border:1px solid var(--line);border-radius:6px;background:var(--panel);overflow-x:auto;">
<table><thead><tr><th>Year</th><th>Total</th>${fn.map(([l]) => `<th>${esc(l)}</th>`).join('')}</tr></thead>
<tbody>${rows}</tbody></table>
<div style="padding:5px 10px;font-size:11px;color:var(--muted);">
Read the columns down, not across. The long move is defense shrinking from roughly half the budget to about an eighth while health grew from almost nothing to the largest single line — sixty years of steady reallocation, not one event. Income security (Social Security, unemployment, welfare) has sat near a third since 1980 and barely moved.
${prisonRow ? `<br><b style="color:var(--ink);">Prisons, federal + state and local, as a share of GDP:</b> ${esc(prisonRow)}. Over 90% of prison money is state and local, so the federal column above understates it by roughly ten times. Prison spending relative to the economy roughly quintupled from 1959 to its 2010 peak, then eased.` : ''}
</div></div>`;
})()}
${(() => {
    // Housing affordability has two separate costs and they moved opposite ways:
    // the monthly payment (paid out of income) and the down payment (paid out of
    // savings). Only the second one requires wealth you already have.
    const priceObs = load('MSPUS'), incObs = load('MEHOINUSA646N'), rateObs = load('MORTGAGE30US');
    if (!priceObs || !incObs || !rateObs) return '';
    const lastOf = (o) => o[o.length - 1];
    const atYear = (o, y) => { let b = null; for (const r of o) if (r.d.slice(0, 4) <= String(y)) b = r; return b; };
    const monthly = (p, ratePct) => {
        const loan = p * 0.8, r = ratePct / 100 / 12, n = 360;
        return r <= 0 ? loan / n : loan * r / (1 - Math.pow(1 + r, -n));
    };
    const row = (label, p, i, rt) => {
        const m = monthly(p, rt);
        return { label, p, i, rt, m, pti: m * 12 / i * 100, dti: p * 0.2 / i * 100 };
    };
    const years = [1985, 1995, 2005, 2015, 2021];
    const rows = years.map(y => {
        const p = atYear(priceObs, y), i = atYear(incObs, y), rt = atYear(rateObs, y);
        return (p && i && rt) ? row(String(y), p.v, i.v, rt.v) : null;
    }).filter(Boolean);
    const pL = lastOf(priceObs), iL = lastOf(incObs), rL = lastOf(rateObs);
    rows.push(row('now', pL.v, iL.v, rL.v));
    const worst = Math.max(...rows.map(r => r.dti));
    const cellFor = (v, hi) => `<td style="color:${v >= hi ? 'var(--bad)' : v >= hi * 0.8 ? 'var(--warn)' : 'var(--good)'};font-variant-numeric:tabular-nums;">${v.toFixed(0)}%</td>`;
    return `<div class="tablewrap" style="border:1px solid var(--line);border-radius:6px;background:var(--panel);overflow-x:auto;margin-top:8px;">
<table><thead><tr><th>Buying the median home</th><th>Price</th><th>Mortgage rate</th><th>Monthly payment</th><th>Payment vs income</th><th>Down payment vs income</th></tr></thead><tbody>
${rows.map(r => `<tr${r.label === 'now' ? ' style="background:rgba(232,178,60,0.07);"' : ''}>
  <td style="text-align:left;color:${r.label === 'now' ? 'var(--accent)' : 'var(--ink)'};">${esc(r.label)}</td>
  <td style="font-variant-numeric:tabular-nums;">$${Math.round(r.p).toLocaleString()}</td>
  <td style="font-variant-numeric:tabular-nums;">${r.rt.toFixed(2)}%</td>
  <td style="font-variant-numeric:tabular-nums;">$${Math.round(r.m).toLocaleString()}</td>
  ${cellFor(r.pti, 30)}${cellFor(r.dti, worst * 0.95)}
</tr>`).join('')}
</tbody></table>
<div style="padding:5px 10px;font-size:11px;color:var(--muted);">Assumes 20% down over 30 years; income is the median household's, which lags (latest ${iL.d.slice(0, 4)}).
The two right-hand columns tell different stories. The monthly payment is paid out of a salary, and at ${rows[rows.length - 1].pti.toFixed(0)}% it is high but was worse in 1985 when mortgage rates were ${rows[0].rt.toFixed(0)}%.
The down payment is paid out of savings you already have, and it has gone from ${rows[0].dti.toFixed(0)}% of a year's income to ${rows[rows.length - 1].dti.toFixed(0)}%. That is the part that requires wealth rather than earnings, which is why it decides who can buy.</div>
</div>`;
})()}
${(() => {
    let debt = null;
    try { debt = JSON.parse(readFileSync(new URL('./debt.json', import.meta.url), 'utf8')); } catch (_) {}
    const hasCells = payload.series.some(s => s.group === 'debt');
    if (!debt && !hasCells) return '';
    const forS = built['FORSHARE']?.latest, fedS = built['FEDSHARE']?.latest;
    const split = (forS != null && fedS != null)
        ? `<div style="background:var(--panel);border:1px solid var(--line);border-radius:6px;padding:6px 12px;margin-bottom:10px;">
           <span style="color:var(--muted);">Who holds the $${(built['FORSHARE'] ? (load('GFDEBTN') ? (toMonthly(load('GFDEBTN')).slice(-1)[0][1] / 1e6).toFixed(1) : '?') : '?')}T of US federal debt:</span>
           <b style="color:var(--accent);"> Federal Reserve ${fedS.toFixed(1)}%</b> ·
           <b style="color:var(--accent);">foreign investors ${forS.toFixed(1)}%</b> ·
           <b style="color:var(--accent);">domestic (incl. gov trust funds) ${(100 - forS - fedS).toFixed(1)}%</b></div>` : '';
    // World table: G20-ish majors plus the global extremes, sorted by burden
    const MAJORS = new Set(['USA', 'JPN', 'CHN', 'DEU', 'GBR', 'FRA', 'ITA', 'CAN', 'IND', 'BRA', 'RUS', 'KOR', 'AUS', 'MEX', 'IDN', 'TUR', 'SAU', 'ARG', 'ZAF', 'ESP', 'NLD', 'CHE', 'SGP', 'GRC', 'EGY', 'PAK']);
    const rows = debt?.imf ? [...debt.imf.filter(c => MAJORS.has(c.code)), ...debt.imf.filter(c => !MAJORS.has(c.code)).slice(0, 3)].sort((a, b) => b.latest - a.latest) : [];
    const lvlColor = (v) => v >= 100 ? 'var(--bad)' : v >= 60 ? 'var(--warn)' : 'var(--good)';
    const world = rows.length ? `<div class="tablewrap" style="border:1px solid var(--line);border-radius:6px;background:var(--panel);overflow-x:auto;margin-bottom:10px;">
<table><thead><tr><th>Country</th><th>Gov Debt / GDP</th><th>10y change</th><th>IMF path</th></tr></thead><tbody>
${rows.map(c => `<tr${c.code === 'USA' ? ' style="background:rgba(232,178,60,0.07);"' : ''}>
  <td style="text-align:left;color:${c.code === 'USA' ? 'var(--accent)' : 'var(--ink)'};">${esc(c.name)}</td>
  <td style="color:${lvlColor(c.latest)};font-variant-numeric:tabular-nums;">${c.latest.toFixed(0)}% <span style="color:var(--muted);">(${c.year})</span></td>
  <td style="color:${c.chg10 == null ? 'var(--muted)' : c.chg10 > 0 ? 'var(--bad)' : 'var(--good)'};font-variant-numeric:tabular-nums;">${c.chg10 == null ? '—' : (c.chg10 > 0 ? '+' : '') + c.chg10.toFixed(0) + ' pts'}</td>
  <td style="color:${c.proj ? (c.proj.v > c.latest ? 'var(--bad)' : 'var(--good)') : 'var(--muted)'};font-variant-numeric:tabular-nums;">${c.proj ? `${c.proj.v.toFixed(0)}% by ${c.proj.year}` : '—'}</td>
</tr>`).join('')}
</tbody></table>
<div style="padding:5px 10px;font-size:11px;color:var(--muted);">IMF WEO, general government gross debt — ${debt.imf.length} countries tracked (majors + global extremes shown). Rule of thumb from the literature: above ~90-100% the fiscal-dominance dynamics in the desk note start to bind; Japan (200%+) shows how long domestic absorption can defer the bill.</div>
</div>` : '';
    const mfh = debt?.mfh;
    const tic = mfh?.holders?.length ? `<div class="tablewrap" style="border:1px solid var(--line);border-radius:6px;background:var(--panel);overflow-x:auto;">
<table><thead><tr><th>Foreign holder of US Treasuries</th><th>Holdings</th><th>% of foreign-held</th><th>12m change</th></tr></thead><tbody>
${mfh.holders.slice(0, 12).map(h => `<tr>
  <td style="text-align:left;color:var(--ink);">${esc(h.name)}</td>
  <td style="font-variant-numeric:tabular-nums;">$${h.bil.toFixed(0)}B</td>
  <td style="font-variant-numeric:tabular-nums;">${mfh.totalBil ? (h.bil / mfh.totalBil * 100).toFixed(1) + '%' : '—'}</td>
  <td style="color:${h.chg12 == null ? 'var(--muted)' : h.chg12 < 0 ? 'var(--bad)' : 'var(--good)'};font-variant-numeric:tabular-nums;">${h.chg12 == null ? '—' : (h.chg12 > 0 ? '+' : '') + '$' + h.chg12.toFixed(0) + 'B'}</td>
</tr>`).join('')}
</tbody></table>
<div style="padding:5px 10px;font-size:11px;color:var(--muted);">Treasury TIC data as of ${esc(mfh.asOf)} — total foreign-held $${(mfh.totalBil / 1000).toFixed(2)}T. Official holders (central banks) vs custodial centers (Belgium, Luxembourg, Cayman) blur the true country split — China's real exposure is widely believed larger than its line. Watch the DIRECTION more than the level.</div>
</div>` : '';
    return `<h2>Sovereign Debt <span style="color:var(--muted);text-transform:none;letter-spacing:0;">— who owes, how much, and who's holding the paper</span></h2>
${hasCells ? `<div class="cells">${cells('debt')}</div>` : ''}
${split}${world}${tic}`;
})()}
${(() => {
    let cal = null;
    try { cal = JSON.parse(readFileSync(new URL('./calendar.json', import.meta.url), 'utf8')); } catch (_) {}
    if (!cal || !cal.events?.length) return '';
    const todayStr = new Date().toISOString().slice(0, 10);
    const dow = (d) => ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][new Date(d + 'T12:00').getDay()];
    return `<h2>Upcoming Releases <span style="color:var(--muted);text-transform:none;letter-spacing:0;">— scheduled collisions between expectations and reality. Big moves cluster on these days.</span></h2>
<div style="display:flex;flex-wrap:wrap;gap:8px;">
${cal.events.map(e => `<span style="border:1px solid ${e.date === todayStr ? 'var(--bad)' : e.name.startsWith('FOMC') ? 'var(--accent)' : 'var(--line)'};color:${e.date === todayStr ? 'var(--bad)' : e.name.startsWith('FOMC') ? 'var(--accent)' : 'var(--ink)'};border-radius:6px;padding:4px 10px;${e.date === todayStr ? 'font-weight:700;' : ''}">
${e.date === todayStr ? 'TODAY' : `${dow(e.date)} ${e.date.slice(5)}`} · ${esc(e.name)}</span>`).join('')}
</div>`;
})()}
<h2>Commodities &amp; Dollar</h2><div class="cells">${cells('mkt')}</div>
${(() => {
    const g = built['YH_GOLD'], e = built['GOLD_EUR'], j = built['GOLD_JPY'], b = built['GOLD_GBP'];
    if (!g || !e) return '';
    const c12 = (s) => s ? pctDelta(s.pts, 12) : null;
    const c36 = (s) => s ? pctDelta(s.pts, 36) : null;
    const dxy = built['DTWEXBGS'];
    const cell = (v) => v == null ? '<td>—</td>' : `<td style="color:${v >= 0 ? 'var(--good)' : 'var(--bad)'};font-variant-numeric:tabular-nums;">${fmtD(v, 1)}%</td>`;
    return `<div class="tablewrap" style="border:1px solid var(--line);border-radius:6px;background:var(--panel);overflow-x:auto;margin-top:8px;">
<table><thead><tr><th>Is gold rising, or is the dollar falling?</th><th>12 months</th><th>3 years</th></tr></thead><tbody>
${[['Gold in US dollars', g], ['Gold in euros', e], ['Gold in yen', j], ['Gold in pounds', b], ['Broad dollar index', dxy]]
    .filter(([, s]) => s).map(([n, s]) => `<tr><td style="text-align:left;color:var(--ink);">${esc(n)}</td>${cell(c12(s))}${cell(c36(s))}</tr>`).join('')}
</tbody></table>
<div style="padding:5px 10px;font-size:11px;color:var(--muted);">If gold rises only in dollars, it is a currency story. If it rises in every currency, it is real demand for gold. The same test applies to any price: check whether the thing moved or the measuring stick did.</div>
</div>`;
})()}
<h2>Currencies</h2><div class="cells">${cells('fx')}</div>
<h2>Stock Indices</h2><div class="cells">${cells('idx')}</div>
${(() => {
    // How much of the market is a handful of companies? Computed from the
    // screener universe, which already holds every US listing over $50M.
    let caps = null;
    try {
        const raw = JSON.parse(readFileSync(new URL('./data-screener/universe.json', import.meta.url), 'utf8'));
        const arr = Array.isArray(raw) ? raw : (raw.rows || raw.universe || []);
        caps = arr.map(r => ({ s: r.symbol || r.sym || r.ticker, c: +(r.marketCap || r.mktCap || r.cap || 0) }))
            .filter(x => x.c > 0).sort((a, b) => b.c - a.c);
    } catch (_) {}
    if (!caps || caps.length < 100) return '';
    const total = caps.reduce((s, x) => s + x.c, 0);
    const share = (n) => caps.slice(0, n).reduce((s, x) => s + x.c, 0) / total * 100;
    const bottomHalf = 100 - share(Math.floor(caps.length / 2));
    const br = built['BREADTH'];
    return `<div class="tablewrap" style="border:1px solid var(--line);border-radius:6px;background:var(--panel);padding:6px 12px;margin-top:8px;">
<span style="color:var(--muted);">Of the $${(total / 1e12).toFixed(1)}T total value of ${caps.length.toLocaleString()} US-listed companies:</span>
<b style="color:var(--accent);">the largest 5 are ${share(5).toFixed(1)}%</b> (${esc(caps.slice(0, 5).map(x => x.s).join(', '))}) ·
<b style="color:var(--accent);">the largest 10 are ${share(10).toFixed(1)}%</b> ·
<b style="color:var(--accent);">the largest 100 are ${share(100).toFixed(1)}%</b> ·
<span style="color:var(--muted);">the smaller half of every listed company adds up to ${bottomHalf.toFixed(1)}%</span>
${br ? `<div style="color:var(--muted);font-size:11px;margin-top:4px;">Breadth sits at the ${ord(br.p)} percentile of its own history since ${br.since}, meaning the average stock has rarely lagged the index by this much. Two consequences worth holding together: the index is a bet on a few companies rather than on the economy, and the wealth figures above are marked to these prices — they are what someone would get for the last share sold, not what could actually be realised at once.</div>` : ''}
</div>`;
})()}
${(() => {
    // Heat tables: % change over 1m/3m/6m/12m for a group of ETF series
    const heatTable = (group, title, sub, note) => {
        const secs = payload.series.filter(s => s.group === group);
        if (!secs.length) return '';
        const chg = (s, k) => pctDelta(s.pts, k);
        const rows = secs.map(s => ({ label: s.label, m1: chg(s, 1), m3: chg(s, 3), m6: chg(s, 6), m12: chg(s, 12) }))
            .sort((a, b) => (b.m3 ?? -99) - (a.m3 ?? -99));
        const cell = (v) => v == null ? '<td>—</td>' :
            `<td style="color:${v >= 0 ? 'var(--good)' : 'var(--bad)'};background:${v >= 0 ? 'rgba(74,168,105,' : 'rgba(214,83,68,'}${Math.min(Math.abs(v) / 60, 0.30).toFixed(2)});font-variant-numeric:tabular-nums;">${v >= 0 ? '+' : ''}${v.toFixed(1)}%</td>`;
        return `<h2>${title} <span style="color:var(--muted);text-transform:none;letter-spacing:0;">${sub}</span></h2>
<div class="tablewrap" style="border:1px solid var(--line);border-radius:6px;background:var(--panel);overflow-x:auto;">
<table><thead><tr><th>${title === 'Sectors' ? 'Sector' : 'Industry'}</th><th>1m</th><th>3m</th><th>6m</th><th>12m</th></tr></thead><tbody>
${rows.map(r => `<tr><td style="text-align:left;color:var(--ink);">${esc(r.label)}</td>${cell(r.m1)}${cell(r.m3)}${cell(r.m6)}${cell(r.m12)}</tr>`).join('')}
</tbody></table>
<div style="padding:5px 10px;font-size:11px;color:var(--muted);">${note}</div>
</div>`;
    };
    return heatTable('sector', 'Sectors', '— S&P sector performance (SPDR ETFs), sorted by 3-month',
        'Leaders/laggards tell the regime story: energy+staples+utilities leading = inflation/defense; tech+discretionary leading = risk-on easing. Full-history charts for each sector are in the History section below.')
        + heatTable('industry', 'Industries', '— sub-industry ETFs, sorted by 3-month',
        'Finer resolution on the same rotation: e.g. regional banks vs big banks (credit stress shows up in KRE first), oil services vs producers, homebuilders as the rate-sensitivity canary, gold miners as the fear trade.');
})()}
<h2>World</h2><div class="cells">${cells('world')}</div>
${analog.top.length ? `
<h2>Historical Analogs <span style="color:var(--muted);text-transform:none;letter-spacing:0;">— which past months look most like today (pattern study, not prediction)</span></h2>
<div class="tablewrap" style="border:1px solid var(--line);border-radius:6px;background:var(--panel);overflow-x:auto;">
<table><thead><tr><th>When</th><th>Match</th><th>The era</th><th>Back then</th><th>12 months later</th><th>Recession ≤18mo?</th></tr></thead><tbody>
${analog.top.map(t => `<tr>
  <td style="text-align:left;color:var(--accent);font-weight:700;">${t.m}</td>
  <td>${t.sim.toFixed(0)}%</td>
  <td style="text-align:left;">${esc(eraOf(t.m))}</td>
  <td style="text-align:left;color:var(--muted);">Fed ${t.then.ff?.toFixed(2)}% · CPI ${t.then.cpi?.toFixed(1)}% · Unemp ${t.then.un?.toFixed(1)}% · Curve ${t.then.curve?.toFixed(2)}${realThen(t.m)}</td>
  <td style="text-align:left;color:var(--muted);">Fed ${fmtD(t.next.ff, 2)} · CPI ${fmtD(t.next.cpi, 1)} · Unemp ${fmtD(t.next.un, 1)}</td>
  <td style="color:${t.rec ? 'var(--bad)' : 'var(--good)'};font-weight:700;">${t.rec ? 'YES' : 'no'}</td>
</tr>`).join('')}
</tbody></table>
<div style="padding:5px 10px;font-size:11px;color:var(--muted);">Match = similarity across 11 normalized indicators (inflation, Fed level+direction, unemployment level+trend, curve, industrial production, payrolls, M2, mortgage rates). The first chart below plots this score across history — peaks are the eras that rhyme with now. It stops two years short of today on purpose: the score measures distance from the latest month, so recent months score near 100 against themselves and would end the line on a meaningless all-time high. Five analogs is a tiny sample: read them as "what kind of thing has happened from here," never "what will happen."</div>
</div>` : ''}
<h2 style="display:flex;align-items:center;">History <span style="color:var(--muted);text-transform:none;letter-spacing:0;margin-left:8px;">gray bands = US recessions</span>
  <span class="range"><button data-r="120">10y</button><button data-r="300">25y</button><button data-r="0" class="on">Max</button></span></h2>
<div id="chart-nav" style="padding:6px 10px;margin-bottom:8px;background:var(--panel);border:1px solid var(--line);border-radius:6px;font-size:12px;line-height:1.9;"></div>
<div id="charts"></div>
<details><summary>Data table (latest values)</summary>
<table><thead><tr><th>Series</th><th>Latest</th><th>3m Δ</th><th>12m Δ</th><th>As of</th><th>FRED id</th></tr></thead><tbody>
${payload.series.filter(s => s.id !== 'ANALOG').map(s => `<tr><td>${esc(s.label)}</td><td>${s.latest.toFixed(s.dec)}${esc(s.unit)}</td><td>${fmtD(s.d3, s.dec)}</td><td>${fmtD(s.d12, s.dec)}</td><td>${s.asOf}</td><td>${s.id}</td></tr>`).join('')}
</tbody></table></details>
<h2>Historical Tendencies <span style="color:var(--muted);text-transform:none;letter-spacing:0;">— base rates, not laws, not advice</span></h2>
<div class="rules">${RULES.map(([t, b]) => `<div class="rule"><b>${esc(t)}</b><p>${esc(b)}</p></div>`).join('')}</div>
<footer>
Educational dashboard for personal use. Data: FRED&reg; (Federal Reserve Bank of St. Louis) — series ids shown in the table.
${dropped.length ? 'Skipped: ' + esc(dropped.join('; ')) + '.' : ''}
Built ${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC.
This page describes conditions and historical tendencies; it does not recommend securities or trades and is not investment advice.
</footer>
</div>
<div class="tip" id="tip"></div>
<script>
const BUILT_AT = ${JSON.stringify(new Date().toISOString())};
function paintBuilt() {
    const el = document.getElementById('built');
    if (!el) return;
    const t = new Date(BUILT_AT);
    const mins = Math.round((Date.now() - t.getTime()) / 60000);
    const age = mins < 1 ? 'just now' : mins < 60 ? mins + 'm ago' : (mins / 60).toFixed(1) + 'h ago';
    const color = mins <= 75 ? 'var(--good)' : mins <= 180 ? 'var(--warn)' : 'var(--bad)';
    el.innerHTML = 'build: ' + t.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) +
        ' <span style="color:' + color + ';font-weight:700;">(' + age + ')</span>';
}
paintBuilt();
setInterval(paintBuilt, 60000);

const DATA = ${JSON.stringify(payload)};
const CHART = '#4489c8', ACCENT = '#e8b23c', BAND = 'rgba(157,150,131,0.14)', GRID = '#2a2820', MUTED = '#9d9683';
let rangeMonths = 0;
const ymNum = (m) => (+m.slice(0, 4)) * 12 + (+m.slice(5, 7));
// Chart sections, in reading order: what the economy is doing, then who owns the
// result, then where money is priced, then the rest of the world. Anything whose
// group is not listed falls into "Other" rather than vanishing.
const CHART_SECTIONS = [
    ['analogx', 'Historical Similarity'],
    ['us', 'US Economy'],
    ['work', 'For Workers'],
    ['ineq', 'Wealth & Inequality — US'],
    ['ineqw', 'Wealth & Inequality — International'],
    ['debt', 'Sovereign Debt'],
    ['mkt', 'Commodities & Dollar'],
    ['real', 'Commodities, Inflation-Adjusted'],
    ['idx', 'Stock Indices'],
    ['sector', 'Sectors'],
    ['industry', 'Industries'],
    ['fx', 'Currencies'],
    ['world', 'World'],
];
function render() {
    const host = document.getElementById('charts');
    host.innerHTML = '';
    const nav = document.getElementById('chart-nav');
    const known = new Set(CHART_SECTIONS.map(s => s[0]));
    const order = [...CHART_SECTIONS, ['__other', 'Other']];
    const bucket = new Map(order.map(([k]) => [k, []]));
    for (const s of DATA.series) bucket.get(known.has(s.group) ? s.group : '__other').push(s);
    const links = [];
    for (const [key, title] of order) {
        const list = bucket.get(key).filter(s => (rangeMonths ? s.pts.slice(-rangeMonths) : s.pts).length >= 2);
        if (!list.length) continue;
        const anchor = 'sec-' + key;
        links.push('<a href="#' + anchor + '" style="color:var(--accent);text-decoration:none;margin-right:14px;">' + title +
                   ' <span style="color:var(--muted);">' + list.length + '</span></a>');
        const h = document.createElement('h3');
        h.id = anchor;
        h.style.cssText = 'margin:18px 0 6px;font-size:13px;letter-spacing:0.08em;text-transform:uppercase;color:var(--muted);border-bottom:1px solid var(--line);padding-bottom:4px;';
        h.textContent = title;
        host.appendChild(h);
        const grid = document.createElement('div');
        grid.className = 'charts';
        host.appendChild(grid);
        renderInto(grid, list);
    }
    if (nav) nav.innerHTML = links.join('');
}
function renderInto(host, series) {
    for (const s of series) {
        const pts = rangeMonths ? s.pts.slice(-rangeMonths) : s.pts;
        if (pts.length < 2) continue;
        const W = 520, H = 130, L = 44, R = 10, T = 8, B = 18;
        const xs = pts.map(p => ymNum(p[0])), ys = pts.map(p => p[1]);
        const x0 = xs[0], x1 = xs[xs.length - 1];
        let yMin = Math.min(...ys), yMax = Math.max(...ys);
        if (yMin === yMax) { yMin -= 1; yMax += 1; }
        const pad = (yMax - yMin) * 0.08; yMin -= pad; yMax += pad;
        const X = (m) => L + (m - x0) / (x1 - x0) * (W - L - R);
        const Y = (v) => T + (yMax - v) / (yMax - yMin) * (H - T - B);
        let svg = '';
        for (const [a, b] of DATA.rec) {
            const ra = Math.max(ymNum(a), x0), rb = Math.min(ymNum(b), x1);
            if (rb > ra) svg += '<rect x="' + X(ra) + '" y="' + T + '" width="' + (X(rb) - X(ra)) + '" height="' + (H - T - B) + '" fill="' + BAND + '"/>';
        }
        const ticks = 3;
        for (let i = 0; i <= ticks; i++) {
            const v = yMin + (yMax - yMin) * i / ticks;
            svg += '<line x1="' + L + '" x2="' + (W - R) + '" y1="' + Y(v) + '" y2="' + Y(v) + '" stroke="' + GRID + '" stroke-width="1"/>' +
                   '<text x="' + (L - 4) + '" y="' + (Y(v) + 3) + '" fill="' + MUTED + '" font-size="9" text-anchor="end">' + v.toFixed(Math.abs(yMax) < 10 ? 1 : 0) + '</text>';
        }
        const y0 = +(pts[0][0].slice(0, 4)), y1e = +(pts[pts.length - 1][0].slice(0, 4));
        const step = Math.max(1, Math.ceil((y1e - y0) / 6 / 5) * 5);
        for (let yr = Math.ceil(y0 / step) * step; yr <= y1e; yr += step) {
            svg += '<text x="' + X(yr * 12 + 1) + '" y="' + (H - 5) + '" fill="' + MUTED + '" font-size="9" text-anchor="middle">' + yr + '</text>';
        }
        // Named vertical marks (e.g. prior cycle peaks on the margin-debt chart)
        for (const mk of s.marks || []) {
            const mx = ymNum(mk.m);
            if (mx < x0 || mx > x1) continue;
            svg += '<line x1="' + X(mx) + '" x2="' + X(mx) + '" y1="' + T + '" y2="' + (H - B) + '" stroke="' + ACCENT + '" stroke-width="1" stroke-dasharray="3,3" opacity="0.7"/>' +
                   '<text x="' + X(mx) + '" y="' + (T + 8) + '" fill="' + ACCENT + '" font-size="8" text-anchor="middle">' + mk.t + '</text>';
        }
        svg += '<path d="M' + pts.map(p => X(ymNum(p[0])).toFixed(1) + ' ' + Y(p[1]).toFixed(1)).join('L') + '" fill="none" stroke="' + CHART + '" stroke-width="2"/>';
        const lx = X(ymNum(pts[pts.length - 1][0])), ly = Y(pts[pts.length - 1][1]);
        svg += '<circle cx="' + lx + '" cy="' + ly + '" r="3" fill="' + ACCENT + '"/>';
        const card = document.createElement('div');
        card.className = 'card';
        card.id = 'chart-' + s.id;          // lets forecast questions link straight here
        card.innerHTML = '<h3>' + s.label + ' <span class="sub">' + s.latest.toFixed(s.dec) + s.unit + ' · ' + s.asOf + '</span></h3>' +
            '<svg viewBox="0 0 ' + W + ' ' + H + '" data-id="' + s.id + '"></svg>';
        card.querySelector('svg').innerHTML = svg;
        hover(card.querySelector('svg'), pts, X, Y, ymNum, s);
        host.appendChild(card);
    }
}
function hover(svg, pts, X, Y, ymNum, s) {
    const tip = document.getElementById('tip');
    const cross = document.createElementNS('http://www.w3.org/2000/svg', 'line');
    cross.setAttribute('stroke', MUTED); cross.setAttribute('stroke-width', '1');
    cross.setAttribute('y1', 8); cross.setAttribute('y2', 112); cross.style.display = 'none';
    svg.appendChild(cross);
    svg.addEventListener('mousemove', (e) => {
        const r = svg.getBoundingClientRect();
        const mx = (e.clientX - r.left) / r.width * 520;
        let best = 0, bd = 1e9;
        for (let i = 0; i < pts.length; i++) { const d = Math.abs(X(ymNum(pts[i][0])) - mx); if (d < bd) { bd = d; best = i; } }
        const p = pts[best];
        cross.setAttribute('x1', X(ymNum(p[0]))); cross.setAttribute('x2', X(ymNum(p[0]))); cross.style.display = '';
        tip.style.display = 'block'; tip.style.left = (e.clientX + 14) + 'px'; tip.style.top = (e.clientY - 10) + 'px';
        tip.textContent = p[0] + '  ' + p[1].toFixed(s.dec) + s.unit;
    });
    svg.addEventListener('mouseleave', () => { cross.style.display = 'none'; tip.style.display = 'none'; });
}
document.querySelectorAll('.range button').forEach(b => b.addEventListener('click', () => {
    document.querySelectorAll('.range button').forEach(x => x.classList.remove('on'));
    b.classList.add('on'); rangeMonths = +b.dataset.r; render();
}));
render();
</script></body></html>`;

writeFileSync(new URL('./dashboard.html', import.meta.url), html);

// Snapshot for check-alerts.mjs: current regime + chip states + headline values.
writeFileSync(new URL('./snapshot.json', import.meta.url), JSON.stringify({
    at: new Date().toISOString(),
    regime: regimeLabel,
    regimeBands: { growth: growthBand, infl: inflBand },
    regimeInputs: { growth, infl, core: coreInfl, headline: headInfl },
    workers: workLabel,
    workerBands: workBands,
    workerInputs: { pay25: wPay25?.latest ?? null, pay50: wPay50?.latest ?? null, laborShare: wShare?.latest ?? null, weeksOnBenefits: wWeeks?.latest ?? null, jobsPer100: wJobs?.latest ?? null, jobsPer100Chg12m: wJobs?.d12 ?? null },
    chips: chips.map(([label, on]) => ({ label, on: !!on })),
    values: Object.fromEntries(payload.series.map(s => [s.id, { label: s.label, v: +s.latest.toFixed(s.dec), unit: s.unit }])),
}, null, 2));
console.log(`dashboard.html written — ${payload.series.length} series, ${recBands.length} recession bands${dropped.length ? ', skipped: ' + dropped.join('; ') : ''}`);
