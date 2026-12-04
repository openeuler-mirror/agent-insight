import type { DiagnosisConversation, DiagnosisSession, DiagnosisSessionSummary } from '../interfaces/diagnosis-service';

export const diagnosisHistorySummaryLimit = 20;

export function summarizeDiagnosisSession(session: DiagnosisSession, messages: DiagnosisConversation['messages']): DiagnosisSessionSummary {
  const firstQuestion = messages.find(message => message.role === 'user' && message.content.trim())?.content.trim();
  return { ...session, title: firstQuestion && Array.from(firstQuestion).slice(0, 60).join(''), messageCount: messages.length };
}
