# 塔罗按钮埋点清单与统计口径

更新日期：2026 年 12 月 8 日。本文所述按钮统计已于北京时间 16:39 上线，部署版本为 `20261208-162454`。

本次为塔罗页面补充 **144 个固定按钮埋点 ID**，覆盖新版 React 页面和保留的备用页面。此数为配置项数量，并非实际点击量，也不代表同一页同时显示 144 个按钮。卡牌位置、牌阵选项、示例问题分别计数；同功能按钮在中泰两种语言及两套页面中共用 ID。

## 后台查看位置

管理员后台 → 塔罗访问统计（`#tarot-activity`）→「塔罗按钮点击统计」。每行显示所在位置、按钮名称、固定 ID、点击人数（去重）、点击次数。未收到点击的已配置项显示 0。沿用该页面的最近 N 天 / 全部筛选。

## 新增数量

| 所在位置 | 固定 ID 数 |
| --- | ---: |
| 导航与通用 | 8 |
| 首页与提问 | 25 |
| 牌阵与背景 | 27 |
| 抽牌与补充问题 | 41 |
| 报告与计划 | 6 |
| 支付 | 16 |
| LINE 领取与客服 | 5 |
| 历史与说明 | 8 |
| 塔罗对话 | 8 |
| **合计** | **144** |

## 计数规则

- 点击次数：每次真实触屏、鼠标或键盘激活记录一个新的事件编号。重复点击照常累计；同一次上报在网络重试时复用编号，服务端只入账一次。
- 点击人数：在所选统计区间按「匿名浏览器访客 + 按钮 ID」去重。同一浏览器点击同一个按钮多次仍计 1 人。不同按钮的人数不能直接相加当作总人数。
- 同一浏览器跨报告重复点击仍合并人数；换浏览器、换设备或清除站点存储可能被视作新访客，不能据此识别现实中的同一个人。
- 被禁用的按钮、脚本自动触发的点击、订单自动恢复、预建请求、轮询、页面自动跳转都不作为人工点击。按钮事件仅代表点击，不保证业务操作成功。
- 支付按钮分别统计打开弹窗、选择钱包、前往付款、继续付款、重新付款、查询结果等。到账仍以原有服务端核验为准。LINE 点击不等于已添加好友。
- 按服务器首次收到事件的时间筛选；网络延迟会影响归属时间。历史未采集的按钮点击不能补算。极端断网、关闭浏览器或拦截统计请求时无法保证收到记录；浏览器无法使用站点存储时沿用既有统计限制。
- 事件只上传固定按钮 ID 和随机事件编号，并使用既有匿名访客标识。不会把问题正文、聊天正文、领取码、报告编号、支付密钥或付款链接放入按钮事件。
- 新的按钮统计与已有业务操作、支付核验和 Meta 转化各自保留，不能把它们相加当作按钮总点击量。本次没有为这些按钮新增 Meta 转化事件。

## 支付按钮对照

| 用户动作 | 固定 ID |
| --- | --- |
| 打开支付弹窗 | `payment_open` |
| 关闭支付弹窗 | `payment_close` |
| 选择 TrueMoney | `payment_method_truemoney` |
| 选择 LINE Pay（可用时） | `payment_method_linepay` |
| 前往付款 | `payment_submit` |
| 继续未完成付款 | `payment_resume` |
| 重新付款 | `payment_retry` |
| 重试建单 | `payment_retry_order` |
| 查询付款结果 | `payment_verify` |
| 已付款，查询结果 | `payment_confirm_paid` |
| 暂未付款 | `payment_not_paid` |
| 重新加载支付选项 | `payment_options_retry` |
| 已到账后重试生成报告 | `payment_report_retry` |
| 刷新已付款报告状态 | `payment_status` |
| 支付返回页重新查询 | `return_check` |
| 支付返回页重试获取报告 | `return_report_retry` |

## 全部固定 ID

牌堆编号指界面上的第几个选牌位置，不代表抽到的牌面；重新洗牌仍使用相同的位置 ID。示例问题按固定组号和项号统计；澄清选项及聊天快捷问题按位置统计。历史报告列表共用“打开历史报告” ID，不收集具体报告内容。

部分按钮仅在对应条件出现，例如旧草稿恢复、加载失败、已付款报告重试；LINE Pay 仅在原页面允许选择时记录，不改变支付方式的可用配置。启动脚本本身加载失败时，重新加载按钮也无法保证上报。

### 导航与通用（8 项）

| 按钮 / 交互 | 固定 ID | 页面覆盖 |
| --- | --- | --- |
| 返回上一步 | `nav_back` | 新版及备用页面 |
| FATE 首页 | `nav_home` | 新版及备用页面 |
| 我的报告入口 | `nav_archive` | 新版及备用页面 |
| 切换语言 | `nav_language` | 新版及备用页面 |
| 跳至内容 | `skip_content` | 新版及备用页面 |
| 启动失败重新加载 | `startup_reload` | 新版页面 |
| 关闭通用弹窗 | `modal_close` | 备用页面 |
| 重新开始免费抽牌 | `start_new` | 备用页面 |

### 首页与提问（25 项）

| 按钮 / 交互 | 固定 ID | 页面覆盖 |
| --- | --- | --- |
| 形象动态开关 | `home_avatar_motion` | 新版及备用页面 |
| 塔罗小知识入口 | `home_guide` | 新版及备用页面 |
| 换一换问题建议 | `home_suggestions_refresh` | 新版及备用页面 |
| 先抽牌 | `home_draw_first` | 新版及备用页面 |
| 提交问题抽牌 | `home_question_submit` | 新版及备用页面 |
| 隐私与使用说明入口 | `home_privacy` | 新版及备用页面 |
| 按原问题继续 | `question_keep_original` | 新版页面 |
| 示例问题第 1 组第 1 项 | `home_suggestion_1_1` | 新版及备用页面 |
| 示例问题第 1 组第 2 项 | `home_suggestion_1_2` | 新版及备用页面 |
| 示例问题第 1 组第 3 项 | `home_suggestion_1_3` | 新版及备用页面 |
| 示例问题第 2 组第 1 项 | `home_suggestion_2_1` | 新版及备用页面 |
| 示例问题第 2 组第 2 项 | `home_suggestion_2_2` | 新版及备用页面 |
| 示例问题第 2 组第 3 项 | `home_suggestion_2_3` | 新版及备用页面 |
| 示例问题第 3 组第 1 项 | `home_suggestion_3_1` | 新版及备用页面 |
| 示例问题第 3 组第 2 项 | `home_suggestion_3_2` | 新版及备用页面 |
| 示例问题第 3 组第 3 项 | `home_suggestion_3_3` | 新版及备用页面 |
| 示例问题第 4 组第 1 项 | `home_suggestion_4_1` | 新版及备用页面 |
| 示例问题第 4 组第 2 项 | `home_suggestion_4_2` | 新版及备用页面 |
| 示例问题第 4 组第 3 项 | `home_suggestion_4_3` | 新版及备用页面 |
| 示例问题第 5 组第 1 项 | `home_suggestion_5_1` | 新版及备用页面 |
| 示例问题第 5 组第 2 项 | `home_suggestion_5_2` | 新版及备用页面 |
| 示例问题第 5 组第 3 项 | `home_suggestion_5_3` | 新版及备用页面 |
| 澄清问题第 1 个选项 | `question_clarify_1` | 新版及备用页面 |
| 澄清问题第 2 个选项 | `question_clarify_2` | 新版及备用页面 |
| 澄清问题第 3 个选项 | `question_clarify_3` | 新版及备用页面 |

### 牌阵与背景（27 项）

| 按钮 / 交互 | 固定 ID | 页面覆盖 |
| --- | --- | --- |
| 打开牌阵选择 | `spread_open_picker` | 新版及备用页面 |
| 分析失败后选择牌阵 | `spread_error_picker` | 新版及备用页面 |
| 重试问题分析 | `spread_retry` | 新版及备用页面 |
| 补充背景 | `spread_open_background` | 新版及备用页面 |
| 确认开始抽牌 | `spread_begin_draw` | 新版及备用页面 |
| 保存背景 | `spread_save_background` | 新版及备用页面 |
| 关闭牌阵选择 | `spread-picker-close` | 新版及备用页面 |
| 关闭背景弹窗 | `spread-background-close` | 新版及备用页面 |
| 选择单牌指引牌阵 | `spread_select_single` | 备用页面 |
| 选择三张解析牌阵 | `spread_select_relationship` | 备用页面 |
| 选择二选一五牌牌阵 | `spread_select_decision` | 备用页面 |
| 选择万能三牌牌阵 | `spread_select_universal` | 新版及备用页面 |
| 选择时间流牌阵 | `spread_select_timeline` | 新版及备用页面 |
| 选择圣三角牌阵 | `spread_select_triangle` | 新版及备用页面 |
| 选择他心她心牌阵 | `spread_select_other-perspective` | 新版及备用页面 |
| 选择暗恋牌阵 | `spread_select_crush` | 新版及备用页面 |
| 选择爱情三角牌阵 | `spread_select_love-triangle` | 新版及备用页面 |
| 选择复合评估牌阵 | `spread_select_reunion` | 新版及备用页面 |
| 选择分手抉择牌阵 | `spread_select_breakup-choice` | 新版及备用页面 |
| 选择危机处理牌阵 | `spread_select_crisis` | 新版及备用页面 |
| 选择考试牌阵 | `spread_select_exam` | 新版及备用页面 |
| 选择职业发展牌阵 | `spread_select_career` | 新版及备用页面 |
| 选择失物寻找牌阵 | `spread_select_lost-item` | 新版及备用页面 |
| 选择短期运势牌阵 | `spread_select_short-term` | 新版及备用页面 |
| 选择关系评估牌阵 | `spread_select_relationship-assessment` | 新版及备用页面 |
| 选择化解矛盾牌阵 | `spread_select_conflict` | 新版及备用页面 |
| 选择二选一三牌牌阵 | `spread_select_two-options` | 新版及备用页面 |

### 抽牌与补充问题（41 项）

| 按钮 / 交互 | 固定 ID | 页面覆盖 |
| --- | --- | --- |
| 抽牌页返回 | `draw_back` | 新版及备用页面 |
| 抽牌动态开关 | `draw_motion` | 新版及备用页面 |
| 洗牌 | `draw_shuffle` | 新版及备用页面 |
| 亮牌 / 查看解读 | `draw_reveal` | 新版及备用页面 |
| 本次问题与牌阵说明 | `draw_details` | 备用页面 |
| 重新抽牌 | `draw_restart` | 备用页面 |
| 继续上次抽牌 | `draw_resume` | 备用页面 |
| 重试保存抽牌草稿 | `draw_draft_retry` | 备用页面 |
| 确认更换牌阵并重新选牌 | `draw_spread_confirm` | 备用页面 |
| 保留当前牌阵 | `draw_spread_cancel` | 备用页面 |
| 放回并重新洗牌 | `draw_shuffle_confirm` | 备用页面 |
| 保留已选的牌 | `draw_shuffle_cancel` | 备用页面 |
| 带问题解读 | `reflection_submit` | 新版及备用页面 |
| 直接看通用解读 | `reflection_skip` | 新版及备用页面 |
| 选择牌堆第 1 张牌 | `draw_card_1` | 新版及备用页面 |
| 选择牌堆第 2 张牌 | `draw_card_2` | 新版及备用页面 |
| 选择牌堆第 3 张牌 | `draw_card_3` | 新版及备用页面 |
| 选择牌堆第 4 张牌 | `draw_card_4` | 新版及备用页面 |
| 选择牌堆第 5 张牌 | `draw_card_5` | 新版及备用页面 |
| 选择牌堆第 6 张牌 | `draw_card_6` | 新版及备用页面 |
| 选择牌堆第 7 张牌 | `draw_card_7` | 新版及备用页面 |
| 选择牌堆第 8 张牌 | `draw_card_8` | 新版及备用页面 |
| 选择牌堆第 9 张牌 | `draw_card_9` | 新版及备用页面 |
| 选择牌堆第 10 张牌 | `draw_card_10` | 新版及备用页面 |
| 选择牌堆第 11 张牌 | `draw_card_11` | 新版及备用页面 |
| 选择牌堆第 12 张牌 | `draw_card_12` | 新版及备用页面 |
| 选择牌堆第 13 张牌 | `draw_card_13` | 新版及备用页面 |
| 选择牌堆第 14 张牌 | `draw_card_14` | 新版及备用页面 |
| 选择牌堆第 15 张牌 | `draw_card_15` | 新版及备用页面 |
| 选择牌堆第 16 张牌 | `draw_card_16` | 新版及备用页面 |
| 选择牌堆第 17 张牌 | `draw_card_17` | 新版及备用页面 |
| 选择牌堆第 18 张牌 | `draw_card_18` | 新版及备用页面 |
| 选择牌堆第 19 张牌 | `draw_card_19` | 新版及备用页面 |
| 选择牌堆第 20 张牌 | `draw_card_20` | 新版及备用页面 |
| 选择牌堆第 21 张牌 | `draw_card_21` | 新版及备用页面 |
| 选择牌堆第 22 张牌 | `draw_card_22` | 新版及备用页面 |
| 重新选择第 1 个已选牌位 | `draw_remove_1` | 新版及备用页面 |
| 重新选择第 2 个已选牌位 | `draw_remove_2` | 新版及备用页面 |
| 重新选择第 3 个已选牌位 | `draw_remove_3` | 新版及备用页面 |
| 重新选择第 4 个已选牌位 | `draw_remove_4` | 新版及备用页面 |
| 重新选择第 5 个已选牌位 | `draw_remove_5` | 新版及备用页面 |

### 报告与计划（6 项）

| 按钮 / 交互 | 固定 ID | 页面覆盖 |
| --- | --- | --- |
| 重试加载报告资源 | `report_assets_retry` | 备用页面 |
| 重试生成基础报告 | `report_preview_retry` | 新版及备用页面 |
| 展开 / 收起行动安排 | `report_plan_toggle` | 新版及备用页面 |
| 行动安排第 1 项勾选 | `report_plan_1` | 新版及备用页面 |
| 行动安排第 2 项勾选 | `report_plan_2` | 新版及备用页面 |
| 行动安排第 3 项勾选 | `report_plan_3` | 新版及备用页面 |

### 支付（16 项）

| 按钮 / 交互 | 固定 ID | 页面覆盖 |
| --- | --- | --- |
| 打开支付弹窗 | `payment_open` | 新版及备用页面 |
| 关闭支付弹窗 | `payment_close` | 新版及备用页面 |
| 选择 TrueMoney | `payment_method_truemoney` | 新版页面 |
| 选择 LINE Pay（可用时） | `payment_method_linepay` | 新版页面 |
| 前往付款 | `payment_submit` | 新版及备用页面 |
| 继续未完成付款 | `payment_resume` | 新版及备用页面 |
| 重新付款 | `payment_retry` | 新版及备用页面 |
| 重试建单 | `payment_retry_order` | 新版及备用页面 |
| 查询付款结果 | `payment_verify` | 新版及备用页面 |
| 已付款，查询结果 | `payment_confirm_paid` | 新版及备用页面 |
| 暂未付款 | `payment_not_paid` | 新版及备用页面 |
| 重新加载支付选项 | `payment_options_retry` | 备用页面 |
| 已到账后重试生成报告 | `payment_report_retry` | 新版及备用页面 |
| 刷新已付款报告状态 | `payment_status` | 新版及备用页面 |
| 支付返回页重新查询 | `return_check` | 新版页面 |
| 支付返回页重试获取报告 | `return_report_retry` | 新版页面 |

### LINE 领取与客服（5 项）

| 按钮 / 交互 | 固定 ID | 页面覆盖 |
| --- | --- | --- |
| 生成领取码并打开 LINE | `line_register` | 新版页面 |
| 已解锁报告添加 LINE 好友 | `line_open` | 新版及备用页面 |
| 报告 / 支付页联系 LINE 客服 | `line_support` | 新版及备用页面 |
| 复制领取编号 | `line_copy` | 备用页面 |
| 支付返回页联系 LINE 客服 | `return_line` | 新版页面 |

### 历史与说明（8 项）

| 按钮 / 交互 | 固定 ID | 页面覆盖 |
| --- | --- | --- |
| 关闭我的报告 | `archive_close` | 新版及备用页面 |
| 打开历史报告 | `archive_report_open` | 新版及备用页面 |
| 小知识页返回首页 | `guide_back` | 新版及备用页面 |
| 小知识页隐私说明 | `guide_privacy` | 新版及备用页面 |
| 关闭隐私说明 | `tarot-privacy-close` | 新版页面 |
| 清除此设备记录入口 | `privacy_clear` | 备用页面 |
| 确认清除记录 | `privacy_clear_confirm` | 备用页面 |
| 取消清除记录 | `privacy_clear_cancel` | 备用页面 |

### 塔罗对话（8 项）

| 按钮 / 交互 | 固定 ID | 页面覆盖 |
| --- | --- | --- |
| 聊天页返回 | `chat_back` | 新版及备用页面 |
| 聊天页查看关联报告 | `chat_report` | 新版及备用页面 |
| 发送聊天消息 | `chat_send` | 新版及备用页面 |
| 朗读回复 | `chat_listen` | 新版及备用页面 |
| 语音输入 | `chat_voice` | 备用页面 |
| 聊天快捷问题第 1 项 | `chat_prompt_1` | 新版及备用页面 |
| 聊天快捷问题第 2 项 | `chat_prompt_2` | 新版及备用页面 |
| 聊天快捷问题第 3 项 | `chat_prompt_3` | 新版及备用页面 |

## 技术接入位置

- 新版界面：`backend/tarot_web/react/src/TarotApp.tsx`。
- 备用界面：`backend/tarot_web/app.js`、`index.html`。
- 采集：沿用 `backend/tarot_web/analytics.js`；在真实按钮源码标注 `data-tarot-button`，捕获真实点击，使用现有队列及 `/api/tarot/activity` 上报，离开页面时分批发送。
- 服务端：`backend/app/tarot_analytics.py` 校验固定事件白名单；`tarot_button_events.json` 为唯一注册清单。数据库沿用 `tarot_activity`，事件名为 `button:<ID>`，不新增业务表，不修改支付状态。
- 后台：`h5_admin/service.py` 返回每个 ID 的统计，`h5_admin/web/admin.js` 独立展示按钮表；仍需管理员登录。

## 本地验证

- 隔离 PostgreSQL：验证重复点击、请求重试、多人、不同按钮、最近 7 天和全部范围、非法 ID / 额外字段拒绝，以及原有页面和业务事件不受影响。
- 真实浏览器使用本地静态构建和外部接口替身：验证新版及备用页面，中泰切换、键盘激活、SVG 图标点击、选牌、打开和关闭支付框、新付款及恢复未完成付款、快速跳转上报、禁用及脚本点击不计数、标签勾选仅记一次。
- 生产构建、构建契约与 TypeScript 类型检查通过。所有测试均为合成数据；未创建真实支付订单。
