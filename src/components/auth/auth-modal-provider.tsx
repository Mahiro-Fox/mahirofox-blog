'use client';

import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState,
} from 'react';
import { getAuthModalPhotos } from '@/actions/app/photos';
import type { PhotoItem } from '@/lib/content/photos';
import { AuthModal } from './auth-modal';

interface AuthModalOpenOptions {
  /** 登录/注册成功后的跳转地址；不传则仅刷新当前页数据 */
  redirectTo?: string;
  /** 成功回调（在关闭弹窗之前调用） */
  onSuccess?: ({ email }: { email: string }) => void;
}

interface AuthModalContextValue {
  openAuthModal: (options?: AuthModalOpenOptions) => void;
  closeAuthModal: () => void;
}

const AuthModalContext = createContext<AuthModalContextValue | null>(null);

/**
 * 全局登录/注册弹窗 Provider（挂载于 (app) 布局）。
 * 让 header、chat 等页面就地打开弹窗，而不是跳转到独立路由。
 */
export function AuthModalProvider({
  children,
  googleEnabled,
}: {
  children?: React.ReactNode;
  /** 是否展示「使用 Google 继续」 */
  googleEnabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [options, setOptions] = useState<AuthModalOpenOptions>({});
  // 写真图只在首次打开弹窗时取一次，避免每个前台页面渲染都扫描图库
  // null 表示尚未加载完成（弹窗左侧先占位，避免图片到达后布局突变）
  const [photos, setPhotos] = useState<PhotoItem[] | null>(null);
  const photosRequested = useRef(false);

  const openAuthModal = useCallback((opts: AuthModalOpenOptions = {}) => {
    setOptions(opts);
    setOpen(true);
    if (!photosRequested.current) {
      photosRequested.current = true;
      getAuthModalPhotos()
        .then((items) => setPhotos(items ?? []))
        .catch(() => setPhotos([]));
    }
  }, []);

  const closeAuthModal = useCallback(() => setOpen(false), []);

  const value = useMemo(
    () => ({ openAuthModal, closeAuthModal }),
    [openAuthModal, closeAuthModal]
  );

  return (
    <AuthModalContext.Provider value={value}>
      {children}
      <AuthModal
        open={open}
        onOpenChange={setOpen}
        redirectTo={options.redirectTo}
        onSuccess={({ email }) => options.onSuccess?.({ email })}
        photos={photos}
        googleEnabled={googleEnabled}
      />
    </AuthModalContext.Provider>
  );
}

/**
 * 在 (app) 布局内获取弹窗控制句柄。
 * 返回 null 表示当前不在 Provider 内（如 (bare) 布局），调用方需自行兜底。
 */
export function useAuthModal(): AuthModalContextValue | null {
  return useContext(AuthModalContext);
}
