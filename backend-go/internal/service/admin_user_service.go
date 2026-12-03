package service

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/google/uuid"
	"golang.org/x/crypto/bcrypt"

	"mahirofox-blog/backend-go/internal/model"
	"mahirofox-blog/backend-go/internal/repository"
)

const (
	// PasswordMinLength 密码最小长度（按字节计）
	PasswordMinLength = 8
	// PasswordMaxBytes bcrypt 只处理前 72 字节，超长直接拒绝避免静默截断
	PasswordMaxBytes = 72
)

// validatePassword 统一的密码长度校验；返回的领域错误可被 handler 映射为 4xx。
func validatePassword(password string) error {
	if len(password) < PasswordMinLength {
		return fmt.Errorf("%w: 密码长度不能少于 8 位", ErrPasswordTooShort)
	}
	if len(password) > PasswordMaxBytes {
		return fmt.Errorf("%w: 密码长度不能超过 72 字节", ErrPasswordTooLong)
	}
	return nil
}

// ListAdminUsers 列出全部后台用户
func ListAdminUsers(ctx context.Context, store repository.Store) ([]model.AdminUser, error) {
	return store.ListAdminUsers(ctx)
}

// GetAdminUser 按 ID 查询
func GetAdminUser(ctx context.Context, store repository.Store, id string) (*model.AdminUser, error) {
	return store.GetAdminUserByID(ctx, id)
}

// CreateAdminUser 创建后台用户
func CreateAdminUser(ctx context.Context, store repository.Store, input model.AdminUserCreateInput) (*model.AdminUser, error) {
	if strings.TrimSpace(input.Username) == "" {
		return nil, fmt.Errorf("%w: 用户名不能为空", ErrInvalidAccountInput)
	}
	if err := validatePassword(input.Password); err != nil {
		return nil, err
	}
	if input.Role != model.AdminRoleSuperAdmin && input.Role != model.AdminRoleUser {
		return nil, ErrAdminRoleInvalid
	}

	// 用户名唯一性（按 trim 后的值查重，避免存入值与查重值不一致）
	username := strings.TrimSpace(input.Username)
	if _, err := store.GetAdminUserByUsername(ctx, username); err == nil {
		return nil, ErrAdminUsernameTaken
	} else if !errors.Is(err, repository.ErrAdminUserNotFound) {
		return nil, err
	}

	hash, err := bcrypt.GenerateFromPassword([]byte(input.Password), bcrypt.DefaultCost)
	if err != nil {
		return nil, fmt.Errorf("hash admin password: %w", err)
	}

	u := model.AdminUser{
		ID:           uuid.NewString(),
		Username:     username,
		Avatar:       "/uploads/images/avatar/default-avatar.webp",
		PasswordHash: string(hash),
		Role:         input.Role,
		LastUpdated:  time.Now(),
	}
	if err := store.CreateAdminUser(ctx, &u); err != nil {
		return nil, err
	}
	return &u, nil
}

// VerifyAdminUser 校验后台用户登录
func VerifyAdminUser(ctx context.Context, store repository.Store, username, password string) (*model.AdminUser, error) {
	u, err := store.GetAdminUserByUsername(ctx, username)
	if err != nil {
		if errors.Is(err, repository.ErrAdminUserNotFound) {
			return nil, fmt.Errorf("%w", ErrInvalidCredentials)
		}
		return nil, err
	}
	if err := bcrypt.CompareHashAndPassword([]byte(u.PasswordHash), []byte(password)); err != nil {
		return nil, fmt.Errorf("%w", ErrInvalidCredentials)
	}
	return u, nil
}

// UpdateAdminUser 更新后台用户信息
func UpdateAdminUser(ctx context.Context, store repository.Store, id string, input model.AdminUserUpdateInput) (*model.AdminUser, error) {
	if _, err := store.GetAdminUserByID(ctx, id); err != nil {
		return nil, err
	}

	now := time.Now()
	patch := &model.AdminUserPatch{LastUpdated: &now}
	if input.Username != nil {
		t := strings.TrimSpace(*input.Username)
		if t == "" {
			return nil, fmt.Errorf("%w: 用户名不能为空", ErrInvalidAccountInput)
		}
		// 改名校验：命中其他用户视为重名；排除自身，允许大小写/空格差异之外的原地保存
		existing, err := store.GetAdminUserByUsername(ctx, t)
		if err == nil {
			if existing.ID != id {
				return nil, ErrAdminUsernameTaken
			}
		} else if !errors.Is(err, repository.ErrAdminUserNotFound) {
			return nil, err
		}
		patch.Username = &t
	}
	if input.Avatar != nil {
		patch.Avatar = input.Avatar
	}
	if input.Role != nil {
		if *input.Role != model.AdminRoleSuperAdmin && *input.Role != model.AdminRoleUser {
			return nil, ErrAdminRoleInvalid
		}
		patch.Role = input.Role
	}

	if err := store.UpdateAdminUser(ctx, id, patch); err != nil {
		return nil, err
	}
	return store.GetAdminUserByID(ctx, id)
}

// UpdateAdminUserPassword 更新后台用户密码
func UpdateAdminUserPassword(ctx context.Context, store repository.Store, id, newPassword string) error {
	if err := validatePassword(newPassword); err != nil {
		return err
	}
	hash, err := bcrypt.GenerateFromPassword([]byte(newPassword), bcrypt.DefaultCost)
	if err != nil {
		return fmt.Errorf("hash admin password: %w", err)
	}
	now := time.Now()
	mustChange := false
	hashStr := string(hash)
	if err := store.UpdateAdminUser(ctx, id, &model.AdminUserPatch{
		PasswordHash:       &hashStr,
		MustChangePassword: &mustChange,
		LastUpdated:        &now,
	}); err != nil {
		return err
	}
	// 改密后立刻失效该用户的全部旧会话，避免旧 token 继续可用
	if _, err := store.DeleteAdminSessionsByAdminUserID(ctx, id); err != nil {
		return fmt.Errorf("清理后台用户旧会话: %w", err)
	}
	return nil
}

// ChangeOwnAdminPassword 管理员修改自己的密码（强制改密流程也走这里）。
// 会话本身已证明身份，因此不要求旧密码；单设备登录下不存在其他会话需要清理。
func ChangeOwnAdminPassword(ctx context.Context, store repository.Store, userID, newPassword string) error {
	if err := validatePassword(newPassword); err != nil {
		return err
	}
	hash, err := bcrypt.GenerateFromPassword([]byte(newPassword), bcrypt.DefaultCost)
	if err != nil {
		return fmt.Errorf("hash admin password: %w", err)
	}
	now := time.Now()
	mustChange := false
	hashStr := string(hash)
	return store.UpdateAdminUser(ctx, userID, &model.AdminUserPatch{
		PasswordHash:       &hashStr,
		MustChangePassword: &mustChange,
		LastUpdated:        &now,
	})
}

// DeleteAdminUser 删除后台用户
func DeleteAdminUser(ctx context.Context, store repository.Store, id string) error {
	return store.DeleteAdminUser(ctx, id)
}
