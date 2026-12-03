'use server';

import path from 'path';
import { userStore } from '@/store/user-store';
import { verifyAuth } from '@/lib/auth/admin-auth';
import { validatePasswordLength } from '@/lib/auth/password-policy';
import { requirePermission } from '@/lib/auth/permissions';
import { goFetch, withGoAuth } from '@/lib/integrations/go-api';
import { uploadAssetFile } from '@/lib/storage/upload-file';
import { deleteUploadFile, resolveUploadKey } from '@/lib/storage/uploads';
import {
  consumeRateLimit,
  getAdminActionContext,
  withActionPermission,
  type ActionResponse,
} from '@/utils/action-response';
import { createLogger } from '@/utils/logger';
import { getErrorMessage } from '@/utils/utils';

const logger = createLogger('UserActions');

export async function adminGetUsers(): Promise<ActionResponse<UserResponse[]>> {
  return withActionPermission('users:read', async (_user, ctx) => {
    const users = await userStore.getAll(ctx);
    return { success: true, data: users };
  });
}

export async function adminCreateUser(input: {
  username: string;
  password: string;
  role: UserRole;
}): Promise<ActionResponse<void>> {
  return withActionPermission(
    'users:create',
    async (user, ctx) => {
      if (!input.username || !input.password || !input.role) {
        return { success: false, error: '缺少必要字段' };
      }

      if (!['super_admin', 'user'].includes(input.role)) {
        return { success: false, error: '无效的角色类型' };
      }

      await userStore.create(
        {
          username: input.username,
          password: input.password,
          role: input.role,
        },
        ctx
      );

      logger.info('创建用户成功', {
        username: input.username,
        adminId: user.id,
      });
      return { success: true, data: undefined };
    },
    { rateLimitKey: 'user' }
  );
}

export async function adminUploadAvatar(
  formData: FormData
): Promise<ActionResponse<{ avatar: string; message: string }>> {
  try {
    // 1. 验证登录状态
    const authCheck = await verifyAuth();
    if (!authCheck.success) {
      return { success: false, error: '未登录' };
    }

    const userId = authCheck.userId as string;

    const limited = await consumeRateLimit(userId, 'user');
    if (limited) return limited;

    // 自定义流程不走 withActionPermission，这里显式取身份上下文用于透传
    const ctx = await getAdminActionContext();

    // 3. 获取用户信息
    const user = await userStore.getById(userId, ctx);
    if (!user) {
      return { success: false, error: '用户不存在' };
    }

    // 4. 直接上传到存储层（R2 / 本地 uploads）：
    //    图片经 sharp 转 WebP + 保留源文件
    const file = formData.get('avatar') as File | null;
    if (!file) {
      return { success: false, error: '未提供图片文件' };
    }
    const uploadData = await uploadAssetFile(file, {
      dir: 'images/avatar',
      target: 'image',
      quality: 80,
    });
    const avatarUrl = uploadData.url;

    // 5. 删除旧头像（如果不是默认头像）
    if (user.avatar && !user.avatar.includes('default')) {
      try {
        const oldFileName = path.basename(user.avatar);
        await deleteUploadFile(
          resolveUploadKey(`/uploads/images/avatar/${oldFileName}`)
        );
      } catch {
        // 忽略删除失败（文件可能不存在）
      }
    }

    // 6. 更新用户头像路径
    await userStore.update(userId, { avatar: avatarUrl }, ctx);

    logger.info('更新头像成功', { userId });
    return {
      success: true,
      data: {
        avatar: avatarUrl,
        message: '头像更新成功',
      },
    };
  } catch (error) {
    logger.error('头像上传失败', error);
    return { success: false, error: getErrorMessage(error, '头像上传失败') };
  }
}

export async function adminDeleteUser(input: {
  id: string;
}): Promise<ActionResponse<void>> {
  return withActionPermission(
    'users:delete',
    async (user, ctx) => {
      const currentUser = user;

      if (currentUser.id === input.id) {
        return { success: false, error: '不能删除自己' };
      }

      const deleted = await userStore.delete(input.id, ctx);
      if (!deleted) {
        return { success: false, error: '用户不存在' };
      }

      logger.info('删除用户成功', { targetUserId: input.id, adminId: user.id });
      return { success: true, data: undefined };
    },
    { rateLimitKey: 'user' }
  );
}

/** 管理员修改自己的密码（强制改密流程使用，不走 users:updatePassword 权限）。 */
export async function adminUpdateOwnPassword(input: {
  password: string;
}): Promise<ActionResponse<void>> {
  try {
    const authCheck = await verifyAuth();
    if (!authCheck.success) {
      return { success: false, error: 'unauthorized' };
    }
    const passwordError = validatePasswordLength(input.password);
    if (passwordError) {
      return { success: false, error: passwordError };
    }
    const ctx = await getAdminActionContext();
    await goFetch(
      '/api/admin/auth/password',
      withGoAuth(ctx, {
        method: 'PUT',
        body: JSON.stringify({ password: input.password }),
        parseJson: false,
      })
    );
    logger.info('管理员修改自己的密码成功', {
      adminId: authCheck.userId,
    });
    return { success: true, data: undefined };
  } catch (error) {
    logger.error('管理员修改自己的密码失败', error, {
      action: 'adminUpdateOwnPassword',
    });
    return {
      success: false,
      error: getErrorMessage(error, '修改密码失败'),
    };
  }
}

export async function adminUpdateUserPassword(input: {
  id: string;
  password: string;
}): Promise<ActionResponse<void>> {
  try {
    const authCheck = await verifyAuth();
    if (!authCheck.success) {
      return { success: false, error: 'unauthorized' };
    }

    const currentUser = authCheck;
    const isSelf = currentUser.userId === input.id;
    const isSuperAdmin = currentUser.role === 'super_admin';

    const limited = await consumeRateLimit(currentUser.userId, 'user');
    if (limited) return limited;

    // 自定义流程不走 withActionPermission，这里显式取身份上下文用于透传
    const ctx = await getAdminActionContext();

    if (!input.password) {
      return { success: false, error: '请提供新密码' };
    }

    if (isSuperAdmin) {
      // super_admin 修改其他用户密码需要 users:update 权限
      if (!isSelf) {
        const permCheck = await requirePermission('users:update');
        if (!permCheck.allowed) {
          return { success: false, error: 'unauthorized' };
        }
      }
    } else {
      // 普通用户只能修改自己密码
      if (!isSelf) {
        return { success: false, error: '只能修改自己的信息' };
      }

      const permCheck = await requirePermission('users:updatePassword');
      if (!permCheck.allowed) {
        return { success: false, error: 'unauthorized' };
      }
    }

    const updated = await userStore.update(
      input.id,
      { password: input.password },
      ctx
    );
    if (!updated) {
      return { success: false, error: '目标用户不存在' };
    }

    logger.info('修改用户密码成功', {
      targetUserId: input.id,
      adminId: currentUser.userId,
    });
    return { success: true, data: undefined };
  } catch (error) {
    logger.error('修改用户密码失败', error, { targetUserId: input.id });
    return {
      success: false,
      error: getErrorMessage(error, '修改用户密码失败'),
    };
  }
}
