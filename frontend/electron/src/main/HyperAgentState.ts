import { z } from 'zod';
import { HyperAgentPlanSchema } from './HyperAgentPlan';
import type { HyperAgentRunState } from './HyperAgentTypes';

const count = z.number().finite().nonnegative();
/** Additive checkpoint metadata. It contains counters and notices, never model reasoning or retrieved notes. */
export const HyperAgentStateSchema: z.ZodType<HyperAgentRunState> = z.object({
  steps: count.int(), activeMs: count, inputTokens: count, wrapUp: z.enum(['steps', 'time', 'tokens', 'guard', 'context']).optional(),
  warned: z.object({ steps: z.boolean().optional(), tokens: z.boolean().optional(), context: z.boolean().optional() }),
  compactions: count.int(), resumeAttempts: count.int(), stopBlocks: count.int(), judged: z.boolean().optional(),
  guards: z.object({ length: count.int(), empty: count.int(), fail: count.int(), repeats: z.record(z.string(), z.object({ n: count.int(), out: z.string(), token: z.string() })) }),
  injections: z.array(z.discriminatedUnion('kind', [z.object({ kind: z.literal('notice'), key: z.string(), text: z.string() }), z.object({ kind: z.literal('owner-note'), title: z.string(), text: z.string() })])),
  usage: z.object({ lastTotal: count.optional(), lastEstimate: count.optional(), calibration: z.number().finite().positive(), samples: z.array(count).optional() }).optional(),
  phases: z.record(z.string(), z.object({ steps: count.int(), calls: count.int(), activeMs: count, inputTokens: count })).optional(),
  workPlan: HyperAgentPlanSchema.optional(), planReminder: z.literal(true).optional(), openPlanNoticed: z.literal(true).optional(), toolSteps: count.int().optional(),
});
