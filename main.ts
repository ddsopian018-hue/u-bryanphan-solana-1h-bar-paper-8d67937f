/* Vol-scaled dip ladder for the Solana 1h bars replay (agent-fun/bars-replay/v1).
 *
 * Idea: in a 72-hour long-only window the buy-and-hold baseline is the bar to
 * beat, and hourly Solana memes mean-revert after sharp dips more reliably
 * than they trend. So this bot only buys weakness, sized and gated by each
 * symbol's own recent volatility:
 *
 *   - Dip gate: close at least max(1.5%, 2.25 x hourly realised vol) below
 *     its trailing 24h high and below its 12h mean, so the threshold widens
 *     automatically for wild symbols and tightens for quiet ones.
 *   - Stabilisation (regime) gate: the latest close must not still be
 *     falling (close >= previous close x 0.999). No catching a knife that
 *     is still accelerating down.
 *   - Ladder: first tranche 12% of equity; a second 12% tranche only if
 *     price falls a further max(1%, 2 x vol) below the average entry and
 *     stabilises again. Two tranches cap a symbol at ~24% of equity, under
 *     the 25% weight cap. At most 3 symbols held, at most 1 new entry/bar,
 *     strongest dip (drawdown / vol) first, 12h cooldown after an exit.
 *   - Exits: take profit +2.5%, stop loss -3%, time stop 36h, or a 1%
 *     trailing give-back once up at least 0.6%.
 *   - Bank rule: once equity is up 2% on starting capital and the 8-trade
 *     guardrail is already met, sell everything and stay flat.
 *   - Trade budget: hard cap well under 20 orders. Buys are only sent while
 *     orders sent + open positions stays <= 16, reserving room for exits
 *     and the end-of-window flatten. If by bar 56 fewer than 8 trades look
 *     likely, four small 3% buys (sold at bar 60) satisfy the guardrail
 *     instead of ranking below every qualifying entry.
 *
 * Deterministic: no clock, no randomness, no environment reads. Orders fill
 * at the next bar's open (latency 1); max_slippage_bps 300 tolerates a
 * normal hourly move without accepting a dislocation.
 */
import { runBars, type OrderInput } from './vendor/makefun-bars.ts';

const DIP_FLOOR = 0.015; // minimum drawdown from 24h high to consider a dip
const DIP_VOL_MULT = 2.25; // ...or this many hourly vols, whichever is larger
const TRANCHE = 0.12; // equity fraction per ladder tranche (max 2 per symbol)
const MAX_POSITIONS = 3;
const TAKE_PROFIT = 0.025;
const STOP_LOSS = 0.03;
const TIME_STOP_BARS = 36;
const COOLDOWN_BARS = 12;
const BANK_RETURN = 0.02; // bank +2% cumulative, then flat
const MIN_TRADES = 8; // guardrail: fewer trades ranks below all qualifiers
const ORDER_BUDGET = 16; // orders + open positions ceiling (hard cap 20)
const SLIPPAGE_BPS = 300;

interface Meta { entrySeq: number; peak: number; tranches: number }
const closes = new Map<string, number[]>();
const meta = new Map<string, Meta>();
const lastExit = new Map<string, number>();
let startEquity = 0n;
let ordersSent = 0;
let fillsSeen = 0;
let banked = false;
let fallbackBought = false;

function hourlyVol(h: number[]): number {
  const rets: number[] = [];
  for (let j = Math.max(1, h.length - 24); j < h.length; j++) rets.push(Math.log(h[j] / h[j - 1]));
  if (rets.length < 3) return 0.004;
  const mean = rets.reduce((a, b) => a + b, 0) / rets.length;
  const varr = rets.reduce((a, b) => a + (b - mean) * (b - mean), 0) / rets.length;
  return Math.max(0.002, Math.sqrt(varr));
}

await runBars({
  onHello(state) {
    startEquity = state.equity;
    for (const s of state.hello.symbols) closes.set(s.symbol, []);
  },
  onBatch(state, batch) {
    for (const b of batch.bars) closes.get(b.symbol)?.push(Number(BigInt(b.c)));
    for (const f of batch.fills) if (f.status === 'filled') fillsSeen++;
    if (state.warmingUp) return [];
    const seq = state.seq;
    const orders: OrderInput[] = [];
    const held = [...state.positions.keys()];
    for (const s of [...meta.keys()]) if (!state.positions.has(s)) meta.delete(s);
    if (banked) return [];

    // Bank rule: +2% banked and guardrail met -> flatten and stay flat.
    const bankAt = startEquity + (startEquity * BigInt(Math.round(BANK_RETURN * 1000))) / 1000n;
    if (fillsSeen >= MIN_TRADES && state.equity >= bankAt) {
      banked = true;
      for (const s of held) {
        orders.push({ side: 'sell', symbol: s, qty: state.positions.get(s)!.qty, max_slippage_bps: SLIPPAGE_BPS });
        ordersSent++;
      }
      return orders;
    }

    // Exits first: take profit, stop loss, time stop, trailing give-back.
    const exiting = new Set<string>();
    for (const s of held) {
      const pos = state.positions.get(s)!;
      const h = closes.get(s)!;
      const c = h[h.length - 1];
      if (!meta.has(s)) meta.set(s, { entrySeq: seq, peak: c, tranches: 1 });
      const m = meta.get(s)!;
      m.peak = Math.max(m.peak, c);
      const ret = Number(state.value(s, pos.qty)) / Number(pos.cost) - 1;
      const trail = ret >= 0.006 && c < m.peak * 0.99;
      if (ret >= TAKE_PROFIT || ret <= -STOP_LOSS || seq - m.entrySeq >= TIME_STOP_BARS || trail) {
        orders.push({ side: 'sell', symbol: s, qty: pos.qty, max_slippage_bps: SLIPPAGE_BPS });
        ordersSent++;
        exiting.add(s);
        lastExit.set(s, seq);
      }
    }

    let cashLeft = state.cash;
    const buy = (s: string, frac: number): boolean => {
      if (ordersSent + held.length >= ORDER_BUDGET) return false;
      const room = state.weightRoom(s);
      let amt = (state.equity * BigInt(Math.round(frac * 1000))) / 1000n;
      if (amt > room) amt = room;
      if (amt > cashLeft) amt = cashLeft;
      if (amt < BigInt(state.hello.fees.min_notional_quote_units)) return false;
      orders.push({ side: 'buy', symbol: s, notional_quote_units: amt, max_slippage_bps: SLIPPAGE_BPS });
      ordersSent++;
      cashLeft -= amt;
      return true;
    };

    // Ladder second tranches: deeper dip below average entry, stabilised.
    for (const s of held) {
      if (exiting.has(s)) continue;
      const m = meta.get(s);
      if (!m || m.tranches >= 2) continue;
      const h = closes.get(s)!;
      if (h.length < 8) continue;
      const pos = state.positions.get(s)!;
      const avgEntry = Number(pos.cost) / Number(state.value(s, pos.qty)) * h[h.length - 1];
      const vol = hourlyVol(h);
      const deeper = h[h.length - 1] <= avgEntry * (1 - Math.max(0.01, 2 * vol));
      const stable = h[h.length - 1] >= h[h.length - 2] * 0.999;
      if (deeper && stable && buy(s, TRANCHE)) m.tranches++;
    }

    // New dip entries: strongest vol-scaled drawdown first, one per bar.
    const openCount = held.length - exiting.size;
    if (openCount < MAX_POSITIONS) {
      const cands: { s: string; score: number }[] = [];
      for (const { symbol: s } of state.hello.symbols) {
        if (state.positions.has(s)) continue;
        if (seq - (lastExit.get(s) ?? -999) < COOLDOWN_BARS) continue;
        const h = closes.get(s)!;
        if (h.length < 8) continue;
        const vol = hourlyVol(h);
        const hi = Math.max(...h.slice(-24));
        const dd = 1 - h[h.length - 1] / hi;
        const mean12 = h.slice(-12).reduce((a, b) => a + b, 0) / Math.min(12, h.length);
        const stable = h[h.length - 1] >= h[h.length - 2] * 0.999;
        if (dd >= Math.max(DIP_FLOOR, DIP_VOL_MULT * vol) && h[h.length - 1] < mean12 && stable) {
          cands.push({ s, score: dd / vol });
        }
      }
      cands.sort((a, b) => b.score - a.score);
      if (cands.length > 0 && buy(cands[0].s, TRANCHE)) {
        const h = closes.get(cands[0].s)!;
        meta.set(cands[0].s, { entrySeq: seq, peak: h[h.length - 1], tranches: 1 });
      }
    }

    // Guardrail fallback: guarantee the 8-trade minimum late in the window.
    if (seq === 56 && !fallbackBought && fillsSeen + ordersSent < MIN_TRADES && held.length === 0) {
      fallbackBought = true;
      const ranked = state.hello.symbols.map(({ symbol: s }) => {
        const h = closes.get(s)!;
        return { s, r: h.length > 24 ? h[h.length - 1] / h[h.length - 25] : 0 };
      }).sort((a, b) => b.r - a.r);
      for (const { s } of ranked.slice(0, 4)) buy(s, 0.03);
    }
    if (seq === 60 && fallbackBought && fillsSeen < MIN_TRADES) {
      for (const s of held) {
        if (exiting.has(s)) continue;
        orders.push({ side: 'sell', symbol: s, qty: state.positions.get(s)!.qty, max_slippage_bps: SLIPPAGE_BPS });
        ordersSent++;
      }
    }
    return orders;
  },
});
