# ReFlow 阅读器与期刊订阅维护指南

项目从 v2.8.0 的 `609a5e9` 延续开发，保留 Go 服务、React 客户端、Wails 桌面壳和 SQLite。以下说明覆盖阅读器、同步边界、科研工作台连接点及本次期刊改动。二进制仍为本地候选构建。

## 一个动作由谁负责

| 用户动作 | 入口 | 核心逻辑与数据 |
| --- | --- | --- |
| 打开桌面版 | `cmd/reflow-desktop/main.go` | Wails 启动内嵌 Web 与本地 API。正式配置来自 `internal/config`。用 `desktop,readerpreview` 构建时改用独立目录、端口和进程标识。 |
| 独立服务、Web、iPad | `cmd/reflow-server/main.go`、`web/src/main.tsx` | 复用 `internal/httpapi/server.go` 的 HTTP 处理器。Web 客户端使用 REST、SSE 及有限离线缓存。 |
| 命令行与代理 | `cmd/reflow`、`internal/cli`、`api/openapi.yaml` | 通过运行中的服务端读写。`feed list` 合并订阅源和个人订阅行。`literature scan` 默认查 literature 类别、最多 200 条，显式加 `--import` 才写入。 |
| 发现与订阅 | `shell/AddSubscription.tsx`、`AddFeedDialog.tsx`、`internal/service/feed_service.go` | 转换 RSSHub 地址、校验 URL、拉取并解析 RSS、Atom 或 JSON Feed。`feeds` 表示来源，`subscriptions` 保存文件夹、显示名和刷新策略。`internal/opml` 负责订阅大纲。 |
| 定时和手动更新 | `internal/job/manager.go`、`internal/storage/jobs.go` | 调度器默认每分钟查到期订阅，普通订阅默认间隔 30 分钟。失败延迟为 `min(360, 5 × 连续失败次数²)` 分钟。任务领取、取消和状态写入使用持久队列。 |
| 读取、识别和去重 | `internal/feed`、`internal/domain`、`internal/storage/feed_entries.go` | 规范化链接、清理正文并计算内容及身份摘要。源内比较 GUID、规范 URL 和摘要，新增时跨源核对 DOI。单次解析最多写入最近 1,000 条。 |
| 时间线和文章 | `web/src/components/AppShell.tsx`、`shell/useReading.ts`、`TimelinePane.tsx`、`reader/` | TanStack Query 维护请求结果，Zustand 保存布局和选择状态。虚拟列表按条目 ID 定位。全文索引由 SQLite FTS5 提供。 |
| 收藏、批注和离线恢复 | `internal/storage/entries.go`、`annotations.go`、`web/src/offline/database.ts` | 入口共享阅读状态，批注绑定条目 ID。离线修改按资料库代次隔离，重连通过 `web/src/lib/libraryEvents.ts` 更新缓存。 |
| 关联论文及任务 | `web/src/components/workbench`、`internal/storage/research*.go`、`tasks.go`、`quick_tasks.go` | 关联时复制摘录和批注，保留条目引用。论文表、投稿记录、日历、任务和稿件索引各自有数据模型。 |
| AI、Zotero 与外部同步 | `internal/service`、`internal/aiprovider`、`internal/syncadapter`、`internal/reminders` | 文章导出、AI 队列、订阅增量同步和整库快照分开处理。资料库同步发生冲突时需要先比较两端。 |
| 备份和升级 | `internal/storage/migrate.go`、`backup*.go`、`library_snapshot.go`、`restore.go` | SQLite 使用 WAL。每日 JSON、整库快照和完整数据库保护范围不同。整库回退须同时保留匹配的 master.key。 |

## 为什么会漏掉一些期刊

历史分类只依赖 DOI 字段密度和部分出版商域名。桥接站点的域名经常是通用服务。文章自己的 DOI 解析链接或 Springer 文章路径里有 DOI 时，过去也可能没有写入专用字段。刷新阶段还遗漏了原订阅地址。

- `internal/domain/journals.go` 只从可信 DOI 解析器和 Springer 文章路径读取 DOI。显式的 DC 或 PRISM 标识优先。不会从摘要中的引文、地址参数或任意页面文本推断 DOI。
- `internal/domain/content_kind.go` 结合经核对的 OpenAlex 期刊路由、RePEc 期刊页、AIS、SAGE、Theoretical Economics 与已有出版商规则。来源识别和单篇论文识别是两层判断。编辑部公告、目录、前后封仍可能出现在期刊源中。
- `internal/storage/journal_metadata.go` 分批补齐缺失 DOI，将符合条件的 general 来源提升到 literature。首次迁移和旧备份恢复都会运行，保留文章 ID、已有非空 DOI、状态和批注。此步骤不合并或删除历史文章。
- 解析时识别有效 UTF-8 的 XML 和 JSON，即使长 ASCII 文件头没有提供 HTTP charset，也能正确读取后面的弯引号和变音符。旧条目的文字随源重新抓取而更新。

## 主源与备用源的约束

订阅检查把主源上次连通、主源条目日期、库内最新文章、备用状态分开。超过 180 天是复核提示，年刊、整期目录和首发日期差异也会触发。日期来自订阅条目，个别无日期的源会采用解析时刻。日期新鲜不能证明覆盖完整。

| 来源 | 启用条件与边界 |
| --- | --- |
| Springer 23 个已识别刊号 | 原订阅须是明确的单刊 Article 查询。每刊分别绑定经 DOI 核对的 ISSN 和 DOI 前缀。带额外检索词或多个刊号的 URL 不会扩大为整刊。 |
| Journal of Human Resources | 已识别的 OpenAlex S62957338 路由可补查 Crossref。保留 RSSHub 主订阅。 |
| Econometric Theory、Journal of Financial and Quantitative Analysis | 对已核对的 Cambridge 期刊目录，主源最晚日期超过阈值时可补查在线首发题录。 |
| Theoretical Economics | 旧 OJS 源可补 Wiley 目录。如果已经订阅可见的 Wiley 版，给出切换入口，避免同 DOI 重复导入。 |
| 《求是》 | 仅匹配知网 QUSI。读取求是网当期封面链接及当期目录，校验域名、刊名、日期及条目链接。存储题名、署名、日期、原文链接。 |

实现入口是 `internal/domain/supplements.go`、`internal/feed/journal.go`、`internal/service/journal_refresh.go` 和 `internal/storage/journal_supplements.go`。新增期刊需要验证身份、公开地址、代表性文章、有效日期及重复导入行为。不要把通用桥接域名整体归为文献。

1. 备用默认关闭。只对有映射的来源接受 `supplement_enabled`。用户在“订阅检查”启用时客户端会同时请求一次刷新。手动刷新可用于已关闭自动刷新的订阅。
2. 每次先检查主源。已启用的 5xx、网络异常或超时可触发备用。授权失败、明确的网络策略拒绝不会触发。对于需要检查期次的地址，重新读主源日期，不用备用文章的日期掩盖主源滞后。
3. Crossref 仅查询该 ISSN 的最近 30 条期刊文章，优先使用完整的在线日期，并按 DOI 前缀和 ISSN 复核。只补充距库内最新日期向前七天以内及更新的条目。无效日期、异常未来日期和不匹配记录被跳过。备用检查有六小时间隔，Crossref 串行访问。队列同时只给有 Crossref 备用的刷新任务分配至多两个位置。
4. 备用写入只增加缺失条目，沿用搜索索引和订阅规则。写入前复核开关、原地址、订阅和授权标识。主源恢复后，匹配同一 DOI 的主源正文可更新备用记录，保留 ID 和状态。主源的失败数、验证头和最近成功时间始终由主源决定。
5. `journal_supplements` 是第 30 次迁移新增的本机运行表。第 31 次迁移增加独立授权标识，避免快速关闭再开启时接受旧请求。备份或云快照还原后需要重新启用备用来源。既有文章仍可阅读。新客户端能接收旧版 24 至 30 的已知可移植格式，旧客户端不保证可以读取新快照。多端使用同一云库时先协调版本。
6. 可用 CLI 核对 `reflow feed list` 和 `reflow entry list --feed <id> --limit 3`。主源最近发布字段是 `primary_published_at`，包含补充记录后的字段是 `latest_published_at`。`supplement.active` 只表示正在走备用流程，还要检查备用成功时间和错误。

## 界面边界

`Sidebar` 的选中期刊使用主题强调色，`TimelinePane` 的打开文章用同色浅底、左边线和“阅读中”标识。已读与收藏各有独立状态。某个期刊、文件夹或标签中的筛选和批量已读共用 `libraryScopeFilters`。`web/src/lib/readingList.ts` 在自动标为已读或取消收藏后继续展示打开的条目，切换时退出，不篡改服务器统计。`reader-workspace.css` 处理阅读器视觉，`subscription-health.css` 处理检查面板。缩窄阅读栏时按栏宽收起文字，图标保留可访问名称。

## 代码复杂度与复测

### 阅读路径

| 变更场景 | 主要入口 | 需保留的行为 |
| --- | --- | --- |
| 订阅树、跳转和拖动 | `web/src/lib/folders.ts`、`components/shell/FolderTree.tsx`、`useSubscriptions.ts` | 一次构建父子关系与来源索引。深层目录迭代展开，识别循环，折叠时隐藏整条分支。只写变化的排序位置，跨目录移动即使位置相同也要写入。 |
| 选中、翻页和键盘 | `shell/useReading.ts`、`useReaderKeys.ts`、`lib/readingList.ts` | 键盘和虚拟列表共享选中下标。状态变更只复制命中页，首屏计数按条目变化一次。弹窗已处理的 Esc 不再关闭正文。 |
| 离线与恢复 | `api/client.ts`、`api/http.ts`、`shell/useLibrarySession.ts` | 当前资料库断网时可读取有效缓存。取消、HTTP 错误、JSON 解析错误及资料库切换后均不得回填旧内容。 |
| 阅读内容与格式 | `reader/ArticleContent.tsx`、`ReaderToolbar.tsx`、`lib/readerDates.ts`、`styles.css` | 切换文章按条目 ID 重置临时状态。中文、英文各自复用日期格式化器。基础样式入口按原层叠顺序加载 `styles/`，主题和阅读覆盖仍由 `main.tsx` 控制。 |
| 后台任务 | `lib/useJobStatus.ts`、`reader/useArticleAI.ts`、`AIWorkbench.tsx` | 导入和 AI 任务共用状态查询。收到任务 ID 后先保持忙碌，终态停止轮询。取消后不允许旧请求把任务改回运行中。 |
| 论文和任务 | `workbench/useWorkbenchData.ts`、`usePaperActions.ts`、`taskBoardModel.ts`、`quickTaskGroups.ts` | 论文分类共享查询键。每个任务主线只分组一次，跨层指派各有一张卡。即时任务首次分组时解析日期，跨日重新计算。 |

前端文件以 `web/src` 为根，省略前缀的组件位于 `web/src/components` 或表内同一目录。`api/client.ts` 仍是统一导入入口。账户、AI、科研和任务端点分在 `api/sync.ts`、`ai.ts`、`research.ts`、`tasks.ts`。

### 存储和同步

- `internal/storage/subscriptions.go` 让列表和单条修改共享字段与扫描逻辑。修改时在同一事务只回读所改的来源，包括该来源的未读数和可用的 Wiley 替代订阅。计算未读数仍取决于本刊文章数。
- `internal/storage/feed_entries.go` 每批预编译匹配语句，按 GUID、规范链接、身份摘要、内容摘要顺序在同一来源内查找。显式非空条件与已有的 SQLite 部分索引一致。仅在该语句中使用 `rowid`。长期引用继续使用条目 ID。
- `internal/storage/search_index.go` 统一刷新、全文提取和整库恢复的索引内容。新 ID 直接插入。FTS5 的 `entry_id` 没有索引，因此已有文章每 500 条一批清理旧行。保留已抓的可读正文，失败时随事务回滚。
- `internal/storage/entries.go` 的 `entryScope` 供列表、计数与批量已读共用。只有列表应用分页游标。`restore.go` 负责公共还原事务，便携备份与云快照分别决定可恢复的表。
- `internal/cli/sync_plan.go` 只计算滴答清单同步方案，网络、命令执行和落盘由原执行路径处理。`internal/storage/task_board.go` 与 `task_writes.go` 分离看板装配和写入。`internal/service/ai_*.go` 按会话、消息、元数据分开。
- 这一轮复杂度调整沿用阅读优化版的数据库版本 30、REST 路径和桌面配置。旧偏好没有工作台页签或存了已移除的页签时，恢复到科研总览。有效页签、主题和用户的展开状态保留。

### 如何复测

在仓库根目录使用项目的 Go 工具链和已安装的 Web 依赖。下面的检查不会启动桌面应用或向线上订阅发送刷新请求。

```sh
node scripts/complexity.mjs
node scripts/complexity.mjs --json > /tmp/reflow-complexity.json
go test -count=5 -run '^$' -bench '^Benchmark(FeedRefreshBatch|UpdateSingleSubscription)$' -benchtime=750ms -benchmem ./internal/storage
make check
go test -race -count=1 -p 4 ./...
bash scripts/check-release-config.sh
pnpm --dir web build:desktop
```

将上一版源码解压到独立目录，追加 `--root /path/to/ReFlow` 即可用同一版解析器比较旧源码。基准测试只使用临时模拟库。比较旧版耗时时，将当前的 `internal/storage/subscriptions_test.go` 和 `feed_refresh_benchmark_test.go` 放入旧源码副本的 `internal/storage/` 后执行同一条基准命令。若旧副本已有同名文件，先核对文件内容。

前端对 `web/src` 使用 ESLint 的经典圈复杂度规则，排除测试目录、`.test.` 和声明文件。Go 对 `cmd`、`internal` 中非测试源码里的函数和方法计数，包含函数体内的闭包。每个函数从 1 起算，遇到 if、循环、非默认 case、非默认通信分支、逻辑与和逻辑或时递增。两种语言对闭包等语法的处理不同，各自和上一版比较。`branches` 是每个函数得分减 1 后的总和。阈值用于安排审查顺序，不阻断构建，也不直接表示运行速度。

## 架构建议与排期

**当前保留 Go。** 期刊网关故障、题录日期、分类规则与 React 样式都有可定位的直接原因。Rust 的所有权和内存管理适合对延迟敏感的独立计算，但目前没有数据指向 Go 垃圾回收或某一段 CPU 计算主导用户等待。Wails 桌面生命周期与 Go 集成，整体替换还涉及打包、CLI、事件、迁移、离线重放和跨端恢复。代码规模仅用于安排审阅顺序，不能据此推算迁移工期。

| 优先级 | 建议下一步 | 验收方法 |
| --- | --- | --- |
| 1 | 维护可扩展的期刊映射和来源测试样本，单独记录日期缺失、首发和刊期。 | 每个映射验证 DOI、ISSN、日期、重复回放和主源恢复。 |
| 2 | 修改科研工作台页面时，优先审查 `Workbench`、`AIProfileDialog` 和 `ResearchRecords` 的多状态分支。 | 保留切换模块、凭据留空、档案关联和失败回滚测试。 |
| 3 | 修改 Apple 提醒事项和云同步时，优先为首轮方向、冲突、删除和中断恢复补充对照用例。 | 先比较两版生成的计划，再用独立模拟数据检查写入结果。 |
| 4 | 当规模或时延显著变化时，用 pprof、执行计划和 UI 帧时间定位具体瓶颈。 | 在相同输入、输出、资源上限和设备下比较中位、P95、峰值内存及失败率。 |

如果解析、分词或批量匹配在优化后仍占端到端时间的大头，优先试独立 Rust 工具或进程，给出固定输入输出和 Go 回退实现。只有收益超过跨语言接口、构建、签名和长期维护成本时才合入。当前未进行 Rust 原型对跑，也没有依据承诺性能倍数。

参考 [Wails 桌面架构](https://v3.wails.io/concepts/architecture/)、[Go 诊断工具](https://go.dev/doc/diagnostics)、[Rust 所有权](https://doc.rust-lang.org/book/ch04-01-what-is-ownership.html)、[Rust FFI](https://doc.rust-lang.org/nomicon/ffi.html)、[SQLite WAL 的锁与检查点](https://sqlite.org/wal.html)、[Crossref REST 检索](https://www.crossref.org/documentation/retrieve-metadata/rest-api/tips-for-using-the-crossref-rest-api/)。

## 本机验证

`go test ./...`、`go test -race ./...`、`go vet ./...` 和 `bash scripts/check-release-config.sh` 验证服务与打包约束。客户端执行 `pnpm --dir web typecheck`、`pnpm --dir web lint`、`pnpm --dir web test`、`pnpm --dir web build`、`pnpm --dir web build:desktop`。两个构建共用输出目录，先分别归档，不能混装。

Mac 试用配置以 `go build -tags desktop,readerpreview ./cmd/reflow-desktop` 编译，使用 `app.reflow.reader.preview`、`127.0.0.1:17386` 和 `~/Library/Application Support/ReFlow Reader Preview`。普通 `desktop` 构建使用正式配置。试用资料仅在本机独立目录内，应用包和源代码不含数据库或个人凭据。
