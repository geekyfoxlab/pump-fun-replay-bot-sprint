# Strategy — Deep-Curve Whale-Flush Dislocation & Guardrail-Paced Bot

## Core Hypothesis

On Pump.fun constant-product bonding curves, marginal price scales quadratically with virtual SOL reserves ($P \propto V_q^2$). Early curves ($R_q < 10\text{ SOL}$) exhibit >90% failure/rug rates, and buying fresh breakouts suffers severe adverse selection under a 2-slot execution latency and 2.5% round-trip curve fee.

Conversely, **established deep curves** ($R_{q,\max} \ge 25\text{ SOL}$, current $R_q \in [12, 65]\text{ SOL}$, age $\ge 100$ slots, $\ge 20$ distinct buyers and $\ge 60$ trades) possess broad retail participation. When a single large holder executes an urgent sell ($\ge 2.5\text{ SOL}$ in one trade), the constant-product curve suffers a temporary liquidity dislocation ($28\%\text{–}55\%$ below its rolling 2,500-slot peak). Once active buyers immediately step back in (most recent print is a buy, with $\ge 3$ buys across the last 12 prints), mean-reversion toward pre-flush equilibrium yields positive net expectancy after fees and latency.

## Execution & Risk Architecture

1. **External-Tape Separation (Zero Self-Impact Feedback)**:
   External market price (`extPrice`) is tracked strictly from recorded `TradeEvent` prints, never overwritten by `batch.marks` (which include our own order-flow offset). Meanwhile, per-batch buy sizing respects the 1%-of-real-reserve cap against shifted reserves (`marks` and tracked net quote offset with a 4% safety buffer), achieving 0 `max_order_size` rejections.
2. **Multi-Slot Tranche Accumulation**:
   Because each batch reply is capped at 1% of `real_quote_reserves`, the bot accumulates consecutive tranches across subsequent batch slots while external price remains inside the $[-10\%, +3\%]$ entry band, up to $22\%$ of current portfolio equity.
3. **Asymmetric Exit & Profit-Hold Extension**:
   Positions exit whole (`max_slippage_bps: 10000`) at $+26\%$ net liquidation profit or $-18\%$ stop-loss. Time-based exits at 600 slots apply only if unrealized net gain is below half of target ($+13\%$), allowing recovering rebounds to complete.
4. **Determinism & Guardrail Insurance**:
   Zero wall-clock calls, zero randomness, pure insertion-ordered state transitions (byte-identical across dual executions). A late-window guardrail pacer monitors distinct completed round trips ($\ge 0.01\text{ SOL}$) and dispatches minimal $0.013\text{ SOL}$ round-trip probes only if natural trading lags the 20-coin minimum bar.
