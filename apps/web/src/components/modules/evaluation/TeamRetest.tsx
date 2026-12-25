'use client';

import { useI18n } from '@/i18n/provider';

export function TeamVerificationNotice() {
  const { t } = useI18n();
  return <p className="text-xs text-foreground-secondary">{t('team.installFirst')}</p>;
}
