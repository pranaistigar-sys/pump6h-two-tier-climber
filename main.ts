import { runBot } from './vendor/makefun-bot.ts';
import { Climber } from './strategy.ts';

const bot = new Climber();

await runBot({
  onBatch(state, batch) {
    return bot.onBatch(state, batch);
  },
});
