import Image from 'next/image';
import { useEffect, useRef, useState } from 'react';
import { cn } from '@/utils/utils';
import { createSpineReader, type SpineSource } from './cache';

export interface Character extends SpineSource {
  id: string;
  name: string;
  preview: string;
}

export function CharacterPreview({
  character,
  size,
  className,
}: {
  character: Character;
  size: number;
  className: string;
}) {
  const ref = useRef<HTMLSpanElement>(null);
  const [src, setSrc] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    let url: string | undefined;
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) return;
      observer.disconnect();
      const read = createSpineReader(character, signal);
      read('preview.gif')
        .then((blob) => {
          if (signal.aborted) return;
          url = URL.createObjectURL(blob);
          setSrc(url);
        })
        .catch(() => {
          if (!signal.aborted) setSrc(character.preview);
        });
    });
    observer.observe(ref.current!);
    return () => {
      observer.disconnect();
      controller.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [character]);
  return (
    <span
      ref={ref}
      style={{ width: size, maxWidth: '100%' }}
      className={cn(
        'inline-block aspect-square shrink-0 overflow-hidden bg-white/10',
        className
      )}
    >
      {src && (
        <Image
          unoptimized
          src={src}
          alt=""
          width={size}
          height={size}
          className="size-full object-cover"
        />
      )}
    </span>
  );
}
