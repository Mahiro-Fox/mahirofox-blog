'use client';

import { useEffect, useState } from 'react';
import { Checkbox } from '@/components/shadcn-ui/checkbox';
import { useT } from '@/i18n/dictionary-provider';
import type {
  DebugFrame,
  DebugHit,
  InteractionDebug,
} from '@/lib/model/interaction-debug';
import type { InteractionMode } from '@/lib/model/interaction-input';

function Hit({
  hit,
  current,
}: {
  hit: DebugHit;
  current?: Record<string, number>;
}) {
  const t = useT();
  return (
    <div className="bg-muted/60 space-y-1 rounded-md px-2 py-1.5">
      <div className="flex items-center gap-1.5 text-[11px]">
        <span
          className={
            hit.active
              ? 'font-medium text-amber-700 dark:text-amber-400'
              : 'text-muted-foreground'
          }
        >
          {t(
            current
              ? 'model.inspect.last'
              : hit.active
                ? 'model.inspect.active'
                : 'model.inspect.hover'
          )}
        </span>
        <span>
          {t(
            hit.kind === 'bone'
              ? 'model.inspect.bones'
              : 'model.inspect.contacts'
          )}
        </span>
      </div>
      <div className="font-mono text-[11px] break-all">{hit.path || '/'}</div>
      {Object.entries(hit.values).map(([name, value]) => (
        <div
          key={name}
          className="flex items-baseline justify-between gap-2 font-mono text-[11px] tabular-nums"
        >
          <span className="break-all">{name}</span>
          <span className="font-semibold whitespace-nowrap">
            {Number(value.toFixed(3))}
            {current && <> → {Number(current[name].toFixed(3))}</>}
          </span>
        </div>
      ))}
    </div>
  );
}

export function InteractionPanel({
  mode,
  available,
  onDebug,
}: {
  mode: InteractionMode;
  available: boolean;
  onDebug: (options: InteractionDebug | null) => void;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [contacts, setContacts] = useState(true);
  const [bones, setBones] = useState(true);
  const [frame, setFrame] = useState<DebugFrame>();
  useEffect(() => {
    if (!open || !available) return;
    onDebug({
      contacts,
      bones,
      report: setFrame,
    });
    return () => onDebug(null);
  }, [available, bones, contacts, onDebug, open]);
  return (
    <details
      data-lab="interactions"
      className="rounded-lg border p-2 text-xs"
      onToggle={(e) => setOpen(e.currentTarget.open)}
    >
      <summary className="cursor-pointer font-medium">
        {t('model.inspect.title')}
      </summary>
      {!available ? (
        <p className="text-muted-foreground mt-2">
          {t('model.inspect.legacy')}
        </p>
      ) : (
        <div className="mt-2 space-y-2">
          {(['contacts', 'bones'] as const).map((key) => {
            const isContact = key === 'contacts';
            const enabled = isContact ? mode.contacts : mode.drag;
            return (
              <label
                key={key}
                className="flex cursor-pointer items-center gap-2"
              >
                <Checkbox
                  checked={isContact ? contacts : bones}
                  onCheckedChange={(v) =>
                    (isContact ? setContacts : setBones)(v === true)
                  }
                />
                <span
                  className={
                    isContact
                      ? 'size-2 rounded-full bg-[#00dccd]'
                      : 'size-2 rounded-full bg-[#b18aff]'
                  }
                />
                <span>
                  {t('model.inspect.' + key)} · {frame?.[key] ?? '–'}
                </span>
                <span className="text-muted-foreground ml-auto text-[11px]">
                  {t(
                    enabled ? 'model.inspect.enabled' : 'model.inspect.preview'
                  )}
                </span>
              </label>
            );
          })}
          <p className="text-muted-foreground text-[11px] leading-relaxed">
            {t('model.inspect.hint')}
          </p>
          {mode.tag && (
            <p>
              {t('model.wheel.tag')} · {mode.tag}
            </p>
          )}
          <div className="max-h-60 space-y-1 overflow-y-auto">
            {frame?.hits.map((hit, i) => <Hit key={i} hit={hit} />)}
            {frame?.last.map((hit, i) => (
              <Hit key={'last' + i} hit={hit} current={frame.current} />
            ))}
          </div>
        </div>
      )}
    </details>
  );
}
