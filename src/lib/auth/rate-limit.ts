interface RateLimitRecord {
  count: number;
  resetTime: number;
}

// 固定窗口 INCR + 首次设置过期时间，保证多实例共享同一份计数
const REDIS_SCRIPT = `
local current = redis.call('INCR', KEYS[1])
if current == 1 then
  redis.call('PEXPIRE', KEYS[1], ARGV[1])
end
local ttl = redis.call('PTTL', KEYS[1])
if ttl < 0 then
  redis.call('PEXPIRE', KEYS[1], ARGV[1])
  ttl = tonumber(ARGV[1])
end
return {current, ttl}
`;

let lastRedisWarnAt = 0;

function warnRedisFallback(error: unknown) {
  const now = Date.now();
  if (now - lastRedisWarnAt < 60_000) return;
  lastRedisWarnAt = now;
  console.warn('[rate-limit] Redis 不可用，回退进程内限流', error);
}

async function checkRedis(
  identifier: string,
  windowMs: number,
  max: number
): Promise<{ success: boolean; remaining: number; resetTime: number } | null> {
  try {
    // 动态导入：只有真正执行限流时才加载 redis 依赖，避免纯单元测试被迫解析 Redis 客户端
    const { getRedisClient } = await import('@/lib/redis/client');
    const client = await getRedisClient();
    if (!client) return null;
    const raw = (await client.eval(REDIS_SCRIPT, {
      keys: [`next:ratelimit:${identifier}`],
      arguments: [String(windowMs)],
    })) as [number, number];
    const [count, ttlRaw] = raw;
    const resetTime = Date.now() + (ttlRaw > 0 ? ttlRaw : windowMs);
    return {
      success: count <= max,
      remaining: Math.max(0, max - count),
      resetTime,
    };
  } catch (error) {
    warnRedisFallback(error);
    return null;
  }
}

// 进程内限流表；用 Map 保证插入顺序，容量超限时可按最旧记录淘汰
const store = new Map<string, RateLimitRecord>();
const MAX_ENTRIES = 10_000;

// 清理过期的记录
function cleanup() {
  const now = Date.now();
  for (const [key, record] of store) {
    if (record.resetTime < now) {
      store.delete(key);
    }
  }
}

// 容量兜底：先清过期项，仍超限则淘汰最早插入的记录，避免 identifier 无界增长
function evictIfNeeded() {
  if (store.size < MAX_ENTRIES) return;
  cleanup();
  while (store.size >= MAX_ENTRIES) {
    const oldest = store.keys().next();
    if (oldest.done) break;
    store.delete(oldest.value);
  }
}

// 每5分钟清理一次（unref 避免阻塞进程退出）
setInterval(cleanup, 5 * 60 * 1000).unref?.();

interface RateLimitOptions {
  windowMs: number; // 时间窗口（毫秒）
  max: number; // 最大请求次数
}

export function createRateLimiter(options: RateLimitOptions) {
  const { windowMs, max } = options;

  return {
    check: async (
      identifier: string
    ): Promise<{ success: boolean; remaining: number; resetTime: number }> => {
      const shared = await checkRedis(identifier, windowMs, max);
      if (shared) return shared;

      const now = Date.now();
      const record = store.get(identifier);

      if (!record || record.resetTime < now) {
        // 新窗口或窗口已过期
        evictIfNeeded();
        store.set(identifier, {
          count: 1,
          resetTime: now + windowMs,
        });
        return {
          success: true,
          remaining: max - 1,
          resetTime: now + windowMs,
        };
      }

      // 在窗口内
      if (record.count >= max) {
        return {
          success: false,
          remaining: 0,
          resetTime: record.resetTime,
        };
      }

      record.count++;
      return {
        success: true,
        remaining: max - record.count,
        resetTime: record.resetTime,
      };
    },
  };
}

// 登录尝试限制：5分钟内最多5次
export const loginRateLimiter = createRateLimiter({
  windowMs: 5 * 60 * 1000, // 5分钟
  max: 5,
});

// API 通用限制：1分钟内最多60次
export const apiRateLimiter = createRateLimiter({
  windowMs: 60 * 1000, // 1分钟
  max: 60,
});

// Server Action 通用限制：1分钟内最多60次
export const serverActionRateLimiter = createRateLimiter({
  windowMs: 60 * 1000, // 1分钟
  max: 60,
});

// 图片处理接口限制：1分钟内最多20次（防 Sharp CPU/内存耗尽）
export const imageProcessRateLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  max: 20,
});
