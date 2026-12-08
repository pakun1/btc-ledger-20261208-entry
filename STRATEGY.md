# STRATEGY.md — BTC Ledger bot ("early-momentum hold")

## The problem

The bot starts with 1.0 BTC of paper money and trades ETH, SOL and RAY
against BTC on 15-minute candles, 288 steps. Score = final BTC × (1 − worst
drawdown). The final window (11–14 Dec 2026) is recorded **after** entries
close, so the bot cannot know it; anything fitted to the practice window
(1–4 Dec) is a guess about the future. The strategy therefore has to be
robust across regimes, not maximal on one backtest.

## What the practice window looks like

Dec 1–4 2026, all three alts rose against BTC: ETH +9.51% (max pullback
1.81%), SOL +7.08% (3.60%), RAY +9.86% (4.73%). 15-minute log-return
volatility is 0.31–0.46%, so a 1–2% move is normal noise. The house
momentum baseline (buy 20% on an up candle, sell 100% on a down candle)
scores only 0.6209: it whipsaws, pays 0.3% per trade 440 times, and misses
the move. **In this window the money is in buying early and holding** —
buy-and-hold ETH scores 1.0689, buy-and-hold 33/33/33 scores 1.0544.

## The rules

1. **Warm-up (16 closes, 4h).** No entry before 16 closes are seen, so the
   momentum and EMA filters have real data.
2. **Entry — confirmed up-move only.** An asset is bought when BOTH hold:
   - its 16-step (4h) return is above **+0.5%**, and
   - its fast EMA (4 closes) is above its slow EMA (12 closes).
   One noisy candle cannot trigger an entry; a real 4-hour trend can.
3. **Position sizing — 50% of total holdings per asset, max 3 positions.**
   A buy is only sent when the BTC balance still covers it after pending
   buys, so in practice the bot ends up fully invested in the 2 strongest
   assets (on practice: ETH at step 17, RAY at step 43; SOL never
   confirmed strongly enough).
4. **Exit — one wide trailing stop, nothing else.** While holding, the bot
   tracks the highest close since entry. If the close falls more than **6%**
   below that peak, it sells 100% of the position. 6% is wider than the
   largest pullback any asset showed in the practice window (RAY 4.73%), so
   the stop is a crash guard, not a profit-taker: it never fired on
   practice. There is no take-profit and no time-based exit.
5. **No re-entry after a stop-out.** A stopped-out asset has shown it can
   fall 6% from its peak; buying it back in chop just pays the 0.3% fee
   again. The bot stays out of that asset for the rest of the window.
6. **No equity drawdown guard.** A 1% equity guard was tested: it fires on
   normal 15-minute noise, sells everything at a ~1–3% loss, and then the
   bot can never re-enter — flat equity makes no new high, so the guard
   never lifts. Practice score with a 1% guard: 0.974 (vs 1.070 without).
   The per-asset trailing stop is the only drawdown control.
7. **If nothing confirms, stay in BTC.** A flat market scores ~1.0 with
   zero drawdown, which beats churning.

## Why not the alternatives

- **EMA-crossover / Donchian trend bots** (gridded): best full-window score
  ≈ 0.99 — below 1.0. They exit on pullbacks and re-enter, bleeding 0.3%
  per trade.
- **Tight stops (2–4%)**: a 4% stop fires on RAY's normal pullback and
  costs ~5.5% of score (1.015 vs 1.070). The stop must be wider than the
  market's normal pullback.
- **Practice-fitted DP schedules** (dev leaderboard top ≈ 1.43 BTC): exact
  buy/sell timetables fitted to the practice candles. They will regress
  hard on the unseen final window. Not used.
- **Buy-and-hold**: scores 1.054–1.069 on practice but has no exit at all —
  in a downtrend final it rides the whole fall. This bot matches
  buy-and-hold on practice and adds the stop for the final.

## Regime robustness (local backtester, exact replica of the engine)

The chosen config (warm 16, momentum 16 steps / +0.5%, buy 50%, max 3,
stop 6%, no guard, no re-entry) across regimes built from the practice data:

| regime | score |
|---|---|
| full practice window | **1.0703** |
| first half (Dec 1–2) | 0.985 |
| second half (Dec 3–4) | 1.037 |
| volatility ×1.5 | 1.023 |
| volatility ×0.7 | 1.047 |
| time-reversed (mirror downtrend) | 0.932 |
| block-shuffled (no trend) | 0.858 |

Worst realistic regime (halves / vol-scaled): 0.985. The mirror-world
regimes are adverse by construction for a long-only bot — in a real
downtrend the bot's defence is that it only enters on a confirmed up-move
and exits on a 6% trailing stop, so it spends most of a downtrend flat.

## Practice result (kit grader, `grade-local --driver process`)

- **Score 1,070,301,298,545 pBTC (1.0703 BTC)** — final BTC 1.0972, worst
  drawdown 2.45%, 2 trades (ETH 1, RAY 1), 0 decisions rejected, bar met.
- House momentum baseline: 0.6209 (+72% margin). Buy-and-hold ETH:
  1.0689. Buy-and-hold 33/33/33: 1.0544.
- Two executions, L1 regrade reproduced byte for byte (deterministic).

## Implementation notes

- `main.ts`, Node 22 erasable TypeScript, no imports, no network, no
  randomness, no clock. Same input → same output, always.
- Money is exact `BigInt` (pBTC): spend = floor(E × pct / 100), fill
  quantity = floor(after_fee(spend) × 10¹² / open), sell proceeds =
  floor(value(qty, open) × 9970 / 10000). Ratios and EMAs are floats over
  the exact integer closes (a close is < 2⁵³, so `Number(close)` is exact).
- The bot mirrors its own books (BTC balance, quantities, pending orders)
  so it never sends a buy the engine would reject for insufficient BTC.
- An order fills at the open of the asset's next candle: the bot detects
  the fill when the asset's next line closes exactly 15 minutes after the
  decision line. A later next line means the order was rejected (no
  candle) and nothing changed.
