import AnalyticsCharts from '@/app/[lang]/(admin)/admin/analytics/analytics-charts-lazy';
import { Suspense } from 'react';
import { adminGetAnalyticsLogs } from '@/actions/admin/analytics-actions';
import { DeviceDetector } from '@/components/admin/device-detector';

async function AnalyticsSection() {
  const result = await adminGetAnalyticsLogs();
  const logs = result.success ? result.data.logs : [];
  return logs.length > 0 ? <AnalyticsCharts logs={logs} /> : null;
}

function AnalyticsSkeleton() {
  return (
    <div className="space-y-4">
      <div className="bg-muted h-8 w-40 animate-pulse rounded" />
      <div className="grid gap-4 md:grid-cols-2">
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="bg-muted h-64 animate-pulse rounded-lg" />
        ))}
      </div>
    </div>
  );
}

export default function AdminPage() {
  return (
    <>
      <DeviceDetector />
      {/* 统计查询较重，放进 Suspense 让后台骨架先返回 */}
      <Suspense fallback={<AnalyticsSkeleton />}>
        <AnalyticsSection />
      </Suspense>
    </>
  );
}
