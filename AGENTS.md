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
- `lib/` 基础设施：`integrations/go-api.ts`、`auth`、`cloudflare`、`storage`（R2）、`redis`、`content`、`media`（HLS 探活）、`movies`（CMS 采集）、`ai`
- `mastra/` AI 对话编排（Mastra + AI SDK）；**全部 agent 工具集中在 `mastra/tools/index.ts` 一个文件**，不再有 Python 工具后端
- `config/` 站点与功能配置；`constant/` 权限、上传、缓存等常量
- `i18n/` 多语言运行时；文案 JSON 在 `public/language/<模块>/locale.json`
- `store/` 管理端数据访问封装；`hooks/` 复用逻辑；`types/` 全局类型；`utils/` 工具与 logger

根目录 `scripts/`：一次性 / 运维脚本（`tsx` 运行，`pnpm <名字>` 注册在 `package.json`）。`movies.ts` 是影视采集流水线，`obfuscate-batch.ts` 是图片批量混淆。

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
9. 服务端内部调用一律走 Server Action（`src/actions/**`）。只有「给第三方客户端用」或「必须流式 / 非 JSON 响应」的能力才写 `/next-api/*` Route Handler（如 OAuth 回调、chat SSE、媒体代理）。浏览器端要取数时直接调 server action，不要再包一层 next-api 路由转发同一个服务端接口。

## 影视模块（/movies）

前台：

- 列表页是客户端取数：`movies/page.tsx` 不读 `searchParams`、不取数据，只给 `MoviesClient` 一个 `Suspense` 边界（`useSearchParams` 要求）。`movies-client` 挂载后从 URL 读一次 `page/tag/q` 作为初始筛选（支持外链），之后翻页 / 搜索 / 换标签只改组件内部状态，不回写地址栏。
- 骨架统一在 `movies-skeleton.tsx`：`loading.tsx`、`page.tsx` 的 Suspense fallback、客户端挂载前三处共用一份，不要再写第二套。
- 列表接口返回 `{items, currentPage, totalPages, totalItems, tags}`（对齐 `src/lib/shared/pagination.ts`）；`pageSize=0` 表示不分页，后台 / sitemap / agent 依赖该行为。

探活（关系到判定正确性，改动前先读 `src/lib/media/hls-probe.ts` 顶部注释）：

- 只能 `GET` 读首块并校验 `#EXTM3U`。禁止 `HEAD`：实测 35% 可用线路会被 HEAD 判死。
- 三态语义：`ok` 可播 / `blocked`（401/403/429/451，受限不等于失效）/ `dead`（404/410 或 200 但不是 HLS）/ `unknown`（5xx、超时、网络失败，不拦用户）。缓存只写确定结论。
- 前台判定必须在**浏览器**里做（境外服务器对同一批线路约 25% 误判 404）；服务端探测只用于后台采集时粗筛候选，不作为用户侧结论。

采集（`src/lib/movies/`）：

- 只接公开 CMS JSON API（`cms-sources.ts`），`?ac=detail&wd=<关键词>`，从 `vod_play_url` 抽 `$` 后的地址。
- 只收 `.m3u8`；mp4 与其他格式一律丢弃。年份容忍 ±1（地区上映年差异），超出范围视为同名不同片，宁可漏采不可错配。

批量采集命令行（`scripts/movies.ts`，`pnpm movies <命令>`）：

- 只有这一个入口，别再加第二套脚本。命令：`sources`（源健康检查）/ `crawl`（搜候选）/ `verify`（探活 + 每部挑线）/ `audit`（跨片重复、线路数、元数据体检）/ `sql`（渲染幂等 INSERT）。
- 三段式流水：`crawl` 写 `candidates.json`（不探活）→ `verify` 写 `final.json`（只留 `ok`，同源最多 2 条、同路径去重）→ `sql` 渲染。中间快照留在磁盘，任一步可单独重跑。
- 判定逻辑一律复用 `src/lib/movies`（匹配、归一化、探活），脚本里不另写一套。
- 片单里带 `id` 才会 upsert 回原行：中文标题 slug 出来是 hash，不带 id 会当新片插一条。库快照用 `psql -Atc "select json_agg(t) from movies t"` 导出。
- 脚本只生成 SQL，不连库；执行前逐条看，线上库禁止 `DELETE` / `TRUNCATE`。

标签（`src/lib/movies/tags.ts`）：

- `tags` 是前台筛选下拉的数据源，**写库前必须过 `canonicalizeTags(tags, 库内词表)`**：`动作片 → 动作`、`动画片 / 日本动漫 → 动画`，通用规则只对已知类型字生效（不碰 `纪录片` 这类本身以「片」结尾的规范词）。
- 词表来源：`GET /api/movies?pageSize=1` 的 `tags` 字段（全库 DISTINCT，只需 1 部片的体积）。采集时用它归一化 draft，导入时再兜一次（历史记录 / agent 给的 draft 可能不是按当前词表生成的）。
- 归一化只做「映射」，不认识的标签原样保留但要标成新标签（采集卡片上的虚线「新」+ 导入后的 toast），由人决定要不要新开一个筛选项。
- agent 侧对应工具 `movie_list_tags`；给模型提标签前先查词表，别让它凭空造同义词。
- 需要批量修历史数据时改 `UPDATE`，不要用 `DELETE` 重建：线上库禁止删除操作。

## AI 工具（agent tools）

- **全部工具在 `src/mastra/tools/index.ts` 一个文件里**，不要再按工具拆文件，也不要再写 Python 工具后端（`ai-tools/` 已删除，镜像里不再装 python3）。
- 形状：Mastra agent 用 `createTool`；`/next-api/chat` 的 `ToolLoopAgent` 用同文件导出的 `chatTools`（AI SDK `tool()`）。两边共用同一份实现与 zod schema —— ai@7 与 Mastra 的 tool 类型互不兼容，各自包一层壳是最省事的做法，不要在两边各写一套逻辑。
- 工具名（`createTool` 的 `id` / `chatTools` 的对象键）用 snake_case，且必须与 agent 指令里写的名字一致：AI SDK 拿对象键当工具名，Mastra 用 `id`，写错了模型会调不到。
- 工具只做形状裁剪，抓取 / 匹配 / 校验的判定逻辑放 `src/lib/`；返回内容要克制（`web_fetch` 限 1MB 抓取、4000 字符返回、10s 超时）。
- 模型自己就能做的事（算术、格式化）不要做成工具。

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
- 左右分栏（如采集页「内容 + agent」）用 `src/components/shared/split-pane.tsx`：宽度可拖、双击复位、方向键 ±16px、`storageKey` 存 localStorage；`xl` 以下自动上下堆叠（宽度只用 CSS 变量下发，不读 `matchMedia`，避免首屏跳变）。不要再引 `react-resizable-panels` 之类的依赖。
- 与 AI 对话相关的界面（会话滚动、消息气泡、Markdown 渲染、输入框）一律复用 `src/components/ai-elements`（`Conversation` / `Message` / `MessageResponse` / `PromptInput`），前台 `/chat` 与后台采集 agent 面板共用一套，不要手写气泡、`scrollIntoView` 吸底或第二套输入框。
- 前台面向用户的文案走 i18n，不在组件里硬编码中英文；新增前台文案同时补齐 `public/language/<模块>/locale.json` 的 `cn` 与 `en`。
- 后台（`(admin)`）目前只有部分页面接入 i18n，新增后台页面可先用中文，不要求补齐 locale。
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
- 不要用 `HEAD` 探活 m3u8，也不要把服务端探测结果当作用户侧「线路失效」结论。
- 不要在库里执行 `DELETE` / `TRUNCATE`（尤其是线上库）；清理数据先出报告再确认。
