# ZX 占星投放版

ZX 使用独立入口 `/zx/`，与主站占星共用 FastAPI、PostgreSQL、广告归因和 LINE 领取后台。广告 URL 可写为 `https://你的投放域名/zx/?utm_source=instagram&utm_campaign=zx_th&utm_region=TH`。Facebook 广告可将来源设为 `facebook`。活动代号使用英文字母、数字、下划线或连字符。首次打开默认显示泰语，也支持以 `lang=zh` 或 `lang=th` 指定广告首访语言。用户手动切换的语言优先。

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

3. 在预发布副本使用主站现有的构建、打包及 Caddy 发布流程，包含 `TH/backend/lunamu_web` 和本次更新的 Caddy 配置。采用 Roxy 的部署启用 `ROXY_ENABLED=true`、`LIFE_ASTROLOGY_PROVIDER=roxy` 并配置 `ROXY_API_KEY`。ZX 使用 Gemini 时按下方的本地预览说明配置。Meta 服务端转化使用主站的 `ASTRO_META_CAPI_ACCESS_TOKEN`。这些凭证由服务端运行环境提供。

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

ZX 本地报告可用 Gemini 4 Hydrogen 接管。后端虚拟环境安装 `python -m pip install pysweph==2.10.3.6 regex==2026.11.30`，在项目根目录的 `.env.gemini.local` 设置 `LUNAMU_REPORT_PROVIDER=gemini` 和 `LUNAMU_GEMINI_API_KEY`。从上面的服务端启动命令用 `--env-file` 指向这个文件。该文件归本机使用，Git 会忽略它。新报告用本地 Swiss Ephemeris 计算行星、相位和宫位，服务端向 Google 的 `gemini-4-hydrogen` 请求预览、寄语和已领取的完整报告。切回原服务可将 `LUNAMU_REPORT_PROVIDER` 设为 `roxy` 并重启后端。切换开关只影响 ZX。

## 报告与领取

凯龙星使用 Swiss Ephemeris 的小行星星历文件 `seas_18.se1`。本机已将文件安装到用户的星历目录，并在后端私有环境中用 `SE_EPHE_PATH` 指向该目录。[官方星历文件](https://github.com/aloistr/swisseph/blob/master/ephe/seas_18.se1)

用户点选最后一个自然元素时提交资料。出生日期、当地时间、地点坐标及时区用于西洋本命盘计算。感情状态、性别解读视角、未来目标、颜色和自然元素用于个性化解读。跳过时间时使用当地正午估算，跳过地点时使用曼谷时区参考。后台对资料不完整的报告省略需要准确时间地点的上升、宫位等解读。

Gemini 根据出生资料、星盘和问卷撰写中泰文报告。免费预览包含 80–100 个可见字符的出生画像、一项星盘特征，以及和读者当前处境相关的一段解读。动画中的占星师寄语随预览一并保存。客服确认 LINE 领取后，完整报告沿用这段开头，回答预览留下的问题，并展开感情、目标、颜色和元素偏好、四个生活面向、每周计划及行星解读。Google 暂时不可用时，按原领取码和提交记录重试。已生成的历史报告仍可读取。

报告页沿用星座动画、互动和预览遮罩。用户可复制领取码，点击吸底按钮添加 LINE 好友，或打开同一账号的二维码。客服在主站 LINE 后台用该码确认后生成并交付完整报告。刷新、重复提交、从 LINE 返回和手动重试会复用该次提交。

ZX 将最后一个元素的提交点击作为 `AddToCart` 转化。访客、提交、查看预览和 LINE 联系沿用主站的归因口径。问卷答案用于报告计算和个人寄语写作，广告事件只携带主站定义的归因与转化字段。

在 Gemini 模式下，出生时间和地点齐全时，本地星历还会计算未来 90 天当地正午与所选目标相关的行运观测值。报告接口的 `format` 是现有 LINE 文档的版式标识，`method.model` 记录实际生成模型。
