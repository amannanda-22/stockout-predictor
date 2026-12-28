# Stock-out Predictor

**Know what to stock before you run out.** A retail reorder tool that forecasts daily demand with honest uncertainty, works out when each product will run short, and drafts purchase orders that a person approves.

**[Live site](https://stockout-predictor-app.netlify.app)** | [Dashboard](https://stockout-predictor-app.netlify.app/app) | [API reference](https://stockout-predictor-app.netlify.app/api/docs) | [Daily pipeline](https://github.com/amannanda-22/stockout-predictor/actions/workflows/daily-forecast.yml)

![The landing page: drag the order date and the stock line recalculates](docs/screenshots/landing.png)

## The problem

A shop with a few hundred products has to answer three questions every morning: what will sell, what will run out before the next delivery, and how much to order. Order too late and shelves are empty. Order too much and cash sits in a warehouse. A single "expected sales" number does not help, because the decision depends on how wrong that number could be.

This project covers the whole path from raw invoices to an approved order:

```mermaid
flowchart LR
  A[Sales data] --> B[Checks and features]
  B --> C[Demand forecast<br/>mean and 80% range]
  C --> D[Stock-out risk]
  D --> E[Reorder quantity]
  E --> F[Recommendation]
  F --> G{A person decides}
  G -->|approve or edit| H[Purchase order]
  G -->|reject| I[Recorded, no order]
```

## Results

Measured on six walk-forward tests between 27 March and 11 September 2011. In each, the models saw only the past and forecast the next 28 days for 140 products (22,428 product-days). All figures come from [artifacts/metrics.json](artifacts/metrics.json), written by `train_models.py`.

| Model | WAPE, 28-day total | WAPE, 14-day | WAPE, 7-day | WAPE, daily | MAE, daily | RMSE, daily | Bias |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| **LightGBM** (used) | **29.9%** | **36.0%** | **41.3%** | **84.1%** | **15.5** | **35.0** | **-0.6%** |
| Weekday average | 30.2% | 36.0% | 41.7% | 88.6% | 16.3 | 37.8 | -5.6% |
| Prophet | 33.2% | 40.3% | 46.9% | 86.0% | 15.8 | 35.7 | -1.9% |
| Same day last week | 47.6% | 48.2% | 51.1% | 106.3% | 19.5 | 45.7 | -5.9% |

What this does and does not show:

- LightGBM beats Prophet on 28-day totals by 3.3 points (95% bootstrap interval 0.8 to 6.0).
- **Against a plain weekday average the lead on 28-day totals is 0.4 points, with an interval that includes zero. That is a tie.** LightGBM is ahead on single days and has far less bias.
- Daily errors look large because single products sell in bursts: 30% of product-days have no sale at all. Orders depend on totals over weeks.

**Is the uncertainty right?** Safety stock depends on this more than on the mean.

| Check | Target | Measured |
| --- | ---: | ---: |
| 80% interval, as trained | 80% | 78.4% |
| 80% interval, calibrated, each period tested with factors from the others | 80% | 80.1% |
| Stock set for 95% service over 14 days, Gamma demand (used) | 95% | 96.5% |
| Stock set for 95% service over 28 days, Gamma demand (used) | 95% | 94.6% |
| Same, 28 days, textbook normal demand | 95% | 92.9% |

There is no claim here about money saved. The data has no purchase costs, and the stock levels are simulated.

## How it works

### Architecture

```mermaid
flowchart TB
  subgraph daily[GitHub Actions, once a day]
    P[Python pipeline<br/>validate, forecast, risk, orders] --> DB[(SQLite file<br/>on the data branch)]
  end
  subgraph netlify[Netlify]
    UI[React app] -->|/api| FN[Function: Hono, TypeScript]
    FN --> LG[LangGraph assistant]
    FN --> TR[LightGBM trees<br/>scored in TypeScript]
    FN --> PG[(Postgres<br/>decisions, drafts, threads)]
  end
  DB -->|re-checked every 10 minutes| FN
```

Nothing needs a computer left on. Python trains and forecasts once a day and publishes one database file. The site reads it, so a pipeline run reaches visitors without a new deploy. What people do (approvals, drafts, settings) lives in Postgres, separately for each browser.

The model is exported as plain decision trees. "Run the model now" on the forecast page walks those trees inside the function. [Parity tests](tests/unit/parity.test.ts) check that the TypeScript features, trees and reorder maths match Python.

| Part | Tools |
| --- | --- |
| Forecasting | Python, LightGBM, Prophet, pandas, SciPy, statsmodels |
| Data | SQLite and SQLAlchemy with Alembic migrations, Postgres (Netlify Database) |
| API and assistant | TypeScript, Hono, Zod, LangGraph, optional Claude |
| Interface | React, Vite, Tailwind CSS, Motion, D3 scales, own SVG charts |
| Automation and tests | GitHub Actions, Pytest, Vitest, Playwright, axe |

### Forecasting

One global LightGBM model predicts each of the next 28 days directly, so errors do not feed on themselves. It learns from all products at once by dividing each by its own recent level. The mean uses a Tweedie loss, which suits many zeros and a long tail. Two more models give the 10% and 90% points.

- **Features** ([features.py](stockout/features.py)): recent sales, averages and spread, weekday means, last year's seasonal lift, price changes, holidays and days ahead. Each uses only what was known on the forecast day.
- **Dropped features**: month, week of year, price level and product age. With under two years of history the model memorised dates. On earlier folds, adding them raised 28-day error from 35.2% to 38.6% (`python train_models.py --ablation`).
- **Short histories**: products without enough data use the weekday average, and the page says so.
- **Why not Prophet?** It fits every product separately and smoothly, which works for steady lines but not for bursts. It is kept as a benchmark.

### Inventory maths

```
reorder point = demand during the lead time + safety stock
safety stock  = 95% point of lead-time demand − its mean
order         = target level − stock in hand − stock on order, rounded up to a pack
```

Lead-time demand follows a Gamma distribution whose mean comes from the forecast. Its spread combines forecast error, which grows with the number of days at a rate measured in the backtest, and variation in the supplier's lead time.

An example from 20 September 2011, Jumbo Bag Woodland Animals (20712):

| Step | Units |
| --- | ---: |
| Demand during the 10-day lead time | 326 |
| Safety stock for 95% service | + 442 |
| **Reorder point** | **768** |
| Demand for the following 28 days | + 777 |
| Target level | 1,545 |
| In stock | − 44 |
| Already on order | − 468 |
| Needed | 1,033 |
| **Order, in packs of 12** | **1,044** |

**ABC/XYZ.** A, B and C split products at 80% and 95% of yearly sales value. X, Y and Z split them at 50% and 100% weekly variation. Both boundaries can be moved in the app, and every segment follows.

### The assistant

A [LangGraph state machine](server/agent/graph.ts) with seven tools: stock status, forecast, stock-out risk, reorder quantity, ABC/XYZ class, supplier lead time and order drafting.

```mermaid
stateDiagram-v2
  [*] --> think
  think --> act: needs data
  act --> think: tool results
  act --> approval: a draft was prepared
  think --> [*]: answer
  approval --> [*]: a person approved, edited or rejected
```

- **A person has to approve.** The graph pauses at `approval` and saves its state in Postgres, so it survives a closed tab. No tool can finalise an order. Approved orders count as incoming stock in the app and are never sent to anyone.
- **Rule-based by default.** The live site has no language model connected. Questions are matched by rules, the tools really run, and each answer says "No language model was used".
- **Claude is optional.** Set `ASSISTANT_LLM=on` and an API key, and Claude picks from the same tools behind the same approval step. This path is tested against a local stand-in for the API, not against the real one. If a request fails, the assistant falls back to rules and says so. Requests also opt in to [server-side fallbacks](server/agent/graph.ts), so another Claude model may answer one that the first declines.

### Daily pipeline

[daily-forecast.yml](.github/workflows/daily-forecast.yml) runs at 04:17 UTC: load sales, validate, update stock, pick or retrain the model (weekly), forecast, measure uncertainty, compute orders, refresh analytics, save, publish. Each run writes a report. A failed run opens an issue, and the site keeps the last good forecast. It can also be started by hand from the Actions tab.

### SQL

Nine reports (turnover, supplier lead times, stock-out history, segments and more) live in [sql/](sql) as plain queries with CTEs and window functions. The Data Management page runs them and shows the query next to its result.

## Screens

| | |
| --- | --- |
| ![Overview](docs/screenshots/overview.png) | ![Product details with the order timeline](docs/screenshots/product.png) |
| ![Demand forecast](docs/screenshots/forecast.png) | ![Reorder recommendations with the calculation open](docs/screenshots/reorder.png) |
| ![Assistant waiting for approval](docs/screenshots/assistant.png) | ![Model comparison](docs/screenshots/models.png) |

## Run it on Windows

You need [Node.js](https://nodejs.org) 22.13 or newer. [Python](https://www.python.org/downloads/) 3.11 or newer is only needed for the forecasting pipeline. No Docker, no accounts, no paid services.

```bat
git clone https://github.com/amannanda-22/stockout-predictor.git
cd stockout-predictor
run.bat
```

`run.bat` runs `setup.bat` the first time, then opens http://localhost:8787. Setup installs the packages, builds the site, creates `.venv`, creates the database and seeds it. Without Python it uses the snapshot that ships with the repository.

| Command | What it does |
| --- | --- |
| `npm run dev` | API and site with live reload on http://localhost:5173 |
| `.venv\Scripts\python run_pipeline.py` | Runs the next day of the pipeline |
| `.venv\Scripts\python train_models.py` | Downloads the raw data and repeats the full evaluation (add `--no-prophet` to skip the slowest part) |
| `.venv\Scripts\python initialize_database.py` | Creates or upgrades the database |
| `.venv\Scripts\python seed_data.py` | Fills it with demonstration data |
| `.venv\Scripts\python -m pytest` | Python tests |
| `npm test` | API, assistant, parity and component tests |
| `npm run test:e2e` | Browser tests, in Edge on Windows (run `npm run build` first) |

On macOS or Linux, use `npm ci && npm run build && npm start`, and the same Python files in a virtual environment.

To use Claude, copy `.env.example` to `.env`, set `ASSISTANT_LLM=on` and `ANTHROPIC_API_KEY`. The default model needs an account with 30-day data retention, and calls are billed to you.

### Troubleshooting

| Problem | Fix |
| --- | --- |
| `node:sqlite` cannot be found | Node.js is older than 22.13. Update it. |
| Port 8787 is in use | `set PORT=8800` and start `run.bat` again |
| `npm run build` stops in `tsc` with a panic | The folder path is too long for TypeScript 7. Move the project somewhere like `C:\dev`. |
| Installing Python packages fails | Use 64-bit Python 3.11 to 3.13, delete `.venv` and run `setup.bat` again |
| "The pipeline stopped" in the app | Run `.venv\Scripts\python run_pipeline.py` to see the full message |
| Start over | Delete `data\stockout.db` and `data\workflow.db`, then run `setup.bat` |

## Deploy

The site runs on Netlify's free plan. [netlify.toml](netlify.toml) holds the build, function files, redirects and security headers.

```bash
netlify sites:create
netlify env:set DATA_URL https://raw.githubusercontent.com/<you>/stockout-predictor/data/stockout.db.gz
netlify deploy --prod
```

A production deploy costs 15 of the free plan's 300 monthly credits, and requests use some too. When they run out, Netlify stops new deploys and may pause every site on the account until the next month.

The first production deploy creates the Postgres database and applies [the migration](netlify/database/migrations). To publish data from your fork, enable Actions and start "Daily forecast" once. It needs no secrets.

## Tests

| Suite | Tests | Covers |
| --- | ---: | --- |
| Pytest | 57 | Cleaning, leak-free features, reorder maths, the pipeline including failures |
| Vitest | 132 | Python and TypeScript parity, every API route, data refresh and outages, the approval workflow, the assistant, components |
| Playwright | 65 | Every page in dark and light, on desktop and phone: loads, fits, no console errors, WCAG AA. Also approving, editing and exporting an order. |

The browser tests can also check a deployed copy: set `BASE_URL` to its address, and run `npx playwright test landing workflow` and `npx playwright test pages` separately to stay under its limit of 300 requests a minute. All 65 passed on the live site on 28 December 2026. [Every push](https://github.com/amannanda-22/stockout-predictor/actions/workflows/ci.yml) runs all three suites, plus `setup.bat` and `run.bat` on a clean Windows machine.

## Data

[Online Retail II](https://archive.ics.uci.edu/dataset/502/online+retail+ii) by Daqing Chen, UCI Machine Learning Repository, [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). It holds 1,067,371 invoice lines from a UK online gift shop, December 2009 to December 2011. Cleaning keeps 1,008,060 of them, and 140 products are used.

| | |
| --- | --- |
| **Real** | Every sale, price, product name and date |
| **Simulated** | Stock on hand, suppliers, lead times and past purchase orders. The dataset has none, so they were generated from the real sales with fixed seeds. |
| **Replayed** | The shop's "today" starts on 11 September 2011 and moves one day per scheduled run, so forecasts can be scored against what really sold. After 9 December 2011 it starts again. |

## Limitations

- One shop, 140 products and under two years of history. Yearly seasons are seen once, and Christmas lines have the largest errors (63% on 28-day totals).
- Sales are not demand: when the shop was out of stock, the lost sales are not in the data.
- Because stock and suppliers are simulated, service levels show that the method is consistent, not what a real shop would achieve.
- Values use the selling price. There is no purchase cost, so no margin and no order cost.
- Each browser has a private workspace instead of user accounts. Unused ones are deleted after 60 days.
- GitHub may start scheduled runs late, and pauses schedules in repositories without activity for 60 days.

## Project summary for a CV

> **Stock-out Predictor**: built and deployed an end-to-end retail reorder platform. Global LightGBM model with calibrated prediction intervals (80.1% measured coverage for an 80% target) evaluated against Prophet and two baselines with six-fold walk-forward validation on 1M+ real transactions. Reorder engine based on Gamma lead-time demand, a LangGraph agent with seven tools and mandatory human approval, a daily GitHub Actions pipeline, and a React and TypeScript dashboard on Netlify with Postgres. Tested with Pytest, Vitest and Playwright, including accessibility checks.

## Licence

Code: [MIT](LICENSE). Data: CC BY 4.0, as above.
