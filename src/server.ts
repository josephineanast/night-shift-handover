import { createApp } from './app.js';
import { makeGenerator } from './handover.js';
import { log } from './log.js';
import { anthropicAnalyzer } from './model.js';

const app = createApp(makeGenerator(anthropicAnalyzer()));
const port = Number(process.env.PORT ?? 3000);
app.listen(port, () => log('info', 'server_started', { port, modelConfigured: !!process.env.ANTHROPIC_API_KEY }));
