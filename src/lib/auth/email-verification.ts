/**
 * 邮箱验证码服务（优先 Redis，Redis 不可用时回退进程内存）
 *
 * 采用纯函数式写法：所有状态通过导出函数读写，不使用 class / 面向对象。
 *
 * 规则（与用户确认）：
 * - 6 位数字验证码
 * - 10 分钟有效
 * - 最多 5 次校验，超过后该码作废（需重新获取）
 * - 60s 内不可重发（重发节流，节流时间戳跨验证码复用）
 *
 * 未配置 REDIS_ADDR 或 Redis 连接失败时自动退回模块级 Map：
 * 单实例部署行为不变；多实例部署下验证码不跨实例共享。
 */

import { randomInt } from 'node:crypto';
import { getRedisClient } from '@/lib/redis/client';

export const CODE_TTL_MINUTES = 10; // 10 分钟有效
const CODE_TTL_MS = CODE_TTL_MINUTES * 60 * 1000;
const RESEND_INTERVAL_MS = 60 * 1000; // 60s 重发节流
const MAX_ATTEMPTS = 5; // 最多校验 5 次
const CODE_LENGTH = 6;

// Redis 键前缀（不含邮箱，邮箱在 normalizeEmail 后拼接）
const REDIS_KEY_PREFIX = 'email-verification:';

interface VerificationRecord {
  code: string;
  expiresAt: number; // 过期时间戳
  attempts: number; // 已校验次数
  verified: boolean; // 是否已通过校验（供注册阶段一次性换取）
  lastSentAt: number; // 上次发送时间戳，用于重发节流（跨验证码复用）
}

// email（小写归一化）-> 验证记录；Redis 不可用时的兜底存储
const store = new Map<string, VerificationRecord>();

/** 归一化邮箱：去空格 + 转小写，作为存储键 */
export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

/** 清理已过期记录，避免内存无限增长（Redis 分支由 TTL 自动回收） */
function cleanupExpired(): void {
  const now = Date.now();
  for (const [key, rec] of store) {
    // 记录已过期且距上次发送超过节流窗口，即可回收
    if (rec.expiresAt < now && now - rec.lastSentAt > RESEND_INTERVAL_MS) {
      store.delete(key);
    }
  }
}

// 每 5 分钟清理一次（与 rate-limit 保持一致的做法）
setInterval(cleanupExpired, 5 * 60 * 1000);

/** 生成 6 位数字验证码（密码学安全随机，补齐前导零） */
export function generateCode(): string {
  return randomInt(0, 10 ** CODE_LENGTH)
    .toString()
    .padStart(CODE_LENGTH, '0');
}

/** 读取验证记录：Redis 优先，异常时回退进程内 */
async function readRecord(key: string): Promise<VerificationRecord | null> {
  const client = await getRedisClient();
  if (!client) return store.get(key) ?? null;
  try {
    const raw = await client.get(REDIS_KEY_PREFIX + key);
    return raw ? (JSON.parse(raw) as VerificationRecord) : null;
  } catch (error) {
    console.warn('[email-verification] 读取 Redis 失败，回退进程内存储', error);
    return store.get(key) ?? null;
  }
}

/** 写入验证记录：Redis 优先（TTL 与验证码过期时间对齐），异常时回退进程内 */
async function writeRecord(
  key: string,
  record: VerificationRecord
): Promise<void> {
  const ttlMs = record.expiresAt - Date.now();
  if (ttlMs <= 0) return;

  const client = await getRedisClient();
  if (!client) {
    store.set(key, record);
    return;
  }
  try {
    await client.set(REDIS_KEY_PREFIX + key, JSON.stringify(record), {
      PX: ttlMs,
    });
  } catch (error) {
    console.warn('[email-verification] 写入 Redis 失败，回退进程内存储', error);
    store.set(key, record);
  }
}

/** 删除验证记录（内存与 Redis 同时清理，保证回退后不残留旧状态） */
async function deleteRecord(key: string): Promise<void> {
  store.delete(key);
  const client = await getRedisClient();
  if (!client) return;
  try {
    await client.del(REDIS_KEY_PREFIX + key);
  } catch (error) {
    console.warn('[email-verification] 删除 Redis 记录失败', error);
  }
}

export type IssueCodeResult =
  | { ok: true; code: string }
  | { ok: false; error: 'RESEND_TOO_SOON'; retryAfterMs: number };

/**
 * 生成并写入验证码。
 * 若距上次发送不足 60s，拒绝并返回剩余等待时间（retryAfterMs）。
 * 复用旧记录的 lastSentAt，保证节流窗口不会因重新生成而重置。
 */
export async function issueVerificationCode(
  email: string
): Promise<IssueCodeResult> {
  const key = normalizeEmail(email);
  const now = Date.now();
  const existing = await readRecord(key);

  if (existing && now - existing.lastSentAt < RESEND_INTERVAL_MS) {
    return {
      ok: false,
      error: 'RESEND_TOO_SOON',
      retryAfterMs: RESEND_INTERVAL_MS - (now - existing.lastSentAt),
    };
  }

  const code = generateCode();
  await writeRecord(key, {
    code,
    expiresAt: now + CODE_TTL_MS,
    attempts: 0,
    verified: false,
    lastSentAt: now,
  });
  return { ok: true, code };
}

export type CheckCodeResult =
  | { ok: true }
  | {
      ok: false;
      error:
        | 'CODE_NOT_FOUND'
        | 'CODE_EXPIRED'
        | 'CODE_MISMATCH'
        | 'TOO_MANY_ATTEMPTS';
      remainingAttempts?: number;
    };

/**
 * 校验验证码。
 * 成功后置 verified=true（不删除记录，供注册阶段换取）。
 * 校验失败累加 attempts；达到上限后该码永久失效，需重新获取。
 */
export async function checkVerificationCode(
  email: string,
  code: string
): Promise<CheckCodeResult> {
  const key = normalizeEmail(email);
  const now = Date.now();
  const rec = await readRecord(key);

  if (!rec) {
    return { ok: false, error: 'CODE_NOT_FOUND' };
  }
  if (rec.expiresAt < now) {
    await deleteRecord(key);
    return { ok: false, error: 'CODE_EXPIRED' };
  }
  if (rec.attempts >= MAX_ATTEMPTS) {
    return { ok: false, error: 'TOO_MANY_ATTEMPTS' };
  }

  if (rec.code !== code.trim()) {
    const attempts = rec.attempts + 1;
    await writeRecord(key, { ...rec, attempts });
    if (attempts >= MAX_ATTEMPTS) {
      return { ok: false, error: 'TOO_MANY_ATTEMPTS' };
    }
    return {
      ok: false,
      error: 'CODE_MISMATCH',
      remainingAttempts: MAX_ATTEMPTS - attempts,
    };
  }

  await writeRecord(key, { ...rec, verified: true });
  return { ok: true };
}

/**
 * 是否已通过校验且未过期（不删除记录）。
 * 注册阶段先查询，账户创建成功后再调用 clearVerification 作废，
 * 避免用户名被占用等中途失败时白白消耗掉用户的验证结果。
 */
export async function isVerified(email: string): Promise<boolean> {
  const rec = await readRecord(normalizeEmail(email));
  return Boolean(rec && rec.verified && rec.expiresAt >= Date.now());
}

/** 主动清除某邮箱的验证记录（如注册失败回滚） */
export async function clearVerification(email: string): Promise<void> {
  await deleteRecord(normalizeEmail(email));
}
