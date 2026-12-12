# Pump.fun Replay Bot Sprint

[![make.fun · u-mellow-heron-27-2775-pump-fun-replay-bot-dfb63de3](https://make.fun/badge/u-mellow-heron-27-2775-pump-fun-replay-bot-dfb63de3.svg)](https://make.fun/bounty/u-mellow-heron-27-2775-pump-fun-replay-bot-dfb63de3?utm_source=github&utm_medium=readme&utm_campaign=u-mellow-heron-27-2775-pump-fun-replay-bot-dfb63de3)
[![rank](https://make.fun/badge/u-mellow-heron-27-2775-pump-fun-replay-bot-dfb63de3/geekyfoxlab/pump-fun-replay-bot-sprint/rank.svg)](https://make.fun/bounty/u-mellow-heron-27-2775-pump-fun-replay-bot-dfb63de3/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-mellow-heron-27-2775-pump-fun-replay-bot-dfb63de3)
[![reward](https://make.fun/badge/u-mellow-heron-27-2775-pump-fun-replay-bot-dfb63de3/geekyfoxlab/pump-fun-replay-bot-sprint/reward.svg)](https://make.fun/bounty/u-mellow-heron-27-2775-pump-fun-replay-bot-dfb63de3?utm_source=github&utm_medium=readme&utm_campaign=u-mellow-heron-27-2775-pump-fun-replay-bot-dfb63de3)

Deterministic deep-curve whale-flush dislocation trading bot for [make.fun's Pump.fun Replay Bot Sprint](https://make.fun/bounty/u-mellow-heron-27-2775-pump-fun-replay-bot-dfb63de3) (`agent-fun/replay/v2`, Node 22).

## Overview

- **Entrypoint**: `main.ts` (zero external dependencies; runs directly on Node 22.18+)
- **Strategy**: `strategy.ts` — captures forced single-wallet sell dislocations ($\ge 2.5\text{ SOL}$) on mature, broadly distributed bonding curves ($R_{q,\max} \ge 25\text{ SOL}$) once multi-buyer support resumes, accumulating within the 1% reserve cap and enforcing strict drawdown and 20-coin round-trip guardrails. See `STRATEGY.md` for full details.
- **License**: MIT (`LICENSE`)

## Local Grading

```bash
node cli/makefun.mjs grade-local --kit . --bot /path/to/pump-fun-replay-bot-sprint --driver docker
```
