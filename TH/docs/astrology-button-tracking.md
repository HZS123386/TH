# 占星 H5 按钮埋点清单与统计口径

更新日期：2026 年 12 月 8 日。本文所述按钮统计已于北京时间 16:39 上线，部署版本为 `20261208-162454`。

共 **119 个固定统计 ID**：本次新增 112 个，沿用 7 个 LINE 领取按钮 ID。包含当前页面及仍支持的历史报告目录、测试支付分支，不代表同一页面同时有 119 个按钮，也不是点击量。

## 后台查看

管理员后台 →「占星按钮点击」（原「报告按钮点击」，地址仍为 `#report-buttons`）。每行显示页面／区域、按钮名称、固定 ID、点击次数、去重人数。沿用原有北京时间起止日期筛选，包含起止当天和所有来源。

## 统计口径

- 点击次数：同一浏览器重复实际点击分别计数；同一条事件因网络失败重传，以访问 ID + 事件序号去重，不重复入库。
- 点击人数：同一浏览器访客 + 同一按钮 ID，在所选日期范围内仅计 1 人；换报告、刷新或另一次访问不会重复计人。不同按钮的人数不能相加当作总用户数。清除浏览器凭据或换设备可能被识别为另一访客。
- 新增入口只统计启用后的点击，历史未标记事件不能补算。原 7 个 LINE 按钮的历史数据与统计方式保留。
- 新增按钮事件保留在操作轨迹与按钮统计中，页面分类不参与页面进入次数、停留时长或最后页面更新，避免把按钮所属区域误算成一次页面访问。
- 新增自动采集忽略脚本模拟点击、被取消／防穿透拦截的点击和原本禁用的按钮。点击后立即禁用或移除的控件仍记录本次点击。城市触摸选项由选择处理函数记录一次，不再重复由 click 监听器记录。
- 同一个城市选择功能、同列日期滚轮选项、重复出现的星盘依据控件共用功能 ID；不按用户的具体出生资料或城市名称创建 ID。语言选项、五个主题支付入口、目录章节分别计数。
- 日期／时间滚轮的上下滑动不是按钮点击；点击滚轮选项和确认按钮分别记录。关闭系统日期弹窗时的 Esc、点击遮罩等不属于按钮统计。
- 仅采集既有匿名访问标识、按钮 ID、页面、时间和页面状态，不上传出生信息、城市名称、报告正文、领取码、支付卡资料。沿用已有 DNT/GPC 偏好和访问保留规则（访问开始起 30 天）。
- 支付按钮点击不代表建单成功或到账，LINE 按钮点击不代表已加好友。预建单、自动查单、刷新恢复不会制造按钮点击。
- 新增统计写入站内访问接口；Meta Pixel 仍只使用当前的 PageView 与支付弹窗 InitiateCheckout，未把全部按钮上报为广告转化。测试支付分支有站内独立 ID，仍不触发真实支付 Pixel。

## 数量分组

| 页面／区域 | 固定 ID 数 |
| --- | ---: |
| 启动与资料页 | 27 |
| 启动与生成 | 4 |
| 报告操作 | 7 |
| 支付入口 | 6 |
| 支付弹窗 | 9 |
| 说明页 | 2 |
| 完整报告目录 | 57 |
| LINE 报告领取 | 7 |

## 完整清单

| 页面／区域 | 按钮名称 | 固定 ID |
| --- | --- | --- |
| 启动与资料页 | 展开语言选择 | `birth_language` |
| 启动与资料页 | 切换为泰语 | `birth_language_th` |
| 启动与资料页 | 切换为英语 | `birth_language_en` |
| 启动与资料页 | 切换为简体中文 | `birth_language_zh` |
| 启动与资料页 | 切换为越南语 | `birth_language_vi` |
| 启动与资料页 | 切换为缅甸语 | `birth_language_my` |
| 启动与资料页 | 切换为高棉语 | `birth_language_km` |
| 启动与资料页 | 切换为老挝语 | `birth_language_lo` |
| 启动与资料页 | 切换为马来语 | `birth_language_ms` |
| 启动与资料页 | 切换为印尼语 | `birth_language_id` |
| 启动与资料页 | 打开出生日期 | `birth_date_open` |
| 启动与资料页 | 确认出生日期 | `birth_date_confirm` |
| 启动与资料页 | 关闭出生日期 | `birth_date_close` |
| 启动与资料页 | 打开出生时间 | `birth_time_open` |
| 启动与资料页 | 确认出生时间 | `birth_time_confirm` |
| 启动与资料页 | 关闭出生时间 | `birth_time_close` |
| 启动与资料页 | 切换不记得出生时间 | `birth_unknown_time` |
| 启动与资料页 | 打开城市选择 | `birth_city_open` |
| 启动与资料页 | 选择城市选项 | `birth_city_choose` |
| 启动与资料页 | 重试加载城市 | `birth_city_retry` |
| 启动与资料页 | 生成报告 | `birth_submit` |
| 启动与资料页 | 清除提示后重试 | `birth_retry` |
| 启动与资料页 | 点选年滚轮选项 | `birth_wheel_year` |
| 启动与资料页 | 点选月滚轮选项 | `birth_wheel_month` |
| 启动与资料页 | 点选日滚轮选项 | `birth_wheel_day` |
| 启动与资料页 | 点选小时滚轮选项 | `birth_wheel_hour` |
| 启动与资料页 | 点选分钟滚轮选项 | `birth_wheel_minute` |
| 启动与生成 | 启动失败重新加载 | `startup_reload` |
| 启动与生成 | 重试生成免费报告 | `generation_retry` |
| 启动与生成 | 重新加载生成页面 | `generation_reload` |
| 启动与生成 | 生成失败返回资料页 | `generation_back` |
| 报告操作 | 报告返回首页 | `report_back` |
| 报告操作 | 重试补充解读 | `report_retry` |
| 报告操作 | 删除报告 | `report_delete` |
| 报告操作 | 展开或收起星盘依据 | `report_evidence` |
| 报告操作 | 保存 PDF | `report_pdf` |
| 报告操作 | 保存 HTML | `report_html` |
| 报告操作 | 展开或收起免费解读 | `report_free_toggle` |
| 支付入口 | 领取区打开支付弹窗 | `payment_open` |
| 支付入口 | 主题 1 打开支付弹窗 | `payment_hook_1` |
| 支付入口 | 主题 2 打开支付弹窗 | `payment_hook_2` |
| 支付入口 | 主题 3 打开支付弹窗 | `payment_hook_3` |
| 支付入口 | 主题 4 打开支付弹窗 | `payment_hook_4` |
| 支付入口 | 主题 5 打开支付弹窗 | `payment_hook_5` |
| 支付弹窗 | 选择 TrueMoney | `payment_truemoney` |
| 支付弹窗 | 前往付款 | `payment_pay` |
| 支付弹窗 | 继续支付 | `payment_resume` |
| 支付弹窗 | 打开测试收银台 | `payment_hosted` |
| 支付弹窗 | 填写测试卡 | `payment_test_fill` |
| 支付弹窗 | 确认模拟付款 | `payment_test_confirm` |
| 支付弹窗 | 重新确认付款 | `payment_check` |
| 支付弹窗 | 重试支付准备 | `payment_retry` |
| 支付弹窗 | 返回报告关闭支付弹窗 | `payment_close` |
| 说明页 | 隐私说明返回首页 | `privacy_back` |
| 说明页 | 帮助页返回首页 | `support_back` |
| 完整报告目录 | 目录 · 工作 | `report_toc_work` |
| 完整报告目录 | 目录 · 金钱 | `report_toc_money` |
| 完整报告目录 | 目录 · 关系 | `report_toc_relationships` |
| 完整报告目录 | 目录 · 近期 | `report_toc_recent` |
| 完整报告目录 | 目录 · 行动建议 | `report_toc_advice` |
| 完整报告目录 | 目录 · 年运 | `report_toc_annual` |
| 完整报告目录 | 目录 · 整体 | `report_toc_overall` |
| 完整报告目录 | 目录 · 模式 | `report_toc_pattern` |
| 完整报告目录 | 目录 · 婚姻 | `report_toc_marriage` |
| 完整报告目录 | 目录 · 财富 | `report_toc_wealth` |
| 完整报告目录 | 目录 · 风险 | `report_toc_risk` |
| 完整报告目录 | 目录 · 爱情 | `report_toc_romance` |
| 完整报告目录 | 目录 · 本命 | `report_toc_natal` |
| 完整报告目录 | 目录 · 事业 | `report_toc_career` |
| 完整报告目录 | 目录 · 感情 | `report_toc_love` |
| 完整报告目录 | 目录 · 计划 | `report_toc_plan` |
| 完整报告目录 | 目录 · 天赋 | `report_toc_talent` |
| 完整报告目录 | 目录 · 节点 1 | `report_toc_node-1` |
| 完整报告目录 | 目录 · 节点 2 | `report_toc_node-2` |
| 完整报告目录 | 目录 · 节点 3 | `report_toc_node-3` |
| 完整报告目录 | 目录 · 判断 | `report_toc_judgment` |
| 完整报告目录 | 目录 · 依据 | `report_toc_basis` |
| 完整报告目录 | 目录 · 报告说明 | `report_toc_how_to_read` |
| 完整报告目录 | 目录 · 长期关系 | `report_toc_long_term_relationship` |
| 完整报告目录 | 目录 · 关系星盘 | `report_toc_relationship_chart` |
| 完整报告目录 | 目录 · 感情节奏 | `report_toc_relationship_timing` |
| 完整报告目录 | 目录 · 其他领域 | `report_toc_other_areas` |
| 完整报告目录 | 目录 · 关系建议 | `report_toc_relationship_actions` |
| 完整报告目录 | 目录 · 传统辅助 | `report_toc_traditional_support` |
| 完整报告目录 | 目录 · 关系总结 | `report_toc_relationship_takeaway` |
| 完整报告目录 | 目录 · 星盘概况 | `report_toc_chart_overview` |
| 完整报告目录 | 目录 · 核心配置 | `report_toc_core_configurations` |
| 完整报告目录 | 目录 · 行星细节 | `report_toc_planet_details` |
| 完整报告目录 | 目录 · 个人特质 | `report_toc_identity` |
| 完整报告目录 | 目录 · 内在矛盾 | `report_toc_tensions` |
| 完整报告目录 | 目录 · 生活情境 | `report_toc_life_scene` |
| 完整报告目录 | 目录 · 时机 | `report_toc_timing` |
| 完整报告目录 | 目录 · 开篇 | `report_toc_opening` |
| 完整报告目录 | 目录 · 性格 | `report_toc_personality` |
| 完整报告目录 | 目录 · 关系矛盾 | `report_toc_tension` |
| 完整报告目录 | 目录 · 资源 | `report_toc_resources` |
| 完整报告目录 | 目录 · 行动 | `report_toc_action` |
| 完整报告目录 | 目录 · 合拍类型 | `report_toc_pair` |
| 完整报告目录 | 目录 · 伴侣 | `report_toc_partner` |
| 完整报告目录 | 目录 · 未来趋势 | `report_toc_future` |
| 完整报告目录 | 目录 · 复合 | `report_toc_reconnect` |
| 完整报告目录 | 目录 · 边界 | `report_toc_boundaries` |
| 完整报告目录 | 目录 · 记录 | `report_toc_journal` |
| 完整报告目录 | 详解目录 · 个人爱情 | `report_book_love` |
| 完整报告目录 | 详解目录 · 正缘与婚恋 | `report_book_pair` |
| 完整报告目录 | 详解目录 · 伴侣 | `report_book_partner` |
| 完整报告目录 | 详解目录 · 未来感情 | `report_book_future` |
| 完整报告目录 | 详解目录 · 复合 | `report_book_reconnect` |
| 完整报告目录 | 详解目录 · 婚姻 | `report_book_marriage` |
| 完整报告目录 | 详解目录 · 关系边界 | `report_book_boundaries` |
| 完整报告目录 | 详解目录 · 关系记录 | `report_book_journal` |
| 完整报告目录 | 详解目录 · 星盘附录 | `report_book_appendix` |
| LINE 报告领取 | 点击添加好友，马上获取 | `report_line_main` |
| LINE 报告领取 | 复制领取编号 | `report_claim_copy` |
| LINE 报告领取 | 主题 1 · 个人爱情运势 | `report_hook_1` |
| LINE 报告领取 | 主题 2 · 正缘及婚恋分析 | `report_hook_2` |
| LINE 报告领取 | 主题 3 · 未来感情趋势 | `report_hook_3` |
| LINE 报告领取 | 主题 4 · 复合可能性分析 | `report_hook_4` |
| LINE 报告领取 | 主题 5 · 第三方关系及情感困扰 | `report_hook_5` |

## 实现位置

- `TH/backend/content/astrology-buttons.json`：新入口登记表。前端构建与后端校验／统计共用；`report-buttons.json` 保留原 LINE 按钮。
- `western-astrology-h5 4/web-client/web/browser.js`：复用现有待发队列、keepalive、失败重传与离开页面补发。
- `western-astrology-h5 4/src/h5/`：实际 React H5 页面按钮标识；报告书籍目录的标识在 `src/lib/relationshipBookHtml.ts`。
- `TH/backend/app/landing_features.py`：`/api/landing/visits` 校验与写入；沿用 `landing_visit_activity.button_id`，无需新建业务表。
- `TH/h5_admin/service.py`、`TH/h5_admin/web/admin.js`：复用管理员 `report-buttons` 接口与页面。

## 本地验证

Vitest、TypeScript、H5 构建、隔离数据库统计与重复请求校验、Chrome 资料页／触摸城市／独立支付入口／跳转／下载／说明页场景。测试使用模拟报告、模拟钱包与 Meta SDK 替身，未创建真实支付订单、未发送真实广告转化。

## 线上验证

- 入口：`https://ipplay.top/`；后台：`https://fatehoro.top/admin/#report-buttons`。
- 服务器健康检查通过；后台返回 119 项配置，统计结果与原始事件按同一时间范围重算的结果一致。
- 已使用线上真实静态资源验证语言切换、主题支付入口、关闭、主支付入口和付款点击。接口、钱包和 Meta SDK 在验证浏览器中使用替身，不写入真实访问统计或支付订单。
- 支付 Pixel 为 `1140354352111829`，付款点击事件为 `InitiateCheckout`。浏览器验证确认调用参数正确，不等同于 Meta 事件管理器的收件确认。
- 生产数据库已备份；数据库结构、线上运行配置及独立的 `pay.ipplay.top` 部署保持原状。发布记录与验收结果保存于 `output/deploy/latest`。
