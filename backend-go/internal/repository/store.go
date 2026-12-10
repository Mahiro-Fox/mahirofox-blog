// Package repository
// store.go：数据访问的单一抽象入口。
// 定义 Store 接口（供 service / handler 依赖，便于注入 mock 写单测），
// 及基于 *gorm.DB 的默认实现 GormStore。
package repository

import (
	"context"
	"time"

	"gorm.io/gorm"

	"mahirofox-blog/backend-go/internal/model"
)

// 领域子接口：按模块拆分，便于 service 依赖最小能力集合、单测按需 mock。
// 组合后的 Store 仍是完整门面，现有调用方无需改动。

// MovieStore 电影
type MovieStore interface {
	ListMovies(ctx context.Context, q model.MovieQuery) (*model.MoviePage, error)
	GetMovie(ctx context.Context, id string) (*model.Movie, error)
	CreateMovie(ctx context.Context, m *model.Movie) error
	UpdateMovie(ctx context.Context, id string, patch *model.MoviePatch) error
	DeleteMovie(ctx context.Context, id string) error
}

// ViewerModelStore 3D 预览器模型
type ViewerModelStore interface {
	ListViewerModels(ctx context.Context, enabledOnly bool) ([]model.ViewerModel, error)
	GetViewerModel(ctx context.Context, slug string) (*model.ViewerModel, error)
	CreateViewerModel(ctx context.Context, m *model.ViewerModel) error
	UpdateViewerModel(ctx context.Context, slug string, patch *model.ViewerModelPatch) error
	DeleteViewerModel(ctx context.Context, slug string) error
	// IncrementViewerModelAssetsVersion 预设文件变更后自增版本号，返回新值
	IncrementViewerModelAssetsVersion(ctx context.Context, slug string) (int, error)
}

// MomentStore 碎碎念
type MomentStore interface {
	ListMoments(ctx context.Context) ([]model.Moment, error)
	GetMoment(ctx context.Context, id string) (*model.Moment, error)
	CreateMoment(ctx context.Context, m *model.Moment) error
	UpdateMoment(ctx context.Context, id string, patch *model.MomentPatch) error
	DeleteMoment(ctx context.Context, id string) error
}

// SongStore 音乐
type SongStore interface {
	ListSongs(ctx context.Context) ([]model.Song, error)
	GetSong(ctx context.Context, id string) (*model.Song, error)
	CreateSong(ctx context.Context, s *model.Song) error
	UpdateSong(ctx context.Context, id string, patch *model.SongPatch) error
	DeleteSong(ctx context.Context, id string) error
}

// GuestbookStore 留言墙
type GuestbookStore interface {
	ListGuestbook(ctx context.Context, approvedOnly bool) ([]model.GuestbookEntry, error)
	// CountGuestbook 统计 is_approved 等于 approved 的留言数
	CountGuestbook(ctx context.Context, approved bool) (int64, error)
	GetGuestbook(ctx context.Context, id string) (*model.GuestbookEntry, error)
	CreateGuestbook(ctx context.Context, e *model.GuestbookEntry) error
	UpdateGuestbook(ctx context.Context, id string, patch *model.GuestbookPatch) error
	DeleteGuestbook(ctx context.Context, id string) error
}

// BugStore BUG 报告
type BugStore interface {
	ListBugs(ctx context.Context) ([]model.BugReport, error)
	GetBug(ctx context.Context, id string) (*model.BugReport, error)
	CreateBug(ctx context.Context, b *model.BugReport) error
	UpdateBugStatus(ctx context.Context, id string, status model.BugStatus) error
	DeleteBug(ctx context.Context, id string) error
}

// AccountStore 前台用户
type AccountStore interface {
	ListAccounts(ctx context.Context) ([]model.Account, error)
	GetAccountByID(ctx context.Context, id string) (*model.Account, error)
	GetAccountByUsername(ctx context.Context, username string) (*model.Account, error)
	GetAccountByEmail(ctx context.Context, email string) (*model.Account, error)
	GetAccountByGoogleSub(ctx context.Context, googleSub string) (*model.Account, error)
	CreateAccount(ctx context.Context, a *model.Account) error
	UpdateAccount(ctx context.Context, id string, patch *model.AccountPatch) error
	ClearAccountGoogleSub(ctx context.Context, id string) error
	DeleteAccount(ctx context.Context, id string) error
}

// AdminUserStore 后台用户
type AdminUserStore interface {
	ListAdminUsers(ctx context.Context) ([]model.AdminUser, error)
	GetAdminUserByID(ctx context.Context, id string) (*model.AdminUser, error)
	GetAdminUserByUsername(ctx context.Context, username string) (*model.AdminUser, error)
	CreateAdminUser(ctx context.Context, u *model.AdminUser) error
	UpdateAdminUser(ctx context.Context, id string, patch *model.AdminUserPatch) error
	DeleteAdminUser(ctx context.Context, id string) error
}

// RolePermissionStore 角色权限
type RolePermissionStore interface {
	ListRolePermissions(ctx context.Context) ([]model.RolePermission, error)
	GetRolePermissions(ctx context.Context, role string) (*model.RolePermission, error)
	UpsertRolePermissions(ctx context.Context, rp *model.RolePermission) error
	DeleteRolePermissions(ctx context.Context, role string) error
}

// TagStore 标签
type TagStore interface {
	ListTags(ctx context.Context, tagType string) ([]model.Tag, error)
	GetTag(ctx context.Context, id string, tagType string) (*model.Tag, error)
	CreateTag(ctx context.Context, t *model.Tag) error
	UpdateTag(ctx context.Context, id, tagType string, patch *model.TagPatch) error
	DeleteTag(ctx context.Context, id, tagType string) error
}

// AdminSessionStore 后台会话
type AdminSessionStore interface {
	CreateAdminSession(ctx context.Context, s *model.AdminSession) error
	GetAdminSessionByToken(ctx context.Context, token string) (*model.AdminSession, error)
	DeleteAdminSessionByToken(ctx context.Context, token string) error
	DeleteAdminSessionsByAdminUserID(ctx context.Context, userID string) (int64, error)
	UpdateAdminSessionLastUsedAt(ctx context.Context, token string, at time.Time) error
	DeleteExpiredAdminSessions(ctx context.Context, now time.Time) (int64, error)
}

// UserSessionStore 前台会话
type UserSessionStore interface {
	CreateUserSession(ctx context.Context, s *model.UserSession) error
	GetUserSessionByToken(ctx context.Context, token string) (*model.UserSession, error)
	DeleteUserSessionByToken(ctx context.Context, token string) error
	DeleteUserSessionsByAccountID(ctx context.Context, accountID string) (int64, error)
	UpdateUserSessionLastUsedAt(ctx context.Context, token string, at time.Time) error
	DeleteExpiredUserSessions(ctx context.Context, now time.Time) (int64, error)
}

// AnalyticsStore 埋点
type AnalyticsStore interface {
	CreateAnalyticsLog(ctx context.Context, l *model.AnalyticsLog) error
	ListAnalyticsLogs(ctx context.Context, limit int) ([]model.AnalyticsLog, error)
	CountAnalyticsLogs(ctx context.Context) (int64, error)
	CountExpiredAnalyticsLogs(ctx context.Context, before time.Time) (int64, error)
	DeleteExpiredAnalyticsLogs(ctx context.Context, before time.Time) (int64, error)
}

// OperationLogStore 管理端操作审计
type OperationLogStore interface {
	CreateOperationLog(ctx context.Context, l *model.OperationLog) error
	ListOperationLogs(ctx context.Context, q model.OperationLogQuery) (*model.OperationLogPage, error)
}

// ErrorLogStore 后端错误记录
type ErrorLogStore interface {
	CreateErrorLog(ctx context.Context, l *model.ErrorLog) error
	FindRecentErrorLogByFingerprint(ctx context.Context, fingerprint string, since time.Time) (*model.ErrorLog, error)
	IncrementErrorLogCount(ctx context.Context, id string, lastSeen time.Time) error
	ListErrorLogs(ctx context.Context, q model.ErrorLogQuery) (*model.ErrorLogPage, error)
	GetErrorLog(ctx context.Context, id string) (*model.ErrorLog, error)
	DeleteErrorLog(ctx context.Context, id string) (int64, error)
	DeleteErrorLogs(ctx context.Context, ids []string) (int64, error)
	DeleteErrorLogsBefore(ctx context.Context, before time.Time) (int64, error)
}

// ConversationStore AI 对话存储（前端保留 AI 逻辑，本层仅负责落盘与读取）
type ConversationStore interface {
	UpsertConversation(ctx context.Context, c *model.Conversation) error
	GetConversationByID(ctx context.Context, userID, kind, id string) (*model.Conversation, error)
	ListConversationSummariesByUser(ctx context.Context, userID, kind string) ([]model.ConversationSummary, error)
	DeleteConversation(ctx context.Context, userID, kind, id string) (int64, error)
	UpdateConversationTitle(ctx context.Context, userID, kind, id, title string) error
}

// Store 全部持久化操作的门面接口（各领域子接口组合）。
// service 层只依赖本接口而非具体 *gorm.DB，因此可以注入 mock 实现。
type Store interface {
	MovieStore
	ViewerModelStore
	MomentStore
	SongStore
	GuestbookStore
	BugStore
	AccountStore
	AdminUserStore
	RolePermissionStore
	TagStore
	AdminSessionStore
	UserSessionStore
	AnalyticsStore
	OperationLogStore
	ErrorLogStore
	ConversationStore
}

// GormStore 基于 *gorm.DB 的默认实现。
type GormStore struct {
	db *gorm.DB
}

// NewStore 用 *gorm.DB 构造 Store 实现。
func NewStore(db *gorm.DB) *GormStore {
	return &GormStore{db: db}
}
