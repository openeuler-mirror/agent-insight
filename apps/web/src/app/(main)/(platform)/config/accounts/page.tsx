import { AccountManagement } from '@/components/platform/AccountSettings';
import { AccountSettingsShell } from '@/components/platform/AccountSettingsShell';

export const dynamic = 'force-dynamic';

export default function AccountsPage() {
  return <AccountSettingsShell><AccountManagement /></AccountSettingsShell>;
}
