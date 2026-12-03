import { FeaturePreviewPage } from '@/components/shell/FeaturePreviewPage';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Webhook · Agent Insight' };


export default function AccessWebhooksPage() {
  return <FeaturePreviewPage feature="webhooks" />;
}
