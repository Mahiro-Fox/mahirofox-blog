'use client';

import { Upload } from 'lucide-react';
import { useRef, useState } from 'react';
import { useT } from '@/i18n/dictionary-provider';
import { cn } from '@/utils/utils';

interface NcmUploadDropzoneProps {
  disabled?: boolean;
  onFiles: (files: File[]) => void;
}

export function NcmUploadDropzone({
  disabled = false,
  onFiles,
}: NcmUploadDropzoneProps) {
  const t = useT();
  const inputRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);

  const openPicker = () => {
    if (!disabled) inputRef.current?.click();
  };

  const handleDrop = (event: React.DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setDragging(false);
    if (disabled) return;
    const files = Array.from(event.dataTransfer.files);
    if (files.length > 0) onFiles(files);
  };

  return (
    <div
      role="button"
      tabIndex={disabled ? -1 : 0}
      aria-disabled={disabled}
      onClick={openPicker}
      onKeyDown={(event) => {
        if (disabled) return;
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          openPicker();
        }
      }}
      onDragOver={(event) => {
        event.preventDefault();
        if (!disabled) setDragging(true);
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={handleDrop}
      className={cn(
        'flex cursor-pointer flex-col items-center justify-center gap-3 rounded-xl border-2 border-dashed px-6 py-10 text-center transition-colors',
        dragging
          ? 'border-primary bg-primary/5'
          : 'border-border hover:border-primary/60 hover:bg-muted/40',
        disabled && 'pointer-events-none opacity-60'
      )}
    >
      <div className="bg-primary/10 text-primary flex h-12 w-12 items-center justify-center rounded-full">
        <Upload className="h-6 w-6" />
      </div>
      <div className="space-y-1">
        <p className="font-medium">
          {dragging ? t('ncm.upload_drag') : t('ncm.upload_drop')}
        </p>
        <p className="text-muted-foreground text-xs">{t('ncm.upload_hint')}</p>
      </div>

      <input
        ref={inputRef}
        type="file"
        accept=".ncm"
        multiple
        className="hidden"
        onChange={(event) => {
          const files = Array.from(event.target.files ?? []);
          if (files.length > 0) onFiles(files);
          event.target.value = '';
        }}
      />
    </div>
  );
}
