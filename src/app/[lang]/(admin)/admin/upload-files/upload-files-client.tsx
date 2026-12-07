'use client';

import { ChevronLeft, ChevronRight, Search, X } from 'lucide-react';
import { toast } from 'sonner';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  adminGetUploadFiles,
  cacheUploadPath,
  createFolder,
  deleteFile,
  deleteFiles,
  renameFile,
} from '@/actions/admin/upload-files-actions';
import { AdminPageLayout } from '@/components/admin/admin-page-layout';
import { Button } from '@/components/shadcn-ui/button';
import { Input } from '@/components/shadcn-ui/input';
import { BreadcrumbNav } from './_components/breadcrumb-nav';
import { BulkDeleteDialog } from './_components/bulk-delete-dialog';
import {
  DeleteFileDialog,
  NewFolderDialog,
  RenameDialog,
} from './_components/file-dialogs';
import { FileTable } from './_components/file-table';
import { buildPageActions } from './_components/page-actions';
import type {
  FileItem,
  FileListResponse,
  UploadFilesClientProps,
} from './_components/types';
import {
  uploadFiles,
  validateUploadSelection,
} from './_components/upload-utils';

/** 每页条目数：一次 ListObjectsV2 请求拉满，减少 R2 列举操作次数 */
const PAGE_SIZE = 50;

export default function UploadFilesClient({
  initialData,
}: UploadFilesClientProps) {
  const [currentPath, setCurrentPath] = useState(initialData.currentPath);
  const [data, setData] = useState<FileListResponse>(initialData);
  const hasMountedRef = useRef(false);
  // 请求序号：搜索场景下快速输入会并发多个请求，只采纳最后一次结果
  const requestSeqRef = useRef(0);
  const [loading, setLoading] = useState(false);
  // 搜索：输入值防抖后成为实际生效的名称前缀
  const [searchInput, setSearchInput] = useState('');
  const [searchKeyword, setSearchKeyword] = useState('');
  // 分页：cursor 为 R2 原生游标；pageCursors 记录每页入口游标，便于回退
  const [pageIndex, setPageIndex] = useState(0);
  const [pageCursors, setPageCursors] = useState<Array<string | undefined>>([
    undefined,
  ]);
  const currentCursor = pageCursors[pageIndex];
  const [selectedItem, setSelectedItem] = useState<FileItem | null>(null);
  const [isDeleteDialogOpen, setIsDeleteDialogOpen] = useState(false);
  const [isUploading, setIsUploading] = useState(false);
  const [isNewFolderDialogOpen, setIsNewFolderDialogOpen] = useState(false);
  const [newFolderName, setNewFolderName] = useState('');
  const [isCreatingFolder, setIsCreatingFolder] = useState(false);
  const [isRenameDialogOpen, setIsRenameDialogOpen] = useState(false);
  const [newName, setNewName] = useState('');
  const [isRenaming, setIsRenaming] = useState(false);
  const [selectedPaths, setSelectedPaths] = useState<string[]>([]);
  const [isBulkDeleteOpen, setIsBulkDeleteOpen] = useState(false);
  const [isBulkDeleting, setIsBulkDeleting] = useState(false);

  // 获取文件列表（游标分页，返回结果便于删除后判断是否空页）
  const fetchFiles = useCallback(
    async (
      path: string,
      cursor: string | undefined,
      namePrefix: string
    ): Promise<FileListResponse | null> => {
      const seq = ++requestSeqRef.current;
      try {
        setLoading(true);
        const result = await adminGetUploadFiles(path, {
          cursor,
          pageSize: PAGE_SIZE,
          namePrefix: namePrefix || undefined,
        });
        // 已有更新的请求发出时，丢弃本次结果，避免搜索时旧结果覆盖新结果
        if (seq !== requestSeqRef.current) return null;
        if (result.success && result.data) {
          setData(result.data);
          return result.data;
        }
        if (!result.success) {
          toast.error(result.error || '获取文件列表失败');
        }
        return null;
      } catch {
        if (seq === requestSeqRef.current) {
          toast.error('获取文件列表失败');
        }
        return null;
      } finally {
        if (seq === requestSeqRef.current) {
          setLoading(false);
        }
      }
    },
    []
  );

  /** 操作后刷新当前页；当前页被删空时自动退回上一页 */
  const refreshCurrentPage = async () => {
    const result = await fetchFiles(currentPath, currentCursor, searchKeyword);
    if (result && result.items.length === 0 && pageIndex > 0) {
      const prevIndex = pageIndex - 1;
      setPageIndex(prevIndex);
      setSelectedPaths([]);
      void fetchFiles(currentPath, pageCursors[prevIndex], searchKeyword);
    }
  };

  // 输入防抖：停止输入 300ms 后才把关键词作为前缀发起请求
  useEffect(() => {
    const timer = setTimeout(() => {
      setSearchKeyword(searchInput.trim());
    }, 300);
    return () => clearTimeout(timer);
  }, [searchInput]);

  useEffect(() => {
    if (!hasMountedRef.current) {
      hasMountedRef.current = true;
      return;
    }

    // 切换目录或关键词变化时回到第一页：R2 游标与原 Prefix 绑定，不能跨前缀复用
    setPageIndex(0);
    setPageCursors([undefined]);
    setSelectedPaths([]);
    void fetchFiles(currentPath, undefined, searchKeyword);
  }, [currentPath, searchKeyword, fetchFiles]);

  // 缓存当前路径到服务端
  useEffect(() => {
    let isMounted = true;

    const cachePath = async () => {
      const result = await cacheUploadPath(currentPath);
      if (!result.success && isMounted) {
        console.error('缓存路径失败:', result.error);
      }
    };

    cachePath();

    return () => {
      isMounted = false;
    };
  }, [currentPath]);

  /** 切换目录时清空搜索，避免把上一个目录的前缀带到新目录 */
  const navigateToPath = (nextPath: string) => {
    setSelectedPaths([]);
    setSearchInput('');
    setSearchKeyword('');
    if (nextPath === currentPath) return;
    // 立即进入 loading：目录请求返回前用骨架屏替换旧列表，防止旧行被再次点击
    setLoading(true);
    setCurrentPath(nextPath);
  };

  // 进入文件夹
  const enterFolder = (folder: FileItem) => {
    if (folder.type === 'directory') {
      navigateToPath(
        currentPath ? `${currentPath}/${folder.name}` : folder.name
      );
    }
  };

  // 返回上级目录
  const goBack = () => {
    if (!currentPath) return;
    const parts = currentPath.split('/');
    parts.pop();
    navigateToPath(parts.join('/'));
  };

  // 点击面包屑跳转
  const navigateToBreadcrumb = (index: number) => {
    if (!data) return;
    const parts = data.breadcrumb.slice(0, index + 1);
    navigateToPath(parts.join('/'));
  };

  // 新建文件夹
  const handleCreateFolder = async () => {
    if (!newFolderName.trim()) return;

    setIsCreatingFolder(true);
    try {
      const result = await createFolder(currentPath, newFolderName.trim());

      if (result.success) {
        toast.success('文件夹创建成功');
        setIsNewFolderDialogOpen(false);
        setNewFolderName('');
        await refreshCurrentPage();
      } else {
        toast.error(result.error || '创建失败');
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '创建失败');
    } finally {
      setIsCreatingFolder(false);
    }
  };

  // 上传文件
  const handleUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const selectedFiles = e.target.files;
    if (!selectedFiles || selectedFiles.length === 0) return;

    // 前端验证
    if (!validateUploadSelection(selectedFiles)) {
      e.target.value = '';
      return;
    }

    setIsUploading(true);

    try {
      await uploadFiles(currentPath, selectedFiles);
      void refreshCurrentPage();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '上传失败');
    } finally {
      setIsUploading(false);
      e.target.value = '';
    }
  };

  // 删除文件/文件夹
  const handleDelete = async () => {
    if (!selectedItem) return;

    try {
      const result = await deleteFile(selectedItem.path);

      if (result.success) {
        toast.success(
          selectedItem.type === 'directory' ? '文件夹删除成功' : '文件删除成功'
        );
        setIsDeleteDialogOpen(false);
        setSelectedItem(null);
        void refreshCurrentPage();
      } else {
        toast.error(result.error || '删除失败');
      }
    } catch {
      toast.error('删除失败');
    }
  };

  // 重命名
  const handleRename = async () => {
    if (!selectedItem || !newName.trim()) return;

    setIsRenaming(true);
    try {
      const result = await renameFile(selectedItem.path, newName.trim());

      if (result.success) {
        toast.success('重命名成功');
        setIsRenameDialogOpen(false);
        setNewName('');
        void refreshCurrentPage();
      } else {
        toast.error(result.error || '重命名失败');
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '重命名失败');
    } finally {
      setIsRenaming(false);
    }
  };

  // 打开重命名对话框
  const openRenameDialog = (item: FileItem) => {
    setSelectedItem(item);
    setNewName(item.name);
    setIsRenameDialogOpen(true);
  };

  // 多选
  const toggleSelect = (path: string) => {
    setSelectedPaths((prev) =>
      prev.includes(path)
        ? prev.filter((item) => item !== path)
        : [...prev, path]
    );
  };

  const toggleSelectAll = () => {
    setSelectedPaths((prev) =>
      prev.length === items.length ? [] : items.map((item) => item.path)
    );
  };

  // 下一页：把当前页游标压栈，R2 返回的游标透传到下一次请求
  const goNextPage = () => {
    const next = data?.nextCursor;
    if (!next) return;
    setPageCursors((prev) => {
      const nextCursors = prev.slice(0, pageIndex + 1);
      nextCursors[pageIndex + 1] = next;
      return nextCursors;
    });
    setPageIndex(pageIndex + 1);
    setSelectedPaths([]);
    void fetchFiles(currentPath, next, searchKeyword);
  };

  const goPrevPage = () => {
    if (pageIndex === 0) return;
    const prevIndex = pageIndex - 1;
    setPageIndex(prevIndex);
    setSelectedPaths([]);
    void fetchFiles(currentPath, pageCursors[prevIndex], searchKeyword);
  };

  // 批量删除
  const handleBulkDelete = async () => {
    if (selectedPaths.length === 0) return;

    setIsBulkDeleting(true);
    try {
      const result = await deleteFiles(selectedPaths);

      if (result.success && result.data) {
        const { deleted, failed } = result.data;
        if (failed.length === 0) {
          toast.success(`已删除 ${deleted.length} 项`);
        } else {
          toast.warning(
            `${deleted.length} 项删除成功, ${failed.length} 项失败`
          );
          failed.forEach((item) => toast.error(`${item.path}: ${item.error}`));
        }
        setIsBulkDeleteOpen(false);
        setSelectedPaths([]);
        void refreshCurrentPage();
      } else if (!result.success) {
        toast.error(result.error || '删除失败');
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '删除失败');
    } finally {
      setIsBulkDeleting(false);
    }
  };

  const items = data?.items || [];
  const selectedItems = items.filter((item) =>
    selectedPaths.includes(item.path)
  );
  const selectedFolderCount = selectedItems.filter(
    (item) => item.type === 'directory'
  ).length;
  const selectedFileCount = selectedItems.length - selectedFolderCount;

  const actions = buildPageActions({
    isUploading,
    selectedFolderCount,
    selectedFileCount,
    onNewFolder: () => setIsNewFolderDialogOpen(true),
    onUpload: () => document.getElementById('file-upload')?.click(),
    onBulkDelete: () => setIsBulkDeleteOpen(true),
  });

  return (
    <>
      <AdminPageLayout
        title={
          <BreadcrumbNav
            currentPath={currentPath}
            breadcrumb={data?.breadcrumb ?? []}
            onGoBack={goBack}
            onHome={() => navigateToPath('')}
            onNavigate={navigateToBreadcrumb}
          />
        }
        description={`文件列表 (第 ${pageIndex + 1} 页 · ${items.length} 项)${
          searchKeyword ? ` · 前缀 “${searchKeyword}”` : ''
        }`}
        actions={actions}
        primaryActions={[
          <div className="relative max-w-xs">
            <Search className="text-muted-foreground pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2" />
            <Input
              value={searchInput}
              onChange={(event) => setSearchInput(event.target.value)}
              placeholder="按名称前缀搜索当前目录"
              aria-label="按名称前缀搜索当前目录"
              className="h-8 pr-9 pl-9"
            />
            {searchInput && (
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label="清空搜索"
                className="absolute top-1/2 right-1 h-7 w-7 -translate-y-1/2"
                onClick={() => setSearchInput('')}
              >
                <X className="h-4 w-4" />
              </Button>
            )}
          </div>,
        ]}
      >
        <FileTable
          items={items}
          selectedPaths={selectedPaths}
          isLoading={loading}
          onToggleSelect={toggleSelect}
          onToggleSelectAll={toggleSelectAll}
          onEnterFolder={enterFolder}
          onRename={openRenameDialog}
          onDelete={(item) => {
            setSelectedItem(item);
            setIsDeleteDialogOpen(true);
          }}
          emptyText={searchKeyword ? '没有匹配的文件' : '暂无文件'}
        />
        <div className="flex items-center justify-between py-3">
          <span className="text-muted-foreground text-sm">
            第 {pageIndex + 1} 页 · 本页 {items.length} 项
            {loading && ' · 加载中...'}
          </span>
          <div className="flex gap-2">
            <Button
              variant="outline"
              size="sm"
              disabled={pageIndex === 0 || loading}
              onClick={goPrevPage}
            >
              <ChevronLeft className="mr-1 h-4 w-4" />
              上一页
            </Button>
            <Button
              variant="outline"
              size="sm"
              disabled={!data?.nextCursor || loading}
              onClick={goNextPage}
            >
              下一页
              <ChevronRight className="ml-1 h-4 w-4" />
            </Button>
          </div>
        </div>
      </AdminPageLayout>

      <Input
        type="file"
        onChange={handleUpload}
        disabled={isUploading}
        className="hidden"
        id="file-upload"
        multiple
      />

      <NewFolderDialog
        open={isNewFolderDialogOpen}
        onOpenChange={setIsNewFolderDialogOpen}
        value={newFolderName}
        onValueChange={setNewFolderName}
        isCreating={isCreatingFolder}
        onCreate={handleCreateFolder}
      />

      <RenameDialog
        open={isRenameDialogOpen}
        onOpenChange={setIsRenameDialogOpen}
        selectedName={selectedItem?.name}
        value={newName}
        onValueChange={setNewName}
        isRenaming={isRenaming}
        onRename={handleRename}
      />

      <DeleteFileDialog
        open={isDeleteDialogOpen}
        onOpenChange={setIsDeleteDialogOpen}
        selectedItem={selectedItem}
        onConfirm={handleDelete}
      />

      <BulkDeleteDialog
        open={isBulkDeleteOpen}
        onOpenChange={setIsBulkDeleteOpen}
        folderCount={selectedFolderCount}
        fileCount={selectedFileCount}
        isDeleting={isBulkDeleting}
        onConfirm={handleBulkDelete}
      />
    </>
  );
}
