/**
 * 可选的 Redis 客户端（懒连接单例）。
 *
 * Redis 只承载跨实例共享的短生命周期状态（限流计数、邮箱验证码）：
 * - 未配置 REDIS_ADDR 或连接失败时返回 null，调用方回退进程内实现；
 * - 连接失败的结果会被缓存，避免每个请求都重试建连拖慢响应。
 */

import { optionalEnv } from '@/config';
import { createClient } from 'redis';

/**
 * 独立封装建连参数，让客户端类型从实际调用推导。
 * 直接用 ReturnType<typeof createClient> 会得到泛型上界（模块/函数为泛型参数），
 * 与真实实例化出的类型不兼容，导致赋值报 TS2322。
 */
function createRedisClient(host: string, port: number, password?: string) {
  return createClient({
    socket: { host, port, connectTimeout: 3000 },
    password,
  });
}

type RedisClient = ReturnType<typeof createRedisClient>;

let clientPromise: Promise<RedisClient | null> | null = null;

/** 解析 host:port 形式的地址；端口非法时回落 6379 */
function parseAddr(addr: string): { host: string; port: number } {
  const [host, portRaw] = addr.split(':');
  const port = Number(portRaw);
  return { host, port: Number.isInteger(port) && port > 0 ? port : 6379 };
}

async function connect(): Promise<RedisClient | null> {
  const addr = optionalEnv('REDIS_ADDR');
  if (!addr) return null;

  const { host, port } = parseAddr(addr);
  // 密码为空表示 Redis 未开启认证，属正常配置，因此不走 optionalEnv（避免误告警）
  const password = process.env.REDIS_PASSWORD?.trim() || undefined;
  const client = createRedisClient(host, port, password);
  client.on('error', (error: Error) => {
    console.warn('[redis] 连接异常，相关功能回退进程内实现', error);
  });

  try {
    await client.connect();
    console.log('[redis] 连接成功', addr);
    return client;
  } catch (error) {
    console.warn('[redis] 连接失败，相关功能回退进程内实现', error);
    await client.disconnect().catch(() => undefined);
    return null;
  }
}

/** 获取共享 Redis 客户端；不可用时返回 null（进程内只尝试建连一次） */
export function getRedisClient(): Promise<RedisClient | null> {
  if (!clientPromise) {
    clientPromise = connect();
  }
  return clientPromise;
}
