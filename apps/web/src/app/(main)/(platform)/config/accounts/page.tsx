import { AccountManagement } from '@/components/modules/platform/AccountSettings';
import { AccountSettingsShell } from '@/components/modules/platform/AccountSettingsShell';

export const dynamic = 'force-dynamic';

export default function AccountsPage() {
  return <AccountSettingsShell><AccountManagement /></AccountSettingsShell>;
}
