export type HarborJobSelection = {
  source: 'snapshot'
  hub?: string
  benchmarkKey?: string
  executionConcurrency: number
  agentTimeoutOverrideSeconds?: number
  cases: {
    runId: string
    taskId: string
    publicHash: string
    datasetVersion: string
  }[]
}
export declare function validateHarborJob(plan: unknown, leaderRunId: string): asserts plan is HarborJobSelection
