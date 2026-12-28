export type LogContext = Record<string, unknown>;

export function log(level: 'info' | 'warn' | 'error', event: string, ctx: LogContext = {}) {
  if (process.env.LOG_SILENT === '1') return;
  const line = JSON.stringify({ ts: new Date().toISOString(), level, event, ...ctx });
  if (level === 'error') console.error(line);
  else console.log(line);
}
