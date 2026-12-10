import { z } from 'zod';

export const codingDemoCapability = { type: 'coding-demo.run', version: '1' } as const;
export const codingDemoSkill = 'patchCodingAgent';

export const codingDemoFiles = [
  'README.md', 'package.json', 'src/inventory.js', 'src/money.js', 'src/orders.js', 'src/pagination.js',
  'src/stats.js', 'src/store.js', 'test/acceptance.test.js', 'test/support/harness.js',
] as const;
const fileKeys = new Set<string>(codingDemoFiles);

export const codingDemoInput = z.object({
  sessionId: z.string().regex(/^demo_[a-f0-9]{24}$/),
  runId: z.string().regex(/^run_[a-f0-9]{24}$/),
  step: z.enum(['baseline', 'round1', 'round2', 'verify']),
  traceId: z.string().regex(/^[a-f0-9]{32}$/),
  files: z.record(z.string().refine(name => fileKeys.has(name)), z.string().max(48 * 1024))
    .refine(files => Object.keys(files).length === codingDemoFiles.length),
  skill: z.string().max(64 * 1024).optional(),
}).strict().refine(value => Boolean(value.skill) === ['round1', 'round2'].includes(value.step));

export const codingDemoAcceptance = z.object({
  schemaVersion: z.literal(1),
  passed: z.boolean(),
  assertions: z.array(z.object({
    id: z.string().max(128), status: z.enum(['passed', 'failed']),
    symptom: z.string().max(128).optional(), detail: z.string().max(2048).optional(),
  })).max(200),
  passedCount: z.number().int().min(0).max(200),
  failedCount: z.number().int().min(0).max(200),
  symptomIds: z.array(z.string().max(128)).max(200),
  regressions: z.array(z.string().max(128)).max(200),
  durationMs: z.number().min(0).optional(),
  harnessError: z.string().max(2048).optional(),
});
export type CodingDemoInput = z.infer<typeof codingDemoInput>;
