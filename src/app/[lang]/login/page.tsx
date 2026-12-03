'use client';

import { ADMIN_JUST_LOGGED_OUT_KEY } from '@/constant';
import { useSearchParams } from 'next/navigation';
import { toast } from 'sonner';
import { Suspense, useEffect, useState } from 'react';
import { checkLogin, login } from '@/actions/admin/auth';
import { Button } from '@/components/shadcn-ui/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/shadcn-ui/card';
import { Input } from '@/components/shadcn-ui/input';
import { Label } from '@/components/shadcn-ui/label';
import { useLocalizedRouter } from '@/hooks/use-localized-router';
import { useT } from '@/i18n/dictionary-provider';

function LoginForm() {
  const t = useT();
  const router = useLocalizedRouter();
  const searchParams = useSearchParams();
  // 统一生成规范路径，避免 proxy 再做一次语言前缀 307
  const resolveTarget = () =>
    router.localizeHref(searchParams.get('redirect') || '/admin');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [rateLimitTime, setRateLimitTime] = useState<number | null>(null);

  // 速率限制倒计时
  useEffect(() => {
    if (!rateLimitTime || rateLimitTime <= 0) return;

    const timer = setInterval(() => {
      setRateLimitTime((prev) => {
        if (prev === null || prev <= 1) {
          return null;
        }
        return prev - 1;
      });
    }, 1000);

    return () => clearInterval(timer);
  }, [rateLimitTime]);

  // 检查是否已经登录
  useEffect(() => {
    // 刚登出时直接跳过校验，省掉一次注定失败的 Go 请求
    if (sessionStorage.getItem(ADMIN_JUST_LOGGED_OUT_KEY) === '1') {
      sessionStorage.removeItem(ADMIN_JUST_LOGGED_OUT_KEY);
      return;
    }
    const checkAuth = async () => {
      try {
        const result = await checkLogin();
        if (result.success) {
          // 已登录，跳转到管理后台
          router.localizeReplace(resolveTarget());
        }
      } catch {
        // 未登录，留在登录页
      }
    };

    checkAuth();
    // resolveTarget 内部读取 searchParams，变化时重新校验即可
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [router, searchParams]);

  const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setLoading(true);
    setRateLimitTime(null);

    try {
      const result = await login(username, password);

      if (!result.success) {
        toast.error(result.error || t('login.login_failed'));
      } else {
        toast.success(t('login.login_success'));
        // 登录成功，先预热目标 RSC，再跳转；replace 避免回退又回到登录页
        const target = resolveTarget();
        router.prefetch(target);
        router.localizeReplace(target);
      }
    } catch {
      toast.error(t('login.login_failed_retry'));
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="bg-muted/50 flex min-h-screen items-center justify-center p-4">
      <Card className="w-full max-w-sm">
        <CardHeader className="space-y-1">
          <CardTitle className="text-center text-2xl font-bold">
            {t('login.admin_panel')}
          </CardTitle>
          <CardDescription className="text-center">
            {t('login.page_description')}
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={handleSubmit} className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="username">{t('login.username')}</Label>
              <Input
                id="username"
                type="text"
                placeholder={t('login.enter_username')}
                value={username}
                onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                  setUsername(e.target.value)
                }
                required
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="password">{t('login.password')}</Label>
              <Input
                id="password"
                type="password"
                placeholder={t('login.enter_password')}
                value={password}
                onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                  setPassword(e.target.value)
                }
                required
              />
            </div>
            <Button
              type="submit"
              className="w-full"
              disabled={loading || !!rateLimitTime}
            >
              {rateLimitTime
                ? `${t('login.wait')} ${Math.ceil(rateLimitTime / 60)}分 ${rateLimitTime % 60}秒`
                : loading
                  ? t('login.logging_in')
                  : t('login.login')}
            </Button>
            {rateLimitTime && (
              <p className="text-muted-foreground text-center text-sm">
                {t('login.rate_limit_warning')}
              </p>
            )}
          </form>
        </CardContent>
      </Card>
    </div>
  );
}

function LoginFallback() {
  const t = useT();
  return (
    <div className="bg-muted/50 flex min-h-screen items-center justify-center p-4">
      <Card className="w-full max-w-sm">
        <CardHeader className="space-y-1">
          <CardTitle className="text-center text-2xl font-bold">
            {t('login.admin_panel')}
          </CardTitle>
          <CardDescription className="text-center">
            {t('login.loading')}
          </CardDescription>
        </CardHeader>
        <CardContent className="flex justify-center py-8">
          <div className="border-primary h-8 w-8 animate-spin rounded-full border-2 border-t-transparent" />
        </CardContent>
      </Card>
    </div>
  );
}

export default function LoginPage() {
  return (
    <Suspense fallback={<LoginFallback />}>
      <LoginForm />
    </Suspense>
  );
}
