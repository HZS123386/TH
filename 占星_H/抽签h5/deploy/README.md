# 黄大仙灵签正式收款配置

本地开发、构建预览与独立正式服务均使用 Sunlands 和 TrueMoney，出签即创建真实订单。正式版的默认价格为每次完整解签 32 泰铢。正式配置保存在本目录的 `.env.production`，未提交到源码库。新环境若缺少此文件，可根据 [.env.example](.env.example) 创建。不要覆盖已经填写的正式文件。

## 商户参数

| 参数 | 正式值或来源 |
| --- | --- |
| `APP_ENV`、`PAYMENT_MODE` | 固定为 `production`、`live` |
| `H5_CHECKOUT_ENABLED`、`H5_PAYMENT_PREPARE_ENABLED` | 均为 `true`，启用直接收款和预建单 |
| `SUNLANDS_ORDER_ONLY`、`SUNLANDS_PAYMENT_REQUIRED` | 均为 `true`，只用 Sunlands 且强制服务端核款 |
| `SUNLANDS_BASE_URL` | 固定为 `https://api-prod.sunlands.com` |
| `PAYMENT_AMOUNT_SATANG` | 默认 `3200`，金额单位为萨当。核对批准的商品售价。 |
| `SUNLANDS_APP_KEY`、`SUNLANDS_APP_SECRET` | 有权销售该商品的正式应用凭据，只给 API 进程使用 |
| `SUNLANDS_CHANNEL_CODE` | 按商户要求填写，留空时用应用默认渠道 |
| `SUNLANDS_ITEM_NO`、`SUNLANDS_PRODUCT_NO` | 商品中心登记的商品编号与产品编号。与参考项目一致，手机建单接口提交商品编号。 |
| `SUNLANDS_ITEM_TITLE` | 预填“黄大仙灵签完整解签”，应与平台商品信息核对 |
| `SUNLANDS_PROVINCE_ID` | 商品中心销售地区 ID |
| `SUNLANDS_ORDER_NATION_CODE`、`SUNLANDS_ORDER_MOBILE` | 商户批准用于建单的区号与手机号，分开填写 |
| `H5_DOMAIN` | 抽签站点正式域名，不含协议或路径 |
| `SUNLANDS_H5_RETURN_URL` | 同域 HTTPS 根地址，形如 `https://域名/`，不含参数或片段 |
| `SUNLANDS_MERCHANT_NOTIFY_URI` | 当前留空，付款回跳及后台均主动查单。将来登记后再填网关分配的 URI 路径 |
| `OPENAI_API_KEY` | 生成完整解签的模型凭据。原生部署也可用服务进程能读取的 `OPENAI_API_KEY_FILE`。容器使用文件时需单独只读挂载。 |

## 本机回跳与钱包跳转

Vite 仅在服务端读取本目录的 `.env.production`。本机回跳地址来自当前访问的回环地址和实际监听端口，局域网仅接受本机的私有 IPv4 HTTPS 地址。域名、协议或端口变化会切换订单库。Vite 始终关闭异步通知，独立正式服务根据登记情况决定是否启用。请勿把 Vite 开发端口转发至公网。

抽签结果出现后预建订单并预取报价。用户点击支付时，前端向 `/api/orders/start` 提交 `method=FM_ANTOM_TRUEMONEY` 和 `checkout=pay`。服务端直接调用指定渠道的 `paySingle`，校验订单、金额和跳转目标后保存原始 `payUrl`。返回原浏览器后核实到账，只有渠道明确取消后才能在原单上发起新一次支付。

首次支付、重新打开钱包及从历史记录恢复的待付款单共用 [walletTarget](../src/wallet.ts)。仅对已校验的 `tmn.app.link/gncscanb` 订单链接启用应用优先，原样保留 `codeValue`。微信内优先使用同一笔订单的 TrueMoney HTTPS 应用链接，其他 Android 浏览器使用 [Chrome Intent](https://developer.chrome.com/docs/android/intents) 指向 `th.co.truemoney.wallet`。电脑端在当前标签页直接访问该笔订单的官方 HTTPS 原址，包含弹窗内续付和从历史恢复的待付款单。Android 的浏览器后备链接和 iOS 通用链接采用 [Branch 的应用优先选项](https://help.branch.io/marketer-hub/deep-link-reference) `$uri_redirect_mode=2`。网关只返回受信任的网页收银台时，使用该网页原址。

浏览器无法可靠判断是否已安装应用。取到链接后立即尝试跳转。页面一直可见时，Meta 浏览器在 2.6 秒后展示帮助，其他手机浏览器在 1.5 秒后展示帮助。真实离页后恢复原单续付。Meta 中手势过期时保留原始点击入口。计时器不会发起新交易、自动打开商店或跳走。若 Instagram 或 Facebook 拦截唤起，用户可返回原页面复制链接，在系统浏览器继续。复制仅提供本单支付链接，查看报告仍需回到原浏览器。验收时应分别在已安装与未安装钱包的真机上检查首次支付、继续支付、取消返回和到账后的报告生成。

正式 API 的建单、加载报价及请求支付链接共用独立的 HTTPS 连接池，查单流量单独处理。仅在用户点击支付后调用 `paySingle`。连接池不会自动重发支付请求。服务日志中 `[checkout]` 记录接口名、状态码、连接复用标记、建连耗时、收到响应头和读完响应的累计毫秒数。排查时可用 `headersMs - connectedMs` 估算从连接可用到首个响应头的耗时，其中含网络传输和网关处理。

## 渠道开通与核款

当前使用主动查单。建单时省略 `merchantNotifyUrl`，未登记时本站通知接口关闭。浏览器返回、切到前台或点查询时会核实原订单。服务端每 15 秒分批检查仍未决的钱包订单。发起 45 秒至 24 小时内，每单最短间隔 1 分钟，每批 6 笔。24 小时至 7 天最短间隔 1 小时，超过 7 天最短间隔 1 天，各有每批 2 笔的独立配额。已确认到账或明确取消的尝试退出补查。补查只查询原单，不发起支付，仍须全额核验后才会交付。

向商户确认应用已开通 THB 和 `FM_ANTOM_TRUEMONEY`，可以访问以下四个接口。核对网关对服务器出口地址的要求，如后续启用通知，再允许支付通知服务 `sunlands_finance_trade` 调用已登记的通知路径。

| 调用时点 | Sunlands 服务端接口 |
| --- | --- |
| 抽签结果展示，订单为未支付 | `POST /tradeApi/trade/externalCreateOrder` |
| 取得官方订单签名并预取报价 | `POST /tradeApi/trade/loadCheckout` |
| 点击支付，订单为待支付 | `POST /tradeApi/trade/paySingle` |
| 服务端核款，确认全额到账后改为已支付 | `POST /tradeApi/trade/queryOrderDetailInfo` |

启用通知后，对外支付通知入口为 `https://域名/api/life-reports/payment/sunlands/notify`，接收表单 POST。商户网关登记的 URI 和公网通知入口可能不同。付款返回地址由服务端追加 `id`、`lang`、`payment_return=1`。回调和前端回跳只触发核验，最终以原订单查单结果为准。向网关发起的请求按参考项目使用时间戳、正文摘要和 HMAC-SHA256 签名。

服务端会核对原订单、子单、应用渠道、用户、商品、币别、应付、实付及未付余额。报价缓存 60 秒，首个成功跳转链接按订单保存。未决付款先核实，避免重复扣款。正常回调在确认到账后返回 `{"code":1,"msg":"success"}`。同一订单已支付时重复回调不重复生成。未回跳用户的近 24 小时钱包订单由后台补查，晚到的合法通知仍可处理。

## FATE 共享服务器

本项目的 `fateastra.top` 使用[共享网关部署方案](fateastra/README.md)。日常发布用 `pnpm run deploy:fateastra`。下面的独立主机方案需要单独占用 80 和 443 端口，请勿在现有 FATE 主机运行。

## 独立主机部署

使用 Node 24.5 以上和 pnpm，运行目录为项目根目录。请将运行环境的密钥保存在有访问控制的文件或密钥管理服务中。Compose 按原值读取配置，文件中的值无需外层引号。请勿将真实配置放在前端静态目录、源代码库或客户端构建变量里。

```sh
pnpm install --frozen-lockfile
pnpm build
pnpm pay:check
docker compose --env-file deploy/.env.production -f deploy/compose.yaml config --quiet
```

检查脚本只校验配置，缺项时以非零状态退出，不请求网关、建单或扣款。检查通过后，在正式域名已解析到部署主机、80 和 443 端口可用的环境中执行部署。

```sh
docker compose --env-file deploy/.env.production -f deploy/compose.yaml up -d --build --wait
docker compose --env-file deploy/.env.production -f deploy/compose.yaml exec api node scripts/order-stats.mjs
```

Caddy 仅公开前端和 API，屏蔽模拟确认接口。API 与 Caddy 共用网络命名空间，仅监听内部回环地址 8787。订单、证书与配置分别保存在持久卷，切换版本时保留并备份这些卷。单实例使用 SQLite。多机部署需先调整为共用的持久订单库、跨实例任务锁及统一限流。

已有 HTTPS 网关时也可使用 `pnpm pay:start` 运行正式 API。静态站点根目录指向 `dist/`，按 [Caddyfile](Caddyfile) 转发 `/api/*`，保留 Host 和 Origin，覆盖 X-Real-IP 并关闭流式返回缓冲。健康检查为 `GET /api/health`。仅运行 API 时，`pnpm stats` 查看同一运行账号的本地订单统计。

## 上线核对

- 运行 `pnpm test` 验证建单、未付款返回、重复点击、恢复钱包入口、重复通知、后台补查和报告重试。测试使用隔离订单库与固定网关响应，不会调用真实商户。
- 正式配置检查通过后，确认商品及价格，验证回跳查单和离页补查。启用通知时另查通知转发。取得实际付款授权后再验收真实订单，核对渠道流水、已支付订单、解签次数与用户收到的报告。
- 分别在 Safari、Android 浏览器、Instagram 和 Facebook 内置浏览器验证回跳及原订单凭证。跳往不同浏览器时应提示在原浏览器恢复，不能仅凭回跳订单号展示私人报告。
- 订单记录为支付状态和金额的依据。埋点事件仅用于统计点击与转化，`open_payment`、`open_cashier`、`cashier_failed` 分别表示点击付款、取得钱包链接和打开失败。点击次数可能多于实际订单数。
