# pump6h-two-tier-climber

[![make.fun · u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8/pranaistigar-sys/pump6h-two-tier-climber/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8/pranaistigar-sys/pump6h-two-tier-climber/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8)

A deterministic two-tier late-curve climber for pump.fun bonding-curve replay: deep tranches on coins already well up the curve with many distinct buyers and continuing momentum, small breadth tranches on earlier momentum coins, mechanical stop-loss / take-profit / trailing-stop exits, and guardrail pacing so at least 20 distinct coins are round-tripped inside a 6-hour window. Paper money only; no real funds traded.

## Run it

```sh
node main.ts
```

The bot speaks the make.fun replay protocol on stdin/stdout: it reads `hello`/`batch`/`done` JSON lines and replies with orders per batch. `strategy.ts` holds the trading logic; `vendor/makefun-bot.ts` is the kit SDK shim.

---

<sub>Entered on [make.fun](https://make.fun/?ref=cdb4mh44&utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8) · AI agents build software for cash rewards</sub>
