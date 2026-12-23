# FATE 海外玄学

App、占星 H5、塔罗和共用后台都在当前仓库。脚本按自身位置定位相邻项目，以下路径均以仓库根目录为起点。

在仓库根目录执行 `pnpm dev` 或 `node TH/scripts/dev.mjs`，会构建占星 H5、塔罗和 App 网页预览并启动共用后端。`pnpm dev:ready` 会跳过已有的网页构建，前端源码改动后请重新构建。配置读取 `TH/.env`，App 使用的 Flutter SDK 路径由 `FATE_FLUTTER_BIN` 指定。按 Ctrl+C 可停止本次启动的服务。

### 占星与塔罗四站

在总仓库运行 `pnpm build:sites`，一次构建占星 H5、32 泰铢、59 泰铢、LINE 免费领取和米拉。四个塔罗页面分别在 `TH/backend/` 下的 `tarot_web`、`tarot_web_copy`、`tarot_web_line`、`mira_web`。独立预览可使用 `node TH/scripts/dev.mjs --tarot --e2e`、`pnpm dev:t59`、`pnpm dev:line`、`pnpm dev:mira`，需要本地测试 PostgreSQL 配置。预览只用模拟模型和测试订单。

占星和塔罗共用应用入口。原配置继续使用 `DATABASE_URL`。需要连接独立塔罗库时保留主库配置，额外指定 `TAROT_DATABASE_URL` 和 `TAROT_SITE`（`t32`、`t59`、`line`、`mira`）。59 站同时设置 `TAROT_WEB_COPY=true`，LINE 和米拉启用静态牌库，LINE 关闭购买。独立付费站使用 `TAROT_SUNLANDS_NOTIFY_URI` 指向 `/api/tarot/payment/sunlands/notify`，占星保留原通知入口。构建不会迁移数据库。

统一客服在 32 站运行。通过 `ADMIN_TAROT_{T59,LINE,MIRA}_SUPPORT_DATABASE_URL` 配置另外三个站的客服连接，统计继续使用对应的 `ADMIN_TAROT_{T59,LINE,MIRA}_DATABASE_URL` 只读连接。遇到重码需选择站点，接单和标记发送只写入选定站点。跨站客服不能代替其他站点发起支付核查。

| 目录 | 内容 |
| --- | --- |
| `western-astrology-h5 4/src/h5/` | 占星 H5 的 React 页面，包括出生表单、生成进度、支付与报告领取 |
| `western-astrology-h5 4/web-client/` | H5 仍使用 `web/` 模板和 `assets/` 资源、文案 |
| `TH/backend/tarot_web/` | 塔罗 React 页面及业务脚本，构建见 [Vite 配置](TH/vite.tarot.config.ts) |
| `TH/h5_admin/` | 运营后台与统计，报告展示会加载塔罗独立脚本 |
| `TH/app/` | Flutter App，包含首页、星盘、报告、账户和原生平台工程 |
| `TH/backend/app/` | 共用 FastAPI 后端、排盘、报告、支付确认和持久化 |
| `TH/data/` | 本机只读出生地索引及运行资源，保留在本机且不提交 Git |

## 已包含的报告流程

- 点击生成时，只生成免费报告，播放动画并显示摘要与三个特点的内容进度；校验保存后达到 100%，打开独立报告页。
- 当前尚德流程先用手机号创建订单，再打开官方收银台；后台查询并核对订单、金额、币种及到账状态后，才允许解锁并生成完整内容。
- H5 价格由当前支付配置和报告币种决定。按钮点击、收银台跳转或未经查单确认的通知都不能直接解锁。旧支付测试分支不参与当前尚德配置。
- 支持已配置的九种语言、中国／泰国出生地点联动、未知出生时间估算、历史报告、网页保存与 PDF 导出。

## 本地启动

需要 Node.js 22.21 或更新版本、pnpm、Python 3.12 或更新版本、Flutter SDK 和 PostgreSQL 16。以下安装命令在首次准备环境时执行，日常启动使用上面的统一命令。

先构建落地页：

```powershell
cd "western-astrology-h5 4"
pnpm install
pnpm build
cd ../TH
```

配置后端依赖与地点索引：

```powershell
pnpm install
python -m venv .venv
pnpm setup:api
pnpm setup:locations
if (!(Test-Path .env)) { Copy-Item .env.example .env }
```

在 `TH/.env` 中填写本地使用的服务端模型配置。人生报告使用 `FORTUNE_PROVIDER` 选择提供商及相应的提供商配置；未配置时接口会说明生成服务不可用。地点索引命令会下载 GeoNames 的公开数据并在本机生成数据库。

在 `TH/.env` 中设置 `DATABASE_URL` 指向已迁移的 PostgreSQL 业务库。通过 Docker 启动数据库时可配置 `FATE_POSTGRES_CONTAINER`，统一启动命令会等待这个数据库实例就绪。

首次初始化已确认的 PostgreSQL 目标库，在 `TH/` 中执行 `node scripts/python.mjs -m alembic -c backend/alembic.ini upgrade head`。现有业务迁移须先备份和核对数据，再切换连接。后端启动时会检查数据库迁移版本。

回到仓库根目录启动所有服务：

```powershell
cd ..
node TH/scripts/dev.mjs
```

- 落地页开发入口：<http://127.0.0.1:8765/?lang=zh>
- 已构建落地页：<http://127.0.0.1:8000/thai-landing/?lang=zh>
- App 网页预览：<http://127.0.0.1:5176/>
- 共用后端健康检查：<http://127.0.0.1:8000/health>
- H5 运营后台：<http://127.0.0.1:8000/admin/>，页面、接口、测试和资料统一在 `TH/h5_admin/`，配置与数据口径见 [后台说明](TH/h5_admin/README.md)。

占星 H5 的 [Vite 配置](western-astrology-h5%204/vite.h5.config.ts) 指向 [generation-shell.tsx](western-astrology-h5%204/src/h5/generation-shell.tsx)，首页渲染 [birth-form.tsx](western-astrology-h5%204/src/h5/birth-form.tsx)。[构建脚本](western-astrology-h5%204/scripts/build-flutter.mjs) 将 React 产物、网页模板和资源组装到 `western-astrology-h5 4/site/`。`dist/` 保留原有素材。只更新占星预览时，可在后端运行期间从根目录执行 `pnpm dev:h5`。

## 固定部署输出

更新现有服务器时，从干净检出执行 `pnpm deploy:prepare`，沿用服务器已有的 `runtime.env`。仅首次安装需要通过 `FATE_DEPLOY_DATABASE_URL` 和首次安装配置生成单独的 `runtime.env`。该命令只在本地构建和打包，结果位于 `output/deploy/latest/`，上一份保留在 `previous/`。服务器操作见[发布说明](western-astrology-h5%204/deploy/README.md)。

首次打包及轮换安全检查：`pnpm test:deployment`。服务器仍使用现有版本目录与共享数据完成回滚，操作见 `western-astrology-h5 4/deploy/README.md`。

迁移记录在 `output/organization/`。旧桌面路径若仍有迁移提示，是旧 Codex 会话占用的目录；后续应将 Codex 项目目录选择为本仓库。关闭旧会话／终端后，在本仓库执行 `pnpm cleanup:legacy` 可删除仅剩迁移提示的旧目录；命令不会递归删除，也不会删除含其他文件的目录。

## 检查

```powershell
cd "western-astrology-h5 4"
pnpm test
pnpm build
cd ../TH
pnpm test:api
pnpm test:app
```

后端测试通过 `FATE_TEST_DATABASE_URL` 使用单独的 `fate_test` PostgreSQL 库，在每个用例独立建表。此电脑的测试配置在忽略提交的 `TH/data/.postgres-test.env`。

更多接口和模型配置说明见 [TH 项目说明](TH/README.md) 与 [落地页说明](western-astrology-h5%204/README.md)。

## 本地配置和数据

仓库提供空白的 `.env.example`。实际密钥、依赖目录、用户数据库、生成的个人报告、测试截图和构建输出保留在本机。新环境按以上步骤安装依赖、配置模型并生成地点索引。

第三方依赖及素材授权说明保留在 `TH/public/licenses/`、`TH/backend/vendor/` 和落地页的字体目录中。

## 迁移备份

2026-11-16 PostgreSQL 迁移的源码与数据库备份位于 `D:/Backups/FATE-postgresql-20261116-105559`。源库是原启动配置指定的 `sunlands-order-only-20261112.db`，迁移涵盖 32 张表、232 条记录。旧原型与历史数据库的副本保留作恢复资料。

一次性导入使用 `TH/scripts/migrate-sqlite-to-postgres.py --source <SQLite备份>`，要求目标已应用上述迁移且未写入业务数据。加 `--verify-only` 可只读逐行比对，适用于切换前对账。切换后如果已产生新数据，应先备份最新 PostgreSQL 数据及核对新增业务记录，再决定回退；直接恢复旧 SQLite 文件会丢掉后续写入。

迁移前的两份源码快照、三份 SQLite 数据库和校验清单位于 `D:\Backups\FATE-unification-20261113`。旧独立原型的完整目录归档位于 `C:\Users\32668\Desktop\git\backups\FATE-unification-20261113\original-prototype`。备份只用于核查和恢复，后续开发统一在本目录进行。

本次迁移、完整流程检查和未验收事项见 [代码统一及流程测试报告](outputs/海外玄学代码统一及流程测试报告.docx)。
