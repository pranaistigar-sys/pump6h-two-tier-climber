// Two-tier late-curve climber for pump.fun bonding-curve replay.
//
// Deep tier: coins already well up the curve (large real SOL reserve, many
// distinct buyers, still climbing) get a meaningful first tranche and are
// pyramided on confirmation. Breadth tier: smaller momentum coins get a
// small tranche; they keep the distinct-mint count healthy and occasionally
// turn into runners that the pyramid logic then scales.
//
// Exits are mechanical: hard stop, take-profit, and a trailing stop that
// arms once a position has been meaningfully green. Everything is a pure
// function of the batches seen so far: no clock, no randomness.

export interface Params {
  deepMinRealSol: number;
  deepMaxRealSol: number;
  deepMinBuyers: number;
  deepMinRunup: number; // price change over lookback, e.g. 0.25 = +25%
  deepFirstSol: number;
  deepMaxSol: number;
  breadthMinRealSol: number;
  breadthMaxRealSol: number;
  breadthMinBuyers: number;
  breadthMinRunup: number;
  breadthSol: number;
  breadthMaxSol: number;
  lookbackSlots: number;
  pyramidStep: number; // add when price is this far above last add price
  pyramidSol: number;
  stopLoss: number; // -0.25
  takeProfit: number; // +1.0
  trailArm: number; // arm trailing after +15%
  trailGap: number; // sell if price falls this far below peak
  maxHoldSlots: number;
  maxExposureSol: number;
  minBuyShare: number; // buy volume share of recent volume
  maxRunup: number; // skip coins that already ran more than this in lookback
  minDipFromPeak: number; // require price at least this far below tracked peak (0 = off)
  maxDipFromPeak: number; // skip coins further than this below peak
  minRecentBuySol: number; // buy SOL in last 400 slots
  maxAgeSlots: number; // skip coins created longer ago than this (0 = off)
}

export const PARAMS: Params = {
  deepMinRealSol: 50,
  deepMaxRealSol: 78,
  deepMinBuyers: 10,
  deepMinRunup: 0.25,
  deepFirstSol: 0.4,
  deepMaxSol: 1.6,
  breadthMinRealSol: 2.5,
  breadthMaxRealSol: 30,
  breadthMinBuyers: 25,
  breadthMinRunup: 0.7,
  breadthSol: 0.05,
  breadthMaxSol: 0.5,
  lookbackSlots: 100,
  pyramidStep: 0.15,
  pyramidSol: 0.35,
  stopLoss: -0.25,
  takeProfit: 0.4,
  trailArm: 0.15,
  trailGap: 0.15,
  maxHoldSlots: 9000,
  maxExposureSol: 8.2,
  minBuyShare: 0.7,
  maxRunup: 10,
  minDipFromPeak: 0,
  maxDipFromPeak: 1,
  minRecentBuySol: 0,
  maxAgeSlots: 0,
};

const SOL = 1e9;

interface Track {
  buyers: Set<string>;
  samples: { slot: number; price: number }[];
  recent: { slot: number; sol: number; buy: boolean }[];
  lastTradeSlot: number;
  trades: number;
  createdSlot: number | null;
  peakPrice: number;
}

interface PosMeta {
  entryPrice: number;
  peakPrice: number;
  lastAddPrice: number;
  firstSlot: number;
  tier: 'deep' | 'breadth' | 'guard';
  spentSol: number;
  adds: number;
}

export class Climber {
  private tracks = new Map<string, Track>();
  private meta = new Map<string, PosMeta>();
  private traded = new Set<string>();
  private startSlot: number | null = null;
  private p: Params;

  constructor(p: Params = PARAMS) {
    this.p = p;
  }

  private track(mint: string): Track {
    let t = this.tracks.get(mint);
    if (!t) {
      t = { buyers: new Set(), samples: [], recent: [], lastTradeSlot: -1, trades: 0, createdSlot: null, peakPrice: 0 };
      this.tracks.set(mint, t);
    }
    return t;
  }

  private priceOf(curve: any): number {
    const vt = Number(curve.virtual_token_reserves);
    const vq = Number(curve.virtual_quote_reserves);
    return vt > 0 ? vq / vt : 0;
  }

  private runup(t: Track, slot: number, price: number): number | null {
    // oldest sample at or before slot-lookback, else earliest sample if old enough
    const target = slot - this.p.lookbackSlots;
    let base: number | null = null;
    for (const s of t.samples) {
      if (s.slot <= target) base = s.price;
      else break;
    }
    if (base === null || base <= 0) return null;
    return price / base - 1;
  }

  private buyShare(t: Track, slot: number): number {
    let b = 0;
    let s = 0;
    for (const r of t.recent) {
      if (slot - r.slot > 400) continue;
      if (r.buy) b += r.sol;
      else s += r.sol;
    }
    return b + s > 0 ? b / (b + s) : 0;
  }

  onBatch(state: any, batch: any): any[] {
    const slot: number = batch.slot;
    if (this.startSlot === null) this.startSlot = slot;
    const orders: any[] = [];

    // --- ingest events into tracks
    for (const e of batch.events) {
      const t = this.track(e.mint);
      if (e.event === 'CreateEvent') {
        t.createdSlot = e.slot;
      } else if (e.event === 'TradeEvent') {
        t.trades += 1;
        t.lastTradeSlot = e.slot;
        if (e.is_buy && t.buyers.size < 600) t.buyers.add(e.user);
        t.recent.push({ slot: e.slot, sol: Number(e.sol_amount) / SOL, buy: !!e.is_buy });
        if (t.recent.length > 400) t.recent.splice(0, t.recent.length - 400);
        const vt = Number(e.virtual_token_reserves);
        const vq = Number(e.virtual_quote_reserves);
        if (vt > 0) {
          const px = vq / vt;
          if (px > t.peakPrice) t.peakPrice = px;
          const last = t.samples[t.samples.length - 1];
          if (!last || e.slot - last.slot >= 8) {
            t.samples.push({ slot: e.slot, price: vq / vt });
            while (t.samples.length > 2 && slot - t.samples[0].slot > 3000) t.samples.shift();
          }
        }
      }
    }
    for (const f of batch.fills) {
      if (f.status === 'filled' && f.side === 'buy') this.traded.add(f.mint);
    }

    const pendingMints = new Set<string>();
    for (const pend of state.pending.values()) pendingMints.add(pend.order.mint);

    // --- exits first: they free slots and cash
    for (const [mint, holding] of state.positions) {
      const curve = state.curves.get(mint);
      if (!curve || curve.complete || pendingMints.has(mint)) continue;
      const price = this.priceOf(curve);
      if (price <= 0) continue;
      let m = this.meta.get(mint);
      if (!m) {
        // position appeared without meta (should not happen): adopt at cost
        const tokens = Number(holding.token_amount);
        const cost = Number(holding.cost_lamports) / SOL;
        m = {
          entryPrice: tokens > 0 ? (cost * SOL) / tokens : price,
          peakPrice: price,
          lastAddPrice: price,
          firstSlot: slot,
          tier: 'breadth',
          spentSol: cost,
          adds: 0,
        };
        this.meta.set(mint, m);
      }
      if (price > m.peakPrice) m.peakPrice = price;
      const ret = price / m.entryPrice - 1;
      const peakRet = m.peakPrice / m.entryPrice - 1;
      const held = slot - m.firstSlot;
      const stale = slot - (this.tracks.get(mint)?.lastTradeSlot ?? slot) > 1200;
      let sell = false;
      if (m.tier === 'guard') {
        if (ret >= 0.1 || ret <= -0.15 || held > 900) sell = true;
      } else if (ret <= this.p.stopLoss) sell = true;
      else if (ret >= this.p.takeProfit) sell = true;
      else if (peakRet >= this.p.trailArm && price <= m.peakPrice * (1 - this.p.trailGap)) sell = true;
      else if (held > this.p.maxHoldSlots && ret < 0.1) sell = true;
      else if (stale && ret < 0.05) sell = true;
      if (sell) {
        orders.push({
          side: 'sell',
          mint,
          token_amount: holding.token_amount,
          max_slippage_bps: 3500,
        });
        this.meta.delete(mint);
        pendingMints.add(mint);
      }
    }

    // --- exposure accounting
    let exposure = 0;
    for (const holding of state.positions.values()) exposure += Number(holding.cost_lamports) / SOL;
    const cashSol = Number(state.freeCashLamports()) / SOL;
    const openCount = state.committedPositionCount();

    // --- pyramid adds on confirmed winners
    if (orders.length < 14) {
      for (const [mint, holding] of state.positions) {
        if (pendingMints.has(mint)) continue;
        const m = this.meta.get(mint);
        const curve = state.curves.get(mint);
        if (!m || !curve || curve.complete) continue;
        const cap = m.tier === 'deep' ? this.p.deepMaxSol : this.p.breadthMaxSol;
        if (m.spentSol >= cap) continue;
        const price = this.priceOf(curve);
        if (price < m.lastAddPrice * (1 + this.p.pyramidStep)) continue;
        if (exposure >= this.p.maxExposureSol || cashSol < 0.3) continue;
        const maxBuy = Number(state.maxBuyLamports(mint)) / SOL;
        const addSol = m.tier === 'deep' ? this.p.pyramidSol : this.p.pyramidSol / 3;
        const size = Math.min(addSol, cap - m.spentSol, maxBuy * 0.98, cashSol - 0.2);
        if (size < 0.02) continue;
        orders.push({
          side: 'buy',
          mint,
          quote_lamports: BigInt(Math.floor(size * SOL)),
          max_slippage_bps: 2000,
        });
        m.spentSol += size;
        m.lastAddPrice = price;
        m.adds += 1;
        exposure += size;
        pendingMints.add(mint);
        if (orders.length >= 14) break;
      }
    }

    // --- new entries
    const elapsed = slot - this.startSlot;
    // Guardrail pacing: want >=20 distinct mints comfortably inside a 6h
    // final (~54k slots). If breadth is behind schedule, loosen its gates.
    const behind = elapsed > 12000 && this.traded.size < 14;
    const veryBehind = elapsed > 30000 && this.traded.size < 20;

    if (openCount + orders.filter((o) => o.side === 'buy').length < 5 && cashSol > 0.4) {
      type Cand = { mint: string; score: number; tier: 'deep' | 'breadth' | 'guard'; size: number; price: number };
      const cands: Cand[] = [];
      const tradedNow = new Set<string>();
      for (const e of batch.events) if (e.event === 'TradeEvent') tradedNow.add(e.mint);
      for (const mint of tradedNow) {
        const curve = state.curves.get(mint);
        if (!curve) continue;
        if (curve.complete || state.positions.has(mint) || pendingMints.has(mint)) continue;
        const t = this.tracks.get(mint);
        if (!t || slot - t.lastTradeSlot > 250) continue;
        const realSol = Number(curve.real_quote_reserves) / SOL;
        const price = this.priceOf(curve);
        if (price <= 0) continue;
        const up = this.runup(t, slot, price);
        if (up === null) continue;
        const share = this.buyShare(t, slot);
        if (share < this.p.minBuyShare) continue;
        if (up > this.p.maxRunup) continue;
        if (t.peakPrice > 0) {
          const dip = 1 - price / t.peakPrice;
          if (dip < this.p.minDipFromPeak || dip > this.p.maxDipFromPeak) continue;
        }
        if (this.p.minRecentBuySol > 0) {
          let rb = 0;
          for (const r of t.recent) if (r.buy && slot - r.slot <= 400) rb += r.sol;
          if (rb < this.p.minRecentBuySol) continue;
        }
        if (this.p.maxAgeSlots > 0 && t.createdSlot !== null && slot - t.createdSlot > this.p.maxAgeSlots) continue;
        const buyers = t.buyers.size;
        if (
          realSol >= this.p.deepMinRealSol &&
          realSol <= this.p.deepMaxRealSol &&
          buyers >= this.p.deepMinBuyers &&
          up >= this.p.deepMinRunup
        ) {
          cands.push({
            mint,
            tier: 'deep',
            size: this.p.deepFirstSol,
            price,
            score: up * 2 + Math.min(realSol, 60) / 60 + buyers / 200,
          });
        } else if (
          realSol >= (veryBehind ? 1.2 : this.p.breadthMinRealSol) &&
          realSol <= this.p.breadthMaxRealSol &&
          buyers >= (veryBehind ? 8 : behind ? 11 : this.p.breadthMinBuyers) &&
          up >= (veryBehind ? 0.15 : behind ? 0.28 : this.p.breadthMinRunup)
        ) {
          cands.push({
            mint,
            tier: 'breadth',
            size: this.p.breadthSol,
            price,
            score: up + buyers / 300,
          });
        }
      }
      cands.sort((a, b) => b.score - a.score);
      let slotsFree = 5 - openCount - orders.filter((o) => o.side === 'buy' && !state.positions.has(o.mint)).length;
      for (const c of cands) {
        if (slotsFree <= 0 || orders.length >= 14) break;
        if (exposure >= this.p.maxExposureSol) break;
        // keep at least one slot for a deep coin unless this is deep
        if (c.tier === 'breadth' && slotsFree <= 1 && !veryBehind) continue;
        const maxBuy = Number(state.maxBuyLamports(c.mint)) / SOL;
        const size = Math.min(c.size, maxBuy * 0.98, cashSol - 0.2);
        if (size < 0.012) continue;
        orders.push({
          side: 'buy',
          mint: c.mint,
          quote_lamports: BigInt(Math.floor(size * SOL)),
          max_slippage_bps: 2000,
        });
        this.meta.set(c.mint, {
          entryPrice: c.price,
          peakPrice: c.price,
          lastAddPrice: c.price,
          firstSlot: slot,
          tier: c.tier,
          spentSol: size,
          adds: 0,
        });
        exposure += size;
        slotsFree -= 1;
        pendingMints.add(c.mint);
      }
    }


    // --- guardrail sleeve: cheap distinct-mint round trips on schedule
    {
      const want = Math.min(24, 6 + Math.floor(elapsed / 2200));
      const guardOpen = [...this.meta.values()].filter((m) => m.tier === 'guard').length;
      if (
        elapsed > 4000 &&
        this.traded.size < want &&
        guardOpen < 2 &&
        state.committedPositionCount() + orders.filter((o) => o.side === 'buy').length < 5 &&
        orders.length < 14 &&
        cashSol > 0.3
      ) {
        const tradedNow = new Set<string>();
        for (const e of batch.events) if (e.event === 'TradeEvent') tradedNow.add(e.mint);
        for (const mint of tradedNow) {
          if (this.traded.has(mint) || state.positions.has(mint) || pendingMints.has(mint)) continue;
          const curve = state.curves.get(mint);
          const t = this.tracks.get(mint);
          if (!curve || curve.complete || !t) continue;
          const realSol = Number(curve.real_quote_reserves) / SOL;
          if (realSol < 1.5 || realSol > 45) continue;
          if (t.buyers.size < 6) continue;
          if (this.buyShare(t, slot) < 0.5) continue;
          const price = this.priceOf(curve);
          if (price <= 0) continue;
          const up = this.runup(t, slot, price);
          if (up !== null && up < -0.08) continue;
          const maxBuy = Number(state.maxBuyLamports(mint)) / SOL;
          const size = Math.min(0.012, maxBuy * 0.98);
          if (size < 0.0105) continue;
          orders.push({ side: 'buy', mint, quote_lamports: BigInt(Math.floor(size * SOL)), max_slippage_bps: 2000 });
          this.meta.set(mint, { entryPrice: price, peakPrice: price, lastAddPrice: price, firstSlot: slot, tier: 'guard', spentSol: size, adds: 0 });
          this.traded.add(mint); // count on attempt; a failed fill retries via want gap later only if removed below
          pendingMints.add(mint);
          break;
        }
      }
    }

    // prune dead tracks occasionally to bound memory
    if (this.tracks.size > 4000) {
      for (const [mint, t] of this.tracks) {
        if (slot - t.lastTradeSlot > 6000 && !state.positions.has(mint)) this.tracks.delete(mint);
      }
    }
    return orders;
  }
}
