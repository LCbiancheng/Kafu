# 抢单助手（客服队列）

Chrome MV3 扩展 + 洛杉矶服务器常驻运行 + macOS 原生客户端。

- **现状、问题、对手数据、服务器信息、归档说明**：[抢单助手-现状说明.md](抢单助手-现状说明.md)
- **主战场**：需核对（`check`）队列
- **扩展源码**：`M4/需核对/`（线上版本）、`M4/待审核/`（review 变体，未部署）
- **回归测试**：`cd M4/验收测试 && node run-all.cjs`
- **桌面客户端**：`桌面App/GrabApp.swift`，构建：双击 `桌面App/构建.command`
- **服务器脚本**：`服务器脚本/`（体检、审计、部署、客户端数据源）
- **归档**：`归档/`（不纳入版本库，见 `.gitignore`）

## 指派 / 交接

- M4 客户端「已抢到」的工单行末有「指派」菜单，目标显示各自的通知通道：
  `客服四季豆 · Bark(54)` / `客服小羊 · 企业微信(55)`（列表由服务器配置生成，不暴露密钥）。
- 客户端调用 `app_backend.py handover <工单ID> <目标客服ID>`，服务器用站点自己的
  `POST /api/admin/tickets/{id}/handover` 交接（与网页「交接」按钮同一接口），
  成功后按目标客服的通知通道推送一条「开始工作了〈客服名〉ヾ(◍°∇°◍)ﾉﾞ」，
  正文是「工单TP…需要你处理哦」；交接结果会显示实际通知通道。
- 推送通道按人配置，存在服务器 `/home/ubuntu/grab/.notify_agents.json`（chmod 600，不进代码库）：
  `{"54":{"channel":"bark","key":"https://api.day.app/<key>"},"55":{"channel":"wecom","webhook":"https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=<key>"}}`。
  旧的 `.bark_agents.json` 仍兼容读取。
- 小羊是鸿蒙，Bark 只有 iOS 版，选 **企业微信群机器人**：群里添加机器人后把 webhook 地址给服务器，
  消息发到群里，群成员都会看到（标题一行 + 正文一行）。想只让小羊收到，就用只有小羊的群。
- 代码里也保留 PushPlus 通道（`{"channel":"pushplus","token":"...","pushplusChannel":"app"}`，
  原生鸿蒙 App，需实名）备用。

## 漏单提醒

- 监控页第一次看到一个已被其他客服接手的新单时，后台异步用同一个
  `chrome.storage.local.barkUrl` 给手机推 Bark：标题「漏单了」，
  正文「工单TP… 被〈客服名〉接走了」。同一单 60 秒内只推一次，我们自己的单和其他原因的跳过不推。
- 推送只在后台 service worker 的 `recordActivity` 里异步触发，不等待推送结果，
  不进入队列查询、验证码或 `/claim` 路径，不影响抢单速度。

## 手机控制（开关 + 指派，不依赖 Bark）

- Bark 是「服务器 → 手机」的单向推送，手机不能通过它发指令回来；手机开关走单独的 HTTPS 控制入口。
- 控制页：`https://152-32-233-173.sslip.io/<token>/`，token 在服务器
  `/home/ubuntu/grab/.control_token`（chmod 600，不进代码库）。
- 页面里是「启动抢单 / 停止抢单」两个按钮、运行状态，以及「我的待处理工单」列表：
  每个工单可点「给四季豆 · Bark」/「给小羊 · 企业微信」交接（与 M4 客户端的「指派」走同一个
  handover 接口，成功后照常给对方推通知）。
- 工单列表只在打开/刷新页面时查询，不后台轮询，不影响抢单性能。
- 也可以把
  `https://152-32-233-173.sslip.io/<token>/start`、`.../stop` 做成 iPhone 快捷指令，
  加到主屏幕或绑定「轻点背面」；接口还有 `/tickets`、`/targets`、
  `/assign/<工单ID>/<54|55>`（`/targets` 只返回目标名和通知通道，不含任何密钥）。
  错误 token 一律 404。
- 组成：`grab-control.service`（服务器本机 127.0.0.1:8787 运行 `control_server.py`）
  + 系统 Caddy（自动申请 Let's Encrypt 证书，监听 80/443 并反向代理到 8787）。
  控制动作直接复用 M4 客户端同一个 `app_backend.py start|stop`。
