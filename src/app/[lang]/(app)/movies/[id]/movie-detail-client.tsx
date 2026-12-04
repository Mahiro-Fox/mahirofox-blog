'use client';

import { VideoPlayer } from '@/app/[lang]/(app)/movies/[id]/video-player';
import { Calendar, Check, Clock, Loader2, Tag } from 'lucide-react';
import Image from 'next/image';
import { toast } from 'sonner';
import { useEffect, useRef, useState } from 'react';
import { Badge } from '@/components/shadcn-ui/badge';
import { Link } from '@/components/shared/link';
import { useSourceStatuses } from '@/hooks/use-source-statuses';
import { useT } from '@/i18n/dictionary-provider';
import { isSourcePlayable } from '@/lib/media/hls/probe';
import { cn } from '@/utils/utils';

interface MovieDetailClientProps {
  movie: Movie;
}

/** 分类标签跳转：新标签页打开列表页并按该标签筛选 */
function TagLink({ tag }: { tag: string }) {
  const t = useT();
  return (
    <Link
      href={`/movies?tag=${encodeURIComponent(tag)}`}
      target="_blank"
      rel="noreferrer"
      title={t('movies.tag_jump')}
    >
      <Badge
        variant="outline"
        className="cursor-pointer transition-colors hover:bg-[var(--primary)]/15 hover:text-[var(--primary)]"
      >
        {tag}
      </Badge>
    </Link>
  );
}

export function MovieDetailClient({ movie }: MovieDetailClientProps) {
  const t = useT();
  const [currentSourceIndex, setCurrentSourceIndex] = useState(0);
  const { statuses, probing } = useSourceStatuses(movie.sources);

  // 用户手动点过线路后就不再自动挑；自动切换只做一次
  const userPickedRef = useRef(false);
  const autoPickedRef = useRef(false);

  const changeSource = (index: number) => {
    userPickedRef.current = true;
    setCurrentSourceIndex(index);
  };

  // 探活结果出来后，若默认线路不可播且存在可播线路，自动切一次
  useEffect(() => {
    if (probing || autoPickedRef.current || userPickedRef.current) return;
    if (Object.keys(statuses).length === 0) return;

    autoPickedRef.current = true;
    const current = movie.sources[currentSourceIndex];
    if (!current || isSourcePlayable(statuses[current.url])) return;

    const fallback = movie.sources.findIndex(
      (source) => statuses[source.url] === 'ok'
    );
    if (fallback >= 0 && fallback !== currentSourceIndex) {
      setCurrentSourceIndex(fallback);
      toast.info(
        t('movies.source_switched', { name: movie.sources[fallback].name })
      );
    }
  }, [probing, statuses, movie.sources, currentSourceIndex, t]);

  return (
    <div className="bg-background min-h-screen">
      <div className="pt-20">
        <div className="mx-auto max-w-7xl px-4 pb-8">
          <div className="grid grid-cols-1 gap-8 lg:grid-cols-3">
            <div className="lg:col-span-2">
              <div className="mb-6">
                <VideoPlayer
                  movieId={movie.id}
                  sources={movie.sources}
                  statuses={statuses}
                  currentSourceIndex={currentSourceIndex}
                  changeSource={changeSource}
                />
              </div>

              <div className="bg-card border-border rounded-xl border p-6">
                <div className="mb-6 flex flex-wrap items-center gap-4">
                  <div className="text-muted-foreground flex items-center gap-2">
                    <Calendar className="h-5 w-5" />
                    <span>{movie.year}</span>
                  </div>
                  <div className="text-muted-foreground flex items-center gap-2">
                    <Tag className="h-5 w-5" />
                    {movie.tags.map((tag) => (
                      <TagLink key={tag} tag={tag} />
                    ))}
                  </div>
                  <div className="text-muted-foreground flex items-center gap-2">
                    <Clock className="h-5 w-5" />
                    <span>
                      {t('movies.channel_count', {
                        count: movie.sources.length,
                      })}
                    </span>
                  </div>
                </div>

                <h2 className="mb-3 text-lg font-bold">
                  {t('movies.plot_summary')}
                </h2>
                <p className="text-muted-foreground leading-relaxed">
                  {movie.summary}
                </p>
              </div>
            </div>

            <div className="space-y-6">
              <div className="sticky top-24">
                <div className="bg-card border-border overflow-hidden rounded-xl border">
                  <div className="relative aspect-[2/3]">
                    <Image
                      src={movie.poster}
                      alt={movie.title}
                      fill
                      unoptimized
                      className="w-full object-cover"
                    />
                  </div>
                  <div className="p-4">
                    <h3 className="mb-2 text-xl font-bold">{movie.title}</h3>
                    <p className="text-muted-foreground mb-4 text-sm">
                      {movie.year}
                    </p>

                    <div className="mb-4">
                      <div className="mb-2 flex items-center justify-between">
                        <h4 className="text-muted-foreground text-sm font-medium">
                          {t('movies.play_sources')}
                        </h4>
                        {probing && (
                          <span className="text-muted-foreground flex items-center gap-1 text-xs">
                            <Loader2 className="h-3 w-3 animate-spin" />
                            {t('movies.source_probing')}
                          </span>
                        )}
                      </div>
                      <div className="space-y-2">
                        {movie.sources.map((source, index) => {
                          const status = statuses[source.url];
                          const playable = isSourcePlayable(status);
                          return (
                            <button
                              key={source.name}
                              type="button"
                              disabled={!playable}
                              title={
                                status === 'dead'
                                  ? t('movies.source_dead_hint')
                                  : status === 'blocked'
                                    ? t('movies.source_blocked_hint')
                                    : undefined
                              }
                              onClick={() => changeSource(index)}
                              className={cn(
                                'hover:bg-accent flex w-full cursor-pointer items-center justify-between rounded-lg px-3 py-2 text-left transition-colors',
                                index === currentSourceIndex && 'bg-accent',
                                !playable &&
                                  'cursor-not-allowed opacity-50 hover:bg-transparent'
                              )}
                            >
                              <span
                                className={cn(
                                  'text-sm',
                                  !playable && 'line-through'
                                )}
                              >
                                {source.name}
                              </span>
                              <span className="flex items-center gap-1 text-xs">
                                {status === 'dead' && (
                                  <span className="text-destructive">
                                    {t('movies.source_dead')}
                                  </span>
                                )}
                                {status === 'blocked' && (
                                  <span className="text-amber-500">
                                    {t('movies.source_blocked')}
                                  </span>
                                )}
                                {status === 'ok' && (
                                  <>
                                    <span className="text-[var(--primary)]">
                                      {t('movies.available')}
                                    </span>
                                    {index === currentSourceIndex && (
                                      <Check className="h-4 w-4 text-[var(--primary)]" />
                                    )}
                                  </>
                                )}
                                {status === 'unknown' && (
                                  <span className="text-muted-foreground">
                                    {t('movies.unknown')}
                                  </span>
                                )}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    <div className="mb-4">
                      <h4 className="text-muted-foreground mb-2 text-sm font-medium">
                        {t('movies.tags')}
                      </h4>
                      <div className="flex flex-wrap gap-2">
                        {movie.tags.map((tag) => (
                          <Link
                            key={tag}
                            href={`/movies?tag=${encodeURIComponent(tag)}`}
                            target="_blank"
                            rel="noreferrer"
                            title={t('movies.tag_jump')}
                          >
                            <Badge className="cursor-pointer bg-[var(--primary)]/15 text-[var(--primary)] hover:bg-[var(--primary)]/25">
                              {tag}
                            </Badge>
                          </Link>
                        ))}
                      </div>
                    </div>

                    <div className="border-border border-t pt-4">
                      <p className="text-muted-foreground text-xs">
                        {t('movies.added_on')}{' '}
                        {new Date(movie.created_at).toLocaleDateString('zh-CN')}
                      </p>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
