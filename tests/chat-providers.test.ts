import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { verifyUserAuth, generateTitle, updateTitle } = vi.hoisted(() => ({
  verifyUserAuth: vi.fn(),
  generateTitle: vi.fn(),
  updateTitle: vi.fn(),
}));

vi.mock('next/cache', () => ({ unstable_cache: (fn: unknown) => fn }));
vi.mock('@/lib/auth/user-auth', () => ({ verifyUserAuth }));
vi.mock('@/lib/ai/ai-title', () => ({ generateTitle }));
vi.mock('@/store/conversation-store', () => ({
  conversationStore: { updateTitle },
}));

const request = vi.fn<typeof fetch>();
const input = { conversationId: 'id', userMessage: '你好' };

describe('聊天模型按需加载', () => {
  beforeEach(() => {
    vi.stubEnv('NEXT_PUBLIC_APP_URL', 'https://example.com');
    vi.stubGlobal('fetch', request);
    verifyUserAuth.mockResolvedValue({ success: false });
    generateTitle.mockResolvedValue('标题');
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.resetAllMocks();
  });

  it('导入首页共享配置和聊天模块不会请求模型列表', async () => {
    vi.resetModules();
    const { PROVIDERS } = await import('@/config');
    await import('@/actions/app/free-models');
    await import('@/actions/app/generate-title');
    expect(PROVIDERS.map((p) => p.value)).toContain('openrouter');
    expect(request).not.toHaveBeenCalled();
  });

  it('登录用户的标题使用本地 DeepSeek 配置', async () => {
    const { generateConversationTitle } = await import(
      '@/actions/app/generate-title'
    );
    verifyUserAuth.mockResolvedValue({ success: true, userId: 'user' });
    await generateConversationTitle(input);
    expect(request).not.toHaveBeenCalled();
    expect(generateTitle).toHaveBeenCalledWith(
      '你好',
      'deepseek',
      'deepseek-flash'
    );
    expect(updateTitle).toHaveBeenCalledWith('user', 'id', '标题');
  });

  it('访客生成标题时才取列表，使用首个有效模型', async () => {
    const { generateConversationTitle } = await import(
      '@/actions/app/generate-title'
    );
    request.mockResolvedValue(
      Response.json({
        data: {
          models: [{ name: '缺少标识' }, { name: '可用', slug: 'demo:free' }],
        },
      })
    );
    const result = await generateConversationTitle(input);
    expect(request).toHaveBeenCalledTimes(1);
    expect(generateTitle).toHaveBeenCalledWith(
      '你好',
      'openrouter',
      'demo:free'
    );
    expect(result.didUpdateDB).toBe(false);
  });

  it('列表为空时使用截取的消息，避免提交空模型', async () => {
    const { generateConversationTitle } = await import(
      '@/actions/app/generate-title'
    );
    vi.spyOn(console, 'error').mockImplementation(() => {});
    request.mockResolvedValue(Response.json({ data: { models: [] } }));
    const result = await generateConversationTitle(input);
    expect(result.title).toBe('你好...');
    expect(generateTitle).not.toHaveBeenCalled();
  });
});
