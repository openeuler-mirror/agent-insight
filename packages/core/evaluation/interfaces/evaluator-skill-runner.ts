export const maxSkillOutputBytes = 16 * 1024;
export const maxSkillRequestBytes = 104 * 1024 ** 2;
export type EvaluatorSkillFile = { path: string; bytes: string };
export type EvaluatorSkillRun = { files: EvaluatorSkillFile[]; path: string; input: string };

export const evaluatorSkillRunnerPath = '/v1/evaluator-skill-runs';
export const validSkillRunnerToken = (token: string) => /^[!-~]{32,512}$/.test(token);
