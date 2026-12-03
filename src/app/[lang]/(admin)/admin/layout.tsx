import { Metadata } from 'next';
import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { adminGetPendingGuestbookCount } from '@/actions/admin/guestbook-actions';
import AdminShell from '@/components/admin/admin-shell';
import { QueryToast } from '@/components/admin/query-toast';
import { getDictionary } from '@/i18n/dictionary';
import { DictionaryProvider } from '@/i18n/dictionary-provider';
import { localizePath, stripLocalePrefix } from '@/i18n/utils';
import { verifyAuth } from '@/lib/auth/admin-auth';
import { requirePermission } from '@/lib/auth/permissions';

export const metadata: Metadata = {
  title: 'Admin Panel',
  description: 'Admin panel',
  keywords: ['admin', 'panel'],
  robots: {
    index: false,
    follow: false,
  },
};

interface AdminLayoutProps {
  children: React.ReactNode;
  params: Promise<{ lang: string }>;
}

export default async function AdminLayout({
  children,
  params,
}: AdminLayoutProps) {
  const { lang } = await params;
  const [dictionary, authCheck, permissionCheck] = await Promise.all([
    getDictionary(lang, 'header'),
    verifyAuth(),
    requirePermission('guestbook:read'),
  ]);
  // 虽然已经在 proxy 中处理了认证，但是这里还是再次检查一下，确保安全
  // 这样可以确保在代理中间件处理完成后，用户信息会被正确设置

  if (!authCheck.success) {
    // Get current pathname for redirect
    const headersList = await headers();
    const pathname = headersList.get('x-pathname') || '';
    // 用当前语言生成规范登录路径，避免 proxy 再补一次语言前缀 307
    const loginPath = localizePath('/login', lang);
    const redirectUrl = pathname
      ? `${loginPath}?redirect=${encodeURIComponent(stripLocalePrefix(pathname))}`
      : loginPath;
    redirect(redirectUrl);
  }

  const currentUser = authCheck;

  // 获取未审核的留言条数
  let guestbookPendingCount = 0;
  if (permissionCheck.allowed && !currentUser.mustChangePassword) {
    const result = await adminGetPendingGuestbookCount();
    guestbookPendingCount = result.success ? result.data : 0;
  }

  return (
    <DictionaryProvider dictionary={dictionary}>
      <QueryToast />
      <AdminShell
        currentUser={{
          id: String(currentUser.userId),
          username: String(currentUser.username),
          avatar: String(
            currentUser.avatar || '/uploads/images/avatar/default-avatar.webp'
          ),
          role: currentUser.role as UserRole,
          mustChangePassword: currentUser.mustChangePassword,
        }}
        guestbookPendingCount={guestbookPendingCount}
      >
        {children}
      </AdminShell>
    </DictionaryProvider>
  );
}
