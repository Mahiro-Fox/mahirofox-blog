package main

import (
	"context"
	"errors"
	"fmt"
	"log"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/gin-gonic/gin"
	"gorm.io/gorm"

	"mahirofox-blog/backend-go/internal/cache"
	"mahirofox-blog/backend-go/internal/config"
	"mahirofox-blog/backend-go/internal/db"
	"mahirofox-blog/backend-go/internal/model"
	"mahirofox-blog/backend-go/internal/repository"
	"mahirofox-blog/backend-go/internal/router"
	"mahirofox-blog/backend-go/internal/service"
)

func main() {
	cfg, err := config.LoadFromEnv()
	if err != nil {
		log.Fatalf("加载配置失败: %v", err)
	}

	// Redis 为可选增强：未配置或连接失败时返回 nil，限流自动降级为进程内实现
	redisClient := cache.NewClient(cfg.RedisAddr, cfg.RedisPassword)
	if redisClient != nil {
		defer func() {
			if err := redisClient.Close(); err != nil {
				log.Printf("关闭 Redis 连接失败: %v", err)
			}
		}()
	}

	gormDB, err := db.NewGormDB(cfg)
	if err != nil {
		log.Fatalf("连接数据库失败: %v", err)
	}
	sqlDB, err := gormDB.DB()
	if err != nil {
		log.Fatalf("获取数据库连接失败: %v", err)
	}
	// 退出时最后关闭连接池：先注册、后执行，保证清理 goroutine 已停止
	defer func() {
		if err := sqlDB.Close(); err != nil {
			log.Printf("关闭数据库连接失败: %v", err)
		}
	}()

	if err := autoMigrate(gormDB); err != nil {
		log.Fatalf("数据库迁移失败: %v", err)
	}
	log.Println("数据库迁移完成")

	store := repository.NewStore(gormDB)

	// 会话清理 goroutine：每 10 分钟扫一次两个 session 表，不阻塞主进程
	stopCleanup := startSessionCleaner(store, 10*time.Minute)
	defer stopCleanup()

	// 错误上报 worker：路由注册前启动，保证早期错误也能入队
	service.StartErrorReporter(store)
	defer service.StopErrorReporter()

	// 错误日志保留期清理：每小时执行一次
	stopErrorCleanup := startErrorLogCleaner(store, time.Hour)
	defer stopErrorCleanup()

	gin.SetMode(gin.ReleaseMode)
	r := gin.New()
	r.Use(gin.Logger())
	// panic 恢复与 5xx 上报由 middleware.ErrorCapture 统一处理（在 RegisterRoutes 内注册）
	// 容器外的 nginx 把真实客户端 IP 放在 X-Forwarded-For。只信任本机和私网代理。
	if err := r.SetTrustedProxies([]string{
		"127.0.0.1",
		"::1",
		"10.0.0.0/8",
		"172.16.0.0/12",
		"192.168.0.0/16",
	}); err != nil {
		log.Fatalf("设置可信代理失败: %v", err)
	}
	router.RegisterRoutes(r, gormDB, cfg, redisClient)

	srv := &http.Server{
		Addr:         ":" + cfg.HTTPPort,
		Handler:      r,
		ReadTimeout:  10 * time.Second,
		WriteTimeout: 30 * time.Second,
	}

	serveErr := make(chan error, 1)
	go func() {
		log.Printf("服务启动在 :%s", cfg.HTTPPort)
		if err := srv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			serveErr <- err
		}
	}()

	quit := make(chan os.Signal, 1)
	signal.Notify(quit, syscall.SIGINT, syscall.SIGTERM)

	// 不用 log.Fatalf：正常退出也要让 defer 里的清理（停 goroutine、关连接池）跑完
	select {
	case <-quit:
		log.Println("正在关闭服务...")
	case err := <-serveErr:
		log.Printf("服务异常退出: %v", err)
	}

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := srv.Shutdown(ctx); err != nil {
		log.Printf("服务关闭异常: %v", err)
	}
	log.Println("服务已退出")
}

// startSessionCleaner 启动一个后台 goroutine，周期 t 清理两个过期会话表；
// 每次清理使用独立的单次超时，避免 DB 异常时清理永久阻塞；返回 stop 闭包
func startSessionCleaner(store repository.Store, t time.Duration) func() {
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	ticker := time.NewTicker(t)
	// 单次清理超时：数据库短暂异常也不拖住，只跳过本轮
	const cleanupTimeout = 30 * time.Second
	once := func() {
		// 每次清理生成带超时的 ctx；超时/取消时由数据库驱动 context 迅速返回，不放无限等待
		rctx, rcancel := context.WithTimeout(ctx, cleanupTimeout)
		defer rcancel()
		now := time.Now()
		n1, e1 := service.CleanupExpiredAdminSessions(rctx, store, now)
		n2, e2 := service.CleanupExpiredUserSessions(rctx, store, now)
		if e1 != nil {
			log.Printf("清理 admin 过期会话失败: %v", e1)
		}
		if e2 != nil {
			log.Printf("清理 user 过期会话失败: %v", e2)
		}
		if e1 == nil && e2 == nil && (n1 > 0 || n2 > 0) {
			log.Printf("清理过期会话: admin=%d user=%d", n1, n2)
		}
	}
	go func() {
		defer close(done)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				// 停机时不再执行 once：基于已取消 ctx 派生的超时上下文必然失败
				return
			case <-ticker.C:
				once()
			}
		}
	}()
	return func() {
		cancel()
		<-done
	}
}

// startErrorLogCleaner 定时清理超过保留期的错误日志（默认 30 天）
func startErrorLogCleaner(store repository.Store, t time.Duration) func() {
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	ticker := time.NewTicker(t)
	const cleanupTimeout = 30 * time.Second

	once := func() {
		rctx, rcancel := context.WithTimeout(ctx, cleanupTimeout)
		defer rcancel()
		deleted, err := service.CleanupExpiredErrorLogs(rctx, store, time.Now())
		if err != nil {
			log.Printf("清理过期错误日志失败: %v", err)
			return
		}
		if deleted > 0 {
			log.Printf("清理过期错误日志: %d 条", deleted)
		}
	}

	go func() {
		defer close(done)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				// 停机时不再执行 once：基于已取消 ctx 派生的超时上下文必然失败
				return
			case <-ticker.C:
				once()
			}
		}
	}()
	return func() {
		cancel()
		<-done
	}
}

// autoMigrate 自动建表 + 补充索引
func autoMigrate(db *gorm.DB) error {
	models := []any{
		&model.Movie{},
		&model.ViewerModel{},
		&model.Song{},
		&model.Moment{},
		&model.GuestbookEntry{},
		&model.BugReport{},
		&model.Account{},
		&model.AdminUser{},
		&model.AdminSession{},
		&model.UserSession{},
		&model.RolePermission{},
		&model.Tag{},
		&model.AnalyticsLog{},
		&model.Conversation{},
		&model.OperationLog{},
		&model.ErrorLog{},
	}
	if err := db.AutoMigrate(models...); err != nil {
		return fmt.Errorf("auto migrate: %w", err)
	}
	indexes := []string{
		"CREATE INDEX IF NOT EXISTS idx_movies_created_at ON movies (created_at DESC)",
		"CREATE INDEX IF NOT EXISTS idx_movies_tags_gin ON movies USING gin (tags)",
		"CREATE INDEX IF NOT EXISTS idx_viewer_models_enabled_sort ON viewer_models (enabled, sort_order)",
		"CREATE INDEX IF NOT EXISTS idx_moments_created_at ON moments (created_at DESC)",
		"CREATE INDEX IF NOT EXISTS idx_guestbook_created_at ON guestbook_entries (created_at DESC)",
		"CREATE INDEX IF NOT EXISTS idx_guestbook_approved ON guestbook_entries (is_approved)",
		"CREATE INDEX IF NOT EXISTS idx_bugs_created_at ON bug_reports (created_at DESC)",
		"CREATE INDEX IF NOT EXISTS idx_operation_logs_created_at ON operation_logs (created_at DESC)",
		"CREATE INDEX IF NOT EXISTS idx_error_logs_created_at ON error_logs (created_at DESC)",
		"CREATE INDEX IF NOT EXISTS idx_error_logs_fingerprint ON error_logs (fingerprint)",
		"CREATE INDEX IF NOT EXISTS idx_error_logs_last_seen_at ON error_logs (last_seen_at DESC)",
	}
	for _, sql := range indexes {
		if err := db.Exec(sql).Error; err != nil {
			return fmt.Errorf("create index: %w", err)
		}
	}
	return nil
}
