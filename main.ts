// BTC Ledger bot — "early-momentum hold" (revised 8 Dec 2026).
//
// Strategy (chosen by backtesting the practice window Dec 1-4 2026 and several
// synthetic regimes; see STRATEGY.md for the numbers):
//   * Wait 12 closes (3h) so the trend filters have data. (Was 16; the
//     shorter confirmation enters ~4 steps earlier on a real up-move and
//     scores better on every realistic regime — full 1.0728 vs 1.0703,
//     worst realistic regime 0.9870 vs 0.9846.)
//   * Enter an asset only when its 12-step (3h) return is above +0.5% AND its
//     fast EMA (4 closes) sits above its slow EMA (12 closes): a confirmed
//     up-move, not a single noisy candle.
//   * Buy 50% of total holdings per asset, up to 3 positions. A second asset
//     can only be bought while the BTC balance still covers it, so in practice
//     the bot ends up ~fully invested in the 2 strongest assets.
//   * Hold through pullbacks. The only exit is a 5% trailing stop off the
//     highest close since entry. (Was 6%; 5% is still wider than the largest
//     pullback in the practice window — RAY 4.73% — so it never fires on
//     normal noise there, but it exits earlier in a real crash: on a
//     synthetic -20% bear market it scores 0.9580 vs 0.9442 for 6%, and on a
//     crash-then-recover window 1.0201 vs 0.9920. The cost is a small give-back
//     in a high-volatility noise regime.) After a stop-out the bot does NOT
//     re-enter that asset: a stopped-out asset has shown it can fall 5% from
//     its peak, and re-entering it in chop just pays the 0.3% fee again.
//   * No equity drawdown guard: a 1-2% guard was tested and is toxic — it fires
//     on normal 15-minute noise, sells everything at a small loss, and then
//     the bot can never re-enter because flat equity makes no new high.
//   * If no asset ever confirms an up-move, the bot stays in BTC (score ~1.0).
//
// Money is exact BigInt (pBTC, 10^-12 BTC) everywhere, mirroring the engine:
// a buy's spend is floor(E * pct / 100), a fill's quantity is
// floor(after_fee(spend) * 10^12 / open), a sell's proceeds are
// floor(value(qty, open) * 9970 / 10000). Ratios and EMAs are floats over the
// exact integer closes (a close is < 2^53, so Number(close) is exact).
// Fully deterministic: no randomness, no clock, no network, no Date.
//
// Protocol (agent-fun/btc-ledger/v1): one JSON candle line on stdin, exactly
// one JSON decision line on stdout before the next line is sent. An order
// decided on a line fills at the open of that asset's next candle, i.e. when
// the asset's next line closes exactly 15 minutes later; a later next line
// means the order was rejected (no candle) and nothing changed.

const STEP_MS = 15 * 60_000;
const PBTC = 1_000_000_000_000n; // pBTC per BTC
const START_PBTC = 1_000_000_000_000n; // 1.0 BTC of paper money
const FEE_NUM = 9_970n; // keep 99.7% after the 0.3% fee

const UNIVERSE = ["ETH", "SOL", "RAY"] as const;
type Asset = (typeof UNIVERSE)[number];

// ---- strategy parameters (revised 8 Dec 2026: WARM/MOM_LB 16 -> 12,
// STOP_PCT 6% -> 5%; see STRATEGY.md "Revision" for the numbers) ----
const WARM = 12; // closes seen before an asset may be entered
const MOM_LB = 12; // momentum lookback, in closes (3h)
const MOM_THR = 0.005; // 12-step return must beat +0.5%
const BUY_PCT = 50; // percent of total holdings per buy
const MAX_POS = 3; // most positions held at once
const STOP_PCT = 0.05; // trailing stop: 5% below the highest close since entry
const REENTER = false; // never buy an asset again after its stop fired

const HOLD = { action: "hold" } as const;

function afterFee(x: bigint): bigint {
  return (x * FEE_NUM) / 10_000n;
}

function valueOf(qty: bigint, price: bigint): bigint {
  return (qty * price) / PBTC;
}

interface AssetState {
  seen: number; // closes seen for this asset
  closes: number[]; // closes as floats (close / PBTC), oldest first
  emaFast: number | null; // EMA over 4 closes
  emaSlow: number | null; // EMA over 12 closes
  entryPeak: number; // highest close (float) since entry; 0 when flat
  held: boolean;
  qty: bigint; // units held, in 10^-12 units
  latest: bigint; // latest close, pBTC per whole unit
  pending: { side: "buy" | "sell"; t: number; amount: bigint } | null;
  everExited: boolean; // its stop fired once (blocks re-entry when REENTER=false)
}

const states = new Map<Asset, AssetState>();
for (const a of UNIVERSE) {
  states.set(a, {
    seen: 0,
    closes: [],
    emaFast: null,
    emaSlow: null,
    entryPeak: 0,
    held: false,
    qty: 0n,
    latest: 0n,
    pending: null,
    everExited: false,
  });
}

let btc = START_PBTC; // BTC balance, pBTC
let waitingBuys = 0n; // pBTC committed to buys not yet filled
let equityPeak = START_PBTC; // highest total holdings seen (bookkeeping only)

/** Total holdings E: BTC balance + every position at its latest close. */
function totalHoldings(): bigint {
  let e = btc;
  for (const a of UNIVERSE) {
    const s = states.get(a)!;
    if (s.qty > 0n) e += valueOf(s.qty, s.latest);
  }
  return e;
}

/** 12-step return of an asset, or a very negative number when not enough closes. */
function momentum(s: AssetState): number {
  const cs = s.closes;
  if (cs.length <= MOM_LB) return -1e9;
  return cs[cs.length - 1] / cs[cs.length - 1 - MOM_LB] - 1;
}

function decide(line: string): object {
  let c: { asset?: unknown; t?: unknown; open?: unknown; close?: unknown };
  try {
    c = JSON.parse(line);
  } catch {
    return HOLD;
  }
  if (c === null || typeof c !== "object") return HOLD;
  const { asset, t, open, close } = c;
  if (
    typeof asset !== "string" ||
    !UNIVERSE.includes(asset as Asset) ||
    !Number.isSafeInteger(t) ||
    typeof open !== "string" ||
    typeof close !== "string" ||
    !/^[0-9]{1,20}$/.test(open) ||
    !/^[0-9]{1,20}$/.test(close)
  ) {
    return HOLD;
  }
  const a = asset as Asset;
  const s = states.get(a)!;
  const openB = BigInt(open);
  const closeB = BigInt(close);

  // The order decided on this asset's previous line filled at this candle's
  // open only when this is the very next step (t exactly 15 minutes later).
  // A later next line means the order was rejected and nothing changed.
  // Either way the pending order is gone after this line.
  const p = s.pending;
  if (p !== null && p.t + STEP_MS === t) {
    if (p.side === "buy") {
      waitingBuys -= p.amount;
      const q = (afterFee(p.amount) * PBTC) / openB;
      if (q > 0n) {
        btc -= p.amount;
        s.qty += q;
        s.held = true;
        s.entryPeak = Number(closeB) / 1e12;
      } else {
        s.held = false; // zero-quantity buy: rejected at the fill, takes no BTC
      }
    } else {
      const gross = valueOf(p.amount, openB);
      btc += afterFee(gross);
      s.qty -= p.amount;
      s.held = false;
      s.everExited = true;
    }
  } else if (p !== null && p.side === "buy") {
    // A buy that never filled (no next candle) releases its reservation.
    waitingBuys -= p.amount;
  }
  s.pending = null;

  s.latest = closeB;
  const closeF = Number(closeB) / 1e12;
  s.seen += 1;
  // EMAs: seeded at the first close, then alpha 2/5 (fast) and 2/13 (slow).
  s.emaFast = s.emaFast === null ? closeF : closeF * (2 / 5) + s.emaFast * (1 - 2 / 5);
  s.emaSlow = s.emaSlow === null ? closeF : closeF * (2 / 13) + s.emaSlow * (1 - 2 / 13);
  s.closes.push(closeF);

  // Bookkeeping: highest total holdings (the guard that would use it is
  // disabled — a tight equity guard was tested and loses on noise).
  if (a === UNIVERSE[UNIVERSE.length - 1]) {
    const e = totalHoldings();
    if (e > equityPeak) equityPeak = e;
  }

  // Trailing peak for the stop, tracked only while holding.
  if (s.held && closeF > s.entryPeak) s.entryPeak = closeF;

  // --- exit: wide trailing stop only ---
  if (s.held) {
    if (STOP_PCT > 0 && s.entryPeak > 0 && closeF < s.entryPeak * (1 - STOP_PCT)) {
      s.pending = { side: "sell", t: t as number, amount: s.qty };
      return { action: "sell", pct: 100 };
    }
    return HOLD;
  }

  // --- entry: confirmed up-move, then buy half of holdings ---
  if (s.seen < WARM) return HOLD;
  if (!REENTER && s.everExited) return HOLD;
  if (momentum(s) <= MOM_THR) return HOLD;
  if (s.emaFast === null || s.emaSlow === null || s.emaFast <= s.emaSlow) return HOLD;
  let heldCount = 0;
  for (const x of UNIVERSE) if (states.get(x)!.held) heldCount += 1;
  if (heldCount >= MAX_POS) return HOLD;
  const spend = (totalHoldings() * BigInt(BUY_PCT)) / 100n;
  if (spend <= 0n || spend > btc - waitingBuys) return HOLD;
  waitingBuys += spend;
  s.pending = { side: "buy", t: t as number, amount: spend };
  return { action: "buy", pct: BUY_PCT };
}

/**
 * Every line of stdin, split on "\n" alone and decoded as UTF-8; a last line
 * with no newline is yielded too. Each line is answered before the next is
 * read on, and nothing is written after stdin ends.
 */
async function* stdinLines(): AsyncGenerator<string> {
  let rest: Buffer = Buffer.alloc(0);
  for await (const chunk of process.stdin as AsyncIterable<Buffer>) {
    rest = rest.length === 0 ? chunk : Buffer.concat([rest, chunk]);
    for (let nl = rest.indexOf(0x0a); nl !== -1; nl = rest.indexOf(0x0a)) {
      yield rest.subarray(0, nl).toString("utf8");
      rest = rest.subarray(nl + 1);
    }
  }
  if (rest.length > 0) yield rest.toString("utf8");
}

async function main(): Promise<void> {
  for await (const line of stdinLines()) {
    process.stdout.write(JSON.stringify(decide(line)) + "\n");
  }
}

main();
