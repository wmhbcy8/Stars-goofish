# 零点星辰票务台

多账号闲鱼客服 + 票务中台。专为「演出二级分销」设计：链接低价引流 → AI 报底价 → 大盘定价。

> 出票在大麦票夹、发货在手机人工完成。**本系统不碰凭证、不碰交付、不碰收款。**

**下载安装包：** 到 [Releases](https://github.com/wmhbcy8/Stars-goofish/releases) 拿最新一版
（Apple Silicon / Intel Mac / Windows 10+ 三个包，CI 自动打的）。

## 它解决什么

| 痛点 | 做法 |
|---|---|
| 票源只能按票档录，没法按场次管 | 演出 → 场次 → 票档 三层，报价只认票档 |
| 客户问价，客服要去翻表格 | AI 认出场次 + 票档，直接报底价，再捎一句家常 |
| 大盘只能看 30 条 | 多关键词切片采样，落时序库，看的是曲线不是快照 |
| 挂单散落，不知道哪个号挂了什么 | 挂单矩阵，同场同号重复挂单自动标红 |
| 改价只能在手机做 | 待办中心：该改哪条、改到多少，改完点完成 |

## 功能清单

### 聚合聊天
- 多个闲鱼号在**一个窗口**里轮流聊：左侧账号列表带未读点，右侧是**真的闲鱼聊天页**
  （`WebContentsView` 直接装载，不是截图、不是协议模拟），发消息、发图、看订单都和网页一致
- 账号列表按最后一条消息排序，点开即清未读
- 读消息时会先把消息列表滚到底（闲鱼是虚拟滚动，不滚就只有很早那几条在 DOM 里），
  所以网页版、AI 看到的都是**最新**的几条；买卖双方靠气泡左右位置判断，不靠会变的 class
- 「原生窗口」镜像模式下滚轮方向和真窗口一致（Electron 的 `deltaY` 跟 DOM 是反的，已取反）
- 聊天区宽度可拖、大小可缩放（40%–160%，或点「适应」自动贴满），左侧主菜单可折成 56px
- 窗口 940px 宽就能用，1K 屏也不挤

### AI 报价
- 认得出「客人问的是哪一场、哪一档」，直接报该档底价，再补一句家常不显得生硬
- 快捷话术库自己维护，AI 按你的说法润色，不是千篇一律的模板
- 认不准票档就不乱报价，宁可让你接手

### 演出票源（价目表）
- **演出 → 场次 → 票档** 三层：一条引流链接挂在场次上，六个票档共用一个 `itemId`
- 每档存底价、建议价；表格式编辑，点一下改，回车保存、Esc 放弃
- 演出、场次、票档都能删；删之前会说清楚连带多少场次 / 票档 / 挂单，删完不可恢复

### 挂单矩阵
- 号 × 场次的挂单全貌，同场同号重复挂单**自动标红**
- 每条链接的价格、挂单时间留痕，改价有据可查

### 大盘采集
- 多关键词切片采样，结果落时序库，看的是**曲线**不是某一刻的快照
- 用来判断某场该提价还是清仓
- 关键词自己维护：加了就落库（还没采过的词也留着，调度会去采），不想要了删掉，历史采样一起清
- 「同行在售」列表里的标题可以直接点，用系统浏览器打开那条闲鱼原帖

### 成交待办
- 待办中心把「该改哪条、改到多少」列成清单，改完点完成
- 侧栏角标提醒，不漏单

### 帐号管理
- 扫码登录，每个号的登录态独立保存，互不串号
- 可停用、可删除，删除连登录态一起清掉（不影响闲鱼那边的号）

### 系统
- 明亮 / 黑夜主题，跟随系统或手动切（`Ctrl+Shift+L`）
- **网页访问**：手机或另一台电脑打开工作台，口令保护，不用云主机
- 自动更新检查；数据全在本地 SQLite（`~/XianyuDesk`），不上云
- 产物：mac arm64 / mac x64 / Windows x64 三个安装包，GitHub Actions 自动出

## 数据模型里最容易搞错的一件事

**链接挂在场次上，不是挂在票档上。**

真实数据里六个票档共用一个 `itemId`（`1104574934618`）：一条低价引流链接覆盖整场，
客户从链接进来问哪个档，就报哪个档的底价。所以层级是

```
演出 event → 场次 session → 票档 tier（含 price_low 底价）
                    ↑
                 挂单 listing（一条闲鱼链接 = 一个号的一个商品）
```

一条链接进来，AI 先用 `item_id` 锚定场次，再从这句话里挑票档。
如果按"一档一条链接"建表，同一个 `itemId` 会被拆成 6 条重复挂单，报价也会锚错。

## 快速开始

```bash
npm install
npm run rebuild        # better-sqlite3 要按 Electron ABI 编译
npm start
```

本机没装 Node？可直接用运行时自带的：

```bash
export PATH="/Users/king/Library/Application Support/AionUi/aionui/runtime/node/node-v24.11.0-darwin-arm64/bin:$PATH"
```

## 网页访问（手机 / 另一台电脑打开工作台）

Electron 主进程里内嵌了 HTTP 服务，把 `ui/` 那套页面原样搬到浏览器，不用另起服务、
不用云主机。开关、端口、访问口令都在「系统 → 网页访问」里改，改完立即重启监听。

- **地址**：设置页会列出本机 / 局域网 / Tailscale 地址，点一下就复制
- **访问范围**：`lan` = `0.0.0.0`（同 WiFi 能开），`local` = 只绑 `127.0.0.1`
- **口令**：8 位十六进制，第一次开启自动生成；换口令后旧连接立刻失效
- **聊天区**：闲鱼页面是原生 `WebContentsView`，浏览器里贴不过去，所以网页端做了两个模式，
  右上角一键切换：
  - **简洁模式**（默认，手机上唯一选择）：左边是这个号的会话列表，右边是消息流和输入框，
    **能收也能回**（Enter 发送、Shift+Enter 换行、双击右侧话术填进来、AI 拟稿）。
    点开会话时会调 `msg:thread`，之后每 6 秒用 `msg:peek` 静默轮询（只读当前屏，不会把
    桌面端的会话顶掉）；发消息用 `msg:send {wait:true}`，等主进程回执，发没发出去会写在按钮
    左边，不会假装成功。
  - **原生窗口**（要手动开）：把桌面端那个号的窗口**投屏**过来，就是闲鱼原版界面，
    商品卡、买家主页、订单、图片全都在，点画面就是在点桌面端的原生页面（点击 / 滚轮 /
    键盘都会转发过去）。实现是用 CDP 给那个 view 挂调试器，`Emulation.setDeviceMetricsOverride`
    给离屏视图造一个视口（不给的话合成器一帧都不出）+ `Page.startScreencast` 抓 JPEG，
    节到 4fps 以内、只有变帧才推，走 SSE 的 `frame` 事件；90 秒没人动自动停。
    投屏 + 模拟输入容易被风控盯上（会弹滑块，而且滑块在网页里根本拖不动），所以默认关着，
    当备用手段用。

## 客服一眼看清“客人在问哪场票”

这是网页端最要紧的一件事：不是把所有界面搬过来，而是**把这一个会话的商品摆出来**。

会话头部有商品卡时（闲鱼原生右栏那个图 + 价 + 发货地），`account-preload.js` 的
`headerItem()` 会把 `itemId / 商品图 / 售价 / 城市 / 链接` 抠出来，主进程再用 `itemId`
去本地票源库（`catalog` 的 listings + `pricing`）补齐**演出名称、日期时间、场馆、票档和底价**，
拼成一张卡：

```
[商品图] 三明音综王牌超级Live三明站 · 2026-12-12 19:30 · 三明市体育中心体育场
         链接标价 ¥66.00 · 票源库已匹配     [看台 ¥299 底价¥260] [内场 ¥580] …
                                         [复制链接] [打开 ›]
```

没在票源库里匹配到的链接，就退化成“闲鱼商品 + 图片 + 标价 + 城市”，也能一眼认出来，
点「打开」直接跳闲鱼原文。这张卡在**两个模式里都显示**，会话列表里也会带上商品缩略图和
演出名，扫一眼就知道哪个客人问的是哪场。

同一份 `item` 也跟着 `msg:thread` / `msg:peek` 的返回值回到调用方（网页端就是上面这张卡），
报价/AI 拟稿可以直接拿 `itemId` 去 `catalog` / `pricing` 取票档；桌面端的抽屉里放的是原生
视图，头部本来就有闲鱼自己的商品卡，不用再画一遍。

两个跟“读得准”有关的坑，写在这里免得再踩：

- **离屏视图拿不到视口**：挪到 `x=-4000` 保心跳的号，`innerWidth` 是 **0**，闲鱼按 0 宽做响应式，
  昵称/时间整列 `display:none`，抓出来的会话只剩消息正文（收件箱里那些“昵称其实是聊天内容”
  的脏行就是这么来的）。所以离屏视图统一挂一个 1280×800 的虚拟视口（`setVirtualViewport`），
  切回来（dock）时再 `clearDeviceMetricsOverride`。
- **收件箱要跟扫描对齐**：老脏行点进去必然找不到会话，`reconcileInbox()` 每次扫描后把
  “这次没扫到、又没有未读、还超过一小时”的行清掉，`!timeLabel` 的假会话直接清。
  网页端打开会话时除了昵称还带一个 `hint`（最后一条消息的开头），昵称没渲染出来的行也能命中。
- **懒加载的行只有半个**：虚拟列表给新行先挂一个 2×2 的占位头像，昵称那行要晚一两帧才出来，
  这时候抓下来首行是“最后一条消息”，昵称就成了聊天内容（「黄石的有」「在」这种脏行）。
  `avatarReady()` 只认 `naturalWidth > 3` 的头像，占位行这一轮直接跳过；`12-04` 这种日期格式
  的时间戳也补进了“预览其实是时间”的过滤里。
- **翻不到的会话**：桌面端列表先只加载最近几十条，更老的会话要往下滚才懒加载。所以
  `msg:thread` 翻不到时返回 `opened:false`，连续两次打不开就给这行盖个 `missingAt`，
  网页端列表不再摆出来（**有未读的照旧留着**，未读消息不能因为翻不到就藏起来）；
  等这条会话重新出现在扫描里，`addInbox()` 会把失效标撤掉，自动复原。
- **读消息必须先滚到底**：闲鱼的消息列表是虚拟滚动，最新的几行**只有滚到底才会被渲染出来**。
  以前直接读当前屏，读到的是“上次停在哪”的那一屏，于是网页端和自动扫描永远差着最后几句。
  现在 `readThreadAtBottom()` 先找消息列表真正能滚的那个祖先（`paneScroller()`：`overflowY`
  为 auto/scroll 且 `scrollHeight > clientHeight + 8`），`settleToBottom()` 反复写
  `scrollTop = scrollHeight` 直到不再变化（最多 5 轮，每轮等两帧或 90ms），再按屏幕上的
  **视觉顺序**排（`visualOrder()` 发现 DOM 是倒序就翻过来）。`msg:peek` 传 `followOnly`，
  只在本来就贴着底部时才滚，不会把客服正在翻旧消息的位置顶回最新。
- **买卖方向按位置判，不认 class**：`right`/`left` 这类包裹层改版后经常套反，把自己说的话
  当成买家说的，就会自问自答。现在取“这段文字所在节点”的横坐标跟窗口中线比：右=卖家、
  左=买家，判不出来标 `unknown`，上层宁可不回也不回错。另外**白色空格要对齐**：多行文案的
  `textContent` 带 `\n`、拼出来的是空格，不归一化就永远对不上，那种多行报价消息会退化成
  `unknown` —— `norm()` 统一收一下。
- **引用回复别把原话读进来**：卖家引用买家的话回复时，气泡里会多一块 `reply-container`
  （对方昵称 + 原话）。不剥掉，`包出票` 会被读成 `旺旺葵 包票是什么意思 包出票`，网页端显示成
  一段莫名其妙的话，AI 还会把客户原话当成我们说的。`rowLines()` 临时 `display:none` 掉
  `[class*="reply-container"]` 读一次再还原（同一帧内做完，不闪）。
- **滚轮方向是反的**：Electron `sendInputEvent({type:'mouseWheel'})` 的 `deltaY` 跟 DOM `wheel`
  的 `deltaY` **符号相反**（实测：`+120` 会让页面往上滚）。投屏转发滚轮时要取负，
  不然在网页里往下滚，桌面端会往上跳。
- **一行台账写歪，全台都停摆**：`accounts.json` 被手改/迁移成 `{ accounts: [...] }` 之后，
  `accounts.find is not a function` 会在 `getAccount()` 里抛，`chat:ensure`、镜像、自动回复
  跟着一起失灵（表现为整个聊天区打不开）。`store.normalizeAccounts()` 现在认纯数组、
  `{accounts:[]}`、以及键值三种写法，读到非数组顺手把文件改回数组。
- **别用 6 秒卡死翻列表**：几百条会话的表，一屏一屏翻要给到 20 秒（`msg:thread` 的非 peek
  超时）；翻的时候每步只短轮询 45ms×6 次（渲染 1-2 帧就出来），不要写死 220ms 硬等。
- **没开过的号别硬发 IPC**：网页端点到桌面端还没开过的号，主进程后台 `ensureView()` 拉起它
  （不抢桌面焦点），但**当场只回 `reason:'booting'`**，前端每 3.5 秒自己再问一次（最多 6 次）。
  硬等的话页面冷启动十几秒，客服就是对着转圈 20 秒然后收到一句超时。
- **主文档加载失败要认得出来**：SSL 抽风/断网时 `did-fail-load` 会把 `LOADFAIL[accId]` 记上，
  `readThread` 看到就直接回 `booting` 并顺手 `reload()` 一次（12 秒节流），不会往一个连 preload
  都没跑起来的页面发消息然后干等 20 秒——这次装 20 个号，SSL 抽风是常态。
- **新机器第一次启动会崩**（打包时踩出来的）：模块顶层的 `marketRotator.create()` → `setting.get()`
  比 `migrate()` 更早读库，新装的机器上 `setting` 表还不存在，直接抛 `no such table: setting` 然后退出。
  老库有表所以一直没暴露，装到客服的 Windows 上就是"双击没反应"。现在 `src/db/index.js` 的
  `open()` 里首次打开就 `migrate()`（`migrating` 防重入），谁先碰库谁把表建好。
- **Windows 没有 osascript**：转人工提醒原来只有 `osascript display notification`，Windows 上是静默失败
  （`execFile` 回调吞了 ENOENT）。现在非 mac 走 Electron 自带的 `Notification`（配合
  `app.setAppUserModelId`，NSIS 装的开始菜单快捷方式能正常弹）。

网页端回消息用的是**桌面端那个号的登录态**，所以前提是：桌面端开着。号没开过也行，第一次
点会话会后台把这个号的窗口拉起来（`ensureView()`，不抢桌面焦点），前端等一下自己会重试。
桌面端全关了，网页端就只能看数据、改价，发不出消息。同一个号被桌面端和网页端同时点开时，
最后点的那边决定桌面端当前显示哪个会话 —— 读消息不受影响，发消息时 `msg:send` 会自己先切回目标会话。

风控：号一旦弹滑块验证，preload 里的看门狗会立刻上报 `acc:blocked`，主进程**立刻停掉投屏**、
往 SSE 推一条 `blocked`，网页端弹出提示让人去桌面端人工过验证 —— 脚本继续点只会让风控更重。

实现只有三块：

```
src/web.js        HTTP + /api/call + /api/events(SSE: state / goto / ai-auto / frame)，静态托管 ui/
main.js           handle() 把 89 个 ipcMain handler 同时登记进 HANDLERS
ui/web-bridge.js  浏览器里的 window.ticket / window.desk，全部转成 POST /api/call
```

**业务逻辑只有一份**：网页端的每个动作都是 `/api/call {ch, args}` 打回主进程里那个
已经注册好的 handler，SQLite 也只有一个写者。所以桌面端和网页端不会出现两套口径。

安全上要知道的两件事：

1. 绑 `0.0.0.0` 之后，**同一网络里的人**都能连到端口，靠口令挡；口令泄露就去「换一个口令」
2. 只走 HTTP，没有 TLS。别往公网端口映射；要在外面用得稳，用 Tailscale（设置页会自动
   列出 `100.x` 的地址）或套一层 Cloudflare Tunnel

## 一个窗口

侧栏 9 页，按「一天怎么用」排：**今日盘面 / 聚合聊天 / 帐号管理 / 快捷话术 /
演出票源 / 挂单矩阵 / 大盘采集 / 成交待办 / AI 设置**。

**聚合聊天**就是原来的聊天台：左边账号库（多号随意切换、点一下换一个号，切换不掉线），
中间是闲鱼聊天区，右边是快捷话术（双击填进输入框）。其余页面是查数据、录票源用的。
顶栏有一个 **AI 客服** 总闸，人不在的时候打开，手机端中继才会让 AI 接管会话。

聊天页是原生的 `WebContentsView`，由界面把 `.cd-slot` 的矩形交给主进程贴上去：

- 在聚合聊天页 → 当前号的视图贴在聊天区
- 切到别的页 → 视图挪到 `-4000` 离屏（切走的号心跳、轮询照跑，不会掉线）
- 用 `ResizeObserver` 盯住聊天区：窗口缩放、折叠侧栏都会立刻重算矩形
- 两侧栏可折叠（`«` `»`），状态记在本地，窗口小的时候把中间让给聊天
- 需要并排看两个号时，右上角「独立窗口」把某个号摘出去（`acc:detach`）
- **待回复抽屉**打开时，聊天区会让出抽屉那么宽（`.chatdesk.drawer-open` 的
  `padding-right`），主进程跟着把闲鱼视图缩到左边——原生 `WebContentsView` 永远
  画在网页之上，光靠 `z-index` 是盖不上去的；关掉抽屉时侧栏折叠状态原样恢复

### 小屏怎么办：折叠 + 拖宽度 + 缩放

三块栏（主菜单 / 账号库 / 话术栏）都能拖：

| 拖哪 | 范围 | 记在哪 |
| --- | --- | --- |
| 主菜单右边缘 | 150–340px | `desk.railW` |
| 账号库右边缘 | 168–420px | `desk.accW` |
| 话术栏左边缘 | 150–420px | `desk.scriptsW` |

主菜单左上角 `«` 收成 56px 图标栏（`Ctrl+Shift+B` 同效，状态记 `desk.railMin`），
1K 屏上先把这 152px 让给聊天。账号库/话术栏在聊天栏上有各自的折叠按钮。
窗口最窄能拖到 940px——再窄就掉进 `style.css` 里给手机网页版准备的 ≤900 布局，
侧栏会变成顶栏，桌面窗口用那套并不好用。

**聊天区不再跟着栏宽重排**。闲鱼聊天页是固定 1040px 的设计（左会话列表 330 +
右聊天 710，`documentElement.scrollWidth` 就是 1040），聊天区比它窄就会横向溢出、
发送按钮跑出可视区——这就是以前「折叠侧栏导致异常」的原因。现在的做法是**等比缩放**：
聊天区宽度 / 1040 = 缩放比，用 `setZoomFactor` 套在视图上，页面排版一次都不重排，
只是整体变小；聊天栏右上角有 `− 100% + 适应`：

- `−` / `+` 按 10% 步进（40%–160%），跟浏览器 Ctrl +/- 一样
- `适应`：跟着聊天区宽度自动算比例（默认就是这个），窄了自动缩小，宽了回到 100%
- `100%`：停止适应，回原始大小（聊天区窄的时候会出横向滚动，自己选）
- 缩到 60% 以下时百分比变琥珀色加 `!`，提示该收栏了

缩放比例记在 `desk.chatZoom`，换号、切页、拖栏都会重新套一次（新视图是新的
`webContents`，不套就会掉回 100%）。

> 拖栏时有个坑：分隔条正好和原生视图的边挨着，而 `WebContentsView` 永远压在网页
> 上面、还会吃掉那块区域的鼠标事件。所以分隔条特意**贴在栏的内侧**（`right:0` /
> `left:0`，8px 宽），并且拖动期间发 `chat:ghost` 让主进程把视图挪到离屏
> （尺寸不变，不动 `setDeviceMetricsOverride`，页面不重排），拖完放回来；主进程那边
> 还有 10 秒兜底，前端要是没发回 `ghost(false)` 也会自己放回来。


### 明亮 / 黑夜模式

右上角那个月亮/太阳按钮来回切（`Ctrl+Shift+L` 同效），切完立刻生效，不用重启。

- 没手动切过就跟系统走（`prefers-color-scheme`），系统换了它也跟着换；
  手动切过一次之后就以你选的为准
- 存在两处：`localStorage` 的 `desk.theme` 管网页第一帧，数据库 `setting.ui.theme`
  管主进程——标题栏、窗口底色、新开视图的底色都按它来，不会出现「窗口是白的、
  内容已经黑了」
- **首帧不闪白**：`index.html` 的 `<head>` 里在样式表之前跑了一小段同步脚本，
  先把 `data-theme` 和 `<html>` 的底色定下来，样式表还没解析完也不会闪
- 颜色全是 CSS 变量，见 `ui/style.css` 顶部的 `:root` 和 `html[data-theme="dark"]`；
  左侧主菜单单独一套 `--rail-*`（明亮模式是浅灰底深字，不再是永远的黑色）
- 白字压在主色块上（发送气泡、主按钮、未读数角标）用的是 `--accent-fill`，
  不是文本用的 `--accent`——黑夜模式里 accent 为了可读性提亮了，直接当底色
  白字只有 3.6:1
- 所有页面（含弹窗、抽屉、缩放条）都拿脚本扫过对比度，正文和次要文字都在 4.5:1 以上

> 聊天区里那块是闲鱼自己的页面，配色不跟我们走——第三方页面没法安全地改，
> 硬加滤镜只会把商品图也一起扭了。能做到的是把 `WebContentsView` 的底色跟着主题刷，
> 加载中或页面留白时不会突然蹦出一块纯白。

新增账号在「帐号管理」页：建完档点「扫码登录」，聊天区会打开闲鱼登录页，
扫码即生效。停用只停用不删档，删除会连登录态一起清掉（不影响闲鱼那边的号）。
**主体 / 备注直接在表格里点一下就能改**，回车保存，Esc 放弃。

价目表读的是票源那套 SQLite 表，**和 AI 报价同一份底价**；新增演出/场次在
「演出票源」按「场次 → 票档」录，价目表只做快速改底价。

## 今日盘面的数从哪来

| 指标 | 来源 |
| --- | --- |
| 已登录客服号 | 主进程里真的挂着 `WebContentsView` 的号 / 总号数 |
| 已发布链接 | `listing` 表里 `status='active'` 的条数 |
| 今日成交单数 / 成交额 / 毛利 | `sale` 表（在「成交待办」里记一笔） |
| 同行链接数 | `market_sample` 最近 24 小时的样本条数 |
| 已录入演出 | `event` / `session` / `tier` 的条数 |

闲鱼不开放订单接口，所以**成交是人工记一笔**，不记就显示 0，系统不编数。

## 话术的换行

话术内容按原样存、按原样发：`scripts.json` 里保留 `\n`，快捷话术面板用
`white-space: pre-wrap` 预览，填进闲鱼输入框时走 `fillComposer`——
`<textarea>` 用原生 setter + `input` 事件，`contenteditable` 逐行
`insertText` + `insertLineBreak`（`insertText` 会把 `\n` 吞掉）。
填完会读回输入框校验行数，少了就在界面上提示「只收下 N 行」。

## 目录结构

```
main.js                 Electron 主进程：窗口/分区/IPC/中继/调度
ui/                     唯一界面
  index.html            外壳
  style.css             设计系统（深墨侧栏 / 纸白画布 / 朱砂强调）
  app.js                路由与 9 个页面（聚合聊天 = 聊天台）
  web-bridge.js         网页版桥接：浏览器里把 ticket/desk 转成 /api/call
src/web.js              网页版服务：静态托管 + /api/call + SSE + 口令
renderer/               旧版聊天台，已不加载，仅作备份
  panel.html / panel.js / panel.css
relay/                  手机中继
  server.js             云端：静态 + /api/* + WS /agent
  client.js             桌面：出站连接、快照推送、指令执行
  public/               手机 PWA（待办优先）
  README.md             部署说明与协议
src/db/schema.sql       13 张表
src/db/index.js         连接层：WAL / IMMEDIATE 事务 / 迁移 / 备份
src/db/import-legacy.js pricing.json → 场次模型
src/catalog.js          仓储层：票源 / 挂单 / 待办 / 大盘 / 设置
src/ai.js               AI 客服：查价 → 报档 → 报底价 → 家常
src/matcher.js          场次/票档识别（别名 → 拼音 → 日期打分）
src/market-rotator.js   大盘调度：切片采样、小时上限、时段控制
src/updater.js          更新检查/下载/校验/安装（Windows 静默，macOS 手动）
src/push.js             企业微信机器人推送
src/setting.js          设置项与默认值
test/                   37 条测试（catalog + infra + web）
tools/seed-demo.js      演示数据
tools/smoke-ui.mjs      UI 冒烟（9 路由 + 报价链路 + 基础设施接口）
tools/smoke-relay.mjs   中继端到端（真起服务，双向验证）
tools/smoke-update.mjs  更新端到端（本地模拟 CDN，含 sha512 校验）
```

## 数据在哪

`~/XianyuDesk/data/desk.db`（SQLite，WAL）。改 `DESK_DATA_ROOT` 可换目录。
备份就是拷这个文件；`db.backup()` 会写到 `~/XianyuDesk/backups/`，自动留 20 份。

## 报价链路

```
客户问「内场还有吗，能便宜点不」
  ↓ ① 链接锚点：当前会话来自哪条 listing → 确定 session
  ↓ ② 别名匹配：周董/上海/12.20/内场 → 打分选 session（top1-top2 差值算置信度）
  ↓ ③ 票档匹配：面值 1280 优先，其次区域词
  ↓ ④ 查 price_low（底价）
  ↓ ⑤ 拼文案：模板 + 库存提示 + 一句家常（按买家散列挑，不同人不同句）
  ↓ ⑥ 校验：年份/日期/张数先剥掉，剩下的金额必须能对上某个票档，否则丢弃
  ↓ ⑦ 红线词命中 → 转人工
```

**价格永远来自数据库。** 模型只负责把这句话说得像人；没配 API Key 就走规则文案，功能不缺。

## 测试

```bash
npm test      # 53 条：识别 / 报价 / 越界 / 红线 / 挂单冲突 / 大盘 / 增删 / 台账形状 / 更新(含 GitHub 模式) / 调度 / 推送 / 网页版 / 调用契约
npm run smoke # 需先 npm run dev 另开一个窗口
```

三个冒烟脚本，都是"真跑"而不是打桩：

| 脚本 | 验证什么 |
|---|---|
| `tools/smoke-ui.mjs` | CDP 连到运行中的界面，9 个路由逐个点，再跑 4 条真实问价（用例按库里在售的票档现生成，删档不会把测试拖红）+ 5 个基础设施接口 |
| `tools/smoke-relay.mjs` | 真起一台中继服务，验证 桌面连云 → 手机取快照 → 下发指令 → 桌面执行 → 回执，以及断线后显示离线 |
| `tools/smoke-update.mjs` | 本地起静态服务器模拟 CDN，走完 检查 → 下载 → sha512 校验 → ready，以及停服时的可读报错 |

跑中继冒烟前先起服务：

```bash
DESK_RELAY_TOKEN=smoke-token-1234 PORT=8099 npm run relay
```

## 四块能力怎么用

**① 快捷话术**（侧栏「快捷话术」）— 把常回的话存进来，标好触发词和范围（通用 / 分组 / 单账号）。
AI 命中就优先用你的说法，比自己编的稳。带「命中测试」框，改完立刻验证。
编辑器会显示行数/字数，**换行原样保留**，填进闲鱼输入框也是分行发的。

**② 大盘自动采集**（「大盘采集」页底部）— 每个关键词切成 6 片（默认/低价/高价/三段价格带），
每片只抓首屏，不翻页。受四条约束：每小时片数上限、±40% 随机间隔、指定时段、关键词轮转。
页面能看到每个词的切片进度、今日片数、上次条数和中位价。

**③ 自动更新**（「系统」页）— 默认读本仓库的 Releases（`https://github.com/wmhbcy8/Stars-goofish`），
发版就是 `git tag v0.15.0 && git push origin v0.15.0`，客户端下次启动自己在「系统」页报「有新版」。
Windows 打 NSIS 静默升级；macOS 无签名只能提示 + 打开安装包，覆盖后若报损坏执行
`xattr -cr /Applications/闲鱼票务台.app`。想自己架服务器也行：更新来源填静态目录根地址，
目录下放 `latest.json`（写法见 `src/updater.js` 的 `normalizeManifest`）。

**④ 手机中继**（「系统」页 → 手机中继）— 桌面**主动出站**连云端，不开端口、不买穿透。
手机浏览器打开中继地址 → 输 token → 添加到主屏幕。待办、会话、AI 草稿、发送全在手边。
电脑关机时手机端显示「离线」，不会假装在线。部署见 `relay/README.md`。

## 设计取舍

- **不做议价阶梯**：链接是低价引流，客户来就报底价，一次到位。
- **不做凭证管理**：出票在大麦票夹，系统只管报价和记录。
- **不做云端托管**：号留在机主自己的设备上，降低掉号风险；网页端异地登录的风险被"账号主体在本地"摊薄。
- **中继是出站而不是入站**：家里宽带没有公网 IP，也不该为一台电脑开端口。
- **手机端不做原生 App**：PWA + 企微推送覆盖"立刻看到消息"，省掉双端维护。
- **不引框架**：前端纯 DOM，为了一点交互引入构建链不划算。
- **聊天页不上主窗口**：主窗口是管理台。账号页只做离屏挂载保活（心跳、轮询照跑），
  要看聊天时点「聊天」开一个独立窗口——有标题栏、能拖动、能 Cmd+W 关掉。
  把别人的网页贴在自己窗口上，等于把关闭按钮交给那个网页，一次加载失败就卡死。

## 名字和图标

平台名 **武汉零点星辰票务平台**，界面上显示「零点星辰 / 武汉票务平台」，鼠标悬停是公司全名。

图标是一块午夜蓝的圆角方砖，上面一个银色金属的「0」（竖椭圆环），环在 1 点钟方向开个缺口，
一颗金色四角星嵌在缺口里 —— 零点 + 星辰。

| | |
| --- | --- |
| 矢量源文件 | `build/app-icon.svg` |
| 重新出图 | `./node_modules/.bin/electron tools/make-icons.cjs` |
| 看构图 | 加 `--preview`，终端里打一张字符画（按 2:1 字符格取样，不会变形） |

一条命令出齐 `app-icon.png` / `app-icon.icns` / `app-icon.ico`：mac 版按苹果规范四周留 100px
透明边（砖块 824），Windows 版满幅；`icns` 交给 `iconutil`，`ico` 是脚本自己拼的容器
（16/24/32/48/64/128/256 全是 PNG 压缩条目）。脚本同时会打印砖块的包围盒和几个采样点颜色，
改完形状能立刻确认没跑偏。

> `package.json` 里的 `productName` 还是「闲鱼票务台」（app 包名、Dock 里显示的名字），
> 但**安装包文件名是 ASCII 的** `Stars-goofish-*`：GitHub Actions 的 artifact 在中文名上会掉字符，
> Release 里的包会变成 `-0.14.0-arm64.dmg`，自动更新按文件名找包就找不到了。
> `src/updater.js` 里的 `fileNameFor()` 跟着改成了同一套命名。

## 在 GitHub 上出包

`.github/workflows/build.yml` 三个平台并行打，不用本地开着三台机器：

| job | 跑在哪 | 干什么 |
| --- | --- | --- |
| `test` | ubuntu-latest | `npm ci` → `npm run rebuild`（原生模块按 Electron ABI 编）→ `npm test` |
| `build`-mac | macos-latest | 顺序跑 `./tools/build-release.sh mac-arm64` 和 `mac-x64`，出两个 dmg |
| `build`-win | windows-latest | 跑 `./tools/build-release.sh win-x64`，出 Setup exe |
| `release` | ubuntu-latest | 推 `v*` tag 时把三个安装包挂到 GitHub Release |

- 手动出包：仓库 **Actions → build → Run workflow**
- 发版：改 `package.json` 的 `version`，`git tag v0.14.0 && git push origin v0.14.0`，Release 会自动带上
  `.dmg` / `.exe` / `.blockmap`
- CI 里把 `ELECTRON_MIRROR` 指回官方源（本地脚本默认走 npmmirror），并用 `actions/cache` 缓存
  Electron 及其打包工具，第二次跑能省一半时间

> 工作流文件带 `workflow` scope 才能推：如果 `git push` 报
> `refusing to allow an OAuth App to create or update workflow`，用带 `workflow` 权限的 token 推，
> 或者在网页上「Add file」把 YAML 贴进去。

## 打包

```bash
npm install
npm run dist          # 三个都打：mac arm64 / mac x64 / Windows x64
npm run dist:win      # 只打 Windows
npm run dist:mac      # 只打苹果芯（M 系列）
npm run dist:mac-x64  # 只打 Intel 芯
```

产物在 `release/`：

| 文件 | 给谁 |
| --- | --- |
| `Stars-goofish-<版本>-arm64.dmg` | Apple Silicon（M1–M4） |
| `Stars-goofish-<版本>-x64.dmg` | Intel Mac |
| `Stars-goofish-Setup-<版本>.exe` | Windows 10/11 x64 |

`latest.yml` / `latest-mac.yml` 是自动更新的元数据，CI 会跟着安装包一起传进 Release，
客户端就是拿这两份文件配 dmg/exe 的 sha512。

### 自动更新：直接读 Releases

「系统」页的**更新来源**填仓库地址就行（默认已经填好）：

```
https://github.com/wmhbcy8/Stars-goofish
```

`src/updater.js` 认三种写法：上面这种网址、`github:owner/repo`、`gh:owner/repo`。
认到 GitHub 就走 `checkGitHub()`：先打 `api.github.com`（stable 取 `releases/latest`，
beta 取最近 10 个取最新），按当前平台挑包（win 找 `.exe`，mac 按 `process.arch` 找
`arm64.dmg` / `x64.dmg`），再去 Release 的 `latest-mac.yml` / `latest.yml` 里抠 `sha512` 和
`size` 做校验——所以**包和 yml 必须一起挂在 Release 上**。

国内网络下 yml 那段经常抓不下来（github.com 会 302 到 objects.githubusercontent.com），
这时自动退回用 API 返回的 `digest`（sha256）校验，再拿不到就只校大小、不校哈希；
下载完在 `verify()` 里比对，对不上直接报「安装包校验失败，已中止」。

发版流程：

```bash
npm version patch          # 或手改 package.json 的 version
git push origin main
git tag v0.15.0 && git push origin v0.15.0
```

推 tag 触发 `release` job，三个安装包 + `*.blockmap` + `latest*.yml` 一起挂到 Release。
**不推 tag 只跑 workflow_dispatch 的话只出 artifact，不发版**，客户端看不到。

> mac 的 arm64 和 x64 是一前一后在同一台机器上打的，两次都会写 `latest-mac.yml`，
> 后一次会把前一次的盖掉（Release 里只剩一种芯的 dmg，另一种芯取不到 sha512）。
> 所以打包脚本每打一个目标就把 yml 快照到 `release/.yml-mac/<target>/`，
> 最后 `tools/merge-latest.cjs` 合成一份，CI 会断言 arm64 和 x64 都在里面。

### 为什么打包要换来换去那份 `.node`

`better-sqlite3` 是原生模块：包里那份 `better_sqlite3.node` 必须和目标**平台 + 架构 + Electron ABI**
完全对上，错一个就是启动即崩（`was compiled against a different Node.js version` 或直接闪退）。
在 mac 上没法给 Windows 编译原生模块（没有 MSVC），所以 `tools/build-release.sh` 干的是：

1. 从 npmmirror 下官方预编译包 `better-sqlite3-v<ver>-electron-v<ABI>-<plat>-<arch>.tar.gz`；
2. 每打一个平台之前，把 `node_modules/better-sqlite3/build/Release/better_sqlite3.node` 换成对应的那份；
3. 打完还原本机那份（`trap` 保证中途 Ctrl-C 也会还原，不会把开发环境弄坏）。

对应 `package.json` 里的 `"npmRebuild": false`——别让 electron-builder 自己编译覆盖。
Electron 版本和 ABI 是脚本现算的（`node-abi`），升完 electron 直接跑脚本即可。
**直接 `npx electron-builder --mac --win` 会打出一个原生模块架构不匹配的包，别这么干。**

国内直连 GitHub 慢，脚本默认走 npmmirror；有专线就用 `ELECTRON_MIRROR` /
`ELECTRON_BUILDER_BINARIES_MIRROR` 覆盖。

### 装的时候要注意

- **没有签名、没有公证**（没买证书）：mac 上第一次打开提示「无法验证开发者」，右键 App → 打开
  就行（还不行就 `xattr -dr com.apple.quarantine /Applications/闲鱼票务台.app`）；Windows 的
  SmartScreen 会拦一下，点「更多信息 → 仍要运行」。要正式发给客户得配 `CSC_LINK` 和苹果公证。
- Windows 的数据在 `%USERPROFILE%\XianyuDesk\data\`，和 mac 的 `~/XianyuDesk/data/` 一一对应，
  两边格式一样，拷贝目录就能带走账号和票源库。
- 打包清单在 `package.json` 的 `files` 里。**`bridge.js`、`account-preload.js`、`assets/**`
  少一个，装出来的 App 要么启动即崩、要么抓不到会话**——这三个以前就漏过，别再加文件时忘了补。
