import { PasswordSettings } from '@/components/platform/AccountSettings';
import { AccountSettingsShell } from '@/components/platform/AccountSettingsShell';

export const dynamic = 'force-dynamic';

export default function PasswordSettingsPage() {
  return <AccountSettingsShell><PasswordSettings /></AccountSettingsShell>;
}
