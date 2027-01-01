import { z } from 'zod';
import { isValidDate, isValidTimestamp, isValidTimezone } from './time.js';

const id = z.string().trim().min(1).max(200);

export const eventSchema = z.object({
  id,
  timestamp: z.string().refine(isValidTimestamp, 'invalid timestamp'),
  type: z.string().min(1).max(100),
  room: z.string().max(50).nullable().optional(),
  guest: z.string().max(200).nullable().optional(),
  description: z.string().max(10000),
  status: z.string().min(1).max(50),
});

export const requestSchema = z.object({
  hotel: z.object({
    id,
    name: z.string().max(200).optional(),
    timezone: z.string().refine(isValidTimezone, 'invalid timezone'),
  }),
  events: z.array(eventSchema).max(1000),
  proseText: z.string().max(100000),
  morningDate: z.string().refine(isValidDate, 'invalid date'),
}).superRefine((req, ctx) => {
  const seen = new Set<string>();
  for (const e of req.events) {
    if (seen.has(e.id)) ctx.addIssue({ code: 'custom', message: `duplicate event id ${e.id}`, path: ['events'] });
    seen.add(e.id);
  }
});

export type HotelEvent = z.infer<typeof eventSchema>;
export type HandoverRequest = z.infer<typeof requestSchema>;

export type Priority = 'act' | 'pending' | 'fyi';
export type State = 'still_open' | 'newly_resolved' | 'new_tonight' | 'resolved_earlier';

export interface HandoverItem {
  text: string;
  nextStep: string;
  priority: Priority;
  state: State;
  refs: string[];
  flags: string[];
  related: string[];
  room: string | null;
  guest: string | null;
}

export interface Source {
  text: string;
  translation?: string;
  kind: 'event' | 'log';
  timestamp: string | null;
  shift: string | null;
  type?: string;
  status?: string;
  room?: string | null;
  guest?: string | null;
}

export interface Handover {
  morningDate: string;
  items: HandoverItem[];
  sources: Record<string, Source>;
  warnings: string[];
}
