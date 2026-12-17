# Economics Monitor

**A self-hosted economics dashboard and value screener: 143 series from 11 public data sources, every number scored against its own history, cross-country wealth data from six central banks, and a 4,500-stock screener — built in plain Node with no framework, no database, and no server, so it runs on any PC and nothing leaves it.**

![Dashboard](docs/screenshots/dashboard-hero.png)

Everything on this page updates itself hourly. Every cell is coloured by its percentile within that series' full history, so the page answers "is this normal?" before you've read a number. The ◆ marks readings in the top or bottom 10% ever.

---

## What it does

**Gives two verdicts, because the economy and the people working in it can disagree.** The header carries a growth-and-inflation label for the economy. Beside it sits a second label for workers, counted from five numbers: pay after inflation for the bottom quarter and for the median worker, labor's share of national income, weeks spent on unemployment benefits, and private jobs per 100 residents. Three of the five come from outside the BLS surveys. Every number in the header shows its cutoff and its source on hover.

**Reads the whole board and writes the summary.** A rule engine detects named conditions from ~30 signals (an inflation impulse, complacent credit pricing, a K-shaped consumer, fiscal dominance), flags the places two indicators contradict each other, and states what has historically followed — with base rates, and with the exceptions.

![Auto desk note](docs/screenshots/desk-note.png)

**Tracks who holds the wealth, not just how much there is.** US concentration from the Federal Reserve's distributional accounts, then the same measures from the ECB, Statistics Canada, and the World Inequality Database — including Piketty's β (private wealth ÷ national income), the capital share of income, and public wealth — with the sources kept honest: Canada publishes quintiles, the ECB stops at the top 5%, so the page says compare each country to its own past rather than pretending the numbers line up.

![Wealth and inequality](docs/screenshots/wealth-inequality.png)

**Checks assumptions against data instead of repeating them.** Cross-country scatters with the actual correlation printed on each — and annotated outliers explaining *why* a dot is where it is. This section produced the project's most useful finding (below).

![Assumptions worth checking](docs/screenshots/assumptions.png)

**Follows the money and the debt.** Federal spending by function back to 1959 as a share of the budget; sovereign debt for 194 countries with IMF projections to 2031; the foreign holders of US Treasuries and how their positions changed.

![Federal spending](docs/screenshots/federal-spending.png)

![Sovereign debt](docs/screenshots/sovereign-debt.png)

**Finds the past months that most resemble today** across eleven normalised indicators, and shows what followed each one — with a sample-size warning, because five analogs is a story, not a forecast.

![Historical analogs](docs/screenshots/historical-analogs.png)

**Charts everything, grouped, with recession shading**, including margin debt marked against its three prior cycle peaks.

![Charts](docs/screenshots/charts-us-economy.png)

![Stock indices and margin debt](docs/screenshots/charts-indices.png)

**And screens 4,500 US stocks** by grading each one against its own industry, with the metrics in-row — net margin coloured against the *sector median*, debt/equity, forward P/E, insider buying, and total payout (dividend yield plus net buybacks, measured by the change in share count from SEC filings) — plus warnings the raw ratios can't give you: commodity peaks, forecast earnings cliffs, and profits not backed by cash. Value and Quality are grades from 0 to 100, each the average of the company's ranks inside its own industry, because a fixed cutoff mostly reports which industry a company is in: the typical P/E runs from 7 for oil refiners to 43 for chipmakers. Five yes-or-no checks (positive free cash flow, dividend plus net buybacks of 2% or more, share count not rising over 5% a year, earnings growing, revenue growing) are counted beside the grades and kept out of them. Banks, REITs and regulated utilities are asked different questions, and a company burning cash gets years of cash left in place of a grade. A monthly snapshot of every input and grade goes into `snapshots/`, so the grades can be tested later against what the stocks went on to do. Everything flagged on a row compresses into one hover chip. Click any ticker for a one-page view that ranks each number against the company's industry peers and lists the reasons the comparison can mislead for that kind of company.

![Screener](docs/screenshots/screener.png)

**And builds 16 stock baskets by rule**, in the style of well-known ETFs: Cash Cows, Shareholder Yield, Dividend Growers, Quality, Value and Momentum for the US and again for 22 foreign developed markets, plus High Dividend, Low Beta, US small-company Cash Cows and Greenblatt's Magic Formula. It covers about 3,400 US and 2,700 foreign companies, with every figure converted to dollars and foreign companies held through their home listing. Each basket prints its rule, what the real fund does differently, its sector and country mix, and whether each of the fund's ten largest holdings made it in, with the reason when it did not. The baskets are saved once a month and measured from then on against the real fund, with dividends. Nothing is tested on past prices, because picking with today's figures and then looking backwards always looks good.

---

## Things it found

These are results the dashboard produced that I didn't expect going in — the reason for building instruments rather than reading summaries.

- **A fixed cutoff mostly reports which industry a company is in.** The screener first held every company to the same thresholds. None of 334 banks passed "return on assets of 5%", and Energy, 5% of the companies, made up 20% of the top 200 while Financial Services made up none of it. Grading each company against its own industry brought the top 200 close to the market's own mix: Energy 9%, Financial Services 19% against 16% of all companies. Chevron passed 12 of the 13 fixed value and quality tests. Against the other integrated oil companies it grades 32 on value and 49 on quality, where 50 is the middle of the industry.
- **The economy label and the workers label disagree.** In December 2026 growth ran at 3.1% and new jobless claims sat in the lowest 1% of their history since 1967, so the economy read RUNNING HOT. The workers label read SQUEEZED: labor's share of national income was 59.3%, lower than 98% of quarters since 1947, median full-time pay fell 1.9% after inflation over the year, and a laid-off worker spent about 8.6 weeks on benefits, longer than 86% of months since 1967. Few people were being fired and few were being hired.
- **Homeownership and inequality: the answer depends entirely on which "inequality."** Across EU countries, homeownership correlates with *wealth* inequality at **−0.58** (more owners, more equal) and with *income* inequality at **+0.04** (nothing at all). Germany is the sharpest case: lowest homeownership in Europe at 47%, and the *highest* wealth Gini at 72 — because owning a home changes what you own, not what you earn. Same countries, same question, opposite answers depending on the word.
- **The US is first in the OECD for top-10% wealth share, at 75.1%**, ten-plus points clear of every peer. Denmark appears to beat it on the top-1% measure, and the page explains why that's an artefact: Danish households' mortgage debt pushes the bottom 40% to a *negative* wealth share, which inflates measured concentration. Check the bottom-40% figure before trusting any ranking.
- **Margin debt is 4.36% of GDP (July 2026), off a June peak of 4.62% — both above the 2000 peak (2.8%), 2007 (2.6%), and 2021 (3.8%)** — and up 39% in a year, having run above 50% in June. In both 2000 and 2021 the market topped within months of year-over-year growth crossing 50%. The chart carries those three peaks as marks so today's reading is always seen against what the level preceded.
- **Health spending vs life expectancy correlates at 0.18 across all countries — and turns negative (−0.28) among the 35 richest.** The US is the extreme: highest spending on earth at 16.7% of GDP, lowest life expectancy of any rich country at 78.9 years. Three injury causes — overdoses, firearms, vehicles — account for ~69% of the gap.
- **Defense fell from 48.7% of federal spending in 1959 to 12.1% in 2024; health rose from 2.6% to 30.5%.** Sixty years of steady reallocation, not one event. Prison spending, 92% state and local, quintupled as a share of GDP from 1959 to 2010 then eased.
- **The UK's top 1% held 68% of all wealth in 1820 and 21% in 2024** — two centuries of the aristocracy's decline on one line, the deepest history anywhere on the page.

---

## What building it required

The interesting work was rarely the charts. It was making eleven sources with eleven different ideas of a "date," a "country," and a "Gini" tell one story without lying.

- **Source discipline.** World Bank and Eurostat both publish a "Gini" for Germany — 33.7 and 29.5 — because they use different equivalence scales. Every cross-country panel is pinned to a single source, because correlating one against the other measures methodology and calls it a finding.
- **Data-quality guards with named failure cases.** Yahoo stamps a monthly bar at local midnight, so Tokyo's March bar arrives as February 28 in UTC — every Asian series was a month early and the FTSE had two Marches across the daylight-saving switch. Yahoo also returns literal zeros for holiday bars; a chart once showed the Nikkei dropping to 0 and back. Bars are now dated in exchange-local time, impossible values are dropped with a logged warning, and stale series fall off the page instead of posing as current.
- **API quirks, each caught by verification rather than luck.** Statistics Canada returns requested vectors sorted by ID, not request order — positional matching handed the "top quintile share" label the mean-dollars series. World Bank aggregates ("OECD members", "North America") carry ordinary country codes and had to be excluded through the country registry's region flag. Eurostat rejects any query whose dimensions it didn't declare, so each dataset's structure is discovered first.
- **Frequency-aware staleness.** A flat 30-month cutoff silently dropped every annual series two and a half years into a normal publication cycle. The allowance is now three times each series' own observation gap.
- **Honest labels.** Canada's "top 20%" is a quintile and is labelled so; WID estimates are marked "(WID)"; Canadian dollars render as `C$`; a mean is called a mean. A number that reads wrong is worse than a missing one.
- **Zero dependencies beyond one npm package** (`yahoo-finance2`). The charts are hand-written SVG. The site is three static HTML files. A smoke test renders every chart headlessly and fails on a NaN coordinate or a missing section.

## Architecture

```mermaid
flowchart LR
    subgraph sources [Free public APIs]
        FRED[FRED · 90 series]
        YH[Yahoo · indices, FX, commodities, 4,500 stocks]
        INTL[ECB · StatCan · OWID/WID · World Bank · Eurostat · OECD]
        GOV[IMF · Treasury TIC · FINRA · BEA]
    end
    sources --> fetch[fetch-*.mjs\nper-source caches\nquality guards]
    fetch --> data[(data/*.json\none file per series)]
    data --> build[build-dashboard.mjs\npercentiles · analogs · rule engine\ncross-country correlations]
    data --> screen[build-screener.mjs\nindustry grades · checks · cycle flags]
    build --> html[dashboard.html]
    screen --> html2[screener.html]
    screen --> bask[build-baskets.mjs\nbasket rules · fund comparison]
    data --> bask
    bask --> html3[baskets.html]
    build --> alerts[check-alerts.mjs\nedge-triggered ntfy pushes]
    task[Task Scheduler\nhourly · daily] --> fetch
```

Everything is a plain `.mjs` script reading and writing JSON files. There is nothing to deploy and nothing to keep running.

---

## Install (Windows)

1. **Install Node.js** from https://nodejs.org — click through the installer.
2. **Download this repo**: green **Code** button → **Download ZIP** → unzip anywhere.
3. **Double-click `setup.bat`**.

Setup asks for one thing — a free FRED API key (it shows the link; signup takes a minute) — then offers hourly auto-updates, builds everything, and puts an **Economics Monitor** shortcut on the desktop. The screener is a separate opt-in because its first build downloads data for 4,500 companies (1–2 hours), and the baskets add about 2,600 foreign ones (30 minutes more); say no and nothing screener-related ever runs.

Mac/Linux: everything except the FINRA margin fetch is plain Node — `npm install`, copy `config.example.json` to `config.json` with your key, run the `fetch-*.mjs` scripts, then `node build-dashboard.mjs`.

## Phone alerts (optional)

Give setup an [ntfy.sh](https://ntfy.sh) topic and your phone is told only when something *changes*: the Fed moves rates (detected from the target-rate series itself), the regime label flips, a risk flag turns on or off, a release day starts, or a market-relevant presidential post appears. A quiet week is a quiet phone.

## Data sources

| Source | What | Key |
|---|---|---|
| FRED (St. Louis Fed) | US and world macro series, BEA spending by function | free key |
| Yahoo Finance | indices, commodities, FX, stock fundamentals, foreign listings, twelve-month cash flow, dividend history, ETF holdings | none |
| FINRA | margin debt, monthly | none |
| SEC EDGAR | share counts and repurchases for ~5,000 US filers | none |
| IMF DataMapper | debt/GDP, 194 countries, projections to 2031 | none |
| US Treasury TIC | foreign holders of Treasuries | none |
| ECB Data Portal | euro-area distributional wealth accounts | none |
| Statistics Canada | wealth quintiles, quarterly | none |
| Our World in Data | World Inequality Database shares (UK/JP/AU) | none |
| World Bank · Eurostat · OECD (via DBnomics) | cross-country indicators, wealth shares | none |

Your key lives in `config.json`, which is gitignored. Nothing is uploaded anywhere.

---

*Educational. It describes conditions and documented historical tendencies with base rates and exceptions. It does not recommend securities or trades and is not investment advice.*
