import { createApp, GenerationError } from './app.js';
import { log } from './log.js';

const app = createApp(async (req) => {
  if (req.events.length === 0 && !req.proseText.trim()) {
    return { morningDate: req.morningDate, items: [], sources: {}, warnings: ['No input received; verify the feed.'] };
  }
  throw new GenerationError('generator_not_configured', 503);
});

const port = Number(process.env.PORT ?? 3000);
app.listen(port, () => log('info', 'server_started', { port }));
