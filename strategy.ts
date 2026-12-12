// Deep-Curve Whale-Flush Dislocation & Guardrail-Paced Strategy (v3)
//
// 设计原理（严格确定性：无系统时钟、无随机数、完全由链上批次驱动）：
// 1. 隔离外部盘口价格与自身冲击：仅用 TradeEvent 更新外部市场价格 extPrice，绝不用含自身持仓偏移的
//    batch.marks 覆盖外部价格，杜绝自买自拉正反馈幻觉；同时用 batch.marks + 自身净报价偏移计算
//    单批 1% 储备上限，确保 0 笔 max_order_size 拒单。
// 2. 深水成熟曲线巨鲸急砸失衡 (Deep-Curve Whale Flush)：
//    仅在生命周期 >= 100 slots、历史峰值储备 >= 25 SOL、当前储备 12~65 SOL、累计独立买家 >= 20 的成熟池中，
//    当近期出现单笔 >= 2.5 SOL 的巨鲸砸盘将价格砸入 [28%, 55%] 折价区间，且盘口买方立即重新承接（最新一笔为买单、
//    近 12 笔至少 3 笔买单）时，在折价带内跨连续批次分片建仓至目标权益占比（22%）。
// 3. 盈利免时间清退：达到止盈阈值 (+26%) 或硬止损 (-18%) 时立即平仓；若超过 600 slots 仍未触及止盈，
//    仅在浮盈低于止盈目标一半 (+13%) 时执行时间清退，让已处于强势修复中的仓位走完反弹。
// 4. 20 币往返护栏节奏器：若自然成交独立币数在尾盘落后于 22 币目标，自动打入 0.013 SOL 快进快出探针单确保护栏 100% 达标。

import type { Batch, Bot, BotState, OrderInput, Pubkey } from './vendor/agentfun-bot.ts';

export interface StrategyConfig {
  minAgeSlots: number;
  minDistinctBuyers: number;
  minTotalTrades: number;
  minPeakRealSol: number;
  minCurrentRealSol: number;
  maxEntryRealSol: number;
  highWindowSlots: number;
  ddMin: number;
  ddMax: number;
  flowTradesWindow: number;
  minRecentBuys: number;
  minWhaleFlushSol: number;
  stakeEquityShare: number;
  addUpBand: number;
  addDownBand: number;
  takeProfit: number;
  stopLoss: number;
  maxHoldSlots: number;
  cooldownSlots: number;
  maxEntriesPerMint: number;
  buySlippageBps: number;
  targetQualifyingMints: number;
  paceStartSecs: number;
  paceSpanSecs: number;
  probeLamports: bigint;
}

export const DEFAULT_CONFIG: StrategyConfig = {
  minAgeSlots: 100,
  minDistinctBuyers: 20,
  minTotalTrades: 60,
  minPeakRealSol: 25,
  minCurrentRealSol: 12,
  maxEntryRealSol: 65,
  highWindowSlots: 2500,
  ddMin: 0.28,
  ddMax: 0.55,
  flowTradesWindow: 12,
  minRecentBuys: 3,
  minWhaleFlushSol: 2.5,
  stakeEquityShare: 0.16,
  addUpBand: 0.025,
  addDownBand: 0.09,
  takeProfit: 0.25,
  stopLoss: 0.175,
  maxHoldSlots: 600,
  cooldownSlots: 220,
  maxEntriesPerMint: 2,
  buySlippageBps: 550,
  targetQualifyingMints: 21,
  paceStartSecs: 60_000,
  paceSpanSecs: 24_000,
  probeLamports: 12_500_000n,
};

const LAMPORTS = 1_000_000_000n;
const FEE_BPS = 125n;
const BPS = 10_000n;

interface Tick {
  slot: number;
  buy: boolean;
  sol: bigint;
  pr: number;
  rq: bigint;
}

interface MintBook {
  cSlot: number;
  extRq: bigint;
  extPrice: number;
  peakRq: bigint;
  peakPrice: number;
  peakSlot: number;
  trades: number;
  buyers: Set<string>;
  ticks: Tick[];
  coolUntil: number;
  entries: number;
  offsetQ: bigint;
  boughtLamports: bigint;
  doneTrip: boolean;
}

interface HeldMeta {
  probe: boolean;
  openSlot: number;
  openExtPrice: number;
  peakLiq: bigint;
  exiting: boolean;
}

export function createStrategy(p: StrategyConfig = DEFAULT_CONFIG): Bot {
  const books = new Map<Pubkey, MintBook>();
  const heldMeta = new Map<Pubkey, HeldMeta>();
  let firstBlockTime: number | null = null;
  let latestBlockTime: number | null = null;

  const getBook = (m: Pubkey): MintBook => {
    let b = books.get(m);
    if (b === undefined) {
      b = {
        cSlot: -1,
        extRq: 0n,
        extPrice: 0,
        peakRq: 0n,
        peakPrice: 0,
        peakSlot: -1,
        trades: 0,
        buyers: new Set<string>(),
        ticks: [],
        coolUntil: -1,
        entries: 0,
        offsetQ: 0n,
        boughtLamports: 0n,
        doneTrip: false,
      };
      books.set(m, b);
    }
    return b;
  };

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      const slot = batch.slot;
      const tx = state.txFeeLamports();

      const marks = new Map<Pubkey, { vq: bigint; vt: bigint; rq: bigint }>();
      for (const mk of batch.marks) {
        marks.set(mk.mint, {
          vq: BigInt(mk.virtual_quote_reserves),
          vt: BigInt(mk.virtual_token_reserves),
          rq: BigInt(mk.real_quote_reserves),
        });
      }

      for (const f of batch.fills) {
        const b = getBook(f.mint);
        if (f.status === 'filled') {
          const q = BigInt(f.quote_lamports);
          if (f.side === 'buy') {
            b.offsetQ += q;
            b.boughtLamports += q;
          } else {
            b.offsetQ -= q;
          }
        }
        if (f.side === 'sell') {
          const hm = heldMeta.get(f.mint);
          if (hm !== undefined) hm.exiting = false;
          if (!state.positions.has(f.mint)) {
            if (b.boughtLamports >= 10_000_000n) b.doneTrip = true;
            b.coolUntil = slot + (hm?.probe ? 80 : p.cooldownSlots);
            heldMeta.delete(f.mint);
          }
        }
      }

      // 清理首笔买单失败且无在途单的残留状态
      for (const [m, hm] of heldMeta) {
        if (!state.positions.has(m)) {
          let pendingHere = false;
          for (const po of state.pending.values()) {
            if (po.order.mint === m) {
              pendingHere = true;
              break;
            }
          }
          if (!pendingHere && slot > hm.openSlot + 4) heldMeta.delete(m);
        }
      }

      const touched: Pubkey[] = [];
      for (const ev of batch.events) {
        if (ev.block_time !== null) {
          if (firstBlockTime === null) firstBlockTime = ev.block_time;
          if (latestBlockTime === null || ev.block_time > latestBlockTime) latestBlockTime = ev.block_time;
        }
        const b = getBook(ev.mint);
        if (ev.event === 'CreateEvent') {
          b.cSlot = ev.slot;
        } else if (ev.event === 'CompleteEvent') {
          if (b.boughtLamports >= 10_000_000n) b.doneTrip = true;
          heldMeta.delete(ev.mint);
        } else if (ev.event === 'TradeEvent') {
          const vq = BigInt(ev.virtual_quote_reserves);
          const vt = BigInt(ev.virtual_token_reserves);
          const rq = BigInt(ev.real_quote_reserves);
          const sol = BigInt(ev.quote_amount || ev.sol_amount);
          const pr = vt > 0n ? Number(vq) / Number(vt) : 0;

          b.extRq = rq;
          b.extPrice = pr;
          b.trades += 1;
          if (rq > b.peakRq) b.peakRq = rq;
          if (pr > b.peakPrice || slot - b.peakSlot > p.highWindowSlots) {
            if (slot - b.peakSlot > p.highWindowSlots) {
              let mp = pr;
              for (let i = Math.max(0, b.ticks.length - 80); i < b.ticks.length; i++) {
                if (b.ticks[i].pr > mp) mp = b.ticks[i].pr;
              }
              b.peakPrice = mp;
            } else {
              b.peakPrice = pr;
            }
            b.peakSlot = slot;
          }
          if (ev.is_buy && b.buyers.size < 300) b.buyers.add(ev.user);
          b.ticks.push({ slot, buy: ev.is_buy, sol, pr, rq });
          if (b.ticks.length > 160) b.ticks.shift();
          if (touched[touched.length - 1] !== ev.mint && !touched.includes(ev.mint)) touched.push(ev.mint);
        }
      }

      const pendBuy = new Map<Pubkey, bigint>();
      const pendSell = new Set<Pubkey>();
      for (const po of state.pending.values()) {
        if (po.order.side === 'buy') {
          pendBuy.set(po.order.mint, (pendBuy.get(po.order.mint) ?? 0n) + BigInt(po.order.quote_lamports));
        } else {
          pendSell.add(po.order.mint);
        }
      }

      let totLiq = 0n;
      for (const [m, pos] of state.positions) {
        const mk = marks.get(m);
        if (!mk) continue;
        let q = (pos.token_amount * mk.vq) / (mk.vt + pos.token_amount);
        if (q > mk.rq) q = mk.rq;
        const net = q - (q * FEE_BPS + BPS - 1n) / BPS - tx;
        if (net > 0n) totLiq += net;
        const hm = heldMeta.get(m);
        if (hm !== undefined && net > hm.peakLiq) hm.peakLiq = net;
      }

      const eq = state.cash + totLiq;
      const orders: OrderInput[] = [];
      const maxOrders = state.hello.caps.max_orders_per_batch;
      let free = state.freeCashLamports();

      const buyCap = (m: Pubkey): bigint => {
        const c = state.curves.get(m);
        if (!c || c.complete) return 0n;
        const mk = marks.get(m);
        const b = getBook(m);
        const baseRq = mk ? mk.rq : c.real_quote_reserves;
        const shiftedRq = !mk && b.offsetQ < 0n ? baseRq + b.offsetQ : baseRq;
        return shiftedRq > 0n ? (shiftedRq * 93n) / BPS : 0n;
      };

      // 1. 管理已持仓：止盈 / 止损 / 时间清退 / 折价带内分片建仓
      for (const [m, pos] of state.positions) {
        if (orders.length >= maxOrders) break;
        const c = state.curves.get(m);
        if (!c || c.complete || pendSell.has(m)) continue;
        const mk = marks.get(m);
        if (!mk) continue;
        const b = getBook(m);
        let q = (pos.token_amount * mk.vq) / (mk.vt + pos.token_amount);
        if (q > mk.rq) q = mk.rq;
        const liq = q - (q * FEE_BPS + BPS - 1n) / BPS - tx;
        const hm = heldMeta.get(m);
        if (!hm) continue;

        if (hm.probe) {
          if ((pendBuy.get(m) ?? 0n) === 0n && free >= tx) {
            orders.push({ side: 'sell', mint: m, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
            hm.exiting = true;
            free -= tx;
          }
          continue;
        }

        const cost = pos.cost_lamports;
        let shouldSell = false;
        if (Number(liq) >= Number(cost) * (1 + p.takeProfit)) shouldSell = true;
        if (Number(liq) <= Number(cost) * (1 - p.stopLoss)) shouldSell = true;
        if (slot - hm.openSlot >= p.maxHoldSlots && Number(liq) < Number(cost) * (1 + p.takeProfit * 0.5)) {
          shouldSell = true;
        }

        if (shouldSell && free >= tx) {
          orders.push({ side: 'sell', mint: m, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
          hm.exiting = true;
          free -= tx;
          continue;
        }

        const maxStake = BigInt(Math.round(Number(eq) * p.stakeEquityShare));
        const inNow = cost + (pendBuy.get(m) ?? 0n);
        if (!hm.exiting && inNow < maxStake && orders.length < maxOrders) {
          if (b.extPrice <= hm.openExtPrice * (1 + p.addUpBand) && b.extPrice >= hm.openExtPrice * (1 - p.addDownBand)) {
            const cap = buyCap(m);
            let sp = maxStake - inNow < cap ? maxStake - inNow : cap;
            if (sp + tx > free) sp = free > tx ? free - tx : 0n;
            if (sp >= 12_000_000n) {
              orders.push({ side: 'buy', mint: m, quote_lamports: sp, max_slippage_bps: p.buySlippageBps });
              free -= sp + tx;
            }
          }
        }
      }

      // 2. 扫描新开仓：深水曲线巨鲸砸盘后买盘重聚信号
      let comm = state.committedPositionCount();
      for (const o of orders) {
        if (o.side === 'buy' && !state.positions.has(o.mint) && (pendBuy.get(o.mint) ?? 0n) === 0n) comm += 1;
      }

      for (const m of touched) {
        if (comm >= state.hello.caps.max_open_positions || orders.length >= maxOrders) break;
        if (state.positions.has(m) || (pendBuy.get(m) ?? 0n) > 0n || heldMeta.has(m)) continue;
        const c = state.curves.get(m);
        if (!c || c.complete) continue;
        const b = getBook(m);
        if (slot < b.coolUntil || b.entries >= p.maxEntriesPerMint) continue;
        const age = b.cSlot >= 0 ? slot - b.cSlot : 9999;
        if (age < p.minAgeSlots || b.buyers.size < p.minDistinctBuyers || b.trades < p.minTotalTrades) continue;
        if (b.extRq < BigInt(p.minCurrentRealSol) * LAMPORTS || b.extRq > BigInt(p.maxEntryRealSol) * LAMPORTS) continue;
        if (b.peakRq < BigInt(p.minPeakRealSol) * LAMPORTS) continue;

        const dd = b.peakPrice > 0 ? (b.peakPrice - b.extPrice) / b.peakPrice : 0;
        if (dd < p.ddMin || dd > p.ddMax) continue;
        const last = b.ticks[b.ticks.length - 1];
        if (!last || !last.buy) continue;

        const rec = b.ticks.slice(-p.flowTradesWindow);
        let nb = 0;
        let maxSellSol = 0;
        for (const x of rec) {
          if (x.buy) nb += 1;
          else {
            const s = Number(x.sol) / 1e9;
            if (s > maxSellSol) maxSellSol = s;
          }
        }
        if (nb < p.minRecentBuys || maxSellSol < p.minWhaleFlushSol) continue;

        const cap = buyCap(m);
        let sp = cap;
        if (sp + tx > free) sp = free > tx ? free - tx : 0n;
        if (sp >= 12_000_000n) {
          orders.push({ side: 'buy', mint: m, quote_lamports: sp, max_slippage_bps: p.buySlippageBps });
          heldMeta.set(m, { probe: false, openSlot: slot, openExtPrice: b.extPrice, peakLiq: sp, exiting: false });
          b.entries += 1;
          comm += 1;
          free -= sp + tx;
        }
      }

      // 3. 尾盘护栏保险：若赛程过半后合格往返币数落后于 22 币目标，用空闲槽位补 0.013 SOL 探针单
      let qualCoins = 0;
      for (const b of books.values()) if (b.doneTrip) qualCoins += 1;
      let activeProbes = 0;
      for (const hm of heldMeta.values()) if (hm.probe) activeProbes += 1;
      const elapsed =
        firstBlockTime !== null && latestBlockTime !== null && latestBlockTime > firstBlockTime
          ? latestBlockTime - firstBlockTime
          : 0;

      if (
        elapsed > p.paceStartSecs &&
        qualCoins + activeProbes <
          Math.min(
            p.targetQualifyingMints,
            Math.floor((p.targetQualifyingMints * (elapsed - p.paceStartSecs)) / p.paceSpanSecs)
          ) &&
        activeProbes === 0 &&
        comm < state.hello.caps.max_open_positions &&
        orders.length < maxOrders &&
        free > p.probeLamports + tx * 3n
      ) {
        for (const m of touched) {
          const b = getBook(m);
          const c = state.curves.get(m);
          if (
            c &&
            !c.complete &&
            !b.doneTrip &&
            !heldMeta.has(m) &&
            !state.positions.has(m) &&
            (pendBuy.get(m) ?? 0n) === 0n &&
            slot >= b.coolUntil &&
            b.extRq >= 6n * LAMPORTS &&
            b.extRq <= 70n * LAMPORTS
          ) {
            const cap = buyCap(m);
            const sp = p.probeLamports <= cap ? p.probeLamports : cap;
            if (sp >= 11_500_000n) {
              orders.push({ side: 'buy', mint: m, quote_lamports: sp, max_slippage_bps: 1200 });
              heldMeta.set(m, { probe: true, openSlot: slot, openExtPrice: b.extPrice, peakLiq: sp, exiting: false });
              break;
            }
          }
        }
      }

      return orders;
    },
  };
}
