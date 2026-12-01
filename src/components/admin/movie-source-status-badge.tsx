'use client';

import { Badge } from '@/components/shadcn-ui/badge';
import { cn } from '@/utils/utils';

/**
 * 线路状态徽章：后台采集面板与影视管理共用同一套语义与配色。
 * 前台详情页的线路状态带 i18n 文案和选中态，形态不同，不复用此组件。
 * unknown 用中性色而不是警告色——它只代表"没测出来"，不该拦用户。
 */
const STATUS_META: Record<
  MovieSourceStatus,
  { label: string; className: string }
> = {
  ok: {
    label: '可用',
    className: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-600',
  },
  blocked: {
    label: '受限',
    className: 'border-amber-500/30 bg-amber-500/10 text-amber-600',
  },
  dead: {
    label: '失效',
    className: 'border-destructive/30 bg-destructive/10 text-destructive',
  },
  unknown: {
    label: '未知',
    className: 'border-muted-foreground/20 bg-muted text-muted-foreground',
  },
};

export function MovieSourceStatusBadge({
  status,
  className,
  children,
}: {
  status: MovieSourceStatus;
  className?: string;
  children?: React.ReactNode;
}) {
  const meta = STATUS_META[status];
  return (
    <Badge variant="outline" className={cn(meta.className, className)}>
      {children ?? meta.label}
    </Badge>
  );
}
