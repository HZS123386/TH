# FATE 月光米拉 · 独立塔罗页面

米拉在 `/tarot/mira/` 独立展示，和塔罗静态库共用同域 API。页面内嵌人像、牌图和二维码，获取解读需要通过网站访问。双击 HTML 无法请求静态库。原塔罗入口仍在 `/tarot/`。

## 运行源码

使用项目的 Node.js 和 `TH/.venv` 后端环境。启动本机 PostgreSQL 测试实例，通过 `FATE_TEST_DATABASE_URL` 或 `TH/data/.postgres-test.env` 指向本机专用测试库，库名为 `fate_test` 或以 `fate_test_` 开头。启动脚本会在临时 schema 内执行迁移并启用静态库，保持 `TH/.env` 和业务库不变。在总仓库根目录执行以下命令。

```sh
npm ci --prefix TH/backend/mira_web
node TH/scripts/dev.mjs --mira
```

打开 [米拉本地页面](http://127.0.0.1:5186/tarot/mira/)。按 Ctrl+C 停止服务。再次启动只需运行第二条命令。也可以在本目录运行 `npm run dev`。默认不加载模型密钥。修改前端后执行 `npm run build` 并刷新页面。

需要体验真实 AI 续写时，在总仓库根目录改用以下启动命令。

```sh
node TH/scripts/dev.mjs --mira --ai-report
```

后端仅采用项目中 `TAROT_REPORT_PROVIDER` 对应的模型设置，未指定时沿用 `BAZI_REPORT_PROVIDER`。密钥留在后端。真实模型调用可能产生费用，不和自动化测试共用该启动模式。

## 预览与重试

选齐牌后通过 `/api/tarot/draw-drafts` 按抽取顺序保存牌号和正逆位。提交问题时通过 `/api/tarot/question-analysis?library_only=true&entry=mira` 仅提供用户所选牌阵。新抽牌在服务端记录 `report_style=mira_three_paragraphs`。通过 `/api/tarot/readings?library_only=true` 读取同一次抽牌的公开预览。接口失败时保留原牌和问题，重试同一问题会复用抽牌标识。

静态库按问题和牌阵共同匹配。中泰双语共 30 个专题，覆盖 16 种牌阵。关系评估分别处理长期相处和结婚意愿，他心她心区分爱意、态度和忙碌或回避，复合评估使用四张牌。手选牌阵始终保留。

专题预览一次加载中泰两种语言。通用问题走 AI 流式预览，先加载当前语言，首次切换才请求另一种语言。默认本机隔离测试使用模拟模型。真实模型只在显式启用 `--ai-report` 时加载。

AI 预览按访客标识的哈希独立限流，默认每分钟 3 次。共享网络同时受模型额度上限、接口每分钟 30 次和原有每日额度约束。标识无效时按网络沿用原限制。复用已保存的结果不会再次扣除模型额度。

## 本地完整报告

在 5186 点击「解锁完整解读」可确认生成。米拉的新抽牌无论是否命中专题，都把原问题、牌阵和已公开的文字交给 AI 续写。切换语言本身不会触发生成。旧抽牌沿用原版本，已保存的成稿直接读取。原塔罗和 LINE 入口保持各自的规则。

每张牌在原预览后追加三段正文，依次写牌面意象与位置、联系问题的判断、一个行动及两种反馈。静态开场保持原文，付费总体判断回应核心顾虑。综合分析、阶段走势、下一步、七天行动、三条建议做的事、三条不建议做的事和寄语等全文通过校验后展示。新版 `guidance.farewell` 依次保存七行内容，页面补上分组标题、编号和米拉署名。

此模式沿用 `/api/tarot/readings?full_report_test=true`。服务端要求本机回环地址、开发环境、隔离测试库和关闭结账。

## 塔罗支付

在总仓库根目录运行 `node TH/scripts/dev.mjs --mira --local-payment-test`，打开 [米拉本地模拟钱包入口](http://127.0.0.1:5187/tarot/mira/)。此测试入口使用隔离库、模拟支付平台和固定模型样稿，样稿仅供测试展示流程。若追加 `--ai-report` 则改用真实模型，模拟到账后可能产生模型费用。

正式站沿用塔罗支付配置和域名限制。启用 `TAROT_CHECKOUT_ENABLED`、静态库和现有商户配置，`TAROT_SUNLANDS_RETURN_URL` 仍指向该站的 `/tarot/`。米拉通过 `GET /api/tarot/payment?entry=mira` 读取金额及钱包，默认只用 TrueMoney。设置 `MIRA_LINE_PAY_ENABLED=true` 后，用户可选择 TrueMoney 或 LINE Pay，确认前不预建订单或请求钱包链接。普通塔罗的 `TAROT_LINE_PAY_ENABLED` 独立生效。关闭米拉的开关后，历史 LINE Pay 订单仍可查单。用户确认后才用原牌阵和独立支付凭证调用 `POST /api/tarot/payment?entry=mira`。后端将本次返回路径固定为同站 `/tarot/mira/`，原塔罗路径保持不变。

付款前在当前标签页的会话存储中保存原问题、公开预览、对话和订单查询凭证。返回、刷新或重新切回页面时通过 `/api/tarot/payment/status?check=true` 查单。继续付款会先查原订单。其他浏览器凭钱包返回的签名令牌取回已核验报告。验款后按建单选定的语言生成一份报告。生成中每 2.5 秒读取已通过单牌校验的 `card_progress`，保留已展示的牌。仅 `paid` 且全文校验通过才展示其余模块。需人工核对时保留订单号及 LINE 联系入口。

## 付费追问

免费时保留 2 次本地追问。米拉新订单经服务端核验到账后，另有 5 次 AI 追问。建单时服务端会保存次数，未记录次数的旧米拉订单保留原有的 10 次。初始问题、抽牌、逐牌展示、完整报告、查单和报告重试均不占用追问次数。完整报告仍在生成或需要核对时，也可在付款弹窗选择「继续向米拉提问」。

同域接口 `POST /api/tarot/mira/chat` 使用原订单查询凭证或钱包返回凭证。后端读取已保存的原问题和牌阵，结合可用的报告与历史问答回答。首次提问会附上当前页面已有的免费问答。只有完整问答成功保存后才计次。重复提交同一轮会读回已有结果，刷新、切换中泰语言和凭原钱包链接返回都沿用同一笔订单的记录。

部署时需先按项目流程升级到 `20261214_tarot_library_plan`，配置塔罗模型。未配置模型时，米拉正式支付入口不接受新订单。测试钱包可在不加载密钥时验证逐牌展示，这种模式不提供真实 AI 追问。如需本地体验真实回复，在项目根目录使用 `node TH/scripts/dev.mjs --mira --local-payment-test --ai-report`。钱包为模拟支付，模型请求会产生实际用量。后端自动化用 `backend/tests/test_mira_chat.py` 隔离验证到账、计次、失败和重放逻辑。

## 打包与验证

以下命令在 `TH/backend/mira_web` 目录执行。

- `npm run check:buttons` 核对按钮和链接的 `data-action` 及 `src/services/button-events.json` 登记。构建和 `npm test` 自动执行。新增入口要明确对应的事件，纯界面操作记为 `null`。表单和选牌按业务校验通过、首张和选齐时统计，由浏览器流程测试核对。
- 页面会在同一次点击内核对重试预览、LINE、支付弹窗、确认付款和手动查单的同步事件，未触发时向后台报告 `button_missing`。新增同步检测入口时同步更新服务端按钮白名单、后台提示名称和浏览器用例。检测不发送按钮文案、用户问题或付款凭据。
- `npm run typecheck` 检查 TypeScript 类型。Vite 启动和构建时都会检查按钮登记。
- `npm run build` 先检查类型，再生成新的单文件 `dist/index.html`。
- 交互测试首次执行 `npx playwright install chromium`，保持不带 `--ai-report` 的本机服务运行，在另一终端执行 `npm test`。可通过 `MIRA_TEST_PORT` 指定本机测试端口。浏览器测试对通用问题和专题问题均使用报告替身。后端的 `test_tarot_library.py` 使用模型替身覆盖中泰续写和重复请求。

- 付款回归使用不带 `--ai-report` 的 5187 服务，在本目录的 PowerShell 运行 `$env:MIRA_WALLET_PORT='5187'` 后执行 `npx playwright test tests/payment.spec.ts --workers=1`。
- 完整回归需同时启动默认 5186 和模拟钱包 5187 两个隔离服务。设置 `$env:MIRA_WALLET_PORT='5187'` 后执行 `npm test -- --workers=2 --retries=0`，同时覆盖两组用例。

主站默认构建并包含米拉。首次构建前在本目录执行 `npm ci`，再在总仓库根目录运行 `pnpm deploy:prepare`。仅 `mira_web/dist/index.html` 会随包分发，其他站点可显式指定 `--without-mira`。后端须启用 `TAROT_STATIC_LIBRARY_ENABLED=true` 且关闭分阶段测试模式，HTTPS 下由同一站点提供页面和接口。打包不会发布到服务器。

## 文件位置

| 文件 | 用途 |
| --- | --- |
| `src/main.tsx`、`src/App.tsx` | React 入口、语言、流程和提问页 |
| `src/components/Draw.tsx`、`src/components/Cards.tsx` | 选择牌阵、牌轮、收牌动效与翻牌 |
| `src/components/Chat.tsx`、`src/components/Conversation.tsx` | 解读、追问、解锁和消息顺序 |
| `src/components/Dialogs.tsx`、`src/components/Payment.tsx`、`app.config.json` | 付款弹窗、订单状态、找回报告和 LINE 入口 |
| `src/services/payment.ts`、`src/services/usePayment.ts` | 钱包请求、返回凭证、查单和报告核对 |
| `src/content.ts`、`src/services/reading.ts` | 中泰文案、16 种牌阵、22 张牌与静态库接口 |
| `src/styles/mira.css` | 人像剪裁、牌图定位、星空、动效和小屏适配 |
| `assets/`、`docs/design.html` | 原包素材与设计说明，说明里的实测记录来自原版 |
| `tests/mira.spec.ts`、`tests/payment.spec.ts` | 手机尺寸下的浏览器交互和模拟支付测试 |

布局使用 Tailwind CSS 工具类。保留原有的特殊样式与媒体查询，关闭 Preflight，避免重置标题、表单和对话框的浏览器样式。

## 演示范围

- 开场和逐牌预览来自后端静态库。两次免费追问使用静态牌义及本地预设回复。付款前的普通页面刷新会重新开始，发起支付后可通过原标签页恢复。
- 更换 LINE 账号时同步更新 `app.config.json` 和 `assets/line-qr.jpg`，然后重新构建。
