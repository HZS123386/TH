# ZX 占星投放版

## 站点入口

正式站点为 [fatescope.top](https://fatescope.top/)，首页支持 `/` 和 `/zx/`，两种入口均保留广告查询参数。DNSPod 根域名记录为 `@ A 43.152.247.82`，默认线路，TTL 600 秒。首次保存解析须完成腾讯云的账号验证。域名指向服务器后，由共享 Caddy 网关自动签发并续期 HTTPS 证书。

## 日常发布

在本项目目录运行 `pnpm run deploy:fatescope`。本机需要 pnpm、Python、Git、OpenSSH、同级目录的 FATE 仓库，以及已配置的 SSH 别名 `fatenatal-prod`。命令使用已有密钥及主机指纹，不需要腾讯云网页会话、密码或云 API 密钥。FATE 仓库放在其他位置时，可运行 `python scripts/deploy-fatescope.py --from-main <FATE目录>`。

命令会构建当前工作区、从固定版本准备临时副本、校验上传包、构建镜像、备份本站数据库、迁移、更新本站容器，并从网关检查页面和接口。服务切换或检查失败时会尝试恢复上一版应用镜像，不自动回退数据库。检查结果只表示服务内网可用。首次上线还要从外网访问 [首页](https://fatescope.top/) 和 [健康检查](https://fatescope.top/health)。

日常发布保留 DNS 和共享网关配置。`deploy/fateluma/Caddyfile` 只对应共享 Caddyfile 中的 `FATESCOPE ZX PAY` 站点块。变更路由时要单独校验并热加载，保留其他域名。本站仅开放投放页面、报告、支付及相关资源，未公开管理入口。

## 占星2.0（pay）后台

本地入口为 [后台总览](http://127.0.0.1:8019/admin/#zxpay/overview)、[订单与支付](http://127.0.0.1:8019/admin/#zxpay/orders) 和 [LINE 报告发放](http://127.0.0.1:8019/admin/#zxpay/line-contacts)。未配置 `ADMIN_ZX_PAY_HOST` 时，后台使用本服务的 `ADMIN_USERNAME` 和 `ADMIN_PASSWORD_HASH` 登录。客服使用 `REPORT_SUPPORT_USERNAME` 和 `REPORT_SUPPORT_PASSWORD_HASH`，只开放报告发放。

共享后台入口为 `/admin/#zxpay/overview`。主站发布副本以包含「占星2.0」的 FATE `01c3d90` 为基准，依次应用 `integration/zx-admin-delivery.patch` 和 `integration/fatehoro-admin.patch`。已有 LINE 发放列表自动刷新改动时只需第二个补丁。发布主站时同步 Caddy 路由。当前投放站独立部署，如接入共享后台，需在主站和付费版服务设置相同的 `ADMIN_ZX_PAY_HOST`。主站登录会话提供 `zxpay_project` 权限，付费版通过内网核实会话，再用自己的项目库处理 `/api/admin/zxpay/*`。原「占星2.0」的路径为 `/api/admin/zx/*`。

免费报告页显示后，系统创建或复用订单并加载收银台，订单状态为「未支付」。用户点击支付后，取得 TrueMoney 链接并发起跳转时显示「待支付」，服务端核实到账后显示「支付成功」。点击次数单独统计，单独点击按钮不会被记作已获得支付链接。已关闭、失败及待核实的异常记录单独展示。订单列表、访问明细与明细导出使用相同的状态名称。

### H5 直接支付统计

管理员在 [占星2.0（pay） → H5 直接支付](http://127.0.0.1:8019/admin/#zxpay/h5-payment) 查看和导出访问明细。默认查看北京时间最近 7 天的全部来源，排除来源或活动标签带有独立测试标记的访问。可按日期、出生资料填写路径、设备、访问来源和转化状态筛选。访问记录保留 30 天，单次导出最多 10,000 条。原 LINE 好友添加页面仍默认查看投放访问。

- 「问卷 8 步转化漏斗」依次统计出生日期、出生时间、城市、星盘、感情状态、未来目标、颜色、生成免费报告。回退再前进不增加同一人的到达人数。旧版资料页保留为合并记录，历史数据不拆分。页面退出人数按 30 分钟未活动访问的最后一个可见页面计算。
- 「付款与回跳」分列付款卡片可见、发起跳转、回访和手动查询等事件。完整报告生成份数来自已核实订单的报告状态。看到完整报告按页面进入编号去重，要求浏览器前台出现报告展示事件。漏斗最后两步为看到完整报告、在同一完整报告页面点击 LINE。付款后联系 LINE 仍可独立统计。筛选「已付款未记录完整报告展示」可进一步检查访问轨迹。
- 「LINE 入口对比」区分未付款挽留、生成异常时的帮助卡片和完整报告页。点击二维码图和添加好友链接都计入 LINE 点击，各按钮还分别统计。外部扫码、TrueMoney 内部操作及 LINE 实际加好友状态无法从站内点击推断。
- 「各按钮点击统计」按页面、控件统计已收到的点击和去重人数，分母为该页可见人数。控件点击与其触发的业务事件分列，不能相加。城市统计不采集搜索词、具体城市，练习控件不采集文本。事件名在 `src/activity.json` 维护，经预发布脚本与后端校验和后台中文显示共用。事件丢失、浏览器禁止跟踪时，页面数据可能低于实际访问。
- 按访问日期归属，人数按浏览器去重。支付按钮点击率为点击支付人数除以独立访客数，支付转化率为支付成功人数除以独立访客数。点击后支付成功率只计算同次访问中有点击记录且支付成功的访客。
- 支付点击、取得链接、打开失败分别记录为 `open_payment`、`open_cashier`、`cashier_failed`，由访问事件队列异步上报。历史订单可用已保存的钱包发起时间和跳转链接补充统计。领取按钮按报告的 `line_contact_at` 晚于或等于核实到账时间计算，排除客服手动确认时同时写入联系时间和确认时间的记录。仅扫码和点击未付款挽留弹窗不计入领取。
- 漏斗按同一次访问中依序完成的环节计算。每个浏览器取走得最远的一次访问，30 分钟无新活动且未进入下一步才算流失。单独打开报告页的访客可能计入核心数据，但缺少首屏或问卷记录时不会进入完整漏斗。
- 建单数按每份报告首次点击支付计一次。仅预建、重复点击、重新访问和重复上报均不增加建单数。点击后未取得收银台链接也计入。总览按首次点击时间统计，直接支付报表归到首次点击所属的访问，可选「已计入建单」查看。点击支付人数仍按浏览器去重，操作日志保留每次点击。
- 旧记录仅在能从唯一关联报告或钱包发起时间确认时计入。订单与支付页面保留未点击的预建单用于核对。到账按原订单归属，只有正式网关的服务端核验记录和渠道单号匹配才算到账，重复访问不重复计算金额。

生产目录为 `/opt/fateluma-zx-pay`。服务名为 `fateluma-zx-pay`，`current` 指向当前发布目录，`backups` 存放发布日志和数据库备份。配置和数据库凭据仅保存在服务器 `shared/runtime.env` 和 `shared/postgres.env`，不随发布包分发。PostgreSQL 使用独立数据卷和内部网络，未映射公网端口。本机使用 `fateluma_zx_local`，线上使用 `fatescope`。

完成下方构建和预发布准备后，可用 `python scripts/package-fateluma.py <预发布副本> <新发布包.tar.gz>` 打包。在服务器发布目录解压，使用含 Node、共享字体和 PDF 运行脚本的主站运行镜像作为 `RUNTIME_IMAGE` 构建 `fateluma-zx-pay:$FATELUMA_RELEASE`。发布目录的 `.env` 设置 `FATELUMA_RELEASE` 和网关在 `ipplay_default` 网络上的 `FATELUMA_GATEWAY_IP`。确认运行环境使用本站数据库后，运行 `docker compose run --rm --no-deps web python -m alembic -c backend/alembic.ini upgrade head` 和 `docker compose up -d --no-build --wait`。在共享网关内验证 Caddy 配置并重新加载，随后从公网检查首页、报告生成及 LINE 领取入口。

## 付费版投放入口

付费版 H5 使用 `/zx/`，本项目的服务和数据库负责广告归因、订单核验及 LINE 领取。广告 URL 可写为 `https://fatescope.top/zx/?utm_source=instagram&utm_campaign=zx_th&utm_region=TH`。Facebook 广告可将来源设为 `facebook`。活动代号使用英文字母、数字、下划线或连字符。首次打开默认显示泰语，也支持以 `lang=zh` 或 `lang=th` 指定广告首访语言。用户手动切换的语言优先。

## 手动准备发布包

1. 在 ZX 源码目录运行以下命令。投放压缩包已包含页面构建产物 `dist` 和客服交付用的 `dist-server`，解压后可直接进行第二步。

   ```powershell
   pnpm install --frozen-lockfile
   pnpm test
   pnpm build
   ```

2. 在 ZX 目录运行准备脚本，参数指向用于本次发布的 main **预发布工作副本**。脚本使用后端基线 `4d8d5b4e83797169680e652c01285f2c80f36f45` 和后台页面基线 `01c3d90797cc3f200415b804d9a181a929ada82e`，校验差异后将 ZX 页面、问卷解读、迁移和代理规则放入该副本。原有占星、塔罗、后台和主站发布工具沿用原目录。

   ```powershell
   python scripts/prepare-zx.py ../TH-release-staging
   ```

   也可以从已有 main 仓库新建预发布副本。新副本随后按 main 的发布说明准备原站构建产物、地区库及运行环境。

   ```powershell
   python scripts/prepare-zx.py ../TH-release-staging --from-main ../FATE
   ```

3. 在预发布副本使用主站现有的构建、打包及 Caddy 发布流程，包含 `TH/backend/lunamu_web` 和本次更新的 Caddy 配置。ZX 默认由 RoxyAPI 排盘、OpenAI GPT 撰写报告。在服务端设置 `ROXY_ENABLED=true`、`ROXY_API_KEY`、`LUNAMU_REPORT_PROVIDER=openai`，并复用主站的 `OPENAI_API_KEY`、`OPENAI_MODEL` 和代理配置。免费预览遵循 `LIFE_PREVIEW_OPENAI_MODEL` 与语言配置。主站其他产品的排盘选项仍由 `LIFE_ASTROLOGY_PROVIDER` 控制。Meta 服务端转化使用主站的 `ASTRO_META_CAPI_ACCESS_TOKEN`。

4. 用新版本的迁移文件和实际部署环境的 `DATABASE_URL`，在预发布或生产实例的 `TH` 目录按主站流程运行迁移，再切换同一版本的服务。`20261216_lunamu_pay_click` 增加按报告去重的支付点击记录，并从能确定所属报告的历史点击补录。现有订单、金额、领取码和支付状态保持不变。

   ```sh
   python -m alembic -c backend/alembic.ini upgrade head
   ```

5. 在同一 HTTPS 域名提供 `/zx/`、`/api/` 和报告所需的 `/thai-landing/fonts/`、`/thai-landing/runtime/`。代理保留外部请求的 Host、协议及来源。用 `/zx/` 的广告预览链接完成一次问卷，在现有后台按领取码找到相同报告，再用 Meta 测试事件核对投放账户的接收状态。

## 投放访问标识

「占星2.0（pay）」的 H5 访问漏斗和广告转化中，「投放访问标识」按所选时段内同时带来源和活动标签的访问计数。访问明细和轨迹显示同一组标识。浏览器提供预渲染信号时标记「确认预渲染」，首次页面记录已隐藏且缺少确认信号时标记「首屏隐藏 · 原因未知」。首次打开同一页面后 2 秒内收到离开事件时标记「首屏快速离开」。从可见变为隐藏且随后 2 秒内未紧接离开时标记「转入后台」。同一次访问可有多个标识。历史轨迹按已有事件判定。

## 占星2.0（pay）的 LINE 好友添加统计

共享后台页面位于「占星2.0（pay） → LINE 好友添加」。页面和 Excel 导出分别读取 `/api/admin/zxpay/line-friends` 和 `/api/admin/zxpay/line-friends/export`，使用共享管理员会话，查询连接来自 ZX 服务。普通客服没有统计与导出权限。

默认按北京时间统计近 7 天的投放访问，保留期为 30 天。访问同时有来源和活动标签才进入投放统计，也可单独查看 Facebook、Instagram、其他投放或未归因访问。切换到全部线上访问时，行为漏斗仍只计投放。人数按浏览器去重，来源与资料路径分别分组去重。对同一访问按第一份关联问卷判断是否填全出生时刻和地点。

访问与按钮数据来自 `landing_visits` 和 `landing_visit_activity`。生成与客服确认来自 `landing_visit_reports` 关联的同一访客的 `life_reports`，只读取含本产品问卷的报告。成功报告按编号去重，站内 LINE 按钮、打开二维码、客服确认分别计算。写作用时以 `report_model_usage` 免费阶段的首个写作请求至最后一次成功写作的结束时间为准，排队不计，无记录留空。

## 本地预览

在已准备好数据库和主站配置的预发布副本中，进入 `TH` 目录启动 API。

```sh
python -m uvicorn backend.app.main:create_app --factory --host 127.0.0.1 --port 8019
```

构建版位于 `http://127.0.0.1:8019/zx/`。开发时在 ZX 目录运行 `pnpm dev`，Vite 默认把 API 请求代理到 8019。需要连接其他预发布服务时，在 ZX 的 `.env.local` 设置 `FATE_API_UPSTREAM`。本地预览默认关闭真实 Meta 转化，使用 HTTPS 测试域名时可在构建时设置 `VITE_META_TRACKING=false`。

本地预览使用相同的服务端配置。在预发布副本的 `TH` 目录运行 `python -m pip install -r backend/requirements.txt`。启动时从主站的服务端环境读取 OpenAI 和 Roxy 配置。模型密钥只供后端使用。

## 支付配置与回流

独立部署的 Compose 默认启用正式占星支付，新订单金额为 32 泰铢。网关使用该商户名下的应用凭据、商品、省份及建单手机号。对应字段为 `SUNLANDS_APP_KEY`、`SUNLANDS_APP_SECRET`、`SUNLANDS_ITEM_NO`、`SUNLANDS_PRODUCT_NO`、`SUNLANDS_ITEM_TITLE`、`SUNLANDS_PROVINCE_ID`、`SUNLANDS_ORDER_MOBILE` 和 `SUNLANDS_ORDER_NATION_CODE`。渠道由 `SUNLANDS_CHANNEL_CODE` 按商户要求选填。`H5_PAYMENT_PREPARE_ENABLED` 默认开启。用户进入免费报告页时预建订单并预取 TrueMoney 报价，停留在报告生成页不会建单。用户立即点击时沿用正在准备的订单。报价过期时再获取报价，已建订单继续复用。

本机直连正式网关时，在开发环境启用 `H5_CHECKOUT_ENABLED=true` 和 `SUNLANDS_ORDER_ONLY=true`，使用正式商户参数、持久化的独立数据库及与页面同源的本机 `/zx/` 回跳地址。正式网关环境下，用户回页查单和后台补查均由服务端向 Sunlands 核验原订单。

正式环境使用 `SUNLANDS_H5_RETURN_URL=https://fatescope.top/zx/`。支付状态沿用服务端查单。接收商户异步通知时需在支付网关登记 `SUNLANDS_MERCHANT_NOTIFY_URI` 并转发至 `/api/life-reports/payment/sunlands/notify`，不能直接将网址填入 URI 字段。启用 `SUNLANDS_PAYMENT_REQUIRED=true` 可在必要商户参数或 HTTPS 回跳配置缺失时中止生产启动。

用户在预览报告页点一次支付即可打开 TrueMoney。页面回跳、网关回调和后台补查共用服务端订单核对。核实到账后自动排队生成完整报告，原浏览器可以在站内查看进度，生成完成后自动进入正文。未付款返回或在站内选择稍后支付时，会出现 LINE 好友二维码。挽留弹窗也提供手机可直接点击的 LINE 链接。

## 报告与领取

共 8 步，第 7 步选择颜色后提交资料，第 8 步生成免费报告。出生日期、当地时间、地点坐标及时区用于西洋本命盘计算。感情状态、性别解读视角、未来目标和颜色用于个性化解读。新报告的元素解读依据太阳星座，不写入问卷偏好。旧报告保留原有的元素选择。跳过时间时使用当地正午估算，跳过地点时使用曼谷时区参考。后台对资料不完整的报告省略需要准确时间地点的上升、宫位等解读。

GPT 根据出生资料、星盘和问卷撰写中泰文报告。免费预览包含 80–100 个可见字符的出生画像、一项星盘特征和一段当下处境的解读。占星师寄语随预览保存。付费版在到账后排队生成七主题情感深度版，包含本命星盘、按题列出的盘面依据、行运观察窗口、两周关系手记和数据附录。生成中断后可按原领取码重试，复用已保存的星盘及完整章节。原先已交付的报告可按原版式读取。

站内正文和后台 PDF 共用已保存的星盘、章节、题目、依据、观察窗口和附录。进度来自星盘准备、完整解读和分批写作的完成情况，只有整份报告保存完成才显示 100%。用户可用原浏览器重新打开报告地址。生成失败时可重试原报告，不会重复付款。手记和评分只保存在当前标签页，不会写回报告或 PDF。

正文末尾直接展示 LINE 好友二维码和添加按钮。用户可扫码或点按按钮咨询报告内容，也可复制领取码发给客服索取 PDF。占星付费订单核实到账后，领取码显示为大写 Z 加原有五位数字，如 `Z12345`。数据库保留原编号。客服在「占星2.0（pay） → LINE 报告发放」可输入 `Z12345`、`z12345` 或原数字码查找，确认好友后可在生成完成时点击「下载完整 PDF」。已发送的报告也能再次下载，下载与标记发送分别操作。站内阅读无需客服确认。

ZX 将颜色选择页的提交点击作为 `AddToCart` 转化。页面打开时，浏览器向原像素 `2150104392567893` 和报告像素 `1847448064055242` 各发送一次 `PageView`。报告就绪后，点击「查看报告」会向报告像素发送标准事件 `ViewContent`，参数 `content_name` 固定为 `zx_astrology_report`。同一次访问内每份报告只计一次，刷新或自动恢复报告页不会产生点击事件。访客、提交、查看预览和 LINE 联系沿用主站的归因口径。问卷答案用于报告计算和个人寄语写作，广告事件只携带归因与转化字段。

免费报告使用已经校验并保存的 RoxyAPI 本命盘。领取完整报告时，若出生时间与地点齐全，服务端另向 RoxyAPI 查询随后 90 天的行运。GPT 从实际返回的行运中选取观察窗口。本命盘暂时不可用时可用同一领取码重试。排盘成功后，文案生成重试会复用已保存的星盘。接口的 `method.name` 标识排盘服务，`method.model` 标识写作模型，`format` 是 LINE 文档沿用的版式标识。完整文档的 `natal.book.edition` 为 `lunamu-relationship-1`，客服列表与报告归档都可导出同一版 PDF。PDF 模块从 `/zx/report-export.js` 按需载入，使用 `/zx/report-fonts/` 和主站的 `/thai-landing/fonts/pdf/` 字体。
