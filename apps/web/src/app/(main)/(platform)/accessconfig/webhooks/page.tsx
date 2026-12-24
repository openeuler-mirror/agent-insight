import { FeaturePreviewPage } from '@/components/shared/layout/FeaturePreviewPage';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Webhook · Agent Insight' };


export default function AccessWebhooksPage() {
  return <FeaturePreviewPage feature="webhooks" />;
}
