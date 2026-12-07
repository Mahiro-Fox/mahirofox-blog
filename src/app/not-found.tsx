'use client';

import { ArrowLeftIcon, HomeIcon } from 'lucide-react';
import { Button } from '@/components/shadcn-ui/button';
import { Link } from '@/components/shared/link';
import { cn } from '@/utils/utils';

/** 四角裁切标记：对应暗房接触印相时的裁切参考线 */
function CropMarks() {
  const marks = [
    'top-0 left-0 border-t border-l',
    'top-0 right-0 border-t border-r',
    'bottom-0 left-0 border-b border-l',
    'bottom-0 right-0 border-b border-r',
  ];

  return (
    <div
      aria-hidden
      className="pointer-events-none absolute -inset-2.5 sm:-inset-4"
    >
      {marks.map((mark) => (
        <span
          key={mark}
          className={cn('border-primary/50 absolute size-3', mark)}
        />
      ))}
    </div>
  );
}

/**
 * 全局 404「遗失的一帧」。
 * 以未曝光的接触印相呈现：整页点阵 + 主题主色光晕，相框内是大号 404 与底片信息条。
 * 颜色全部取自语义化 token，切换主题时自动换色；显影动效尊重 prefers-reduced-motion。
 */
export default function NotFound() {
  return (
    <main className="relative flex min-h-svh flex-col items-center justify-center overflow-hidden px-5 py-14 sm:px-8">
      {/* 整页点阵与主色光晕：由 theme.css 中的 404 专用变量驱动 */}
      <div
        aria-hidden
        className="nf-grid pointer-events-none absolute inset-0 opacity-70"
      />
      <div
        aria-hidden
        className="nf-glow pointer-events-none absolute inset-x-0 top-1/2 h-[80vh] -translate-y-1/2 opacity-70"
      />

      <div className="relative w-full max-w-3xl">
        {/* 顶部标示：错误码与帧编号 */}
        <div className="nf-rise text-muted-foreground flex items-center justify-between font-mono text-[10px] tracking-[0.3em] uppercase">
          <span>Error 404 · Missing Frame</span>
          <span className="hidden sm:inline">Roll 04 / Frame 04</span>
        </div>

        {/* 相框：签名元素 */}
        <div className="nf-develop relative mt-6">
          <CropMarks />
          <div className="border-border/70 bg-card relative aspect-[4/3] overflow-hidden rounded-[3px] border shadow-[0_48px_140px_-56px_var(--not-found-glow)] sm:aspect-[16/10]">
            <div className="absolute inset-0 flex items-center justify-center pb-10">
              <span
                aria-hidden
                className="from-foreground via-foreground/60 to-foreground/5 bg-linear-to-b bg-clip-text font-mono text-[clamp(6.5rem,24vw,12rem)] leading-none font-medium tracking-[-0.08em] text-transparent select-none"
              >
                404
              </span>
            </div>

            {/* 显影扫光：只在允许动效时出现一次 */}
            <div
              aria-hidden
              className="nf-sweep via-primary/10 pointer-events-none absolute inset-x-0 top-0 h-1/3 bg-linear-to-b from-transparent to-transparent"
            />

            {/* 底片信息条 */}
            <div className="border-border/60 bg-background/55 text-muted-foreground absolute inset-x-0 bottom-0 flex items-center justify-between border-t px-4 py-2.5 font-mono text-[10px] tracking-[0.22em] uppercase backdrop-blur-sm">
              <span>
                #0404<span className="hidden sm:inline"> — no image</span>
              </span>
              <span className="flex items-center gap-2">
                <span className="bg-destructive size-1.5 rounded-full" />
                未曝光
                <span className="hidden sm:inline">/ not exposed</span>
              </span>
            </div>
          </div>
        </div>

        {/* 说明与出口 */}
        <div
          className="nf-rise mt-10 text-center"
          style={{ animationDelay: '140ms' }}
        >
          <h1 className="text-2xl font-medium tracking-tight sm:text-3xl">
            这一页，没有留下底片。
          </h1>
          <p className="text-muted-foreground mx-auto mt-3 max-w-md text-sm leading-relaxed sm:text-base">
            地址可能写错了，或者页面已经被移动、删除。回到首页，从还有内容的地方重新开始。
          </p>
          <p className="text-muted-foreground mt-2 text-xs">
            The page you are looking for is missing. Check the address, or start
            again from home.
          </p>
        </div>

        <div
          className="nf-rise mt-8 flex flex-wrap items-center justify-center gap-3"
          style={{ animationDelay: '240ms' }}
        >
          <Button asChild className="gap-2">
            <Link href="/">
              <HomeIcon className="size-4" />
              回到首页
            </Link>
          </Button>
          <Button
            variant="outline"
            className="gap-2"
            onClick={() => window.history.back()}
          >
            <ArrowLeftIcon className="size-4" />
            返回上一页
          </Button>
        </div>
      </div>
    </main>
  );
}
