import { DiagnosisError } from '@/lib/diagnosis/contracts';
import { loadServerModelForUser } from '@/lib/engine/general-agent/server-model-config';

export async function requireDiagnosisModel(user: string) {
  if (await loadServerModelForUser(user)) return;
  const env = process.env;
  const configured = [
    env.GENERAL_AGENT_API_KEY, env.OPENCODE_API_KEY, env.DEEPSEEK_API_KEY,
    env.GENERAL_AGENT_PROVIDER_BASE_URL, env.OPENCODE_PROVIDER_BASE_URL, env.OPENCODE_PROVIDER_HEADERS,
  ].some(value => value?.trim());
  if (configured) return;
  throw new DiagnosisError('当前账号没有可用的诊断模型，请在「模型注册」中选定活动模型后重试。', 409, 'DIAGNOSIS_MODEL_REQUIRED');
}
