package router

import (
	"net/http"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/redis/go-redis/v9"
	"gorm.io/gorm"

	"mahirofox-blog/backend-go/internal/config"
	"mahirofox-blog/backend-go/internal/handler"
	"mahirofox-blog/backend-go/internal/middleware"
	"mahirofox-blog/backend-go/internal/repository"
)

// RegisterRoutes 注册所有路由（接收 Config，让 auth 处理器能读 JWT 相关配置）。
// redisClient 可为 nil：为空时限流回退进程内实现。
func RegisterRoutes(r *gin.Engine, db *gorm.DB, cfg *config.Config, redisClient *redis.Client) {
	if cfg == nil {
		panic("RegisterRoutes: cfg is nil")
	}

	// 数据访问单一入口。handler 层只依赖 Store 接口，便于后续注入 mock 写单测。
	store := repository.NewStore(db)

	// 全局错误兜底：捕获 panic 与 5xx 响应并异步上报。
	// 必须早于会话中间件注册，post 阶段才能读到操作人身份。
	r.Use(middleware.ErrorCapture())

	r.GET("/health", func(c *gin.Context) {
		c.JSON(http.StatusOK, gin.H{"status": "ok"})
	})

	api := r.Group("/api")
	internalSecret := cfg.InternalSecret
	loginLimit := middleware.RateLimit(redisClient, "login", 10, 5*time.Minute)
	publicWriteLimit := middleware.RateLimit(redisClient, "public-write", 20, 10*time.Minute)
	analyticsLimit := middleware.RateLimit(redisClient, "analytics", 120, time.Minute)
	emailCheckLimit := middleware.RateLimit(redisClient, "email-check", 30, time.Minute)

	// 守卫链约定：
	// 1. 公开读/公开写：显式 middleware.AllowAnonymous()，禁止隐式裸挂；
	// 2. 管理端读写：RequireInternalSecret（网络层身份确认）→ RequireSession（解析
	//    admin JWT 写入 userId/role）→ RequirePermission（查 role_permissions 表，
	//    fail-closed）。权限字符串与 Next 侧 src/constant/permissions.ts 保持一致。
	//
	// adminOnly 封装前三层守卫，组内路由再按操作挂对应 RequirePermission。
	adminOnly := func() []gin.HandlerFunc {
		return []gin.HandlerFunc{
			middleware.RequireInternalSecret(internalSecret),
			middleware.RequireSession(store, cfg.JWTSecret, cfg.AdminIssuer),
			// 初始密码未修改前只允许走 /admin/auth/password 改密，其余管理接口一律拒绝
			middleware.RequirePasswordChanged(),
			// 写操作审计：置于会话解析之后，才能拿到操作人身份
			middleware.OperationLogger(store),
		}
	}

	// —— Auth：后台管理员 ——
	// 登录/校验/登出同样要求内部密钥：Go /api 由 nginx 对外暴露，
	// 不加则该入口可绕过 Next 侧的 Turnstile 与用户名维度限流。
	adminAuth := api.Group("/admin/auth", middleware.RequireInternalSecret(internalSecret))
	{
		adminAuth.POST("/login", loginLimit, middleware.AllowAnonymous(), handler.AdminLoginHandler(store, cfg))
		adminAuth.POST("/verify", middleware.AllowAnonymous(), handler.AdminVerifyHandler(store, cfg))
		adminAuth.POST("/logout", middleware.AllowAnonymous(), handler.AdminLogoutHandler(store, cfg))
		// 自助改密：只要求会话，不要求已改过初始密码（这正是强制改密的出口）
		adminAuth.PUT("/password", middleware.RequireSession(store, cfg.JWTSecret, cfg.AdminIssuer), handler.ChangeOwnAdminPasswordHandler(store))
	}

	// —— Auth：前台访客 ——（同样要求内部密钥）
	userAuth := api.Group("/user/auth", middleware.RequireInternalSecret(internalSecret))
	{
		userAuth.POST("/login", loginLimit, middleware.AllowAnonymous(), handler.UserLoginHandler(store, cfg))
		userAuth.POST("/verify", middleware.AllowAnonymous(), handler.UserVerifyHandler(store, cfg))
		userAuth.POST("/logout", middleware.AllowAnonymous(), handler.UserLogoutHandler(store, cfg))
	}
	// Google 登录：身份由 Next 侧完成 OAuth 换取后透传，故必须要求内部密钥
	userAuthInternal := api.Group("/user/auth", middleware.RequireInternalSecret(internalSecret))
	{
		userAuthInternal.POST("/google", middleware.AllowAnonymous(), handler.UserGoogleLoginHandler(store, cfg))
	}

	// 前台账户自服务（账户设置页）：内部密钥 + user JWT（后台/前台 issuer 隔离）
	userAccount := api.Group("/user/account",
		middleware.RequireInternalSecret(internalSecret),
		middleware.RequireUserSession(store, cfg.JWTSecret, cfg.UserIssuer),
	)
	{
		userAccount.GET("", handler.GetUserAccountHandler(store))
		userAccount.PUT("/password", handler.UpdateUserPasswordHandler(store))
		userAccount.POST("/google/link", handler.LinkUserGoogleHandler(store))
		userAccount.DELETE("/google", handler.UnlinkUserGoogleHandler(store))
	}
	// 忘记密码：Next 校验邮箱验证码后调用，无用户会话，仅内部密钥
	userPasswordReset := api.Group("/user/account", middleware.RequireInternalSecret(internalSecret))
	{
		userPasswordReset.POST("/password/reset", middleware.AllowAnonymous(), handler.ResetUserPasswordHandler(store))
	}

	// movies 路由（公开读 + 管理端写分离）
	// 写操作统一挂在 /api/admin/movies 下，handler 复用；操作日志按
	// /api/admin/<resource> 前缀解析，不再需要兼容裸资源路径。
	movies := api.Group("/movies")
	{
		movies.GET("", middleware.AllowAnonymous(), handler.ListMoviesHandler(store))
		movies.GET("/:id", middleware.AllowAnonymous(), handler.GetMovieHandler(store))
	}
	moviesAdmin := api.Group("/admin/movies", adminOnly()...)
	{
		moviesAdmin.POST("", middleware.RequirePermission(store, "movies:create"), handler.CreateMovieHandler(store))
		moviesAdmin.PUT("/:id", middleware.RequirePermission(store, "movies:update"), handler.UpdateMovieHandler(store))
		moviesAdmin.DELETE("/:id", middleware.RequirePermission(store, "movies:delete"), handler.DeleteMovieHandler(store))
	}

	// viewer-models 路由（3D 预览器模型：公开只读 + 管理端 CRUD）
	viewerModels := api.Group("/viewer-models")
	{
		viewerModels.GET("", middleware.AllowAnonymous(), handler.ListPublicViewerModelsHandler(store))
	}
	viewerModelsAdmin := api.Group("/admin/viewer-models", adminOnly()...)
	{
		viewerModelsAdmin.GET("", middleware.RequirePermission(store, "models:read"), handler.ListViewerModelsHandler(store))
		viewerModelsAdmin.GET("/:id", middleware.RequirePermission(store, "models:read"), handler.GetViewerModelHandler(store))
		viewerModelsAdmin.POST("", middleware.RequirePermission(store, "models:create"), handler.CreateViewerModelHandler(store))
		viewerModelsAdmin.PUT("/:id", middleware.RequirePermission(store, "models:update"), handler.UpdateViewerModelHandler(store))
		viewerModelsAdmin.DELETE("/:id", middleware.RequirePermission(store, "models:delete"), handler.DeleteViewerModelHandler(store))
		viewerModelsAdmin.POST("/:id/assets-version", middleware.RequirePermission(store, "models:update"), handler.IncrementViewerModelAssetsVersionHandler(store))
	}

	// music 路由（公开读 + 管理端写分离）
	music := api.Group("/music")
	{
		music.GET("", middleware.AllowAnonymous(), handler.ListSongsHandler(store))
		music.GET("/:id", middleware.AllowAnonymous(), handler.GetSongHandler(store))
	}
	musicAdmin := api.Group("/admin/music", adminOnly()...)
	{
		musicAdmin.POST("", middleware.RequirePermission(store, "music:create"), handler.CreateSongHandler(store))
		musicAdmin.PUT("/:id", middleware.RequirePermission(store, "music:update"), handler.UpdateSongHandler(store))
		musicAdmin.DELETE("/:id", middleware.RequirePermission(store, "music:delete"), handler.DeleteSongHandler(store))
	}

	// moments 路由（公开读 + 管理端写分离）
	moments := api.Group("/moments")
	{
		moments.GET("", middleware.AllowAnonymous(), handler.ListMomentsHandler(store))
		moments.GET("/:id", middleware.AllowAnonymous(), handler.GetMomentHandler(store))
	}
	momentsAdmin := api.Group("/admin/moments", adminOnly()...)
	{
		momentsAdmin.POST("", middleware.RequirePermission(store, "moments:create"), handler.CreateMomentHandler(store))
		momentsAdmin.PUT("/:id", middleware.RequirePermission(store, "moments:update"), handler.UpdateMomentHandler(store))
		momentsAdmin.DELETE("/:id", middleware.RequirePermission(store, "moments:delete"), handler.DeleteMomentHandler(store))
	}

	// guestbook 路由（前台公开浏览 + 匿名留言）
	guestbook := api.Group("/guestbook")
	{
		guestbook.GET("", middleware.AllowAnonymous(), handler.ListApprovedGuestbookHandler(store))
		guestbook.GET("/:id", middleware.AllowAnonymous(), handler.GetPublicGuestbookHandler(store))
		guestbook.POST("", publicWriteLimit, middleware.AllowAnonymous(), handler.CreateGuestbookHandler(store))
	}
	guestbookAdmin := api.Group("/admin/guestbook", adminOnly()...)
	{
		guestbookAdmin.GET("", middleware.RequirePermission(store, "guestbook:read"), handler.ListAllGuestbookHandler(store))
		// 静态路径放在 /:id 之前，避免被参数路由吞掉
		guestbookAdmin.GET("/pending-count", middleware.RequirePermission(store, "guestbook:read"), handler.CountPendingGuestbookHandler(store))
		guestbookAdmin.GET("/:id", middleware.RequirePermission(store, "guestbook:read"), handler.GetGuestbookHandler(store))
		guestbookAdmin.PUT("/:id", middleware.RequirePermission(store, "guestbook:update"), handler.UpdateGuestbookHandler(store))
		guestbookAdmin.PATCH("/:id/approve", middleware.RequirePermission(store, "guestbook:approve"), handler.ApproveGuestbookHandler(store))
		guestbookAdmin.POST("/:id/reply", middleware.RequirePermission(store, "guestbook:update"), handler.ReplyGuestbookHandler(store))
		guestbookAdmin.DELETE("/:id", middleware.RequirePermission(store, "guestbook:delete"), handler.DeleteGuestbookHandler(store))
	}

	// bugs 路由（前台匿名提交 BUG）
	bugs := api.Group("/bugs")
	{
		bugs.POST("", publicWriteLimit, middleware.AllowAnonymous(), handler.CreateBugHandler(store))
	}
	bugsAdmin := api.Group("/admin/bugs", adminOnly()...)
	{
		bugsAdmin.GET("", middleware.RequirePermission(store, "bugs:read"), handler.ListBugsHandler(store))
		bugsAdmin.GET("/:id", middleware.RequirePermission(store, "bugs:read"), handler.GetBugHandler(store))
		bugsAdmin.PATCH("/:id/status", middleware.RequirePermission(store, "bugs:update"), handler.UpdateBugStatusHandler(store))
		bugsAdmin.DELETE("/:id", middleware.RequirePermission(store, "bugs:delete"), handler.DeleteBugHandler(store))
	}

	// accounts 路由（前台登录/公开资料）
	accounts := api.Group("/accounts")
	{
		// 存在性探测会返回邮箱是否注册，只允许 Next 内部调用，避免被直接枚举
		accounts.GET("/exists", middleware.RequireInternalSecret(internalSecret), emailCheckLimit, middleware.AllowAnonymous(), handler.CheckAccountEmailExistsHandler(store))
		accounts.GET("/:id", middleware.AllowAnonymous(), handler.GetPublicAccountHandler(store))
	}
	// 注册必须经 Next 校验邮箱验证码后转发（X-Internal-Secret），防止绕过验证直接建号。
	// publicWriteLimit 仍保留，用于限制单个来源的注册频率。
	accountsInternal := api.Group("/accounts", middleware.RequireInternalSecret(internalSecret))
	{
		accountsInternal.POST("", publicWriteLimit, middleware.AllowAnonymous(), handler.CreateAccountHandler(store))
	}
	accountsAdmin := api.Group("/admin/accounts", adminOnly()...)
	{
		accountsAdmin.GET("", middleware.RequirePermission(store, "accounts:read"), handler.ListAccountsHandler(store))
		accountsAdmin.GET("/:id", middleware.RequirePermission(store, "accounts:read"), handler.GetAccountHandler(store))
		accountsAdmin.POST("", middleware.RequirePermission(store, "accounts:create"), handler.CreateAccountAdminHandler(store))
		accountsAdmin.PUT("/:id", middleware.RequirePermission(store, "accounts:update"), handler.UpdateAccountHandler(store))
		accountsAdmin.PUT("/:id/password", middleware.RequirePermission(store, "accounts:updatePassword"), handler.UpdateAccountPasswordHandler(store))
		accountsAdmin.DELETE("/:id", middleware.RequirePermission(store, "accounts:delete"), handler.DeleteAccountHandler(store))
	}

	// admin-users 路由
	usersAdmin := api.Group("/admin/users", adminOnly()...)
	{
		usersAdmin.GET("", middleware.RequirePermission(store, "users:read"), handler.ListAdminUsersHandler(store))
		usersAdmin.GET("/:id", middleware.RequirePermission(store, "users:read"), handler.GetAdminUserHandler(store))
		usersAdmin.POST("", middleware.RequirePermission(store, "users:create"), handler.CreateAdminUserHandler(store))
		usersAdmin.PUT("/:id", middleware.RequirePermission(store, "users:update"), handler.UpdateAdminUserHandler(store))
		usersAdmin.PUT("/:id/password", middleware.RequirePermission(store, "users:updatePassword"), handler.UpdateAdminUserPasswordHandler(store))
		usersAdmin.DELETE("/:id", middleware.RequirePermission(store, "users:delete"), handler.DeleteAdminUserHandler(store))
	}

	// role-permissions 路由
	// GET 是权限系统的引导数据：Next 侧 requirePermission 自身依赖它做内存缓存，
	// 若要求会话会形成"鉴权前要先鉴权"的循环，故 GET 仅需内部密钥（显式匿名）。
	// 写操作走完整守卫链，仅 super_admin（users:updateRole）可改。
	rolePerms := api.Group("/admin/role-permissions", middleware.RequireInternalSecret(internalSecret))
	{
		rolePerms.GET("", middleware.AllowAnonymous(), handler.ListRolePermissionsHandler(store))
		rolePerms.GET("/:role", middleware.AllowAnonymous(), handler.GetRolePermissionsHandler(store))
		rolePerms.PUT("", middleware.RequireSession(store, cfg.JWTSecret, cfg.AdminIssuer), middleware.RequirePasswordChanged(), middleware.OperationLogger(store), middleware.RequirePermission(store, "users:updateRole"), handler.UpdateRolePermissionsHandler(store))
		rolePerms.DELETE("/:role", middleware.RequireSession(store, cfg.JWTSecret, cfg.AdminIssuer), middleware.RequirePasswordChanged(), middleware.OperationLogger(store), middleware.RequirePermission(store, "users:updateRole"), handler.DeleteRolePermissionsHandler(store))
	}

	// tags 路由
	tags := api.Group("/tags")
	{
		tags.GET("", middleware.AllowAnonymous(), handler.ListTagsHandler(store))
		tags.GET("/:type/:id", middleware.AllowAnonymous(), handler.GetTagHandler(store))
	}
	tagsAdmin := api.Group("/admin/tags", adminOnly()...)
	{
		tagsAdmin.POST("", middleware.RequirePermission(store, "tag:create"), handler.CreateTagHandler(store))
		tagsAdmin.PUT("/:type/:id", middleware.RequirePermission(store, "tag:update"), handler.UpdateTagHandler(store))
		tagsAdmin.DELETE("/:type/:id", middleware.RequirePermission(store, "tag:delete"), handler.DeleteTagHandler(store))
	}

	// analytics 路由
	// POST 为前端埋点公开入口（nginx /api/* 直达）；GET/DELETE 为后台管理
	analytics := api.Group("/analytics")
	{
		analytics.POST("", analyticsLimit, middleware.AllowAnonymous(), handler.CreateAnalyticsHandler(store, redisClient))
	}
	analyticsAdmin := api.Group("/admin/analytics", adminOnly()...)
	{
		analyticsAdmin.GET("", middleware.RequirePermission(store, "analytics:read"), handler.GetAnalyticsLogsHandler(store))
		analyticsAdmin.DELETE("", middleware.RequirePermission(store, "analytics:delete"), handler.DeleteExpiredAnalyticsHandler(store))
	}

	// operation-logs 路由（后台操作审计：只读）
	operationLogsAdmin := api.Group("/admin/operation-logs", adminOnly()...)
	{
		operationLogsAdmin.GET("", middleware.RequirePermission(store, "logs:read"), handler.ListOperationLogsHandler(store))
	}

	// error-logs 路由（后端错误日志：只读 + 删除）
	errorLogsAdmin := api.Group("/admin/error-logs", adminOnly()...)
	{
		errorLogsAdmin.GET("", middleware.RequirePermission(store, "errors:read"), handler.ListErrorLogsHandler(store))
		errorLogsAdmin.GET("/:id", middleware.RequirePermission(store, "errors:read"), handler.GetErrorLogHandler(store))
		errorLogsAdmin.DELETE("/batch", middleware.RequirePermission(store, "errors:delete"), handler.DeleteErrorLogsBatchHandler(store))
		errorLogsAdmin.DELETE("/:id", middleware.RequirePermission(store, "errors:delete"), handler.DeleteErrorLogHandler(store))
	}

	// conversations 路由（AI 对话存储）
	// AI 对话逻辑仍在前端 Next 侧，本组仅负责落盘与读取，仅需内部密钥。
	// 身份模型：前台 user-session 与 admin JWT 是不同 issuer，Next 在调用前已完成
	// 用户鉴权并显式透传 userId 做数据隔离，故这里不挂 RequireSession。
	conversations := api.Group("/conversations", middleware.RequireInternalSecret(internalSecret))
	{
		conversations.GET("", middleware.AllowAnonymous(), handler.ListConversationsHandler(store))
		conversations.PUT("/:id", middleware.AllowAnonymous(), handler.UpsertConversationHandler(store))
		conversations.GET("/:id", middleware.AllowAnonymous(), handler.GetConversationHandler(store))
		conversations.PATCH("/:id", middleware.AllowAnonymous(), handler.UpdateConversationTitleHandler(store))
		conversations.DELETE("/:id", middleware.AllowAnonymous(), handler.DeleteConversationHandler(store))
	}

	// —— 云音乐（网易云 / QQ）—— 公开读显式匿名。
	// cookie 由浏览器 localStorage 持有，由 Next 在每次请求的 X-Cloud-Cookie 头里透传，
	// 后端不保存站点级副本，因此不存在匿名用户篡改全站 cookie 的面。 ——
	cloudmusic := api.Group("/cloudmusic")
	{
		// 网易云公开读
		netease := cloudmusic.Group("/netease")
		{
			netease.GET("/search", middleware.AllowAnonymous(), handler.NeteaseSearchHandler())
			netease.GET("/playable", middleware.AllowAnonymous(), handler.NeteasePlayableHandler())
			netease.GET("/account", middleware.AllowAnonymous(), handler.NeteaseAccountHandler())
			netease.GET("/daily", middleware.AllowAnonymous(), handler.NeteaseDailyHandler())
			netease.GET("/playlists", middleware.AllowAnonymous(), handler.NeteasePlaylistsHandler())
			netease.GET("/playlist", middleware.AllowAnonymous(), handler.NeteasePlaylistHandler())
			netease.GET("/lyric", middleware.AllowAnonymous(), handler.NeteaseLyricHandler())
			netease.GET("/audio", middleware.AllowAnonymous(), handler.NeteaseAudioHandler())
			netease.GET("/qr/key", middleware.AllowAnonymous(), handler.NeteaseQRKeyHandler())
		}
		// QQ 公开读
		qq := cloudmusic.Group("/qq")
		{
			qq.GET("/search", middleware.AllowAnonymous(), handler.QQSearchHandler())
			qq.GET("/songurl", middleware.AllowAnonymous(), handler.QQSongURLHandler())
			qq.GET("/profile", middleware.AllowAnonymous(), handler.QQProfileHandler())
			qq.GET("/user/playlists", middleware.AllowAnonymous(), handler.QQUserPlaylistsHandler())
			qq.GET("/playlist/tracks", middleware.AllowAnonymous(), handler.QQPlaylistTracksHandler())
			qq.GET("/lyric", middleware.AllowAnonymous(), handler.QQLyricHandler())
			qq.GET("/cover", middleware.AllowAnonymous(), handler.QQCoverHandler())
			qq.GET("/audio", middleware.AllowAnonymous(), handler.QQAudioHandler())
		}
		// 扫码轮询会回传登录成功的 cookie，只经内部密钥的 Server Action 转发
		qrCheck := cloudmusic.Group("", middleware.RequireInternalSecret(internalSecret))
		{
			qrCheck.GET("/netease/qr/check", middleware.AllowAnonymous(), handler.NeteaseQRCheckHandler())
		}
	}
}
