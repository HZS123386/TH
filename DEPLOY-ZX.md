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

3. 在预发布副本使用主站现有的构建、打包及 Caddy 发布流程，包含 `TH/backend/lunamu_web` 和本次更新的 Caddy 配置。服务端启用 `ROXY_ENABLED=true`、`LIFE_ASTROLOGY_PROVIDER=roxy` 并配置 `ROXY_API_KEY`。Meta 服务端转化使用主站的 `ASTRO_META_CAPI_ACCESS_TOKEN`。这些凭证由服务端运行环境提供。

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

## 报告与领取

用户点选最后一个自然元素时提交资料。出生日期、当地出生时间、地点坐标及时区用于 RoxyAPI 西洋本命盘计算，感情状态、性别解读视角、未来目标、颜色和自然元素用于挑选对应的行星落点与中泰文解读。跳过时间时使用当地正午估算，跳过地点时使用曼谷时区参考。后台对资料不完整的报告省略需要准确时间地点的上升、宫位等解读。

免费报告首段从读者出生那天的天空写起。有当地时间时写出清晨、午后等时段，有出生地时带入地名。随后描写行星落座及其元素色彩，点出突出的配置，以性格概括收尾。完整报告以出生当天的天空开篇。占星师寄语通过 `POST /api/life-reports/{id}/lunamu-highlight` 生成。服务端依据问卷选择解读视角，将 Roxy 星盘中核实的两处配置交给写作模型，生成一句关于群星、行星落座或相位的描述。报告页和 LINE 交付复用已保存的寄语。写作服务暂时不可用时，用户仍可阅读星盘，并可重试寄语。

报告页沿用原有的星座动画、互动和预览遮罩。用户可复制领取码，点击原有吸底按钮添加 LINE 好友，或打开同一账号的二维码。客服在主站 LINE 后台用该码确认后生成并交付完整报告，包含 Roxy 行星解读及本版的四个生活面向、每周行动计划和自我提问。H5 和客服交付件共用 ZX 的中泰文解读代码。刷新、重复提交、从 LINE 返回和手动重试会复用该次提交。

ZX 将最后一个元素的提交点击作为 `AddToCart` 转化。访客、提交、查看预览和 LINE 联系沿用主站的归因口径。问卷答案用于报告计算和个人寄语写作，广告事件只携带主站定义的归因与转化字段。

中泰文报告以第二人称展开。开篇后的性格画像结合太阳星座与所选解读视角，随后结合实际行星相位、感情状态和自然元素写出长处与相处中的难处，最后按目标组合和颜色偏好给出一个具体行动。出生时间和地点齐全时，服务端同时向 RoxyAPI 查询 90 天内的行运。只有返回了与所选目标相关的有效相位，报告才会按出生地时区显示具体的观察日期。网页与客服 PDF 共用已保存的解读，已有领取码可以继续使用。
