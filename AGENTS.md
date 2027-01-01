# CLAUDE.md

本文件为 Claude Code（claude.ai/code）在这个仓库里工作时提供指引。

## 这是什么

**can-efb** —— Cerulean Aviation Network 的**电子飞行包**（Electronic Flight
Bag），给飞行员在飞行前和飞行途中用的那一套东西：飞行计划、航路、机场与航图、
气象。

它是这个网络里**第四个** Astro 站，形状和前三个（can-web / can-dev /
can-radar）刻意保持一致 —— Astro SSR（standalone Node 适配器）+ Vue 岛屿 +
Tailwind v4，Bun 装包。开发端口 **4324**（4321 can-web、4322 can-dev、
4323 can-radar）。

仓库是 `JianyueLab-Org/can-efb`，已作为 submodule 挂在 monorepo
`CeruleanAviationNetwork` 里；CI 和 `deploy/k8s.yaml` 的镜像地址都按这个名字
写好了。改动照常在本仓库提交并推到自己的 upstream，**推完再**去根仓库移动那个
commit 指针 —— 根仓库只记录指针，指向一个没推过的 SHA 会让别人克隆出坏掉的树。

**已经接上 can-api**（会话、飞行计划读/交/撤 + SimBrief 导入、METAR、航路展开、降水
瓦片、通知）**和 can-db**（机场、航图、航路网、导航台、空域、Grid MORA），加上 can-fsd 的
实时 datafeed（在线管制、在线航班、自己那架飞机）。

和 can-dev / can-radar 一样，这个站**一行数据库凭据都不该有**，而且比它们更进
一步：**一个 Secret 都没有**。can-dev 要注册 OAuth 应用、要 client secret 和
session secret；这个站不参与 OAuth，会话由 can-api 签在父域上，它只负责把
cookie 转发回去。哪天有人要在这里加 Secret，先确认那件事不能靠转发 cookie 完成。
（CI 的仓库 secret `CLOUDFLARE_API_TOKEN` 只给部署瓦片 Worker 用，app 拿不到，见「VFR 地面瓦片」。）

Unsafe proxy requests require `Origin` to equal `PUBLIC_ORIGIN`.
Missing, `null`, and foreign origins return 403 `bad_origin` before forwarding.
Safe requests and direct server-to-server can-api calls do not require Origin.

## 外壳：顶栏之下地图铺满，面板浮在上面

外壳是 can-ui 的 `CanFrame layout="map" rail`：56px 不透明顶栏，顶栏之下**一张铺满的
地图**（`.map-stage`，`top: var(--frame-top)`）。面板是浮在地图上的玻璃（`.glass`，
材质取 can-ui 的 `--material-regular` / `--material-blur-regular`）。≥768px 左边是
3.5rem 的不透明图标轨，压在地图上。面板挡住的那一块用**内边距**让出来：

- 面板每次改变位置或大小，`lib/panelController.ts` 发一条 `panel:layout`（`mapBus`
  上，新订阅者会收到上一条）。矩形是视口坐标；`MapStage` 用 `lib/panelLayout.ts` 的
  `stagePaddingFor` 换成地图容器坐标、再经 `mapPaddingFor` 算出内边距交给 MapLibre，所以「居中」「框住航路」都是对**没被挡住的那一块**说的。
- 面板宽度由页面声明：`standard`（26rem，列表和短表单）或 `wide`（44rem，飞行计划、
  设置）。平板上 wide 退回 standard。
- 面板可以收起成一条（`inert` 挡住里面的 Tab），地图跟着把内边距收回去。
- 页面也能要面板收起：`panelController` 的 `collapsePanel()`（桌面和平板收成那一条，
  手机落到 72px 那一档），`setPanelSummary(text)` 给收起时那一条写一行（桌面和平板竖排在
  折叠按钮下面，手机顶替标题占着露出来的那一截；点它展开）。成员自己展开或收起由
  `onPanelUserToggle` 告诉页面。要求记在模块里，面板挂上时照办，换页（`astro:before-swap`）
  清掉，所以别的页照旧打开。眼下只有概览用，见「概览打开时面板收着」。

### mapBus：只有面板 → 地图，没有反向

面板和地图是两个独立岛屿，中间没有父组件，通道是 `window` 上的 CustomEvent
（`lib/mapBus.ts`）。**方向只有一种**：地图从不向面板发消息，防止两个岛屿互相
改对方的状态。

- `efb:map`（`publishToMap`）—— 要连成线的点（`points`）、只标点不连线的标注
  （`markers`）、地图角上的说明。
- `panel:layout`（`efb:panel-layout`，`announcePanelLayout`）—— 面板此刻盖住哪一
  块，见上；新订阅者会收到上一条。
- `map:focus`（`efb:map-focus`，`focusMap`）—— 把镜头对到一个点或一个框；非有限
  数的目标被 `isMapFocus` 挡在发送之前，不会让地图飞去 NaN。
- `map:plan`（`efb:map-plan`，`showPlanOnMap`）—— 「地图，回到我已提交的那份计
  划」，地图自己向 can-api 读，不吃面板带的内容；Dashboard 打开时、FlightPlan 都
  用它把地图拉回自己这份计划。收到时清掉别处留下的焦点和标注；图上不是计划时，
  面板推来的点和角标也清掉。
- `efb:plan-changed`（`announcePlanChanged`）—— 「成员的计划交了或撤了」，不带内
  容。飞行计划页交、撤都不导航，地图收到后自己重读计划。

### 三种排布，断点只写在 CSS 里

| 宽度       | `--shell-mode` | 导航               | 面板                              |
| ---------- | -------------- | ------------------ | --------------------------------- |
| ≥1152px    | `desktop`      | 图标轨             | 左侧浮卡，standard / wide         |
| 768–1151px | `tablet`       | 图标轨             | 左侧浮卡，恒为 standard           |
| <768px     | `phone`        | 汉堡菜单打开的抽屉 | 底部抽屉：收起 72px / 半屏 / 全屏 |

768 和 1152 **只写在 `globals.css` 的媒体查询里**（768 也是 can-ui `frame.css` 里图标轨
出现的断点）。JS 要知道当前排布就读 `--shell-mode`（`parseShellMode`）—— 不写
`matchMedia`。以前 RouteMap 自己写过一份
`matchMedia("(min-width: 1024px)")`，改断点时两份分叉，那是没人查得到的毛病。

浮卡顶边是 `calc(var(--frame-top) + var(--shell-inset))`，左边是
`calc(var(--rail-current) + var(--shell-inset))`。手机抽屉高
`100dvh - --frame-top - 安全区 - --shell-inset`、贴底，拉满时停在顶栏下面。
`--frame-top`、`--rail-current` 由 can-ui 的 map 外壳写在 `:root` 上；`--tabbar-height`
恒为 0，本站不读。图标轨宽只在跨 768px 时变，`panelController` 在 `resize` 里重报一次。

手机的抽屉按 can-ui 的 `projectToDetent` 吸附到三档之一，拖动时越界有阻尼
（`rubberbandClamp`），焦点进入抽屉时展开到全屏，免得输入框被键盘和地图夹住。

### 地图上的控件（`MapModeBar` + `MapToolbar` + `MapPinboard`）

全部压在可见区里（`--map-pad-*`），由 `MapStage` 摆放，只收翻好的字符串、只往外发事件。

- 覆盖层在 DOM 里排在地图前面：Tab 先走模式条、工具栏、钉板，再到 MapLibre 的缩放和
  指北针。叠放靠 z-index。
- 开着的按钮是实心网络蓝配白字（`--map-on`：浅色 can-700，夜间 can-500），悬停是一层
  中性的墨色（`--map-hover`），开着的悬停深一档（`--map-on-hover`）。
- 模式条，可见区左上：机组、管制、天气、钉板四个带字的开关（`aria-pressed`）。管制带
  在线席位数。天气开着时旁边是小雨 → 大雨图例。实时和降水没取到时，提示和重试挂在模式
  条下面，一层一行。
- 工具栏，模式条下面一列：航图三选一 HIGH / LOW / VFR（`role="radiogroup"`，四个方向键都能换，`lib/tabs.ts` 的 `nextRadioIndex`；换 `chart`）、专注、图层、3D、定位到我（自己
  连着线时才有）。每颗按钮图标下面一个短名字（专注、图层、定位）。
- 专注（偏好 `routeFocus`，默认关）：计划以外的航路、代号牌和航路点乘 `OPACITY.focusDim`
  （0.3），它们的标注不写。打开时顺带打开管制和天气，关掉时不动它们。
- 图层向右弹出静态那几层，分组：导航（航路、导航台、大洋航迹）、空域（情报区、区域、
  进近、限制区）、地形（MORA）。每行右边一个开关。大洋航迹是 NAT / PACOTS，默认关，开着
  时每 15 分钟重取；点中一条弹小窗，写高度层和 UTC 有效时间。菜单不越过可见区底边，放
  不下在菜单里滚。
  没取到的层，提示和重试在菜单里那一层下面，几层同时失败各说一句；菜单关着时图层按钮
  挂警示点。菜单：
  `aria-expanded` / `aria-controls`，打开时焦点到第一项，焦点在工具栏里时 Esc 关并回到
  按钮，点外面或焦点离开工具栏时关。
- 地面底图（VFR 图上才有）没取到时，失败提示挂在图层菜单，图层 id `ground`，重试是让两个地面 source 重取瓦片。
- 可见区窄于 30rem 时（`.map-overlay` 是容器 `map-overlay`）模式条只剩图标，字视觉隐藏、
  仍是按钮的名字；工具栏的短名字收起，名字在 `aria-label`。模式条那一列右边让出 3rem 给
  右上角的署名和缩放。
- 手机上模式条只有图标，文字在 `aria-label` 和 `title`；3D 收进图层菜单的「视图」一组；
  没有钉板，钉板按钮打开全部航图列表。手机判断读 `--shell-mode`：挂载时读一次，之后跟着
  panel:layout 的 `mode`。地图上能按的都至少 44 px 见方：模式条、工具栏、图层菜单、
  缩放和指北针；署名的「i」图标仍 24 px，透明伪元素把按得到的范围扩到 44 px。
- 提示（`useLayerNotice`）在模式条下面，可见区居中，一层一行。
- 视野西北角的坐标读数在左上那一列的末尾（工具栏下面，`RouteMap` 经 `corner` 事件交给
  `MapStage`），东南角的仍在 `RouteMap` 右下。
- 缩放和指北针（MapLibre `NavigationControl`）在右上，署名下面。署名每次重挂后
  `attribution.ts` 把它挪回右上角第一个。可见区窄于 768px（降水开着时 1080px）时署名
  收成「i」按钮（`fit`，内边距变了再调一次），否则展开的署名压在模式条底下。
- 钉板，可见区底部整宽（平板和桌面，钉板开着时，偏好 `pinboard`，默认开）。右端让给
  比例尺。它的高度加进地图底边内边距（`withPinboard`），框住航路和居中都在栏上面；
  `--map-pinboard-reserve` 给列表和右下角坐标让位；`--chart-viewer-bottom`（写在根元
  素上，查看器在 body 下）让贴在旁边的查看器停在栏上面。

### 面板里的多列排布按容器判，不按视口判

面板声明成 `container-type: inline-size`（容器名 `efb-panel`），里面的网格用
`@sm:` / `@md:` 这种容器前缀，表单用 `FieldGrid`（面板 ≥36rem 才分两列）。用视口
前缀的话，1440 的屏上 standard 面板也会被排成两列，每列不到 200px。

## 外壳是 can-ui 的 map 外壳

外壳是 can-ui 的 `CanFrame`，`layout="map" rail`，由 `src/components/Frame.vue` 传入
导航、成员、外壳文案和各站地址。56px 顶栏上是品牌、跨站菜单（`NetworkMenu`）、⌘K、
通知、主题语言、账户和退出登录，全网各站同一条。

- **≥768px** 本站导航在左边的图标轨上（只有图标，名字在 `title` / `aria-label`）。
  图标轨不折叠，没有 `data-rail`，也没有 `RailScript`。
- **手机（<768px）** 没有轨，也没有底部标签栏；顶栏的汉堡菜单打开抽屉，里面是本站导航。
- **⌘K** 是 can-ui 的 `CommandPalette`：本站页面在前，别的站的页面按站分组在后。
- **退出登录**是 can-ui 的 `AccountMenu`：POST 本站 `/api/v1/auth/signout`，反代原样
  带回 can-api 的 `Set-Cookie`，然后按 `afterSignOut` 走：默认 `"web"` 去 can-web 的 `/`，公开页用 `"reload"`（`AppLayout` 的同名 prop）。
- **通知铃**是 can-ui 的 `NotificationBell`（`Frame.vue` 的 `notifications`），在顶栏上。
  同源 `/api/v1/notifications…`，反代的 `ALLOW_LIST` /
  `ALLOW_PATTERNS` 里各有条目，都不带 `cacheSeconds` —— `ResponseCache` 不碰它们。
- 账户菜单是 can-ui 固定的一份：飞行员面板、账户、退出登录，本站不加条目。
- 设置页保留主题语言那一行（旁边写当前的「外观：…」「语言：…」），不放跨站链接和退出
  按钮。最后一节「键盘快捷键」列出全站、钉板和航图查看器的按键，改了按键要一起改它。

`FloatingPanel.astro` 在 `CanFrame` 的默认插槽里，即 `<main id="main-content">` 之内；
它自己是 `<section>`。它渲染的 `<header>`（`PageHeader.astro`）是**页面级**的标题区，
不是站头。地图不在插槽里：它靠 `transition:persist` 跨页面存活，排在 `Frame` 后面。
`<main>` 已经按图标轨让过位（`md:pl-[var(--map-rail-width)]`）。面板是 fixed，自己加
`--rail-current`。地图铺在图标轨下面，靠内边距让开它（面板右边缘之外才算可见区）。
Frame 水合时插槽里的 HTML 被重建，面板元素换成新的一份。`FloatingPanel.astro` 的脚本
在 `astro:page-load` 上挂一次；Frame 那时还带 `ssr` 的话，等它的 `astro:hydrate` 再挂
一次。只挂前一次，折叠按钮点不动、地图收到全零的矩形。

`AppLayout` 的 `bare`：插槽直接铺满 `<main>`，不放面板，也不放地图。`/404` 用它渲染
can-ui 的 `NotFound`。

`PersistHtmlState.astro` 在客户端导航时把主题（`class="dark"`、`color-scheme`）抄到
新文档上。

## 数据：全部经由 can-api，浏览器只打同源

三层，各管一件事：

| 文件                            | 谁用         | 干什么                                 |
| ------------------------------- | ------------ | -------------------------------------- |
| `src/server/canApi.ts`          | SSR / 中间件 | 直连 can-api，**转发进来的 Cookie 头** |
| `src/pages/api/v1/[...path].ts` | 浏览器       | 走**白名单**的同源反代                 |
| `src/lib/canApi.ts`             | 岛屿         | 打上面那个反代，拆信封，把失败变成值   |

**为什么浏览器不直连 api.ceruleanavi.net。** can-web 是直连的，因为
`ceruleanavi.net` 写在 can-api 的 `ALLOWED_ORIGINS` 里。EFB 这个域没写，加进去要
改 can-api 的部署环境变量并重启 —— 同源反代让这个站今天就能跑，一行 can-api 都
不用动，顺带也不需要 CORS。can-radar 代理 `/track` 和 `/metar` 是同一个理由。

**白名单是重点，不是修饰。** 通配转发等于在这里重建当年拆掉的网关。每一条都写
了谁在用；`/api/v1/atis` 和 `/api/v1/track` 被**特意排除**并写明了原因，加回来
之前先读那两句。

**can-db 那个代理还负责补缓存头**（`pages/api/db/[...path].ts`）。can-db 自己一个
`Cache-Control` 都不发，所以浏览器对那几百 KB 的航路网没有任何缓存依据，每次整页刷
新都重下一遍。补的是 `private, max-age=600`，两个词都别改：

- **`private`** —— 这些是按 `aipAccess` 分级的资料，里面有受限的官方 AIP 材料。少
  了它，路上任何一层共享缓存都可能把高级别成员的响应发给低级别的人，等于把权限判断
  绕过去。
- **十分钟而不是一天** —— 数据一个 AIRAC 周期才变，按内容算能缓存很久，但**重导是
  随时可能发生的**（此刻正好欠着一次）。缓存久了，修好之后成员还会继续看那张旧图。
- **`Vary: Cookie`** —— 每一个成功响应都带，不只本层补缓存头的那些。同一台设备上换人
  登录，会话 cookie 变了，缓存就不认上一个人的受限资料。机场航图 PDF 用 can-db 自己
  的 `private, max-age=86400`。「显示受限汇编（NAIP）」的两种状态 URL 不同
  （`unrestricted=1`），本来就是两个缓存条目。

只给成功的响应加：给 401 或 502 加缓存，等于让一次权限变更或一次上游抖动被记住十分
钟。这和 can-radar 给 METAR 补五分钟是同一条思路 —— 上游没说，而我们知道它多久变。

**`metar` 和 `route` 在反代里缓存五分钟**（`server/responseCache.ts`）。`deploy/k8s.yaml`
跑两个副本，进程内的缓存每个 Pod 各有一份：同一个问题每个 Pod 各问上游一次。降水瓦片和
`/health` 的缓存同样按 Pod 算。

**降水瓦片有自己的一条反代**：`pages/api/v1/weather/precipitation/[z]/[x]/[y].ts`
→ can-api 同一路径。只接 GET，z 0..6、x/y 按 `lib/weather.ts` 的 `parseTile` 校验，
不合法回 400。不转发 cookie。成功响应在进程内缓存上游 `max-age` 那么久（缺失或解析
不了按 600 秒，上限 600 秒，0 不缓存；`ResponseCache`，1000 条，键只含 z/x/y），非
2xx 不缓存。查询串不进缓存键，也不转给 can-api。`Cache-Control` 原样给浏览器；从缓存
回时 `max-age` 改成条目剩余秒数，下限 30。换算在 `lib/weather.ts`（`weatherCacheTtlMs`、
`remainingMaxAge`、`withMaxAge`）。连不上回 502。
OpenWeather 的 key 在 can-api（`OPENWEATHER_API_KEY`），这个站仍然一个 Secret 都没有。

**VFR 地面瓦片不经 can-api，也不经这个 app。** `efb.ceruleanavi.net/tiles/<ground|dem>@<版本>/z/x/y`
由 Cloudflare Worker `can-efb-tiles`（`workers/tiles/`）在边缘应答，请求到不了 Pod。它从 R2 桶
`can-efb-tiles` 的 `<版本>/vfr-<name>.pmtiles` 按范围读。地址带版本，瓦片是不可变的，`immutable` 长缓存，
Worker 把 200 和 404 按 URL 放进 Cache API。文件里没有的块回 404（MapLibre 当成没有数据），地址不合法回 400，
对象不在回 503（`no-store`）。
地图用哪个版本由 `VFR_TILES_VERSION` 决定，Worker 不读它：桶里的旧版本照样能取。

**浏览器打 `/api/db/*` 一律走 `lib/naip.ts` 的 `dbFetch`。** 设置页「显示受限汇编（NAIP）」
（3 级起才显示）是全站一个开关，**默认关**，存 localStorage，只有明确存了 `"0"` 才
显示 NAIP；关着时 `dbFetch` 给每个请求加
`unrestricted=1`，can-db 把级别压到 2。新加的调用直接 `fetch` 就会漏掉它。按模块缓存
的数据用 `aipScope()` 当键，地图 `watch(hideNaip)` 作废并重取开着的图层。

**会话这个站不验证，只转发。** token 的格式、密钥和有效期都是 can-api 的。
中间件 (`src/middleware.ts`) 每个请求问一次 `/api/v1/auth/session`，答案放进
`Astro.locals.user`。

**整站要登录，没有 PROTECTED_PREFIXES 那样一份清单** —— 清单的意义在于区分公开
页和受保护页，而 EFB 只有一页公开的：`/404`（`src/server/publicRoute.ts` 的 `isPublicRoute`）。
匿名访问时它照常渲染、不回 503。它是 can-ui 的 `NotFound`，`AppLayout` 用 `bare`，不论
有没有会话都没有面板和地图；状态码由页面设成 404。退出登录是 `afterSignOut="reload"`。另有三条完全不问会话，写在 `isUnguarded()` 里：
`/api/*`（自己有白名单，而且调用方要状态码不要 302）、`/healthz`（探活必须能
在 can-api 挂掉时照样回 200，否则上游一抖 kubelet 就把这边的 Pod 一起滚掉）、
`/health`（给外部可用性监控：探 can-api 的 `/health`，失败回 503，结果缓存 10 秒；不给探针用）。
`/tiles/` 不在其中：Worker 在边缘应答，到不了中间件。

**没登录就跳 can-web 的登录页，现在会带上 callbackUrl。** 这一段以前写的是「不
带」，理由是 can-web 的 `/signin` 只接受站内绝对路径（一道防开放重定向的检查），
跨站地址传过去只会被丢掉、回落 `/pilots`。**那个前提已经不成立**：can-web 现在有
一份显式白名单（`src/lib/callbackUrl.ts`），这个域在名单上。

线上验得到：`https://efb.ceruleanavi.net/` 未登录时 302 去
`…/signin?callbackUrl=https%3A%2F%2Fefb.ceruleanavi.net%2F`。

`signInUrl(returnTo)` 里有一条不能省：**回跳地址用 `origin()` 拼，不用
`returnTo.origin`** —— 这个站跑在 TLS 终止的反代后面，从请求 URL 推出来的 origin
是 `http://`，那既配不上白名单里的 `https://`（于是被拒、回落 `/pilots`，白做一
场），也会把成员从 https 降到 http。

**校验规则不在前端重写。** 飞行计划的 422 带着逐字段的 `fields`，界面只负责把
它落到对应输入框下面，焦点到第一个出错的框（没有就到错误提示）。抄一份正则过来，两边
迟早分叉，而分叉的方向一定是前端放行
了后端拒绝的东西。同理 409 `tracked`（雷达标牌被管制员占着，计划归他改）要整个
锁上表单并说清是谁。

**飞行计划页的草稿。** 表单和已提交的计划不同时，表单上面列出每个改了的字段（已提交
的划掉 → 草稿），`lib/flightPlan.ts` 的 `planDiff` 比全部表单字段，去空白、该大写的
大写，时长和油量各合成一项 `HH:MM`。「放弃草稿」把表单退回已提交的计划，地图也回到
它。呼号或起降机场变了（`replacesFiled`）时提交按钮写「用 {callsign} 替换已提交的
计划」，仍是一次点击。地图预览草稿时写「预览草稿，尚未提交：{from} → {to}」；起降和
航路又和已提交的一致时地图交回已提交的计划。

## 哪些文件是从兄弟站抄来的，不要在这里另开一版

下面这些和 can-web / can-dev / can-radar **逐字相同**。要改共有的行为，改在
can-web 再同步过来 —— 四个站各改各的，正是当初统一掉的那个毛病：

| 文件                       | 说明                                                                                                                                                                         |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/styles/globals.css`   | 设计系统来自 `@jianyuelab-org/can-ui/styles`（一行 import）；本站新增的在其后 `can-efb only` 一节                                                                            |
| `src/lib/geo.ts`           | `distanceNm` / `greatCircle` / `arc` 逐字取自 can-radar 的 `radar.ts` 与 `RadarMap.vue`                                                                                      |
| `src/lib/atc.ts`           | `FACILITY_COLORS` / `facilityRank` / `stationAirport` / `parseFeedTime` 逐字取自 can-radar 的 `radar.ts`；`groupControllers` 是它 `RadarMap.vue` 里 `groupStations` 的列表版 |
| `src/lib/firTable.ts`      | can-radar 的 `lib/firs.ts`，对照表改成 `?url` 引入，多一个测试用的 `useFirTable`                                                                                             |
| `src/lib/atisSectors.ts`   | 逐字取自 can-radar，测试一起                                                                                                                                                 |
| `src/lib/airportCodes.ts`  | can-radar 的同名文件，对照表 `?url` 引入，多一个测试用的 `useAirportCodes`，没搬 `fieldCandidates`                                                                           |
| `src/lib/airportCoords.ts` | can-radar 的 `lib/airports.ts`，改名避开本站的 `lib/airports.ts`                                                                                                             |
| `src/lib/traffic.ts`       | 高度色带 / `altitudeBand` / `isOnGround` / `flightLevel` 逐字取自 can-radar 的 `radar.ts`（它又源自 vatsim-radar）                                                           |

`Icon`、`ThemeLangControls`、`ThemeScript`、`useOverlay` 不在这张表里：本地那几份拷贝
（`components/ui/Icon.vue`、`components/ui/ThemeLangControls.vue`、
`components/ThemeScript.astro`、`lib/useOverlay.ts`）已经删掉，四个都改成从
`@jianyuelab-org/can-ui` 引入，`icons.ts` 那份键表也随 `Icon` 一起删了。

同样删掉的：`AppRail.vue`、`SidebarNav.vue`、`RailScript.astro`、`lib/railState.ts`、
本站的 ⌘K 和 i18n 实现。改用 can-ui 的 `CanFrame` 和 `createSiteI18n`。

`globals.css` 按「上游部分在前、本站部分在末尾单独一节」切开，就是为了同步时可以
整段替换上半截。

`geo.ts` 是**复制**，不是共享包：两个站分属不同仓库、不同 CI，为三个纯函数拉一
条发布通道不划算。这三个函数是封闭的数学，没有产品需求会推着它们变；唯一会变的
是发现算错了，而那时两边都得改，跨仓库的包也拦不住。改之前先看 can-radar 那份。

`atc.ts` 同一个判断，但**多了一条测试兜底**（见下面〈命令〉那节）：它移过来的东
西里有一件错了看不出来 —— `logon_time` 是**没有时区标记的 UTC 墙钟**，`new Date()`
会当本地时间读，于是每个"上席多久"都偏掉观看者的时区。can-radar 那边是踩出来的，
这边靠测试钉住。

移过来时**有意没搬两样**，因为这个站的用途不同：`facilityLetter`（地图标牌上四个
字母并排用的缩写，而这里是带频率的列表，位置够写全 `GND`/`TWR`），以及
`groupStations` 里那一半地图专属的活（标牌锚点、重叠堆叠、把进近挪到它管的空域边
界上）。

### 管制范围：判据照 can-radar，画法本站自管（`lib/atcCoverage.ts`、`lib/atcTags.ts`）

**谁管哪一片**的判据和 can-radar 的 `RadarMap.vue` 一致，改先改那边再同步。**画成什么样**
（机场标牌、标牌框、情报区代号、填充深浅）是本站自己的，参照 Navigraph 在线图的样式，
不跟 can-radar。

| 席位                                     | 画法                                                           |
| ---------------------------------------- | -------------------------------------------------------------- |
| 区域 / FSS / controllers 里的 facility 7 | VATSpy 边界，呼号按 `lib/firTable.ts` 最长前缀对上；UIR 一对多 |
| 进近                                     | SimAware 进近多边形，`ZBAA_S_APP` 先找 `ZBAA_S` 再找 `ZBAA`    |
| 没有进近多边形的进近                     | 点 + 视野半径虚线圈，封顶 400 NM                               |
| 放行 / 地面 / 塔台 / ATIS                | 机场标牌，一个场一张                                           |
| 对不上任何范围的                         | 点，不吞掉                                                     |

- ATC info 的 `Covering sector - T30` 只画那几个扇区；`Extending - ZGZU` 按同一席位后缀再对一次，FSS 不扩（`lib/atisSectors.ts`）。进近多边形只认进近席位的 Extending，塔台和区域的不画。
- 一个 id 有陆上、洋区两块时，`_FSS` 取洋区，其余取陆上。
- **机场标牌**（`lib/atcTags.ts`，图层 `atc-tags`）：上面一行机场符号加 ICAO，下面四格 D G T A，有人的格子涂席位色（`FACILITY_COLORS`，A 是 ATIS 的琥珀），没人的暗灰。坐标取机场表，查不到退回第一个席位自己的坐标。点标牌弹排得最高的那个席位：塔台 > 地面 > 放行 > ATIS。场面席位按呼号后缀或 facility 认，标错 facility 的 `_TWR` 也算。
- 标牌的图不预先注册：图片名是 `atc-tag:ICAO:四格:主题`（`tagImageId`，样式用 `tagImageExpression` 拼同一个名字），`RouteMap` 的 `setMissingStyleImageResolver` 交给 `components/map/atcTagImage.ts` 现画（pixelRatio 2）。不用 `styleimagemissing`：MapLibre 6 的那个事件不回填当次请求，首次布局里标牌是空的。主题在名字里，切主题时 `applyStyle` 换掉 `icon-image`，新主题那一套随之现画。所以这些图不在 `allImageIds` 里。
- **范围的标牌**是深蓝底白字的框（`ATC_BOX_IMAGE`，`icon-text-fit: both`），同样缺图时现画。区域写扇区名（`sectorName`：去掉席位后缀、下划线换空格，`ZGZU_W_CTR` → `ZGZU W`），标在第一块边界外接框中心；进近写「扇区 APP」（`ZSSS APP`、`ZBAA S APP`），标在多边形最北顶点、挂在顶点上方，框的下沿不压线。扩出去的那块写扩出去的扇区名（本人在线时不标）。标注带 `kind`（`fir` / `tracon` / `firName`）。
- 区域标牌下面另写一行情报区代号（`kind: firName`，图层 `atc-fir-names`）：取那块边界 id 的情报区段（`RJTG-T30` → `RJTG`），大号绿字。和标牌里的字相同时不写（`ZMUB_CTR` 只写一个 `ZMUB`）。
- 地图上不写频率，频率在详情卡里。剩下的点（`atc`）只写呼号，字色是 `facilityTextHex`（`lib/atc.ts`）：席位色往黑（浅底）或白（深底）挪到刚好对光晕 4.5:1（`lib/contrast.ts` 的 `legibleHex`）。can-ios-kit 的 `MapPalette.facilityTextHex` 是同一份，改一边就改另一边。
- 进近多边形涂得明显（`AIRSPACE.atcTraconFillOpacity` 0.28），区域保持很淡（0.08）：区域覆盖整个情报区，涂深了全图蒙一层。
- 放行 / 地面 / 塔台 / ATIS 写了 `Extending - ZSSS`：那个场的标牌点亮同一格（`ZSPD_TWR` → 虹桥的 T 亮）。进近写了 Extending：在那个场标一个同席位呼号的点（`ZSPD_APP` → `ZSSS_APP`），另外画那个场的进近多边形。坐标取机场表。三字码经 `lib/airportCodes.ts` 落到 ICAO，标牌写 ICAO；备用写法（`IsPseudo=1`）只给场面席位认。那个场已有人登着同一席位时不标。
- ATIS 按 `feed.atis` 这个数组认，不按 facility；不画范围不画圈，不算进管制按钮的角标数。

数据在 `src/basemap/atc/`：`boundaries.geojson`、`firs.json`（VATSpy，含扇区划分）、`tracon.geojson`（SimAware）、`airports.json`（机场坐标）、`airport-codes.json`（三字码 → ICAO）。五份是 can-radar `public/` 下同名文件的拷贝，由它的 `scripts/build-vatspy.mjs` 生成，在那边刷新再拷过来。情报区图层用的 `src/basemap/firs.json` 是另一份，筛掉了扇区划分，不用于这一层。进近多边形 2.7 MB，只在有进近在线或 Covering 名字需要时取；两张机场表在有场面席位或 ATIS 在线、或者区域 / FSS 以外的席位写了 Extending 时取。

点地图上的席位（机场标牌、点、标注、区域或进近范围；范围圈和情报区代号不接点击，清单是 `chartStyle.ts` 的 `ATC_STATION_LAYERS`）弹出详情卡 `components/map/AtcDetails.vue`，内容照 can-radar 的 `RadarDetails.vue`：管制区 / 覆盖扇区 / 延伸席位 / 频率 / CAN ID / 等级 / 在线时长，加 ATC info 或 ATIS 原文。点空处收起，席位下线时跟着消失。卡片是地图岛屿自己的浮层，不经 mapBus。

点飞机（别人的、自己那架、航班标注）弹出 `components/map/PilotDetails.vue`，内容照 can-radar：空中 / 地面、机型、起降机场、剩余距离和预计到达（机场表 `lib/airportCoords.ts`，地速低于 30 kt 不给 ETA）、高度 / 高度层 / 地速 / 航向、应答机、飞行规则、飞行计划、航路（默认收起）、CAN ID / 在线时长，加一个「在地图上居中」。按 CID 认飞机。和席位卡同一位置，一次一张；关掉机组那层时收起。每个要素带 `station`（原席位呼号），Extending 出去的点也指回原席位。

这一层不依赖边界图层的开关。测试在 `lib/atcCoverage.test.ts`、`lib/atcTags.test.ts`。

### 概览的起降天气：本网 ATIS 优先

起降机场有本网 ATIS 在线（`feed.atis`，按呼号第一段对机场，`lib/atc.ts` 的 `atisForAirport`），天气卡显示 ATIS，不取 METAR。没有才取 `/api/v1/metar`。METAR 等 datafeed 回来再决定取不取；datafeed 失败时照常取。

在线管制名单每 60 秒重取，标签页藏起来时停，写「更新于 HH:MMZ」，带手动刷新。刷新失败
留着旧名单并说「刷新失败，下面是 HH:MMZ 的名单。」；从没读到过才是错误卡。

### 概览打开时面板收着

读到已提交的计划时，概览打开就是地图加钉板：`Dashboard.vue` 调 `collapsePanel()`，收起
的那一条写呼号和起降（`CES5104 ZBAA → ZSPD`）。没有计划、计划读失败都**不收** —— 失败
时收起来，人看到的是一张没画航路的地图，和「没有计划」分不出来（见「别把失败画成没
有」）。

成员自己展开之后，这份计划在这个浏览器会话里一直开着：sessionStorage
`efb.dashboardExpandedPlan` 记下当时那份计划的 `updatedAt`。交、撤（`efb:plan-changed`）
或在别处改过计划，`updatedAt` 就换了，下一次打开概览照旧收起。自己再收起就清掉这条记号。

### 机场页的地址

打开的机场和标签在地址里（`/airports?icao=ZSPD&tab=charts`），加载和前进 / 后退时恢复。
打开机场加一条历史记录，换标签替换当前那条，后退回到列表。这些记录的 state 是
`null`，Astro 的路由不管；从别的页前进 / 后退进来时，`Airports.vue` 模块级的
`popstate` 监听把页面带回来。搜索框空着时列出计划的起飞、落地、备降。

### 在线机组按高度分色（`lib/traffic.ts`）

`ALTITUDE_STEPS`、两套 viridis 色带、`altitudeBand`、`isOnGround`、`flightLevel`
同样逐字取自 can-radar（它又是从 vatsim-radar 移的）。**颜色承载高度**：一屏几十架
同色三角只看得出"有人在"，分色之后一眼分得出谁在爬升、谁在巡航。两个站用同一套色
带，也就是同一份读图习惯。

**这套色带跟主题走，席位色不跟。** viridis 有深浅两条，切主题要一起换；而席位色是
身份编码，两套主题下必须是同一个红。两者都由 `buildStyle(theme)` 给出：色带按主题
取，席位色两套相同。

三处判断有测试钉着：

- **`altitudeBand` 里的 `-100` 不是笔误。** 真实巡航高度大量正好压在档位线上
  （25000 / 30000 / 35000），少了它，几十英尺的抖动就让一架巡航中的飞机反复换色 ——
  而屏幕上看起来只是"闪"，不像 bug。
- **`isOnGround` 缺地速时当作在地面**，不是在飞。判错的方向有讲究：当成在地面只是画
  小一号，当成在飞会让一架不知道状态的飞机在巡航层里显眼地标出来。
- **`flightLevel` 一千英尺以下写整数英尺**，`FL003` 不是任何人读高度的方式，而进离
  场阶段的低高度恰恰最值得标。

地面上的飞机画小一号、压淡到 0.45，**不是隐藏**：一个大机场停着几十架全叠在一个点
上会把周围的航路糊掉，但它们仍然在，只是让位。航班标注（呼号 + 高度层）**7 级以上才
出现且不标地面的** —— 原来完全不标，理由是"满屏呼号会把航图盖掉"，那句话在全国视野
下对，放大到看一个机场时就不对了，而 MapLibre 自带碰撞检测。

航班标注按上、下、右、左依次试方位（`text-variable-anchor` + `text-radial-offset`），
挤不下换一边；`symbol-sort-key` 是要素的 `near`（`toTrafficPoints` 算的、到自己那架
的大圆海里数，没连线时全是 0），离自己近的先放名字。

**飞机图标**是客机俯视轮廓（`chartIcons.ts` 的 `AIRCRAFT_SHAPE`，1 倍长 28 CSS 像素），
按真正的距离场画（`sdfPolygonImage`，同等待箭头），所以 `icon-halo-*` 能描一圈底色边：
机组在飞那档 z4/7/10 约 18/22/27 像素、描边 1.5；自己那架 28/34/40、描边 2。第一版是
11 像素的实心三角标成 SDF，图上只剩三四个像素的一团。

**自己那架**是洋红（浅 `#c2187a`、深 `#ff5fb8`，航迹同色），和高度色带、底色都拉得
开。飞机下面压一枚半透明的**航向楔**（`own-wedge`，`OWN_WEDGE_ICON`）：窄头在飞机上，
沿航向张开约 70 像素，地面上不画（`toOwnPoint` 的 `onGround`，判法同 `isOnGround`）。
自己的标注压得住别人（`text-allow-overlap`），但不再 `ignore-placement`，别人的标注
会绕开它。

### 实时那两层是**两个**开关

`traffic`（机组）和 `atcLive`（管制）各一个，**共用一次取数和一个定时器** —— datafeed
是一份文档，两层都从它来。两个都关才停轮询。

这里原来是一个「实时」开关管三层，注释的理由是「拆开也省不下任何请求」。**那句话只
算了请求，没算屏幕**：省不省请求确实一样，但一屏几十架飞机和几块铺满的管制区是两种
不同的噪音，想看航路时要关掉的往往只是其中一样。

**自己那架跟着机组走**（它是机组的一员），所以关掉机组时「定位到我」那颗按钮也跟着
消失 —— 按下去没反应比没有按钮更让人怀疑。

偏好键叫 `atcLive` 而不是 `atc`，是为了不和空域那三个开关里的 `ctr`/`app` 混：那三
个画的是**空域划分**（静态资料），这一个画的是**谁在线**（实时）。

**这个站自己的**：外壳（`Frame.vue`，包 can-ui 的 `CanFrame`；
`FloatingPanel.astro` + `lib/panelController.ts`、两个 layout、`PageHeader.astro`）、
数据层（`lib/canApi.ts`、`server/canApi.ts`、`lib/config.ts`、`lib/session.ts`、
`middleware.ts`、`pages/api/v1/[...path].ts`、`pages/api/db/[...path].ts`）、页面
岛屿（每页一个：`Dashboard`、`flightplan/FlightPlan`、`RouteTabs`、`Airports`、
`Settings`）、共用的状态与表单件（`components/ui/`：`StateCard`、`PanelSection`、
`Field`、`FieldGrid`）、地图（`components/map/`：`MapStage.vue` 是外壳侧的常驻显示
面，五个 `use*Layer` 各管一类图层，`RouteMap.vue` 是画布），以及 `lib/nav.ts`、
`language/*.json`。

（这份清单里以前有 `Logbook`。那一页删掉时**词典里的 `logbook` 命名空间跟着一起
删了，模板却没有** —— 概览页底下那两块统计还在调 `t("logbook.stats.flights")`，于
是翻译器回退成把键名本身画到屏幕上。这是删一页时最容易漏的那一半：页面没了，别处
引用它的文案还在，而 i18n 的回退让它**看起来像一个真的标签**。

现在那两块统计也撤了，`/api/v1/pilot/flights` 因此没有调用方，白名单那条一并删掉
——那份文件自己的规矩是每条都要写清楚谁在用。要重新做飞行统计，连同 `logbook.*`
那批词条一起加回来。）

**`RouteMap.vue` 是这个站唯一一个不能被服务端渲染的组件**：**MapLibre GL** 在模块
顶层就摸 `window`。引它的是 `MapStage.vue`，不是 `RoutePlanner`，而且地图挂在外壳
上、每一页都在。所以"解出航路才下载"那条已经不成立了：那个 chunk 现在每页都要加
载，这是为"地图是主体"付的钱。真要把它省回来，正确的做法是让画不出东西的页面根本
不渲染那一列，而不是把底图换成一段文字（那正是上一版被推翻的做法）。

守法仍然是同一条：`MapStage` 用 `defineAsyncComponent` 加一个 `mounted` 守着。
静态 import 它、或者去掉那个 `v-if`，**每一个**页面都会 500 —— 不再只是 `/route`。

### 降水图层（`useWeatherLayer`）

- 偏好键 `weather`，默认关。
- 栅格 source / 图层 `weather` 在 `lib/chartStyle.ts`：底图之上、其余一切之下，
  `maxzoom` 6（往上 MapLibre 放大）。不透明度按缩放插值，z3 0.8 → z10 0.6；淡入
  300 ms；`raster-resampling: linear`。
- 开关写 `visibility`，由 `RouteMap` 管；`themedProperties` 跳过 `visibility`。
- 刷新：开着且页面可见时，每到墙上时钟的十分钟边界换时间桶
  （`weatherBucket` = `floor(now / 600000)`），`RouteMap` 用 `setTiles` 把地址换成
  `…/{z}/{x}/{y}?t=<桶>`。页面隐藏时停表，重新可见时跨过边界就立刻换。关着不刷新。
- 失败：`RouteMap` 把每张瓦片的结果经 `weatherTile` 事件报给 `noteTile`（失败带响应体
  里的 `error` 码）。单张失败只让那一张空着。`lib/weather.ts` 的 `noteWeatherTile`
  判整层挂了：`not_configured`，或一阵加载（间隔 ≤ 5 秒）里失败 ≥ 3 张且没有成功。
  挂了才退回关、挂「重试」提示，偏好不改。哪些错误算瓦片失败见
  `isWeatherTileFailure`。
- 开着时署名加一行「Weather © OpenWeather」，模式条的天气按钮旁出一条小雨 → 大雨图例。

## 航图样式（`lib/chartStyle.ts`）

地图的外观全部在 `src/lib/chartStyle.ts`。`RouteMap.vue` 只读它，不写颜色、线宽、门槛。

| 常量 / 函数                               | 内容                                                                                      |
| ----------------------------------------- | ----------------------------------------------------------------------------------------- |
| `COLORS`                                  | 浅色、夜间两套颜色，各自写全，不做反色。语义色同色相，只调明度                            |
| `ZOOM`                                    | 每类要素从哪一级出现。`useChartLayers` 的取数门槛也读它                                   |
| `WIDTH` / `OPACITY`                       | 线宽、透明度，`[缩放, 值]` 锚点                                                           |
| `TEXT` / `ICON`                           | 字号、图标尺寸                                                                            |
| `SHIELD`                                  | 航路代号牌的字外留白                                                                      |
| `AIRSPACE`                                | 空域平涂透明度、斜线图块参数、危险区虚线                                                  |
| `MAJOR_AIRPORT_MIN_RUNWAY_M`              | 主要机场门槛（最长跑道，米），默认 2500                                                   |
| `buildStyle(theme, legs, airports)`       | 整份 MapLibre 样式；`legs` 是计划点亮的航段键，`airports` 是计划航线上的机场              |
| `themedProperties(theme, legs, airports)` | 每个图层的 filter 和每个 paint / layout 属性；`RouteMap` 切主题、换计划时比对后设，无清单 |

席位色（`lib/atc.ts`）和高度色带（`lib/traffic.ts`）不在 `COLORS` 里。

外观照 Jeppesen 高低空航路图：浅色是白陆地、浅蓝海、低饱和的蓝灰航路、绿色虚线情报区
边界；夜间同结构，深灰底、浅灰线和字，语义色同色相调明度。

**图层顺序**，自下而上：底图 → 机场地面 → 空域填充 → 空域和情报区边界 → 空域立体块 →
航路 → 计划航线 → 航线高度剖面 → 航路点 / 导航台 / 机场符号 → 标注 → 机组高度柱 →
在线机组 → 自己的航迹 → 自己的航向楔 → 自己。

**标注优先级**靠图层顺序（MapLibre 先放上面的）：管制 > 计划航线的起降机场 > 机场 >
计划航线中间的点 > 导航台 > 航路代号牌 > 航路点 > 经纬网度数；同层内用
`symbol-sort-key`。除 `own` 外所有标注参与避让。标注层带一份透明的同款图标，下面的标
注绕开符号。密度由避让决定，门槛不为防挤往后推。

**计划航线的点名**分两层，都参与避让，不压着别的字画：

- 起降机场（`route-endpoint-labels`）：四个方位里找空位，躲开管制的字，计划的两头总写得
  出来。`airport-labels` 不写这几个机场（`buildStyle` 的 `routeAirports`，由
  `lib/routeGeometry.ts` 的 `routeAirports` 从计划航线取），名字不写两遍。
- 中间的点（`route-labels`）：排在航路点、导航台标注之上，四个方位里找空位。航图上同一个
  点让出名字：`lib/routeGeometry.ts` 的 `planPointsOnChart` 按代号加坐标（差不超过
  `NAVAID_FIX_TOLERANCE_DEG`）对出航路点和导航台，经 `buildStyle` 的 `options.planPoints`
  写进样式。计划经过的导航台从 `ZOOM.navaidFullLabels` 起由 `navaid-labels` 写台名和频率，
  `route-labels` 不写那个点。

计划里同一个点出现第二次（起降同场、绕回来的航路；代号和坐标都相同）只有第一次标名字
（`pointFeatures` 只给第一次打 `onRoute`）：标注会换方位，第二份不会叠在第一份上，而是挨着
再写一遍。

**默认缩放门槛**（z5–6 约等于 50 NM 比例尺）：

| 要素                   | 符号      | 标注                                 |
| ---------------------- | --------- | ------------------------------------ |
| 经纬网 10° / 5° / 1°   | 0 / 4 / 6 | 同线                                 |
| 主要机场               | 4         | 5                                    |
| 其余机场               | 6         | 6                                    |
| 跑道线（接替机场符号） | 9         | 11                                   |
| 高空图航路             | 5         | 代号牌 5                             |
| 低空图航路             | 5         | 5                                    |
| VOR 一族               | 5         | 5 识别码；7 起「台名 D 频率 识别码」 |
| NDB、DME、未知台型     | 6         | 6                                    |
| 航路点                 | 5         | 5                                    |
| 禁区、限制区、危险区   | 5         | 5                                    |

禁区、限制区、危险区图层默认开（`mapPrefs.ts`），门槛是 `ZOOM.specialUse`，写在
`specialUseVisible` 里；斜线从 `ZOOM.specialUseHatch`（z7）起画，以下只画边线。
CTR / APP 仍默认关，开了就画，不设门槛。

**写进 `filter` 的门槛必须是整数**：filter 里的 `["zoom"]` 按瓦片整数级求值。小数只
用在 `minzoom` 和 paint 里。测试钉着。

**航路代号牌**：`airway-labels` 每段一个（`line-center`），段比牌短就不放。圆角矩形
可拉伸图（`addImage` 的 `stretchX/stretchY/content`）配 `icon-text-fit: both`，顺线
转、保持正向。RNAV 蓝底白字，常规深底白字（夜间浅灰底深字）。

**RNAV 判定是启发式**（`lib/airways.ts` 的 `isRnavDesignator`）：can-db 没有 RNAV 标
记。去掉一个 ICAO 前缀（`U` / `K` / `S`，后面跟字母才算），首字母在 `RNAV_LETTERS`
（`L M N P Q T Y Z`，加中国的 `W V X`）里就是 RNAV。`W V X` 和 ICAO 的分类不一致，
是产品决定。

**航段在定位点前让出 1 NM**（`airways.ts` 的 `toAirwayLines`）：实线在两端各停在点外
1 NM（大圆上量），让出的那截是 `part: "stub"` 的细淡虚线（`airway-stubs`），接进点里，
点的符号和点名落在空白里。短于 2.5 NM 的航段按比例让（`min(1, 0.4 × 长度)`）。三段带同
一个 `leg`，高亮照样点亮整段；计划走过的航段连那两截一起画实线，代号牌只放在实线段
上。在数据里切，不用 `line-offset`。计划航线本身不这样切。

**航路点和导航台去重**（`markNavaidFixes`）：ident 相同且经纬度差都 ≤ 0.01° 的航路点
打上那个台的 `tier`，样式在那个台画出来的缩放上把航路点藏掉。导航台图层关着时不打。

**情报区标注**是「代号 名字」（`RKRR INCHEON`），照 Jeppesen 沿边界线写在自己那一
侧，共用边界上两边的名字并排：`lib/firs.ts` 的 `firLabelEdges` 把每条边在别的环的顶
点处切开，按「两侧各是谁」连成朝东走的段，每段一个标注。两侧都有区时是两行、骑在线
上（`inside: both`），只有一侧时按 `inside` 上下偏移；沿线每 400 px 重复。两边拆成两
个要素会错开：`line` 放置的第一个锚点按字长算。图层关着 `text-keep-upright`，地图转
过去时字会倒，但不会写进邻区。名字是
`scripts/build-firs.mjs` 从 VATSpy `[FIRs]` 取的 `name`（最后一段，去掉 `FIR`/`ACC`），
拼接出来的 `RJJJ` 写死 `Fukuoka`。没有名字只写代号。

**符号**在 `lib/chartIcons.ts` 用 canvas 画，两套主题各一份，颜色画进图里。画布按
符号实际大小裁，`icon-size` 留在 1 附近。航路点空心三角；VOR 六边形、VOR/DME 方框套
六边形、DME 方框、NDB 点环；机场蓝色小圆，主要机场实心、其余空心。飞机和航向楔是
距离场 SDF（`icon-color` 着色、`icon-halo-*` 描边）。注册的图片名由 `chartStyle.test.ts` 对照 `allImageIds()`。

**分类映射**在 `lib/aip.ts`：`navaidClass`（can-db 的 `kind`：`VOR/DME`、`VOR`、
`DME`、`NDB`；`TACAN`、`VORTAC` 预留）和 `airspaceClass`（`restricted` 族的 `P` 禁
区 / `R` 限制区 / `D` 危险区）。禁区、限制区画斜线；危险区画虚线边加淡平涂。

**航路一个开关，加一个航图选择。** 偏好 `chart: "high" | "low" | "vfr"`（IFR 高空 / 低空 / VFR，
默认 `low`，`lib/enrouteChart.ts`），是工具栏第一组 HIGH / LOW / VFR 三选一。只取当前航图那一层
（`fetchAirwayChart`）：`?level=high` 给 high + both，`?level=low` 给 low + both，航段的
`level` 记为取的那一层，从 z5 起画（`ZOOM.airwaysHigh` / `ZOOM.airwaysLow`）。两张航图
各一份块缓存，换航图时已取的块直接画。航路点只画这张图里有航段连着的。旧偏好
`airway: "off" | "high" | "low"` 在 `readPrefs` 里折成 `airways: boolean`，`high` /
`low` 同时折成 `chart`。VFR 图不取航路（`airwayLevelOf`），禁区一族和低空图同一组；地面底图的十个 `vfr-*` 图层写在 `buildStyle` 里，默认隐藏，`RouteMap.applyChart` 在 VFR 图上打开，隐藏时 MapLibre 不取瓦片。

**禁区一族跟着航图筛**（`airspacesOnChart`）。分界 `IFR_SPLIT_M` = 6000 m（CCAR-93
高空 / 中低空管制区的分界，约 FL197）。高空图画上限高于分界的，低空图画下限低于分界
的，跨分界的两张都画。`parseLimitM` 读限制：can-db 给米，下限 0 是地面，上限 0 或
null 是不封顶；字符串认 `GND` / `SFC` / `MSL`、`UNL`、`FL197`、`S0840`、英尺、米。
读不出的那一端不藏这块空域。区域、进近不筛。

**地图数据按块取**（`lib/blockCache.ts` 的 `createBlockCache`）。can-db 是全球数据，不
带 `bbox` 取一次是全世界（航路两层约 24 MB JSON）。只取视野压到的块，取过留着，平移时
补新块；跨块的条目按键去重。换「显示受限汇编（NAIP）」时块全部作废（`reset`）。

| 图层             | 块  | 起取 | 去重键 / 回收                                                                  |
| ---------------- | --- | ---- | ------------------------------------------------------------------------------ |
| 航路             | 10° | z5   | 整块一条，`unionAirwayGraphs` 按图键并图；攒过 64 块丢视野外最早的；VFR 图不取 |
| 导航台           | 20° | z5   | `navaidKey`                                                                    |
| 禁区限制区危险区 | 20° | z5   | `airspaceKey`                                                                  |
| MORA             | 10° | z5   | 格子 `lat,lon`；视野四边各外扩 10° 之外的块扔掉（`evict`）                     |

航路的块由 `airwayBlocksFor` 算：经度折回 ±180，跨日界线的视野拆成两侧的块。每块带
`?bbox=` 取当前航图那一层（`fetchAirwayChart`）。`moveend` 后停 250 ms 再取。失败时开关
留着、提示带重试，和 MORA 一样。区域、进近两层仍整份取一次：默认关，开了就画、不设门
槛。机场和跑道也仍整份取。

**航段端点是图键，不是代号。** can-db 的 `from` / `to` 是 `ident@region/kind`（没
匹配上的 NAIP 点是裸代号），`fixes` 按图键索引。标注和比对计划用 `fromIdent` /
`toIdent`（`segmentIdents`，旧版 can-db 退回 `from` / `to`）。同名的两个点是两个要
素。

**计划高亮不改航路网数据。** 每条航段带 `leg`（`legKey(airway, from, to)`，图键，和方
向无关，一段三截同一个）。`useRouteLayer` 用 `routeLegsOnAirways` 按代号比计划，得出
`planned`（对上了的计划键，`highlightedLegs`，计划线据此让位）和 `lit`（要点亮的
`leg`，`litLegs`）。同一航路同一对点名有两段时只点亮离计划那条腿最近的一段。
`RouteMap` 的 `applyStyle` 把 `litLegs` 写进航路那几层的 filter 和 paint（`onRouteOf`）。
航路 source 只在块清单变了时重传。

**机场地面**在 `lib/ground.ts`。z9 起按机场取 can-db 的
`/aip/airports/{ICAO}/ground`，视野里只取最近的 4 个场。数据只有一份：扇区包手工
做的要素，源自 OSM，由 Ground 仓库维护。按 `kind` 分层画：道肩（`shoulder`，面，
机坪色）、航站楼与机坪、机位、滑行道与等待位置；跑道标志（`runway_marking`，面，白
色）在跑道之上，和机位号同一级才出；单点要素画圆点。`taxiway_label` 是挂不上滑行道
线的代号，一个点，只出字（`ground-labels-way-point`）。`shoulder` 和
`runway_marking` 在 `geometryFor` 里出 Polygon，其余多点要素出 LineString。画了地面就在署名控件里显示
`© OpenStreetMap contributors (ODbL)`，can-db 没给 `attribution` 时用
`GROUND_ATTRIBUTION`。

**主要机场**由 `/aip/runways` 算（`airportRunwaySummary`），所以机场和跑道在
`ZOOM.airportMajor` 一起取。

**自己的航迹**在 `lib/ownTrack.ts`，从 30 秒轮询攒，只活在本次会话；换呼号、断开超
过 3 分钟、平均地速超过 1200 kt 时重新开始，最多 720 个点。不走 `/api/v1/track`。

### 倾斜视角（`lib/extrude.ts` + `EXTRUDE`）

地图能倾斜，最大 70°：右键拖、Ctrl 拖、双指上下推，或者工具栏的「3D」（手机上在图层菜单里；倾到
55°）。指北针带倾斜示意，点它回到正北俯视。倾斜超过 10°（`EXTRUDE.minPitch`）时五个
`fill-extrusion` 图层打开，回到俯视时关上：

| 图层                                   | 画的是                                                       |
| -------------------------------------- | ------------------------------------------------------------ |
| `airspace-volume`                      | 空域从 `lowerM` 到 `upperM`，按类别取色；上限为 0 画到 FL600 |
| `route-profile-wall` / `route-profile` | 计划航线的估算高度剖面：从地面立起的幕，和剖面那条带         |
| `traffic-stalks` / `traffic-caps`      | 在线机组的高度柱，顶块按高度档着色；自己那架用自己的颜色     |

- **开关写 `visibility`，不写进样式。** 写进 `buildStyle` 的话 `applyStyle` 切主题时会
  把它改回去。真相是地图的 pitch：`RouteMap` 在 `pitch` 事件里判门槛，经 `view3d` 事
  件告诉 `MapStage`，按钮只在和地图不一致时才动镜头。
- **三层共用一个放大倍数**（`extrudeHeight`，按缩放 20× 到 1.5×），高低才比得了。
- **剖面是估算。** 巡航高度来自计划的 `cruisingAltitude`（`parseCruiseLevel`，认
  `FL350` / `A045` / `S1190` / `M0840` / 四五位英尺，三位纯数字不猜）或航路生成的高度
  框（`MapPayload.cruiseFt`）。爬升 3.5 NM / 1000 ft，下降 3:1，两端是 0，复飞段不
  算。程序高度限制不参与 —— 那一列不解码。画出剖面时地图上方有一句说明它是估算。
- **立体要素是面。** 线和点先在 `lib/extrude.ts` 铺成小方块，宽度按整级缩放给，每级
  重铺一次；俯视时不算。上下两块相接处不能同高（幕停在带底、柱停在顶块底），同高的
  两个面会互相打架，带上出现闪烁的白点。

**校验**：`check:style` import `buildStyle`，两套主题各验一次。`chartStyle.test.ts`
钉图层顺序、两套主题结构一致、引用的图片都已注册、按缩放的过滤结果、filter 门槛为整
数。

## 跑道与进离场程序（`lib/procedures.ts` + `ProcedurePicker.vue`）

规划器（can-db）已经替你挑了一条 SID 和一条 STAR，依据是**航路从哪个点接进网
络**。它挑不了跑道 —— 跑道由管制员按风向定，不在飞行计划里。选择器补的正是那一
半：先选跑道，再在这条跑道服务的程序里挑，然后画出来。

**没有为此新开接口。** 走的是 can-db 已有的机场详情 `/api/v1/aip/airports/{ICAO}`
—— 它本来就带 `runways` 和 `procedures`，而 `procedures[].path` 里每条腿自带坐标
和约束，正好是「选跑道 → 筛程序 → 画出来」三步全部需要的东西。顺带被带来的机
位、通信、ILS 是多付的，认了：为省那点另开一条 `/procedures`，代价是 can-db 一次
改动、一次部署、一次 pin 移动，换来同一批数据的第二种形状。真嫌大的那天，正确的
做法是给现有这条加 `?include=`，不是新开一条。

浏览器那条路因此在 can-db 反代的白名单里多了一条正则
（`^aip/airports/[A-Za-z]{4}$`），形状和 `/ground` 那条收得一样死。

### 用在哪里、存在哪里

选择器在两页：航路生成（`RouteGenerator`，它自己把合成的航线推给地图）和飞行计划
（`FlightPlan`，改 SID/STAR 时改写表单里的航路串）。
概览页的计划卡片只读，列出本机为这对起降机场存的选择，并标明它不在提交的计划里。

选择按起降机场对存在 localStorage（`lib/procedureSelection.ts`）：起降跑道、SID、
STAR、进近，各自的转换。can-api 的计划里没有这几项。换设备就没有了。

地图上的已提交计划（`useRouteLayer`）和飞行计划页的预览都经 `lib/planProcedures.ts`
的 `applySelection`：选了哪一项就替换 `aip/resolve` 展开的那一段；没选的 SID/STAR
按航路串里的名字从机场数据找回来，只画实际飞的那几段（resolve 展开的是整串腿，所有
跑道转换首尾相接）。机场数据没取到时保持 resolve 的原样。
选择变了发 `PROCEDURES_CHANGED_EVENT`，两处都重画。

- 选了跑道：离场从跑道头沿跑道画到另一头再接 SID；进场终止在跑道头。
- 转换：没选时按航路接入点猜（SID/STAR 按 `enrouteFix`，进近按 STAR 终点）。选了只
  认名字。
- 进近的腿带 `part` 时按 part 分段：`transition` 是可选的转换，`missed` 是复飞段。
  复飞段接在复飞点之后，`kind: "missed"`，画成进近色细虚线（`route-missed` 层），腿
  表里标 `MA`。没选落地跑道时，机场点打 `offPath`：只留标注，线不回到基准点。
  NAIP 有 37 条进近把复飞的头几条腿切进了 `final`：final 里从第一条爬升/航向腿
  （`CA`/`VA`/`VI`/`VM`/`FA`/`CI`）起归复飞段，复飞段已走过它们的定位点时丢掉那份副本。
- 合成时坐标完全相同的相邻两点算一个点（留先到的）：复飞点常常就在跑道头上，两个名字
  各出一个标注会叠在一起。
- 打开时航路串里写着的程序名压过本机存的。只有人改选择时才改写航路串。
- 同一个名字可以有好几行（Navigraph 按跑道一行：`18L`、`34B`、null 为全部跑道；NAIP 一行，
  `runways` 是全部）。选择器一个名字一项（`procedureOptions`），存的是名字。选了跑道时取
  最具体的一行：同名 > `nnB` > 不限或 `runways` 里有，并列取先到的；没有一行用得上就清掉
  选择。没选跑道时画代表那一行（不限跑道的，否则第一行）并加一句说明。解析出的行变了，
  转换清掉。腿只从解析出的那一行取。规则和 can-efb-mobile 相同。

跑道列表显示长宽、真方位和风分量。风来自 `/api/v1/metar`，只解风组
（`lib/wind.ts`，带测试）；跑道方向用真方位（详情的 `trueBrg`，没有就用两端坐标），
不用磁航向 `hdg`。`VRB` 不算分量。分量按平均风：顶风和静风中性，顺风不超过
`TAILWIND_LIMIT_KT`（5 kt）琥珀色，超过红色。最顶风的跑道（差不过 1 kt 的并列）带绿色
「顶风」，没有一条顶风或风不知道时不标。选的跑道顺风超过 5 kt，或没选跑道而选的程序
只服务这样的跑道时，下面一行红字。

航路生成收的是高度层：`lib/levelInput.ts` 的 `levelInputFt` 认 FL350、350、S1190 或
英尺，换成英尺交给 can-db，读不出就拦着生成。起降机场和高度都空着时从已提交的计划
填。

### 转弯是合成的（`lib/procedureGeometry.ts`）

can-db 没有 RF 弧心、半径、θ/ρ。程序点上的弧按固定半径 1.4 NM 合成，是示意，不是
公布航迹。

- 旁切（默认）：弧与前后两段相切，角点打 `offPath`，线不经过它，只留标注。
- 飞越点，或规定转弯方向与最短方向相反：过点后按规定方向转，再切向直飞下一点。
- 腿的转弯方向记在**这条腿的起点**上（ARINC 424：转上这条腿的那个弯）。`RF` 和等待
  腿的方向不往前记。
- 弧上插的点打 `shape`：无代号，不出标注，`routeLegKeys` 和 `routeLines` 判航段时
  越过它们。

航路段的角不画弧。

### 等待航线（`lib/holds.ts`）

等待挂在航线的定位点上（`MapPoint.hold`），`routeLines` 画成闭合的跑道形，要素带
`hold: 1`，按那个点所在的段取色，线比航线细一号。复飞段上的等待走 `route-missed`，是
虚线。

- 程序里的等待腿（`HM`/`HA`/`HF`）：入航航向取腿的 `courseMag`，挂到同一个定位点上，
  不另起一个点。合成时被收掉的重复点把等待并给留下的那个。
- 终端等待：can-db `/aip/holdings`（反代白名单里一条），只认两端机场、带入航航向的。
  选了跑道时优先那条跑道的，写着别的跑道的不用。程序里已有等待的点不换。航路等待
  （CSV）没有入航航向，不画。
- 入航航向是磁的，按机场磁差换成真方位：can-db 的 `variation`（**西为正**），没有就
  用跑道磁航向与两端坐标真方位之差的中位数。机场详情没取到的那一端不挂终端等待。
- 形状是标准等待：出航 1 分钟 / 230 kt，14000 ft 以上 1.5 分钟 / 240 kt，发布了就用发
  布的；半径按标准转弯率。是示意，不是保护区。
- 照航图画：两条边各一支方向箭头（`hold-arrows`，z9 起），实心等腰三角形压在线上、
  和线同色，放在从这条边起点往里三成处，转弯弧上不放。入航磁航向只写一次，在跑道形正
  中（`hold-courses`，z10 起，14 号字，不随边转，参与避让），不写出航的反方向，也不从
  真方位倒算。箭头是 SDF 图（`hold-arrow`），不用字形 —— 本站只带 Noto Sans 0–511 两
  片。**SDF 图要写真正的距离场**（alpha 0.75 是边，每 1/8 一个 CSS 像素）：画一个实心
  形状标成 SDF，本体被削掉一圈、描边没地方画，第一版因此在地图上只剩三四个像素。

### 四件错了不会被屏幕出卖的事

这一整块的测试（`lib/procedures.test.ts`）挑的都是这一类，判据和 `lib/atc.ts`
那组一样 —— **错了会不会被屏幕出卖**：

1. **衔接。** 换一条 SID 之后，如果它的出口不是航路的第一个点，填出来的航路串是
   **断的**。而它在图上完全正常（两段线都在，中间连一条直线），在腿表里也正常
   （一串合法的代号）—— 只有管制员那边会发现。所以 `joinsRoute` 和界面上那句提
   示是一起的，而且必须把**两头各是什么**都说出来，否则人没法查。

   它的第三种返回值是 `null`（判不了），**不能塌进 `false`**：对一条其实没问题
   的航路喊「接不上」，人只能照着去改一条本来就对的计划。

2. **没写跑道的程序算「都能」，不是「都不能」。** 一部分程序压根没有跑道信息；
   按不匹配处理的话，选了跑道之后列表**整个空掉**，看起来像这个机场没有程序 ——
   又一次把「不知道」画成「没有」。界面要把这一类标出来（`servesAllRunways`），
   否则人会以为那是按今天这条跑道筛出来的。

3. **`runways` 的分隔符不做假设。** 这一列是导入器从解析出来的 JSON 原样搬过来
   的字符串，而源头那边是个**数组** —— 中间那步用逗号、斜杠还是空格拼的，在这
   个仓库里查不到（写它的导出脚本不在 can-nav 里）。跑道代号恒是字母数字，所以
   按**非字母数字**切分对每一种拼法都对，连「原样序列化成 JSON」这种最坏情况也
   解得对。赌错一种的后果是这条程序在每一条跑道下都不出现。

4. **合成时收掉相邻的重复点。** SID 的最后一个点常常就是航路的第一个点（那正是
   「衔接上了」的意思）。照抄会得到一条零长度的腿 —— 不报错，但沿线标注挤在一个
   点上抢位置，MapLibre 的碰撞检测会随缩放随机藏掉一个，表现是标注忽隐忽现。
   收的是**相邻**重复，不是全局去重：一条航路合法地两次经过同一个点。

### 高度限制**原样显示，不解码**

`alt` 是 ARINC 424 的编码字符串（`02960` / `00500A` / `05910B03940A` / `MAP`）。
can-db 存原文，它那条迁移写明了理由：解码要判 A/B/+/- 那套语义，而**一个解错的
高度限制比没有更危险**。

同一条在这里更硬 —— can-db 是库，这里是给飞行员看的屏幕。所以这一整块**一个字都
不解释**，只摆原文并说明它是原文。想显示「5900 以上」的那天，那该是一个带测试的
独立解码器，和 METAR 解码同一条规矩（见〈还没做的事〉），不是组件里的一段三元表
达式。

### 进近只画，不进航路串

进近不是填报航路的一部分（管制员给的），所以选了它只影响图上画什么和腿表里列什
么，不动那串字符。把进近写进航路串会得到一份管制员读起来莫名其妙的计划。

图上按段分色：航路段品红（`route`），SID 紫（`routeSid`），STAR 绿
（`routeStar`），进近橙（`routeApproach`），深浅两套各一份，都是实线；复飞段是进近
色虚线。段由
`routeGeometry.ts` 的 `legSegment` 定：取到达点的类别，到达机场的那条取出发点的。

### 改写航路串时**不猜哪个记号是程序**

`rewriteRoute` 判断「首尾那个记号本来是不是程序名」，靠的是传进来的**旧名字**，
不是去看某个记号长得像不像程序 —— `BOTP2G` 和 `BOTPO` 在字符层面分不开，猜错就
会把一个航路点当成程序删掉。

旧名字由选择器给：首尾记号是这个机场**真有**的 SID/STAR 名字才算。所以改写以当前
那串为底，重复改写不会留下上一次插进去的程序。`RouteGenerator` 仍把改写后的串存在
另一个 ref，`plan` 保持规划器的原样。

「填入飞行计划」交的是改写后那串 —— 换了跑道和程序却填进去一条旧的，是这个功能
最容易犯的错，而它一路到管制员那边才看得出来。

## 机场航图（PDF）（`lib/charts.ts` + `AirportCharts.vue` + `ChartViewer.vue`）

NAIP 终端区航图的 PDF，机场详情的一个标签，不是单独的页面。没有 `/charts`。
地图上的航图（HIGH / LOW / VFR）是另一回事，见〈航图样式〉。

- 数据：can-db `aip/airports/{icao}/charts`（索引）和 `aip/charts/{id}/file`（PDF）。
  反代白名单两条正则（`CHART_INDEX_PATTERN`、`CHART_FILE_PATTERN`，在
  `lib/charts.ts`，`charts.test.ts` 钉住）。文件那条带回 `content-length`、
  `content-disposition`，缓存头用 can-db 的。
- 只有 NAIP 终端区航图（`dataset.min_access >= 3`）。3 级以下拿到空列表。
- 「显示受限汇编（NAIP）」关着时列表也是空的：`dbFetch` 带 `unrestricted=1`，级别压到 2。
  3 级起这时显示「受限汇编已隐藏」和去设置的链接（`chartsEmptyReason`）。
- 类别 STAR、APP、TAXI、SID、REF，顺序固定。类别由 can-db 导入时映射，这里只认这五个，
  别的行丢掉。没有航图的类别禁用。上次选的类别按机场存在 localStorage
  `efb.chartCategory:{ICAO}`，没有或已空时选第一个非空的。
- 搜索跨类别匹配名称和页码，不分大小写，结果按类别顺序排。
- 状态：读取中、没权限（401/403）、错误（带重试）、存储没配置、空。503 看响应体：
  `error === "charts_unavailable"` 是存储没配置；别的 503（如
  `upstream_unavailable`）是错误。`chartsState` 和 `fileFailure` 的最后一个参数是
  `errorCodeOf(body)`。
- 空列表的正文按 `aipAccess`（`chartsEmptyBody`）：低于 3 级是
  `empty.needsAccess`，3 级起是 `empty.noCharts`。
- 切到「信息」标签会关掉查看器（`AirportCharts` 的 `active`）。两个面板有
  `tabpanel` 角色和 `aria-controls` / `aria-labelledby`。盖满时的查看器是模态：Tab
  在里面循环，关闭后焦点回到打开它的控件。
- 查看器：`pdfjs-dist`（devDependency，Vite 打进前端），第一次打开才 `import()`，
  worker 由 Vite 以 `?url` 打包。平板和桌面贴在面板右边（`viewerPlacement`，右边不足
  480 px 时盖满），手机盖满。z-index 45，在 can-ui 的对话框和命令面板（50）之下。
  缩放是相对整页的倍数（0.25–8），先改 CSS 尺寸，150 ms 后重画；画布像素压在
  4096² 以内（iOS 上限）。ctrl+滚轮（触控板捏合）、两指捏合、按钮、键盘 + / - / 0
  缩放；普通滚轮滚动。
- 查看器标题写「{ICAO} · {航图名}」，下面类别和页码。机场由 `CHART_VIEWER_NAV` 注入
  （地图上 `useChartPins`，机场详情 `AirportCharts`）。开着的航图是钉住的、且钉住的不止
  一张时，标题行有上一张 / 下一张，键盘 `[` `]`，按钉板顺序跨机场循环。键只在焦点在查看器
  里时生效，快捷键写在 `title` 和 `aria-keyshortcuts` 里。
- 夜间模式（按钮或 `n`）：反色加 180° 色相，再 `contrast(0.85) brightness(0.92)`，底约
  #121212。查看器外框跟着换深色（`.chart-viewer.is-night`，浅色主题下也是）。没明确选过
  时跟着站点主题；点过就存 localStorage `efb.chartNight`（`"1"` / `"0"`）。
- 配色：STAR 绿、APP 橙、TAXI 蓝、SID 粉、REF 紫，选中是实心胶囊（白字，-600/-700 档）。信息 / 航图用 can-ui 的 `Segmented`，选中段填 `--color-can-700`
  （`.airport-tabs`）。
- 纯逻辑全在 `lib/charts.ts`，测试在 `lib/charts.test.ts`。

### 航图钉住（`lib/chartPins.ts` + `map/useChartPins.ts` + `lib/pinboard.ts`）

- 状态在 `useChartPins`：计划、三个机场各自的索引、程序选择、本机存储、查看器里开着的
  那一张。`MapStage` 建一份，provide 给钉板（`MapPinboard.vue`）和全部航图列表
  （`ChartPins.vue`）。
- 钉板：最左是列表按钮；然后按计划顺序（起飞、落地、备降）一个机场一组，ICAO 分隔加
  钉住的航图标签。标签名至多两行，顶上一道类别色条（STAR 绿、APP 橙、TAXI 蓝、SID 粉、
  REF 紫），自动钉住的带小点。点标签在查看器里打开；查看器开着时点另一个直接换，开着
  的那个高亮、`aria-current="true"`。右键、长按或菜单键弹出「取消钉住」。标签多了横向滚。
- 钉板是 `role="toolbar"`：一个 Tab 停点，左右方向键、Home、End 走，Enter 打开。
- 钉板上的状态：没有计划说一句加去 `/flightplan` 的链接；计划读不到说一句加重试；都没
  钉说「没有钉住的航图」。一个机场读取中，分隔处转圈；没取到或存储没接上，分隔变成警示
  牌加重试，别的机场照常；没权限、被「显示受限汇编（NAIP）」关着藏起来、没有航图，牌子说一个词，
  完整的话在列表里。牌子是 `role="status"`。分组和牌子是 `lib/pinboard.ts` 的纯函数。
- 全部航图列表：每个机场钉住的在前，后面是折起来的全部航图。平板和桌面从钉板的列表按钮
  打开，在栏上面；手机上从模式条的钉板按钮打开。Esc 只在焦点在列表里时关它，关掉后焦点
  回到打开它的按钮；那个按钮已经没了（钉板收起、换到手机排布）时回到钉板的列表按钮，再没
  有就到模式条的钉板按钮（`restoreFocus`）。
- 取数：钉板第一次露出来、或列表第一次打开才取。钉板开着的平板和桌面上就是地图挂载时；
  手机上、钉板关着时，列表打开之前什么都不取。取过之后计划（`efb:plan-changed`）、
  「显示受限汇编（NAIP）」变了重取（不在显示时只记一笔，下次显示再取）；程序选择、钉住变了只
  重读存储并重新合并。回来晚了的回应丢掉。三个机场各自的状态和重试，互不影响。
- 自动钉住：起飞、落地是 TAXI 里的 `机场图`、`停机位置图`，备降只有 `机场图`。选了程序
  （`lib/procedureSelection.ts`）时加上匹配的 SID、STAR、APP。没选 SID / STAR 时从计划的
  航路串取：第一个记号是起飞机场的 SID、最后一个是落地机场的 STAR 才算，程序表用
  `loadAirportProcedures`（和选择器同一份缓存），钉板加载后才取，取不到那一头不补。没选
  跑道时只按程序名匹配。全部航图列表顶上一行说明自动钉住的小点。
- SID / STAR：标签第一个数字前的字母是定位点，航图名括号里含它（子串）；选了跑道时跑道在
  `RWY` 后面那一串里。`AND` 会命中 `BKANDSASAN`，这是已知局限，自动钉住带「自动」标记，可取消。
- 进近：首字母定类型（I = ILS；R = RNP / RNAV 开头且不含 ILS；D、V = VOR；N = NDB；
  L = LOC），跑道完全一致，`-Y` / `-Z` 对 `RWY` 前的小写字母，标签不带变体时不查。
- 选了程序却没中：列表里说「没有匹配 {procedure} 的航图」，不安静地少一张。
- 存储：localStorage `efb:chart-pins:{DEP}-{ARR}`，`{ pinned, unpinned }`，元素是航图 id。
  结果 = 自动 + `pinned` − `unpinned`。改了发 `efb:chart-pins-changed`。读不出来当空的。
  索引里没有的 id 不显示。
- 机场详情的航图标签：这个机场在计划里时每行多一颗钉住按钮，写同一份存储；不在计划里没有。
- 同一个机场在计划里出现两次（起飞 = 落地，或备降重复其一）时，机场详情按第一个角色（起飞）算；
  列表和钉板每个角色一组。
- 钉住按钮的名字是「钉住 {ICAO} {航图名}（{角色}）」，状态由 `aria-pressed` 表达。钉板
  标签的名字是「{ICAO} {航图名}」，自动钉住的接「，自动钉住」。
- 查看器只有一个，`MapStage` 按 `openChart` 渲染，换 `chart` 就重载。位置照 `viewerPlacement`
  （贴面板右边或盖满）。关掉后焦点回到打开它的那个控件，退路同列表。计划重取时、换页前
  （`astro:before-swap`：查看器在 body 下，换页会把它摘掉）它关上。`--chart-viewer-bottom`
  写在 `<html>` 上，Astro 换页会清掉，`MapStage` 在 `astro:after-swap` 补写。

## 导航是一份数据

加一个页面 = 在 `src/lib/nav.ts` 里加一行 + 在四本词典里加两条文案 +
`src/pages/` 下加一个文件。图标轨、手机抽屉和 ⌘K 一起长。

`buildNav(t)` 返回 can-ui 的 `NavItem[]`：五个平铺的链接，按规格的顺序（概览、飞行计划、
航路、机场、设置），没有分组。
`phoneTab: true` 标在概览、飞行计划、航路上。map 外壳没有手机标签栏，这个标记眼下不影响渲染。
`nav.ts` 里写 i18n 的**键**，文案在 `buildNav` 里解析。

⌘K 里别的站的页面来自 can-ui 的 `SITE_PAGES`。本站在那里登记了 `/`、`/flightplan`、
`/route`、`/airports`、`/settings`。改这五个路由之一，先改 can-ui 的
`sitePages.ts`，否则 `check:pages` 红。

页面标题来自 `src/lib/pageTitle.ts`：`<页面> · <siteLabel 的站名>`，根页（`AppLayout` 的 `root`）只显示站名。

## i18n

四种语言：`zh-cn`（默认）、`zh-tw`、`en-us`、`ja-jp`，词典在根目录 `language/`。
cookie 名是 **`NEXT_LOCALE`**，全网共用一个父域，主站上选的语言在这里仍然有效。

`src/lib/i18n.ts` 只有四个 JSON import 和一次 `createSiteI18n` 调用（can-ui）。缺键
回退到 zh-cn。

词典只有一个顶层命名空间 `efb`。外壳文案在 `efb.frame`，键名照 can-ui 的
`CHROME_MESSAGES`（含 `rail.*`、`noAccess.*`、`search.*`）。`src/lib/i18n.test.ts`
检查四本词典都翻齐了 `CHROME_MESSAGES` 的每个键；can-ui 加键时它红。

传进岛屿的是 `getMessages(locale, "efb")` 或 `getMessages(locale, "efb.frame")`，
不是整本词典 —— 岛屿的 props 会原样序列化进每个页面的 HTML。

## 没有占位页面

**这一节以前列着四个，现在一个都没有。** `Placeholder.astro` 连同 `efb.placeholder.*`
一起删了。三条各有各的结局，记下来：

- **航图** —— 做了，是机场详情的一个标签，数据来自 can-db。见〈机场航图（PDF）〉。
- **机场 `/airports`** —— 做了，数据来自 can-db。
- **性能 / 检查单** —— 删了。要机型手册数据、要按机型逐条录入，两样都不存在。

**别用假数据填页面。** 摆着占位数字的仪表盘会被当成坏掉的真页面 —— 飞行员会照着它
做决定。同一条规矩也是**图层为空要说话**的由来，见下。

## 图层没有数据的时候必须说出来

这是踩过的一个坑，而且它会再来。一个按需图层有三种"没东西"，以前只有一种会说话：

1. 请求失败 —— 会说（`console.error` + 退回关）
2. 权限不够（没有 `aipAccess`，每层都 401）—— **不说**，被 `deniedThisSession` 咽掉
3. **取回来是空的** —— **不说**，因为它根本不是错误：200 加一个空数组，
   `toAirwayLines` 得到 0 个要素，一路顺畅地画出一张空图
4. **请求失败** 现在除了退回关，还会在地图上留一条带「重试」的提示（`useLayerNotice`
   的 `failures`，按失败先后，几层同时失败各留一条：实时和降水由 `MapModeBar.vue` 画在
   模式条下面，其余由 `MapToolbar.vue` 画在图层菜单里那一层下面）。退回关的规矩不变 ——
   开关要说真话；提示
   是为了让人知道**为什么**关了，而不是只在控制台里留一行。

第 3 种正是线上真实发生过的：can-db 的航段 `level` 一列全是默认值，高空视图因此返
回 0 条（那个仓库的 TODO 里有整节）。而这个站的航路图层**默认是开的**
（`lib/mapPrefs.ts` 的 `DEFAULT_PREFS`）—— 于是打开航图，一条航路都没有，控制台一
个字都没有，看起来像**地图坏了**而不是**这一层没有数据**。（现在高低空一起取，见
〈航图样式〉。）

**只有导航台说「空」。** 航路网和空域按视野分块取，一片视野里没有（比如海上、境外）
不说明库里没有；大洋航迹整份取，空着就是当时没有发布。这几层取回来是空的时候什么都
不提示，失败和权限照常说话。

失败、权限和导航台的「空」走 `components/map/useLayerNotice.ts` 里的 `notices`（文案在
`map.emptyLayer.navaids` 和 `map.denied`），每层一行，由 `MapStage.vue` 画在模式条下面居中。两条规矩：

- **"空"不是"错"，所以不退回关。** 人确实点了那一层，开关就该留在那儿；退回关会
  让人以为自己没点上。失败才退回关。
- **权限那条压过按层的提示**：它一旦成立就只剩它，每一层都会因为同一个原因空着，而把"这一
  层没有数据"摆在最前面会让人以为换一层就好了。

### 一条通用判据：**别把「失败」画成「没有」**

上面那条不是地图特有的，它在这个站里已经出现过四次，每次都长得不一样：

| 地方            | 失败时显示的           | 为什么是假话                                                     |
| --------------- | ---------------------- | ---------------------------------------------------------------- |
| 地图图层        | 一张空图，不作声       | 看起来像这一带没有航路                                           |
| 概览的飞行计划  | 「还没有提交飞行计划」 | 他可能交了，只是没读上 —— 而按钮还写着「去提交」，在劝他再交一份 |
| 设置的 SimBrief | 「未绑定」加一个输入框 | 他可能绑着，会以为掉了、再绑一次                                 |
| 概览的 METAR    | 「暂无报文」           | 可能只是没读上；现在说「没能读取」并给重试                       |

第二、三、四条比第一条**更贵**：图上少一层线是看得出来的，而「你没有计划」是一句
读起来完全正常的话，人会照着它做决定。

判据：**一个「什么都没有」的界面，必须能回答"是真的没有，还是没问到"。** 两种情形
要么各说一句话，要么至少别用只对其中一种成立的措辞。写 `if (!result.ok) return;`
之前，先看一眼它落进哪个分支去。

**这条判据在岛屿里落到一个类型上。** 每个岛屿的请求都收进 `lib/requestState.ts` 的
`RequestState<T>`：`loading` / `data` / `empty` / `error`（可带 `failure`）/
`forbidden`，用 `fromApiResult`（can-api）或 `fromDbResponse`（can-db）归类，渲
染统一交给 `StateCard`。can-api 的失败一律是 `error`；can-db 的 401/403 是
`forbidden` —— 说的是没有权限，不是故障，判定只有一处：`isForbiddenStatus`。
`empty` 只在读到了、确实没有时用，读失败落进这里就是上面那句假话。Dashboard、
FlightPlan、Airports、AirportDetail、AirportCharts、ProcedurePicker、RouteGenerator、
`routePreview` 都走这条路，没有第二种画法。

## 还没做的事（按该做的顺序）

1. ~~**上线**~~ —— **已经上线了。** `efb.ceruleanavi.net` 解析、`/healthz` 回
   200、根路径按预期 302 去主站登录页。这一条以前写着"至今不解析"，是旧的。
2. ~~**品牌资源**~~ —— **做完了。** `public/` 里是网络统一的三张 PNG 图标
   （`favicon-32.png`、`apple-touch-icon.png`、`icon-512.png`），和 can-web、
   can-radar 是同一批文件，`BaseLayout.astro` 已引用。
3. ~~**登录后跳回 EFB**~~ —— **做完了。** can-web 那边加了显式白名单，这个域在
   名单上；`signInUrl(returnTo)` 会带上 callbackUrl。线上未登录访问根路径已经能
   看到它。见上面那一段。
4. **METAR 解码**。现在只显示原文，那是刻意的（`Dashboard.vue` 的天气卡片只摆原
   文）。真要做，它该是一个带测试的独立模块，不是组件里的一段正则。

## VFR 地面瓦片

- 生成：`scripts/build-vfr-tiles/build.sh`（全范围，数小时）、`--region`（中国大陆、台湾、日本、韩国、朝鲜，73–146E / 15–54N）或 `--sample`（台湾，几分钟）。工具全经 nix。
  产物在 `.temp/vfr-tiles/<YYYYMMDD>/`：`vfr-ground.pmtiles`（OSM，z0–11）、`vfr-dem.pmtiles`
  （Copernicus GLO-90，terrarium PNG，z0–9）、`manifest.json`。
- 图层名和 `kind` 取值写在 `scripts/build-vfr-tiles/ground.yml`，和 `chartStyle.ts` 的 `vfr-*` 图层一一对应，
  改一边就改另一边。
- 上传：`R2_ACCESS_KEY_ID=… R2_SECRET_ACCESS_KEY=… scripts/build-vfr-tiles/upload.sh <版本>`（rclone 经 nix，
  走 R2 的 S3 API，凭据只在环境变量里）。传进 R2 桶 `can-efb-tiles/<版本>/`，桶里已有这个版本就停，
  传完核对远端大小。再改 `deploy/k8s.yaml` 的 `VFR_TILES_VERSION`，推到 main。
- 服务：Worker `can-efb-tiles`（`workers/tiles/`，`wrangler.toml` 里是路由 `efb.ceruleanavi.net/tiles/*` 和
  R2 绑定 `TILES`）。规则在 `workers/tiles/src/tiles.ts`，地址解析在 `request.ts`，测试跟着 `bun test` 跑，
  类型检查是 `bun run typecheck` 的最后一步（`tsc -p workers/tiles`）。
- 部署：`.github/workflows/deploy.yml` 的 `tiles` 任务，push 到 main 过了 check 就
  `bunx wrangler deploy --config workers/tiles/wrangler.toml`。要仓库 secret `CLOUDFLARE_API_TOKEN`
  （能改这个账号的 Workers 脚本、`ceruleanavi.net` 的 Workers 路由、读 R2）。
- 缓存和额度：Worker 在 Cloudflare 缓存之前运行，不需要 Cache Rule；它自己按 URL 缓存每块瓦片。
  Free 套餐下每个瓦片请求都算一次 Worker 调用（命中 Cache API 的也算），每天 10 万次封顶。
- 本地看：瓦片不在本地 dev 服务器上。`bunx wrangler dev --config workers/tiles/wrangler.toml --remote`
  对着 R2 起 Worker。
- 署名：VFR 图上挂 OSM 和 Copernicus（`VFR_ATTRIBUTION`），是许可条款。

## 命令

```bash
bun install
bun run dev          # :4324；后台跑用 bunx astro dev --background
bun run lint         # format:check + astro check + vue-tsc + check:i18n + check:style + bun test，CI 的门就是这个
bun run test         # 只跑测试
bun run check:i18n   # 查 t("…") 的键在不在词典里，以及四本词典对不对得齐
bun run check:style  # 两套主题的地图样式过 MapLibre 校验器
bun run check:pages  # can-ui 的 SITE_PAGES 里登记的本站路由都在 src/pages 下（CI 一步）
bun run build
PUBLIC_ORIGIN=http://localhost:4324 bun run preview   # 预览构建产物；构建时有 .env 可以省前缀
```

**这个站有测试，都在 `src/lib/*.test.ts`、`src/server/*.test.ts`、`src/components/map/*.test.ts`
和 `workers/tiles/src/*.test.ts`**（`bun test`，
零新依赖，只多一个 `@types/bun` 让 `astro check` 认得 `bun:test`）。第一个是
`src/lib/atc.test.ts`，下面拿它说明判据。

从前这里写着"没有测试"，那句话对**大部分**代码仍然成立：外壳和页面错了当场看得
见，给它们写测试买不到什么。破例的是 `lib/atc.ts` 里那几条 —— 它们**错了看不出
来**：

- `parseFeedTime` 把时间读偏一个时区，算出来仍然是一个像模像样的时长（在东八区
  多八小时）。屏幕上没有任何异样，can-radar 就是这么踩过来的。
- 席位顺序错了只是"排得有点怪"，而它其实是一架飞机依次要联系的顺序。
- `atisLetter` 认错一个字母，就是让人按着上一份天气做决定。

判据因此不是"重要的代码要测"，而是**"错了会不会被屏幕出卖"**：不会的那些才值得
钉一颗钉子。护栏本身验过 —— 把 `parseFeedTime` 换成 `new Date()` 那种天真写法，
这组测试当场变红（东京时区下 `12:34` 被读成 `03:34Z`）。

**留意 Bun 的模块缓存**：紧接着改完源码就跑 `bun test`，有时会拿到上一份已转译的
模块，于是"改坏了却仍然全绿"。要确认一次改动的效果，隔一次命令再跑，或者直接
`bun -e 'import("./src/lib/atc.ts").then(…)'` 把值打出来看。

### `check:i18n`：删一页时最容易漏的那一半

`scripts/check-i18n-keys.mjs` 查每个 `t("…")` 的键在 `language/zh-cn.json` 里是不
是真的存在。

**它守的是一个不报错的故障。** 翻译器查不到键时**回退成显示键名本身** —— 那个回
退本身没问题，但屏幕上会出现 `logbook.stats.flights` 这样一串东西，而它**看起来像
一个真的标签**：排版正常、旁边还有一个真的数字，四种语言下都是同一串英文。类型检
查看不见（键是字符串），构建看不见，只有人打开那一页才看得见。

概览页底下那两块统计就是这么来的：删飞行日志那一页时，词典里的 `logbook` 命名空间
跟着删了，**模板却没有**。

它只认**字面量**的键，拼出来的（`t(\`nav.${key}\`)`）查不了 —— 强行查会逼着大家把
动态键写成一长串 if。所以它的承诺是"写死的键不会挂"，不是"所有键都不会挂"。

**它还查四本词典的键对不对得齐。** `createSiteI18n` 缺键时回退到 zh-cn，所以漏翻的
键在英文、繁体、日文页面上显示中文。中文用户看不到，没人会报。这道闸让它在提交前
就红。多出来的键也报：那多半是改键名时漏改了一本。

**本地开发先 `cp .env.example .env`。** Astro 只把 `.env` 里 `PUBLIC_` 开头的变量交给
代码（`import.meta.env`），构建时写进产物；`CAN_API_ORIGIN` 这类不带前缀的名字只从进程
环境变量读。

**`PUBLIC_ORIGIN` 不能省。** 写操作要比对 Origin 头，比对的
对象是 `lib/config.ts` 里的 `origin()`，它兜底成 `https://efb.ceruleanavi.net` ——
在 localhost 上预览而不覆盖它，浏览器发出的每一个 POST / DELETE 都会被本站的反
代挡成 **403**。命令行写请求同样必须携带与 `PUBLIC_ORIGIN` 完全匹配的 Origin
头；缺失、`null` 或其他源均拒绝。`bun run dev` 使用同一个 `origin()`，本地开发
与预览都必须显式配置对应地址。

**本地开发有一件事要先知道：整站要登录，而登录态来自 can-api 签在
`.ceruleanavi.net` 上的 cookie。** 所以在 `localhost` 上打开任何页面都会 302 到
`https://ceruleanavi.net/signin` —— 那是**正确行为**，不是配置坏了。要真正看到页
面，得让浏览器带着一个 can-api 认的会话 cookie 访问这个实例（例如把本地实例挂
在一个 `*.ceruleanavi.net` 的名字下，或者本地起一套 can-api）。

**不要为此加一个「开发模式假登录」开关。** 整个网络有一条明写的规矩：任何地方
都不设绕过账号（`../CLAUDE.md`，can-api 那边还有测试盯着这件事）。

不需要登录也能验证的两处：`/healthz` 回 200，`/api/v1/metar?icao=ZBAA` 会经由
本站反代拿到真实报文。

`astro check` **只看 .astro 和 .ts**，Vue SFC 里写什么它都报 0 错误 —— 而这个站
的外壳整个是 Vue。所以 `typecheck` 是两步：`astro check` 加
`scripts/typecheck-vue.mjs`（vue-tsc）。别只跑前者。

后台开发服务器用 `astro dev stop` / `status` / `logs` 管理；`astro preview` 也
会自己转到后台，对应 `astro preview stop` / `status` / `logs`。
