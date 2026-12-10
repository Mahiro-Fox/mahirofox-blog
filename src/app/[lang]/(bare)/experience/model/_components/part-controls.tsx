'use client';

import { Eye, EyeOff, RotateCcw, Shirt } from 'lucide-react';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/shadcn-ui/sheet';
import { cn } from '@/utils/utils';
import type { ViewerPart } from '../models';

export interface PartLabels {
  open: string;
  title: string;
  description: string;
  showAll: string;
  empty: string;
}

interface PartControlsProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  parts: ViewerPart[];
  /** 当前被隐藏的部件 id */
  hidden: string[];
  onToggle: (id: string) => void;
  onShowAll: () => void;
  labels: PartLabels;
}

export function PartControls({
  open,
  onOpenChange,
  parts,
  hidden,
  onToggle,
  onShowAll,
  labels,
}: PartControlsProps) {
  const hiddenIds = new Set(hidden);

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="right"
        // 遮罩压淡，隐藏部件时还要看得见模型
        overlayClassName="bg-black/20 backdrop-blur-[1px]"
        className="border-border w-full gap-0 p-0 sm:max-w-[368px]"
      >
        <SheetHeader className="border-border gap-1.5 border-b px-5 py-4 pr-12">
          <SheetTitle className="text-foreground flex items-center gap-2 text-sm font-medium">
            <Shirt className="text-muted-foreground size-3.5" />
            {labels.title}
          </SheetTitle>
          <SheetDescription className="text-muted-foreground text-xs leading-relaxed">
            {labels.description}
          </SheetDescription>
        </SheetHeader>

        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 py-4">
          {parts.length === 0 ? (
            <p className="text-muted-foreground text-sm">{labels.empty}</p>
          ) : (
            <div className="flex flex-col gap-1.5">
              {parts.map((part) => {
                const isHidden = hiddenIds.has(part.id);
                return (
                  <button
                    key={part.id}
                    type="button"
                    aria-pressed={!isHidden}
                    onClick={() => onToggle(part.id)}
                    className={cn(
                      'flex items-center justify-between gap-3 rounded-lg border px-3 py-2 text-left text-[13px] transition-colors',
                      isHidden
                        ? 'border-border text-muted-foreground hover:bg-accent'
                        : 'border-border bg-accent/50 text-foreground'
                    )}
                  >
                    <span>{part.nodes.join(' / ')}</span>
                    {isHidden ? (
                      <EyeOff className="size-4 shrink-0 opacity-60" />
                    ) : (
                      <Eye className="size-4 shrink-0" />
                    )}
                  </button>
                );
              })}
            </div>
          )}
        </div>

        <div className="border-border border-t px-5 py-3">
          <button
            type="button"
            disabled={hidden.length === 0}
            onClick={onShowAll}
            className="text-muted-foreground hover:text-foreground inline-flex items-center gap-1.5 rounded-full border border-current/20 px-3 py-1.5 text-[12px] transition-colors disabled:opacity-40"
          >
            <RotateCcw className="size-3.5" />
            {labels.showAll}
          </button>
        </div>
      </SheetContent>
    </Sheet>
  );
}
