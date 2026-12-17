// Reads a list of dividends [[day, amount], ...], oldest first, and works out
// how long the company has paid without a break and how fast the payment grew.
const DAY = 86400e3, t = (p) => Date.parse(p[0]);
const median = (a) => { const b = [...a].sort((x, y) => x - y), m = b.length >> 1; return b.length % 2 ? b[m] : (b[m - 1] + b[m]) / 2; };

// Full calendar years in a row with at least one payment, counting back from
// last year. An annual payer whose date slipped from December into January has
// not missed a year, so a gap of 400 days or less is forgiven.
export function yearsPaid(paid, lastYear = new Date().getUTCFullYear() - 1) {
    const years = new Set(paid.map(p => +p[0].slice(0, 4)));
    let n = 0;
    for (let y = lastYear; ; y--, n++) {
        if (years.has(y)) continue;
        const before = paid.filter(p => +p[0].slice(0, 4) < y).at(-1), after = paid.find(p => +p[0].slice(0, 4) > y);
        if (!before || !after || t(after) - t(before) > 400 * DAY) return n;
    }
}

// A payment over 2.5 times what is normal around it is a one-off special.
// Normal is the middle of the nine payments around it, or the third smallest
// when nine fall within 700 days: that is more than quarterly, so specials may
// outnumber the regular ones (American Financial Group in 2021).
const regular = (paid) => paid.filter((p, i) => {
    const near = paid.slice(Math.max(0, i - 4), i + 5), crowded = near.length === 9 && t(near[8]) - t(near[0]) < 700 * DAY;
    const normal = crowded ? near.map(x => x[1]).sort((x, y) => x - y)[2] : median(near.map(x => x[1]));
    return p[1] <= 2.5 * normal;
});

// Yearly dividend at the pace being paid on a given day. Quarterly and monthly
// payers use the smallest of the last four payments, because a special paid on
// the same day arrives added to the regular one (W. R. Berkley). Half-yearly
// payers often pay a small one and a large one, so those are added up.
export function yearlyRate(paid, when) {
    const p = paid.filter(x => t(x) <= when + 45 * DAY);
    if (p.length < 4) return null;
    const last = p.slice(-5), gap = median(last.slice(1).map((x, i) => (t(x) - t(last[i])) / DAY));
    const perYear = gap < 45 ? 12 : gap < 135 ? 4 : gap < 270 ? 2 : 1;
    if (when - t(p.at(-1)) > 500 * DAY) return null;
    const recent = p.slice(-Math.min(perYear, 4)).map(x => x[1]);
    return perYear >= 4 ? Math.min(...recent) * perYear : recent.reduce((s, v) => s + v, 0);
}

// Growth a year over five years, in percent. Null when the jump is too large
// to be anything but a change of units, a spin-off or a restart.
export function fiveYearGrowth(all) {
    const paid = regular(all);
    if (!paid.length) return null;
    const now = t(paid.at(-1)), a = yearlyRate(paid, now - 45 * DAY), b = yearlyRate(paid, now - 5 * 365.25 * DAY);
    if (!(a > 0) || !(b > 0) || a / b > 15 || a / b < 1 / 15) return null;
    return +((Math.pow(a / b, 1 / 5) - 1) * 100).toFixed(1);
}
