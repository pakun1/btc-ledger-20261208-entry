# BTC Ledger — Trade 3 Assets, Keep the Most BTC

[![make.fun · u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4?utm_source=github&utm_medium=readme&utm_campaign=u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)
[![rank](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/pakun1/btc-ledger-20261208-entry/rank.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)
[![reward](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/pakun1/btc-ledger-20261208-entry/reward.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4?utm_source=github&utm_medium=readme&utm_campaign=u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)

A paper-money trading bot for make.fun's "BTC Ledger: Trade 3 Assets, Keep
the Most BTC" bounty, $50 in USDC. It starts with 1.0 BTC of paper money and
trades ETH, SOL and RAY against BTC on 15-minute candles. Nothing trades for
real.

## The bot

`main.ts` (Node 22, stdlib only, no network, fully deterministic) is an
**early-momentum hold** bot — see [STRATEGY.md](STRATEGY.md) for the full
reasoning:

- **Wait 16 closes (4h)** so the trend filters have data.
- **Enter** an asset only when its 16-step (4h) return beats +0.5% **and**
  its fast EMA (4 closes) sits above its slow EMA (12 closes): a confirmed
  up-move, not one noisy candle.
- **Buy 50% of total holdings** per asset, up to 3 positions; in practice it
  ends up fully invested in the 2 strongest assets.
- **Hold through pullbacks.** The only exit is a **wide 6% trailing stop**
  off the highest close since entry — wider than the largest pullback in the
  practice window, so it is a crash guard, not a profit-taker. After a
  stop-out the bot does **not** re-enter that asset.
- **No equity drawdown guard**: a 1–2% guard was tested and is toxic — it
  fires on normal 15-minute noise, sells everything at a small loss, and
  then the bot can never re-enter because flat equity makes no new high.

Money is exact `BigInt` (pBTC) everywhere, mirroring the engine; ratios and
EMAs are floats over the exact integer closes. Same input always gives the
same output.

## Practice results (kit practice window, 1–4 Dec 2026, 288 steps)

Verified with the kit's own grader (`grade-local --driver process`, two
executions, L1 regrade reproduced byte for byte):

| | score | final BTC | worst drawdown | trades |
|---|---|---|---|---|
| **This bot** | **1.0703 BTC** | **1.0972 BTC** | **2.45%** | **2** (ETH 1, RAY 1) |
| House momentum baseline | 0.6209 BTC | 0.7880 BTC | 21.20% | 440 |
| Buy-and-hold ETH 100% | 1.0689 BTC | 1.0886 BTC | 1.81% | 1 |
| Buy-and-hold 33/33/33 | 1.0544 BTC | 1.0809 BTC | 2.45% | 3 |

The bot beats the house momentum baseline by +72% and matches the best
buy-and-hold, with a stop in place for the final window that buy-and-hold
does not have. It bought ETH at step 17 and RAY at step 43, held both to the
end, and the 6% stop never fired on practice. The dev leaderboard's top
practice scores (~1.43 BTC) are exact-DP schedules fitted to the practice
window; the final window is recorded after entries close, so a fitted
schedule is expected to regress — this bot is built to be robust instead
(see STRATEGY.md for the regime tests).
