'use client';

import { useImagePreview } from '@/context/image-preview-provider';
import { Eye, FilePenLine, Trash2 } from 'lucide-react';
import { DataTable, type Column } from '@/components/admin/data-table';
import { Button } from '@/components/shadcn-ui/button';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/shadcn-ui/table';
import { SelectionCheckbox } from '@/components/shared/selection-check-box';
import { Skeleton } from '@/components/shared/skeleton';
import { cn, formatDate, formatSize } from '@/utils/utils';
import { Thumbnail } from './thumbnail';
import type { FileItem } from './types';
import { copyPath, isImage } from './upload-utils';

interface FileTableProps {
  items: FileItem[];
  selectedPaths: string[];
  isLoading?: boolean;
  onToggleSelect: (path: string) => void;
  onToggleSelectAll: () => void;
  onEnterFolder: (item: FileItem) => void;
  onRename: (item: FileItem) => void;
  onDelete: (item: FileItem) => void;
  emptyText?: string;
}

/** 文件列表表格 */
export function FileTable({
  items,
  selectedPaths,
  isLoading = false,
  onToggleSelect,
  onToggleSelectAll,
  onEnterFolder,
  onRename,
  onDelete,
  emptyText = '暂无文件',
}: FileTableProps) {
  const { open } = useImagePreview();
  const allSelected = items.length > 0 && selectedPaths.length === items.length;
  const partiallySelected = selectedPaths.length > 0 && !allSelected;

  const columns: Column<FileItem>[] = [
    {
      key: 'select',
      width: 'w-10',
      header: (
        <SelectionCheckbox
          label="全选"
          checked={allSelected}
          indeterminate={partiallySelected}
          onChange={onToggleSelectAll}
        />
      ),
      render: (item) => (
        <div onClick={(event) => event.stopPropagation()}>
          <SelectionCheckbox
            label={`选择 ${item.name}`}
            checked={selectedPaths.includes(item.path)}
            onChange={() => onToggleSelect(item.path)}
          />
        </div>
      ),
    },
    {
      key: 'thumbnail',
      header: '预览',
      render: (item) => <Thumbnail item={item} />,
    },
    {
      key: 'name',
      header: '名称',
      render: (item) => <span className="font-medium">{item.name}</span>,
    },
    {
      key: 'path',
      header: '路径',
      width: 'max-w-xl',
      render: (item) => (
        <Button
          type="button"
          variant="secondary"
          size="sm"
          className="h-6 justify-start rounded px-2 font-mono text-xs"
          onClick={(event) => {
            event.stopPropagation();
            copyPath(item.path);
          }}
          title="点击复制"
        >
          {item.path}
        </Button>
      ),
    },
    {
      key: 'size',
      header: '大小',
      render: (item) => (
        <span className="text-muted-foreground">
          {item.type === 'directory' ? '-' : formatSize(item.size)}
        </span>
      ),
    },
    {
      key: 'lastUpdated',
      header: '更新时间',
      render: (item) =>
        item.type === 'directory' ? '-' : formatDate(item.lastUpdated),
    },
    {
      key: 'actions',
      header: '操作',
      align: 'right',
      render: (item) => (
        <div className="flex justify-end gap-2">
          {item.type === 'file' && isImage(item) && (
            <Button
              variant="ghost"
              size="icon"
              onClick={(event) => {
                event.stopPropagation();
                open([{ src: item.path, alt: item.name }]);
              }}
            >
              <Eye className="h-4 w-4" />
            </Button>
          )}
          <Button
            variant="ghost"
            size="icon"
            onClick={(event) => {
              event.stopPropagation();
              onRename(item);
            }}
          >
            <FilePenLine className="h-4 w-4" />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            className="text-destructive hover:text-destructive"
            onClick={(event) => {
              event.stopPropagation();
              onDelete(item);
            }}
          >
            <Trash2 className="h-4 w-4" />
          </Button>
        </div>
      ),
    },
  ];

  // 请求期间用骨架屏占位：避免旧目录的行仍可点击，造成重复进入/串联请求
  if (isLoading) {
    return (
      <div className="bg-card flex min-h-0 flex-1 flex-col overflow-hidden rounded-lg border">
        <div className="min-h-0 flex-1 overflow-hidden">
          <Table containerClassName="overflow-visible">
            <TableHeader className="bg-background sticky top-0 z-10 shadow-sm">
              <TableRow>
                {columns.map((col) => (
                  <TableHead
                    key={col.key}
                    className={col.width}
                    style={{ textAlign: col.align }}
                  >
                    {typeof col.header === 'string' ? (
                      col.header
                    ) : (
                      <Skeleton className="h-4 w-10" />
                    )}
                  </TableHead>
                ))}
              </TableRow>
            </TableHeader>
            <TableBody className="animate-pulse">
              {Array.from({ length: 8 }).map((_, index) => (
                <TableRow key={index}>
                  <TableCell>
                    <Skeleton className="h-4 w-4 rounded" />
                  </TableCell>
                  <TableCell>
                    <Skeleton className="h-10 w-10 rounded" />
                  </TableCell>
                  <TableCell>
                    <Skeleton className="h-4 w-40" />
                  </TableCell>
                  <TableCell>
                    <Skeleton className="h-6 w-64 max-w-full rounded" />
                  </TableCell>
                  <TableCell>
                    <Skeleton className="h-4 w-12" />
                  </TableCell>
                  <TableCell>
                    <Skeleton className="h-4 w-32" />
                  </TableCell>
                  <TableCell>
                    <div className="flex justify-end gap-2">
                      <Skeleton className="h-6 w-6 rounded" />
                      <Skeleton className="h-6 w-6 rounded" />
                      <Skeleton className="h-6 w-6 rounded" />
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      </div>
    );
  }

  return (
    <DataTable
      data={items}
      columns={columns}
      emptyText={emptyText}
      keyExtractor={(item) => item.path}
      virtual={true}
      virtualOptions={{
        estimateSize: 50,
      }}
      rowProps={(item) => ({
        className: cn(
          item.type === 'directory' && 'cursor-pointer',
          selectedPaths.includes(item.path) && 'bg-muted'
        ),
        onClick:
          item.type === 'directory' ? () => onEnterFolder(item) : undefined,
      })}
    />
  );
}
