# ZX 占星投放版

## fateluma.top 生产入口

首页为 `https://fateluma.top/`，同一版本也支持 `https://fateluma.top/zx/`。两种入口均保留广告查询参数。此域名独立运行 LINE 领取版，客服在 `https://fateluma.top/admin/` 查询本站领取码及导出 PDF。服务使用现有 PostgreSQL 实例上的独立数据库 `fateluma_zx`。

生产目录为 `/opt/fateluma-zx`。`current` 指向当前发布目录，服务器端配置保存在 `shared/runtime.env`。域名使用现有 Caddy 网关签发并续期 HTTPS 证书。`deploy/fateluma/` 包含该域名的 Caddy 配置、Compose 配置与 Dockerfile。

完成下方构建和预发布准备后，可用 `python scripts/package-fateluma.py <预发布副本> <新发布包.tar.gz>` 打包。在服务器发布目录解压，使用含 Node、共享字体和隐私页面的主站运行镜像作为 `RUNTIME_IMAGE` 构建 `fateluma-zx:$FATELUMA_RELEASE`。发布目录的 `.env` 设置 `FATELUMA_RELEASE` 和网关在 `ipplay_default` 网络上的 `FATELUMA_GATEWAY_IP`。确认运行环境使用本站数据库后，运行 `docker compose run --rm --no-deps web python -m alembic -c backend/alembic.ini upgrade head` 和 `docker compose up -d --no-build --wait`。在共享网关内验证 Caddy 配置并重新加载，随后从公网检查首页、报告生成及 LINE 领取入口。

## 与 main 合并发布时的入口

合并发布时，ZX 使用独立入口 `/zx/`，与主站占星共用 FastAPI、PostgreSQL、广告归因和 LINE 领取后台。广告 URL 可写为 `https://你的投放域名/zx/?utm_source=instagram&utm_campaign=zx_th&utm_region=TH`。Facebook 广告可将来源设为 `facebook`。活动代号使用英文字母、数字、下划线或连字符。首次打开默认显示泰语，也支持以 `lang=zh` 或 `lang=th` 指定广告首访语言。用户手动切换的语言优先。

## 准备发布

1. 在 ZX 源码目录运行以下命令。投放压缩包已包含页面构建产物 `dist` 和客服交付用的 `dist-server`，解压后可直接进行第二步。

   ```powershell
   pnpm install --frozen-lockfile
   pnpm test
   pnpm build
   ```

2. 在 ZX 目录运行准备脚本，参数指向用于本次发布的 main **预发布工作副本**。脚本基于提交 `4d8d5b4e83797169680e652c01285f2c80f36f45`，校验差异后将 ZX 页面、问卷解读、迁移和代理规则放入该副本。原有占星、塔罗、后台和主站发布工具沿用原目录。

   ```powershell
   python scripts/prepare-zx.py ../TH-release-staging
   ```

   也可以从已有 main 仓库新建预发布副本。新副本随后按 main 的发布说明准备原站构建产物、地区库及运行环境。

   ```powershell
   python scripts/prepare-zx.py ../TH-release-staging --from-main ../FATE
   ```

3. 在预发布副本使用主站现有的构建、打包及 Caddy 发布流程，包含 `TH/backend/lunamu_web` 和本次更新的 Caddy 配置。ZX 默认由 RoxyAPI 排盘、OpenAI GPT 撰写报告。在服务端设置 `ROXY_ENABLED=true`、`ROXY_API_KEY`、`LUNAMU_REPORT_PROVIDER=openai`，并复用主站的 `OPENAI_API_KEY`、`OPENAI_MODEL` 和代理配置。免费预览遵循 `LIFE_PREVIEW_OPENAI_MODEL` 与语言配置。主站其他产品的排盘选项仍由 `LIFE_ASTROLOGY_PROVIDER` 控制。Meta 服务端转化使用主站的 `ASTRO_META_CAPI_ACCESS_TOKEN`。

4. 用新版本的迁移文件和实际部署环境的 `DATABASE_URL`，在预发布或生产实例的 `TH` 目录按主站流程运行迁移，再切换同一版本的服务。此次迁移扩大广告事件表允许的入口路径，保留历史来源、领取码和去重记录。

   ```sh
   python -m alembic -c backend/alembic.ini upgrade head
   ```

5. 在同一 HTTPS 域名提供 `/zx/`、`/api/` 和原站 `/thai-landing/privacy.html`。代理保留外部请求的 Host、协议及来源。用 `/zx/` 的广告预览链接完成一次问卷，在现有后台按领取码找到相同报告，再用 Meta 测试事件核对投放账户的接收状态。

## 本地预览

在已准备好数据库和主站配置的预发布副本中，进入 `TH` 目录启动 API。

```sh
python -m uvicorn backend.app.main:create_app --factory --host 127.0.0.1 --port 8019
```

构建版位于 `http://127.0.0.1:8019/zx/`。开发时在 ZX 目录运行 `pnpm dev`，Vite 默认把 API 请求代理到 8019。需要连接其他预发布服务时，在 ZX 的 `.env.local` 设置 `FATE_API_UPSTREAM`。本地预览默认关闭真实 Meta 转化，使用 HTTPS 测试域名时可在构建时设置 `VITE_META_TRACKING=false`。

本地预览使用相同的服务端配置。在预发布副本的 `TH` 目录运行 `python -m pip install -r backend/requirements.txt`。启动时从主站的服务端环境读取 OpenAI 和 Roxy 配置。模型密钥只供后端使用。

## 报告与领取

用户点选最后一个自然元素时提交资料。出生日期、当地时间、地点坐标及时区用于西洋本命盘计算。感情状态、性别解读视角、未来目标、颜色和自然元素用于个性化解读。跳过时间时使用当地正午估算，跳过地点时使用曼谷时区参考。后台对资料不完整的报告省略需要准确时间地点的上升、宫位等解读。

GPT 根据出生资料、星盘和问卷撰写中泰文报告。免费预览包含 80–100 个可见字符的出生画像、一项星盘特征和一段当下处境的解读。占星师寄语随预览保存。客服确认 LINE 领取后生成七主题情感深度版，包含本命星盘、按题列出的盘面依据、行运观察窗口、两周关系手记和数据附录。生成中断后可按原领取码重试，复用已保存的星盘及完整章节。原先已交付的报告可按原版式读取。

报告页沿用星座动画、互动和预览遮罩。用户可复制领取码，点击吸底按钮添加 LINE 好友，或打开同一账号的二维码。客服在主站 LINE 后台用该码确认后生成并交付完整报告。刷新、重复提交、从 LINE 返回和手动重试会复用该次提交。

ZX 将最后一个元素的提交点击作为 `AddToCart` 转化。访客、提交、查看预览和 LINE 联系沿用主站的归因口径。问卷答案用于报告计算和个人寄语写作，广告事件只携带主站定义的归因与转化字段。

免费报告使用已经校验并保存的 RoxyAPI 本命盘。领取完整报告时，若出生时间与地点齐全，服务端另向 RoxyAPI 查询随后 90 天的行运。GPT 从实际返回的行运中选取观察窗口。本命盘暂时不可用时可用同一领取码重试。排盘成功后，文案生成重试会复用已保存的星盘。接口的 `method.name` 标识排盘服务，`method.model` 标识写作模型，`format` 是 LINE 文档沿用的版式标识。完整文档的 `natal.book.edition` 为 `lunamu-relationship-1`，客服列表与报告归档都可导出同一版 PDF。PDF 模块从 `/zx/report-export.js` 按需载入，使用 `/zx/report-fonts/` 和主站的 `/thai-landing/fonts/pdf/` 字体。
