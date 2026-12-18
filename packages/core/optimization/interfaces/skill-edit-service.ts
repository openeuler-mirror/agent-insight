import type { SkillFiles } from './skill-optimization-service';

export interface SkillEditTarget {
  id: string;
  path?: string | null;
  summary: string;
  evidence?: string;
  suggestedFix?: string;
}

export interface SkillEditStep {
  attempt: number;
  recovery?: 'length' | 'format' | 'anchor';
  batch: number;
  batches: number;
}

export interface SkillEditRequest {
  mode: 'repair' | 'optimization';
  files: SkillFiles;
  targets: readonly SkillEditTarget[];
  instructions?: string;
  feedback?: string;
  earlierMessages?: readonly unknown[];
  signal?: AbortSignal;
  complete(prompt: string, step: SkillEditStep): Promise<string>;
}

/** Returns a complete candidate only after all edits against the immutable snapshot validate. */
export interface SkillEditService {
  propose(request: SkillEditRequest): Promise<{
    files: SkillFiles; summary: string; appliedPlanItemIds: string[]; restoredPaths: string[];
  }>;
}
