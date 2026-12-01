# AGENTS.md

面向 AI 编码代理的项目约定。只记录会影响改动正确性的信息；命令可直接复制执行。

## 项目概览

mahirofox-blog 是个人博客 + 工具站的全栈项目：

- 前端：Next.js 16（App Router）+ React 19 + TypeScript（strict）+ Tailwind CSS v4 + shadcn/ui，包管理器 pnpm 10.14
- 后端：Go 1.25 + Gin + GORM
- 存储：PostgreSQL 16；Redis 可选（限流、邮箱验证码，缺失时降级为进程内）；静态资源托管在 Cloudflare R2
- 部署：Docker Compose（postgres / redis / backend-go / next-frontend），宿主机 nginx 反代，容器端口只绑 `127.0.0.1`

## 快速命令

前端（仓库根目录）：

```bash
pnpm install
pnpm dev        # http://localhost:3000（next dev --turbopack）
pnpm build
pnpm lint
pnpm typecheck
pnpm format
pnpm test       # vitest，只扫描 tests/**/*.test.ts
```

后端：

```bash
cd backend-go
go build ./...
go vet ./...
gofmt -w .
go run ./cmd/server   # 需自行提供必需环境变量，不会自动读取 .env
```

容器：

```bash
docker compose up -d postgres backend-go   # 本地数据库 + Go 后端
docker compose up -d --build               # 全栈构建启动
docker compose logs -f backend-go
```

提交前至少执行：`pnpm lint && pnpm typecheck`；改动后端再执行 `cd backend-go && go build ./...`。

## 目录结构

前端 `src/`：

- `app/[lang]/` 所有页面（`[lang]` 为 `cn` | `en`）。路由组：`(app)` 前台、`(admin)` 后台、`(bare)` 无公共壳（sonic / passage）
- `app/next-api/` BFF Route Handlers（Google OAuth 回调、chat、云音乐代理、图片处理等）
- `actions/` Server Actions（`'use server'`），页面写数据的统一入口
- `components/` UI：`shadcn-ui` 基础组件、`admin` 后台、`layout` 布局、`sonic` 独立音乐播放器子应用
- `lib/` 基础设施：`integrations/go-api.ts`、`auth`、`cloudflare`、`storage`（R2）、`redis`、`content`、`media`、`ai`
- `mastra/` AI 对话编排（Mastra + AI SDK）
- `config/` 站点与功能配置；`constant/` 权限、上传、缓存等常量
- `i18n/` 多语言运行时；文案 JSON 在 `public/language/<模块>/locale.json`
- `store/` 管理端数据访问封装；`hooks/` 复用逻辑；`types/` 全局类型；`utils/` 工具与 logger

后端 `backend-go/`：

- `cmd/server/main.go` 启动入口：加载配置 → 连库 → AutoMigrate → 启动后台清理任务 → HTTP Server
- `internal/model/` GORM 数据模型
- `internal/router/router.go` 全部路由与守卫
- `internal/handler/` 入参解析与响应；`internal/service/` 业务逻辑；`internal/repository/` 数据访问（`Store` 接口）
- `internal/middleware/` 内部密钥、会话、权限、限流、操作日志、错误捕获
- `internal/{config,db,cache,ratelimit,auth}/` 基础设施

其他：`data/` 运行期 JSON / Cookie（容器只读挂载）；`uploads/` 本地资源回退目录。

## 架构与数据流

请求链路：

```
浏览器 → Server Component / Server Action → goFetch（src/lib/integrations/go-api.ts）
      → Gin /api/* → handler → service → repository.Store → GORM → PostgreSQL
```

必须遵守：

1. 客户端组件不直接请求 Go 后端；写操作走 Server Action，读操作优先 Server Component。
2. 调 Go 一律用 `goFetch`；需要身份的用 `withGoAuth(ctx)`，不要手写 `Authorization` 或 `X-Internal-Secret`。
3. 管理端 Server Action 用 `withActionPermission(permission, handler)`，不要自行拼鉴权、限流和错误映射。
4. 权限字符串是前后端共享契约：改 `src/constant/permissions.ts` 时同步后端 `RequirePermission` 与 `role_permissions`。
5. 后端分层 `handler → service → repository`；handler 只依赖 `repository.Store` 接口，不直接操作 `*gorm.DB`。
6. 守卫链：公开读写显式 `middleware.AllowAnonymous()`；管理端用 `adminOnly()`（内部密钥 → 会话 → 操作日志）后再按操作挂 `RequirePermission`。
7. Next 与 Go 之间必须带 `X-Internal-Secret`；admin 与 user JWT 使用不同 issuer，不可混用。
8. 建表依赖启动时 GORM `AutoMigrate`（`internal/model` + `main.go` 的 `autoMigrate`），没有 SQL migration 目录；改模型后同步确认索引。

## 代码规范

通用：

- 回复与代码注释使用中文；按函数式风格组织，优先纯函数与组合，避免不必要的类 / 继承。
- 不做过度防御：内部调用信任类型与框架保证，只在系统边界（用户输入、外部接口）校验。
- 不新增占位文件，不做与需求无关的"顺手重构"。

前端：

- TypeScript strict；路径别名 `@/*` → `src/*`。
- 使用函数组件；文件名 kebab-case（shadcn 生成文件除外）。
- Prettier：单引号、分号、printWidth 80、import 自动排序（配置见 `package.json`）。
- Tailwind v4 + `cn()`；优先复用 `src/components/shadcn-ui` 与现有组件。
- 面向用户的文案走 i18n，不在组件里硬编码中英文；新增文案同时补齐 `public/language/<模块>/locale.json` 的 `cn` 与 `en`。
- 新页面放在 `src/app/[lang]/` 对应路由组。

后端：

- 遵循 `gofmt`；错误用 `%w` 包装；对外错误由 handler 统一转 HTTP 状态与 `{ error, code }`。
- service 层函数接收 `context.Context` 与 `repository.Store`，便于注入测试实现。
- 新增路由在 `internal/router/router.go` 按现有分组注册，并补齐守卫与权限。
- 定时 / 后台任务在 `main.go` 注册，单次执行带独立超时。

## 环境变量与数据库

- 变量清单以 `.env.example` 为准；Docker 部署时根目录 `.env` 供 compose 使用。
- `NEXT_PUBLIC_*` 在 `next build` 时内联：改值必须重新构建镜像（`docker compose up -d --build`），`restart` 无效。
- 前端公开变量集中在 `src/config/env.ts`，服务端变量在 `src/config/env.server.ts`；后端集中在 `internal/config/config.go`（必填缺失直接拒绝启动）。
- 本地容器：数据库 `mahiro-postgres`、缓存 `mahiro-redis`。进库：`docker compose exec postgres psql -U $DB_USER -d $DB_NAME`。
- 后端 `DATA_DIR`（容器内 `/app/data`）挂载自 `./data` 且只读，云音乐 Cookie 等运行期文件写在此处。

## 不要做

- 不要提交 `.env`、密钥、Cookie 或数据库导出。
- 不要绕过 `withActionPermission` / `RequirePermission` 直接暴露管理端操作。
- 不要在前端组件里直接 fetch Go 后端，或硬编码内部地址。
- 不要手改 `.next/`、`node_modules/`、`*.tsbuildinfo` 等生成物。
- 不要为模型改动新增 SQL 迁移文件；改 `internal/model` 并确认 `AutoMigrate` 与索引。
- 不要在前台页面写死语言文案。
