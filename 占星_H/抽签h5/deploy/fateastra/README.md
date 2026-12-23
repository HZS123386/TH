# fateastra.top 日常发布

在本机项目根目录运行以下命令。

```powershell
pnpm run deploy:fateastra
```

脚本会运行 Vitest、TypeScript 和 Vite 构建，通过 SSH 上传经过 SHA-256 核验的构建文件，只更新 `fateastra` 服务。脚本会先备份线上订单，再校验全部静态资源、API、网站证书与支付回跳域名。仅检查线上状态时运行 `pnpm run check:fateastra`。两条命令都不会抽签、建单或发起实付。

## 免重复登录的范围

连接中断时，发布包上传会在本次命令内按服务器已收字节数续传，最多尝试 4 次。完整校验通过后才启动发布。服务切换期间若 SSH 断开，请先运行 `pnpm run check:fateastra` 确认当前版本，避免重复切换。

本机使用 FATE 已配置的 SSH 别名 `fatenatal-prod`、密钥、主机指纹和 `sudo -n`。发布时使用非交互模式，不保存密码或浏览器会话。换电脑、主机指纹变化、密钥失效或服务器授权撤销时，先核实并重新配置 SSH。Windows 本机需安装 OpenSSH、Python、pnpm 和 Node 24。使用 `pnpm install --frozen-lockfile` 安装依赖。

## 服务器目录

- 当前版本在 `/opt/fateastra/current`，指向同目录下的 `releases/<版本号>`。
- 线上密钥在 `/opt/fateastra/shared/runtime.env`，仅 root 可读。首次安装通过 SSH 独立传输，普通发布保留已有配置。本地修改密钥或价格后需要单独同步，不能通过更新前端改变线上价格。
- 订单和埋点保存在 `/opt/fateastra/shared/orders`。发布前使用 SQLite 备份接口保存到 `/opt/fateastra/shared/backups`。按需清理历史版本与备份，保留近期可回退版本。线上统计可运行 `ssh -T -o BatchMode=yes fatenatal-prod "sudo -n docker exec fateastra-api node scripts/order-stats.mjs"`。
- 共享入口为 `astro-life-gateway`。DNSPod 根记录使用 `@ A 43.152.247.82`，默认线路，TTL 600 秒。网关处理 HTTPS，经过 Docker 内网访问 `fateastra-h5:8080`，由其转发至同一网络命名空间内的 `127.0.0.1:8787`。无需开放新的公网端口。

## 独立后台

`/admin/` 使用独立前端。抽签站内的 Caddy 通过 `/opt/fateastra/shared/admin-run/admin.sock` 连接无外网的只读统计服务，无需修改共享网关。登录校验配置保存在 `/opt/fateastra/shared/admin.json`，权限 0400。仅首次安装在主机上复制 FATE 管理员名和密码校验值，此后本站独立管理，更新前端不会同步凭据。重新部署会清除抽签后台的内存会话，SSH 自动发布不受影响。后台统计与权限测试使用 Python 3.12、pytest、fastapi、httpx 及本地 Excel 依赖。

## 首次安装与异常处理

首次上线可在完成 `pnpm build` 后运行 `python -X utf8 deploy/fateastra/publish.py --stage`，内部检查通过并完成 DNS 解析后运行 `python -X utf8 deploy/fateastra/publish.py --connect`。网关脚本校验并备份现有配置，只增加本站配置块，热重载后检查原有站点。如果域名块已有不同配置，脚本会停止，避免覆盖其他修改。

应用启动或服务器内检查失败时会尝试恢复上一版容器，订单库保持原样。如果失败发生在最后的外部 HTTPS 检查，先用 `pnpm run check:fateastra` 核查已运行版本和 DNS，避免重复发布。回退涉及数据库结构变化时，先检查旧版对线上数据库的兼容性。请勿把旧订单库直接覆盖到线上。
