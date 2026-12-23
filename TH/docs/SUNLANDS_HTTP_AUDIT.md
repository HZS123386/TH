# 尚德请求原文排查

在运行新版后端的环境中，从 `TH` 目录操作。每个北京时间自然日一个文件，路径为 `data/sunlands-http/YYYY-MM-DD.jsonl`。生产容器内是 `/app/TH/data/sunlands-http/`，对应宿主机 `/opt/astro-life-report/shared/data/sunlands-http/`。只有启用这版代码之后的请求才有原文。

## 定位某笔支付

下面在容器内查指定日期的本站订单尾号。将日期和尾号改成要查的值。输出只含脱敏索引。

```sh
python - 2026-12-18 2546 <<'PY'
import json, sys
from pathlib import Path

day, tail = sys.argv[1:]
with (Path("data/sunlands-http") / (day + ".jsonl")).open(encoding="utf-8") as source:
    for line in source:
        e = json.loads(line)
        if e.get("reference") == "***" + tail:
            print(e["started_at"], e["path"], e["call_id"], e["attempt"], e["event"],
                  e.get("capture_stage"), e.get("headers_write_complete"), e.get("body_write_complete"),
                  (e.get("response") or {}).get("http_status"), e.get("error_type", ""))
PY
```

用交易时间、接口名和订单尾号交叉核对。一次逻辑调用共用 `call_id`，每次重试的 `attempt` 递增。取签、建单、收银台、发起钱包支付和查单分别记录。跨午夜时按每次尝试的开始日期查找。

## 判断请求是否写完

1. 先看请求事件的 `capture_stage`。值为 `http11.send_request_headers.started` 时，记录取自本次 HTTP/1.1 传输层开始发送请求头的时刻。连接失败或模拟传输没有进入该阶段时，仅保存 `prepared` 记录，不代表已发送。代理建立隧道的 CONNECT 不计入网关请求。
2. 在同一 `call_id` 和 `attempt` 的结果事件中，`headers_write_complete=true` 和 `body_write_complete=true` 分别表示客户端写完了请求头、请求体。没有完成标记时无法确认写出了多少字节。
3. `response_received=true` 表示客户端拿到了响应。等待响应超时也能查到已写完的请求。写完不能证明尚德已收到或处理，HTTP 200 也不能证明到账，仍须核对平台交易和服务端验款结果。

## 只在受限环境导出一条

将下方日期、调用 ID、尝试序号替换成上一步找到的值。输出文件必须尚不存在，命令只读日志，不调用尚德。

```sh
python -m backend.app.sunlands_audit 2026-12-18 CALL_ID 1 /tmp/one-sunlands-request.json
```

- `url`、`method`、`target` 和 `raw_headers` 来自当次传输请求。`target` 包含原始路径与查询串。`raw_headers` 按顺序保存所有请求头的名称和值，包括大小写、重复项、`x-date`、`digest` 和 `proxy-authorization`。按 Latin-1 可无损取回每个值的字节。`headers` 便于按小写名称查找，重名时只显示最后一项。
- `body_base64` 保存本次发送使用的正文原始字节。表单另含 `encoded_form` 原始编码串和按顺序解析的 `parameters` 键值对。保留重复键、空值、加号和百分号转义。导出不重新编码表单，也不重新计算签名。
- `prepared` 及旧版记录可能只有部分请求头。缺少 `raw_headers` 时无法提供完整发送头。原文是客户端的 HTTP 数据，不包含 TLS 网络包。
- 导出文件可能包含网关授权头、Cookie、手机号、收银台 sign 和回跳凭据。限制读取权限，切勿直接转发或提交，使用后按业务保密要求清理。日志不额外读取或写入签名密钥。
- 无法解密或没有原文时不会生成模拟内容。超时、取消、进程退出、磁盘写入失败或队列满都可能导致证据不完整。排查时同步检查容器日志中的 `Sunlands audit fallback`。

## 存放与备份

原文用 [Fernet](https://cryptography.io/en/latest/fernet/) 加密，和脱敏记录写在同一条请求事件中。首笔请求自动创建独立密钥 `data/.sunlands-keys/requests.key`。保持该目录仅服务账号可访问。密钥与日志在同一持久卷的不同目录，限制整个卷和备份的读取权限。单独保管密钥备份，丢失密钥后旧日志无法解密。数据库备份不含这些文件。

记录按日追加，无自动删除。按实际容量监控目录大小。异步写入不阻塞支付，不会因日志失败重新付款。
