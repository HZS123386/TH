# 腾讯云落地页部署

部署目标为 `ubuntu@129.226.126.212`。使用当前本地落地页及相邻的 `TH` 后端源码，保留服务器已有的 `ipplay.top` 网站。

- 占星落地页入口为 `https://ipplay.top/thai-landing/`，中文入口为 `https://ipplay.top/thai-landing/?lang=zh`。
- `https://fatehoro.top/` 提供塔罗 H5。`www.fatehoro.top` 自动跳转至主域名。
- `https://fatehoro.top/thai-landing/` 保留占星 H5 入口。
- `https://fatehoro.top/admin/` 为原占星运营后台入口。已有报告链接仍可在原域名查看。
- 原 IP 入口：`https://129.226.126.212/thai-landing/?lang=zh`。
- 健康检查：`http://129.226.126.212/health`
- 应用容器：`astro-life-report`，Python 3.12、Node.js 24、单个 Uvicorn worker。
- 当前发布目录：`/opt/astro-life-report/current`，指向 `releases/` 中的版本。
- 持久化数据：`/opt/astro-life-report/shared/data`，包括地点索引和新生成的报告数据库。
- 服务端配置：`/opt/astro-life-report/shared/runtime.env`，仅服务器 root 可读。
- 入口配置：`/opt/astro-life-report/shared/Caddyfile`，沿用现有 Caddy 网关，另外增加公网 IP 站点。
- 网关修改前的备份：`/opt/astro-life-report/shared/backups/ingress-*`。

配置 Sunlands 后使用手机号建单、官方收银台和服务端查单核验，核对订单、币种和到账金额后才解锁报告。production 仅允许 Sunlands 正式网关；测试网关和 Payso Demo 仍限 development。TH 的本地开发登录入口在 production 环境关闭，公网入口只转发落地页、地点查询、人生报告接口和健康检查。

## 日常查看

通过 SSH 登录服务器后执行：

```sh
cd /opt/astro-life-report/current
sudo docker compose ps
sudo docker compose logs --tail 80 app
```

应用设置了自动重启策略。服务器的 Docker 服务已启用开机启动。请保留 `shared/data`，不要用开发机的个人报告数据库覆盖它。

## 制作新版本

### 付费塔罗、米拉与占星的本地候选包

在总仓库执行 `pnpm deploy:prepare --candidate`，默认构建付费塔罗、米拉和占星三个入口，输出到 `output/deploy/candidates/<版本号>/`，保留 `latest` 和 `previous`。此命令仅在本机打包，不上传、不迁移、不切换服务。保持 `FATE_DEPLOY_DATABASE_URL` 未设置。正式包同样默认构建米拉。其他站点可显式指定 `--without-mira` 或 `FATE_INCLUDE_MIRA=0`，命令行参数优先。核对清单中的 `mira_included`。米拉需要 `TAROT_STATIC_LIBRARY_ENABLED=true` 和主站页面。首次构建前在 `TH/backend/mira_web` 执行 `npm ci` 安装锁定依赖。

1. 从干净目标版本制作正式包。核对代码、迁移、米拉和内容库文件已包含在该版本里。首次安装或更新时都应使用同版本的 `start_server.sh`，它在切换前用新镜像校验存量配置和数据库版本，失败会保留旧容器，不会自动修改数据库。
2. 用数据库所有者在隔离副本演练 `alembic -c backend/alembic.ini upgrade head`。迁移链从 `20261209_tarot_draw_before_plan` 经 `20261210_tarot_locked_draw`、`20261210_tarot_aux_delivery`、`20261213_tarot_first_pick`、`20261214_mira_chat` 到 `20261214_tarot_library_plan`。已在 12 月 10 日版本的库从当前节点继续，保留锁牌、用量编号和未投递队列，升级不会主动重放旧事件。遇到未知版本、多个版本或结构异常时先核实来源，禁止直接改版本号。正式升级和回退均须先暂停写入并验证备份。回退至 12 月 9 日保留旧队列表及新增字段。已有新牌阵元数据、米拉聊天或未完成的预建订单时，降级会拒绝删除相关数据。此时保留原库，在隔离副本中核对兼容版本与增量数据后再决定恢复方式。
3. 现有网关不会随应用镜像自动更新。在原站点的 `@tarotApi` 白名单中核对 `/api/tarot/payment/handoff`、`/api/tarot/payment/resume`、`/api/tarot/mira/chat`，按 `Caddyfile.fatehoro` 合并，保留现场其他路由。已有站点不要重复添加域名块。校验配置后再安排切换，核对三个入口和原有订单恢复。

### 59 泰铢站的支付审计目录

制作 59 站候选包时设置 `TAROT_WEB_COPY=true`，按独立站流程使用 `pnpm deploy:prepare --candidate --without-mira`。59 站沿用自己的项目配置 `/opt/fatecard/releases/<新版本>/compose.yaml`。不要用构建目录里的主站 Compose 替换它。

在获准发布后，从原版本复制出未启用的新版本目录，沿用原站的版本化应用服务名规则。把候选包解压到新版本的 `context` 后，在创建新应用容器前执行以下步骤。增量发布也要从本次候选包带上同一份脚本。

```sh
sudo python3 -I -B "$release/context/stage_fatecard_audit.py" "$release"
```

`$release` 是新版本的绝对目录。该步骤只准备目录和未启用版本的配置，不启动容器。核对应用新增的两个可写挂载 `/opt/fatecard/shared/sunlands-http` 和 `/opt/fatecard/shared/.sunlands-keys`，分别对应容器内 `/app/TH/data/` 下的同名目录。目录属主为 `10001:10001`，权限为 `0700`，日志和加密密钥文件权限为 `0600`。根文件系统和地点库继续只读，原数据库卷和网络不变。只切换应用服务。回退时保留两个目录和原密钥。验收只观察自然流量，核对请求与响应是否配对、原文加密字段和审计写入告警。

### 常规构建

在统一仓库总目录执行 `pnpm deploy:prepare`，或在落地页目录执行同名命令。已有最新构建时，可在落地页目录执行 `node ../TH/scripts/python.mjs -X utf8 deploy/prepare_release.py` 仅打包。生成结果固定为总目录的 `output/deploy/latest/`，上一份保留在 `output/deploy/previous/`；不在桌面创建项目副本。发布版本号仍写入 manifest，服务器端的版本和回滚流程保持原样。普通本地构建可使用 `pnpm build`。

本版生产占星 H5 由 React 构建，使用 `/thai-landing/` 路径。打包前清除旧 Flutter 发布流程的 `FATE_H5_WASM_BASE_URL`。本版 `manifest.json` 的 `wasm_objects` 应为空。

发布包包含后端、排盘脚本及库、`TH/src/content`、`TH/src/locales`、`TH/src/data` 中的运行资源，以及落地页 `site` 构建目录。报告校验代码会读取这些语言资源，不能只复制 Python 文件。

`application.tar.gz` 和 `manifest.json` 是应用更新所需的文件。更新现有服务器时，从干净检出打包，保持 `FATE_DEPLOY_DATABASE_URL` 未设置，使用本版 `stage_server.sh` 沿用服务器现有的 `/opt/astro-life-report/shared/runtime.env`。已有运行配置的服务器收到不同的配置文件时，脚本会退出并保留原文件。地点索引单独校验，后续版本复用服务器已有文件。

首次安装需要用安全渠道单独提供 `runtime.env`。已有的本地生成方式使用 `FATE_DEPLOY_DATABASE_URL` 和专门准备的 `TH/.env` 生成初始配置。由操作员按该环境实际启用的功能确认模型、管理员与客服、共享后台数据库、支付、LINE 和 Meta 设置。配置文件始终独立于应用压缩包，发布前单独备份。配置变更也须单独核准。

切换前核对服务器业务库、当前 Alembic 版本和共享后台另外使用的数据库。暂停新业务写入并完成一致性备份和恢复验证后，只对本版实际负责的数据库运行 `TH/backend/alembic.ini` 的迁移。仅遇到原有 SQLite 时，才按 `TH/scripts/migrate-sqlite-to-postgres.py` 的数据迁移流程另外处理。保留切换后产生的订单和报告。

首次部署依次使用 `stage_server.sh`、`start_server.sh` 和 `publish_proxy.py`。后续更新只需构建和启动新应用版本。需要修改已有 IP 入口时，向网关脚本额外提供上个版本的 `Caddyfile.ip` 路径；只有旧配置逐字匹配时才替换该站点，避免重复添加或改动其他网站。

复用 `ipplay.top` 时，`Caddyfile.domain` 仅包含落地页静态资源及报告接口路由，插入原站域名配置，不接管 `/`、`/api/v1/` 或管理后台。通过 `publish_proxy.py <本次IP配置> <现有IP配置> --domain-routes Caddyfile.domain --release vYYYY.MM.DD.N` 校验后热重载，所有容器保持运行。配置更新也使用独立版本，回执写入 `/opt/ipplay/shared/releases/`，原网关备份放在 `/opt/ipplay/shared/config-releases/<版本>/`，同步更新原站 `deploy/server/releases.json`。后续更换独立域名时只调整网关和 DNS，应用继续使用同源接口及 `/thai-landing/` base 路径。

独立域名的路由模板为 `Caddyfile.fatehoro`。塔罗根路径使用共用后端的 `/tarot/`，源码位于 `TH/backend/tarot_web`。`fatehoro.top` 的塔罗解读、LINE 领取和访问统计使用同源 API。占星后台、报告 API 和带编号的历史报告继续使用原域名。更新后核对塔罗首页、健康状态和占星后台入口。

新旧域名和原 IP 属于不同浏览器来源，已有报告访问凭证不会自动转到新域名。保留旧域名及原 IP 入口供已有访客查看历史报告，不把访问凭证放进 URL，也不强制将历史报告链接跳到新域名。

## 首屏资源

部署完整的 React `site/`，包括预压缩资源。健康检查应覆盖首页、报告页、运行时 JavaScript、字体及地点查询。以下 Flutter Web 记录仅供查阅历史版本。

首页由 HTML 直接构建出生资料表单和主题图板，不启动 Flutter，也不请求引擎、Wasm 和 Flutter 字体。人物图异步解码但不阻塞表单交互；收到报告编号并进入 `report.html` 后才启动 Flutter。

构建时把现有 browser.js、原生表单和九种语言的表单文案写入 HTML，首页表单显示后直接移除 HTML 加载提示。报告、隐私和支持页面才启用 Flutter 启动恢复；JavaScript 入口请求失败和 Dart 初始化失败接入同一加载状态，最多自动重新加载一次，持续失败显示手动重载入口。

中文界面使用约 358 KB 精简 OTF。HTML 启动阶段预加载中文界面以及缅甸语、高棉语、老挝语的小字库：当前语言为高优先级，其余为低优先级，并在首帧绘制后注册，首次切换复用同一请求。进入表单或切换中文不再主动下载约 2 MB 的常用中文字库；只有城市名、报告等实际文本超出界面字库时才按需加载常用或完整字库。符号字体约 24 KB，原字体格式和渲染方式保持一致。Python 静态服务显式注册 font/otf、font/ttf、font/woff2 与 image/webp MIME，避免精简 Linux 镜像返回错误类型。PDF 字体独立保留。

Flutter 的入口、业务文件和资源清单继续使用 no-cache 与 ETag 验证。引擎资源位于 /thai-landing/engine/<40位SDK revision>/，该地址可以缓存一年并标记 immutable；升级 SDK 会更换目录。构建脚本移动原引擎目录，必须部署整个 site，包括预压缩的 .gz 文件。发布构建为脚本与 Wasm 使用更紧凑的 gzip，生产静态挂载和本地预览直接发送这些文件；网关已有压缩作为没有预压缩文件时的处理。压缩响应保留 Vary、表示对应的 ETag 和 HEAD 长度，视频 Range 响应不压缩。报告接口使用 no-store。首页保持原生 HTML，报告、隐私和支持页面保持 Flutter 实现。

报告动画不参与首页下载。生成页从开始就在下半屏显示约 3.02 MB 的原版星球转盘，以半透明、渐隐边缘和触摸穿透轻微叠放进度区域，矮屏适配位置和大小，取消按钮保持可见，静音、内联循环播放；三个阶段和实际生成进度更新时复用同一个视频元素。报告完成后停止循环，当前一轮播完再显示结果。视频结束不能提前判定报告完成。视频请求、自动播放或持续播放失败时，使用同素材约 1.90 MB 的循环 WebP；由浏览器原生图片元素显示，保留位置、遮罩及触摸穿透，避免受 Flutter 图片解码器的循环行为影响。备用动画加载失败也有限重试，持续不可用时显示海报，始终等待实际报告结果。减少动态效果时使用静态画面。静态服务器继续支持视频 Range 请求。

## 原站点与回退

原有 web、api、core、PostgreSQL 和 Redis 容器不由本项目的 Compose 管理。发布本项目时不停止或重新创建它们。网关配置通过 Caddy 校验后热重载；原 Compose 仅增加持久化 Caddyfile 的挂载。

应用版本有问题时，先暂停入口写入，确认回退版本接受当前数据库迁移号并能读取已有报告格式，再进入对应的已验证发布目录，执行 `sudo docker compose up -d --wait`。迁移号不兼容时，在恢复副本演练后按上线前后的写入情况选择旧库恢复或保数据修复。已有新订单或报告时，保留原库及新增记录并完成对账，避免覆盖或直接降级。网关修改失败时，发布脚本会恢复原网关配置。

2026-11-11 的 `20261111-181148` 发布将新报告切换为 RoxyAPI 西洋排盘、Qwen 解读，资料说明版本为 `h5-data-use-2`；历史泰式报告保留原计算依据。运行配置新增 `LIFE_ASTROLOGY_PROVIDER=roxy`、`ROXY_ENABLED=true` 及仅保存在服务器的 `ROXY_API_KEY`。数据库中出现西洋报告后，不能直接回退到尚不支持该格式的旧后端；应保留同时支持 `legacy` 和 `western-compact` 的读取能力。失败回退须先停止写入、等待服务退出再检查记录，不能用旧数据库备份覆盖新报告。发布与验证记录位于 `../output/local-release-20261111-1752/deployment-result.json`。

占星公网入口为 `https://ipplay.top/thai-landing/`。原 IP 仍可使用 `https://129.226.126.212/thai-landing/?lang=zh`；`Caddyfile.ip` 使用 Let's Encrypt `shortlived` profile 申请免费公网 IP 证书，自动续期依赖现有持久化 `ipplay_caddy_data` 卷。Docker 网关必须在全局设置 `default_sni 129.226.126.212`，否则不发送 SNI 的 IP 客户端会选不到证书。`publish_proxy.py` 在保留其他域名站点的前提下放置全局选项、校验后热重载，遇到其他全局配置会停止而不覆盖。

部署整个 `site`，包括 `.br` 与 `.gz` 文件。发布构建离线生成最高级别 Brotli，服务端根据 `Accept-Encoding` 的质量值选择 Brotli、gzip 或原文件，缺少压缩文件时继续协商回退；保留各表示的 ETag、HEAD 长度与 `Vary`。视频 Range 使用原文件，报告接口仍为 `no-store`。

旧 HTTP 入口继续保留，用于迁移原浏览器的 `astro-life-report-key`：HTML 启动脚本在 Flutter 运行前通过仅当前主机、路径受限、有效期 60 秒的 SameSite=Lax Cookie 转交凭证，不放入 URL；HTTPS 持久化并校验后立即清除 Cookie。原 HTTP 本地存储不删除。Cookie 不可写时不跳转；HTTPS 存储不可写或已有不同有效凭证时返回带 `legacy_http=1` 的原 HTTP 链接，保留两侧原凭证，冲突的旧凭证另存为恢复值。迁移期间不对旧 HTTP 全站强制跳转，也不对 IP 启用 HSTS。
