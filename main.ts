// Pump.fun Replay Bot Sprint 主入口 (Node 22, agent-fun/replay/v2)
// 采用深水曲线巨鲸急砸失衡均值回归策略 + 20 币往返护栏保底机制
import { runBot } from './vendor/agentfun-bot.ts';
import { createStrategy, DEFAULT_CONFIG } from './strategy.ts';

const strategy = createStrategy(DEFAULT_CONFIG);
await runBot(strategy);

