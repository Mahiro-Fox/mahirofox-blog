/** 密码长度策略：与 Go 侧 service.PasswordMinLength / PasswordMaxBytes 保持一致（按 UTF-8 字节计）。 */
export const PASSWORD_MIN_LENGTH = 8;
export const PASSWORD_MAX_BYTES = 72;

const encoder = new TextEncoder();

export function passwordByteLength(password: string): number {
  return encoder.encode(password).length;
}

/** 返回错误码；合法时返回 null。 */
export function validatePasswordLength(
  password: string
): 'PASSWORD_TOO_SHORT' | 'PASSWORD_TOO_LONG' | null {
  const bytes = passwordByteLength(password);
  if (bytes < PASSWORD_MIN_LENGTH) return 'PASSWORD_TOO_SHORT';
  if (bytes > PASSWORD_MAX_BYTES) return 'PASSWORD_TOO_LONG';
  return null;
}
