import { SessionLogin } from '@/components/observation/SessionLogin';

export const dynamic = 'force-dynamic';

export default function LoginPage() {
  return <SessionLogin projectId={process.env.OBS_PROJECT_ID ?? 'acceptance'} />;
}
