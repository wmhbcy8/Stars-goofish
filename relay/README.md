# 手机中继 · 部署说明

一台 1C2G 的小机器足够（一个人用，8 秒轮询一次）。

## 1. 起服务

```bash
# 服务器上
scp -r relay/ user@host:/opt/xianyu-relay/
cd /opt/xianyu-relay
npm init -y && npm i ws

DESK_RELAY_TOKEN='换成一串足够长的随机串' PORT=8080 node relay/server.js
```

建议用 pm2 或 systemd 拉起，并前置 Nginx 反代 + HTTPS（**必须 HTTPS**，
否则手机端 Service Worker 和 PWA 安装都不生效）。

Nginx 关键配置（WebSocket  upgrade）：

```nginx
location /agent {
  proxy_pass http://127.0.0.1:8080;
  proxy_http_version 1.1;
  proxy_set_header Upgrade $http_upgrade;
  proxy_set_header Connection "upgrade";
  proxy_read_timeout 120s;
}
location / {
  proxy_pass http://127.0.0.1:8080;
}
```

## 2. 桌面端配置

「系统 → 手机中继」里填：

| 项 | 值 |
|---|---|
| 中继地址 | `wss://你的域名/agent` |
| Token | 与 `DESK_RELAY_TOKEN` 一致 |
| 企业微信机器人 key | 群设置 → 添加机器人 → 复制 `key=` 后面那串 |

勾上「启用中继」，点「保存并重连」。连上后点「测试推送」，群里应该收到一条卡片。

## 3. 手机端

用手机浏览器打开 `https://你的域名/`，输入 token，然后「添加到主屏幕」。

- 待办：改价、待确认草稿、转人工、重新登录
- 会话：列表 → 点进去看上下文 → AI 草稿 → 发送
- 我的：改地址、退出

## 4. 协议（出问题时的排查顺序）

```
桌面 → 云  hello {token}          ← 鉴权
云 → 桌面  hello_ok
桌面 → 云  state {snapshot}       ← 全量快照，每次变更后推
云 → 手机   GET /api/state        ← 轮询，含 online 标记
手机 → 云  POST /api/cmd {action,payload}
云 → 桌面  cmd {id,action,payload}
桌面 → 云  result {id,ok,data}    ← 20 秒超时
```

`action` 支持：`send` / `ai` / `thread` / `todoClose` / `refresh`。

**桌面离线时 `/api/cmd` 直接返回 503**，手机端会显示"电脑离线"。
这是刻意的：宁可让人知道现在没人守着，也不要给假象。

## 5. 更新清单格式

更新服务器目录下放 `latest.json`（`平台/通道/` 三级可选）：

```
https://cdn.example.com/xianyu/
├── darwin/stable/latest.json
├── win32/stable/latest.json
└── 安装包文件
```

```json
{
  "version": "0.7.0",
  "notes": "修复报价里年份被误判的问题",
  "url": "https://cdn.example.com/xianyu/win32/stable/闲鱼票务台-Setup-0.7.0.exe",
  "sha512": "（base64，electron-builder 的 latest.yml 里有）",
  "size": 81234567,
  "minVersion": "0.6.0",
  "pubDate": "2026-12-11T10:00:00Z",
  "channel": "stable"
}
```

`minVersion` 的用法：低于它的客户端会被标记为 `forced`，
可以拦住老版本把新字段写坏。`sha512` 填了就校验，不填就跳过。
