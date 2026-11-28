# MC 一键开服

本地运行的 Minecraft 开服面板。双击一个文件，浏览器里点几下，服务器就起来了 —— 不用敲命令、不用手改 `server.properties`、不用自己去官网找核心。

界面遵循 [DESIGN (1).md](../../Users/lx/Downloads/DESIGN%20(1).md) 里那套 Vercel 风格的设计语言：近白画布、墨黑主色、灰度阶梯、堆叠阴影、hero 尺度的多色 mesh 渐变，以及只在技术标签上出现的等宽字体。

## 界面

| 启动台 | 控制台 |
| --- | --- |
| ![启动台](docs/screenshots/01-dashboard.png) | ![控制台](docs/screenshots/02-console.png) |

| 服务器配置 | 插件 / Mod |
| --- | --- |
| ![服务器配置](docs/screenshots/03-properties.png) | ![插件](docs/screenshots/04-plugins.png) |

| 插件市场 | 新建向导 |
| --- | --- |
| ![插件市场](docs/screenshots/05-market.png) | ![新建向导](docs/screenshots/07-create-wizard.png) |

**联机页**：自动诊断你的宽带类型，能直连就一键开端口，不能就告诉你原因并给出下一步。

![联机](docs/screenshots/09-connect.png)

---

## 快速开始

```
双击  启动.bat
```

面板会自动选一个空闲端口并打开浏览器（默认 <http://127.0.0.1:25580>）。

**前提条件**

| 依赖 | 版本 | 说明 |
| --- | --- | --- |
| Node.js | ≥ 18 | 面板运行时。启动脚本会检测，缺失时给出下载链接 |
| JDK | 21（推荐） | 运行服务器本体。低于所需版本时面板会提示 |

面板本身**零第三方依赖**，不需要 `npm install`。

---

## 能做什么

### 真开服，不是演示

- **六种核心**：Paper、Purpur、Vanilla、Fabric、Forge、NeoForge，外加 Velocity / Waterfall 群组代理。
- **版本列表来自官方源**：PaperMC `fill.papermc.io/v3`、Mojang version manifest、PurpurMC API、Fabric Meta、Forge Maven。构建号可选，默认最新（Forge 默认选官方标记的 `recommended`）。
- **下载校验**：Paper 走 SHA-256，Purpur 走 MD5；下载失败或校验不过不会留下半截 jar。已下载的核心会进 `data/cache/`，重复创建同版本秒完成。
- **自动收尾**：写入 `eula.txt`、生成完整的 `server.properties`、建好 `plugins/` 或 `mods/` 目录，然后直接启动。
- **进程管理**：优雅停止（发 `stop` 并等待世界保存，45 秒超时后强杀）、强制结束（`taskkill /T /F`，带二次确认）。
- **Java 自动匹配**：扫描 `JAVA_HOME`、PATH、`Program Files` 下的 Adoptium / Microsoft / Zulu / Corretto / GraalVM 等目录，按版本需求挑**合适的**那个 —— 注意不是「挑最高版本」，见下面「Java 版本是双向的坑」。

### Forge / NeoForge

这两个跟其他核心不一样：**它们不是「一个能直接跑的 jar」**，而是一个安装器。面板的处理：

1. 下载官方 installer（`forge-<mc>-<loader>-installer.jar`，约 6 MB）
2. 跑 `java -jar installer --installServer`，把原版服务端、Forge 库、启动参数全部铺进实例目录
3. 探测启动入口并记进实例记录，之后每次启动直接用它

启动方式随版本分两种，面板会自动识别：

| 版本 | 产物 | 启动方式 |
| --- | --- | --- |
| 1.17 及以后 | `libraries/net/minecraftforge/forge/<mc>-<loader>/win_args.txt` | `java <参数> @win_args.txt nogui` |
| 1.16.5 及更早 | `forge-<mc>-<loader>.jar`（universal jar） | `java <参数> -jar forge-....jar nogui` |

实测：1.20.1 安装 44 秒、1.16.5 安装 139 秒（首次要拉原版和依赖库），之后启动都在 25 秒内。

> **NeoForge 的官方仓库（maven.neoforged.net）在国内会被 TLS 层重置** —— 实测 5/5 次全部 `ECONNRESET`，curl 也报 `(35) Recv failure: Connection was reset`。面板不会让你对着转圈的加载中发呆，而是直接说明是网络问题并建议改用 Forge。有代理的话可以正常用。

### Java 版本是双向的坑

大多数启动器只做「Java 版本 ≥ 需求」，但老版本是**有上限**的：

```
Forge / Paper 1.12.2  →  必须 Java 8
Forge 1.16.5          →  必须 Java 8（Paper 1.16.5 可以 11）
Forge 1.17            →  Java 16+
Forge 1.18–1.20.4     →  Java 17+
Forge 1.21+           →  Java 21+
```

拿 Java 21 去启动 1.16.5 的 Forge，报的是：

```
IllegalAccessError: class cpw.mods.modlauncher.SecureJarHandler
cannot access class sun.security...
```

所以面板的 Java 需求是**区间**而不是下限，并且本机缺少时会**自动补一个**：从南京大学 / 清华 TUNA 镜像下载 Eclipse Temurin 的 JRE（38 MB，实测南京大学镜像 7 MB/s，十秒左右）放进 `data/jre/`，不污染系统环境，也可以在「面板设置」里关掉。

> 为什么用国内镜像：Adoptium 官方会 302 到 GitHub Release，实测国内只有 ~120 KB/s（38 MB 要下五分钟）；南京大学镜像能到 7 MB/s，差了 60 倍。

### 控制台

- SSE 实时推送，不是轮询。日志带 ANSI 剥离、按 `WARN` / `ERROR` / `stderr` 着色。
- 自动解析 `Done (12.3s)!` 判定「就绪」、解析 `joined the game` / `left the game` 维护在线玩家列表。
- 指令输入框带历史上翻（↑），发送后立刻回显为 `> 命令`。
- 右侧快捷指令：`list`、`save-all`、`say`、`time set day`、`weather clear`、`whitelist reload`。

### 配置

`server.properties` 被整理成 5 个分组、38 个字段的中文界面，每项都带说明。布尔值是开关，枚举是下拉，端口和内存是数字输入。写盘时非 ASCII 字符转成 `\uXXXX`，所以中文 MOTD 在 Java 侧读得完全正确。

### 插件 / Mod

接的是 Modrinth 实时索引。搜索时会按当前实例的平台（bukkit / fabric / velocity）和游戏版本自动加 facet 过滤，安装时自动挑主文件落到 `plugins/` 或 `mods/`，带 SHA-256 校验。已安装列表支持停用（改名为 `.disabled`）和删除。

### 文件与备份

- 内置文件浏览器 + 文本编辑器，能编辑 `.properties` / `.yml` / `.json` / `.txt` / `.log` 等。
- 一键备份：打包整个世界目录（跳过 `logs/`），输出 zip 到 `data/backups/`，可下载可删除，最多保留 20 份。

### 其它

- **多实例**：每台服务器独立端口、独立内存、独立 Java 与 JVM 参数。
- **端口占用检测**：建服时直接拦下来，并告诉你是谁占的（进程名 + PID）。
- **单实例锁**：重复双击 `启动.bat` 不会开出第二个面板 —— 会把浏览器指向已经在跑的那个。
- **状态核对**：面板异常退出后留下的孤儿 java 进程会被识别成「外部运行中」，不会被误报成「已停止」。
- **路径穿越防护**：所有文件接口都过 `safeJoin`，`../../` 一律拒绝。
- **优雅退出**：Ctrl+C 时先逐个 `stop` 所有运行中的服务器，最多等 20 秒。

---

## 界面主题（浅色 / 深色）

顶栏右侧是三态开关：**浅色 / 深色 / 跟随系统**，默认跟随系统。

- **选择会被记住**，下次打开还是它。
- **切换是即时的**，不用刷新页面。
- **不会闪白**：`index.html` 里一段内联脚本在样式表之前就定好 `data-theme`，所以深色下打开面板，首帧就是深色。

实现方式不是给每个组件写一套深色样式，而是**同一套语义令牌换一组值**：

```
:root                     → 浅色基准
:root[data-theme="dark"]  → 深色
@media (prefers-color-scheme: dark) + :root:not([data-theme="light"]) → 跟随系统
```

组件只引用 `--canvas` / `--ink` / `--body` / `--hairline` / `--e1…--e5` 这类语义令牌，CSS 里不出现字面色值（全库只剩 `index.html` 里两个 `theme-color` 元信息），所以两套主题天然对齐，不会漏掉某个角落。几处需要特别处理的地方：

| 情况 | 处理 |
| --- | --- |
| `--primary` 是「主色填充」 | 浅色下是墨黑，深色下翻转为**近白**，主按钮、图标块、步骤圆点自动跟着反转 |
| 控制台、联机地址牌是**常暗面** | 不跟随 `--primary` 翻转，改用独立的 `--term-*` 一组令牌，两套主题下都保持暗色 |
| 发丝环与阴影 | 浅色用黑色低透明度内环；深色改成**白色**内环 + 更深的投影，否则卡片边界会消失 |
| 系统偏好变化 | 只在「跟随系统」模式下响应，手动选过浅色/深色就不被系统带跑 |

深色模式下的所有文字都实算过 WCAG 对比度（脚本见下面「自检」），最低 5.1:1，没有靠肉眼看。

---

## 官方文档

侧栏「官方文档」，或顶栏那个书本图标 —— 面板内置的完整说明书，**离线可用**。

- **11 个专题、70 条问答、133 处交叉引用**：上手、开服、核心与版本、Java、配置与存档、控制台、备份与文件、插件 / Mod、联机、面板与数据、报错对照。
- **全文搜索**（`Ctrl + K` 聚焦）：问题、别名、正文、代码块、表格一起搜，多词是「与」关系，命中词高亮并给出上下文片段。回车直接进第一条结果。
- **报错对照表**：面板界面上真正会出现的报错原文逐条对应原因和处理，比如「端口已被占用」、`IllegalAccessError`、`Cannot access class sun.security`、`invalid configuration in upstream client`。
- **可分享的深链**：展开任意一条，地址栏会同步成 `#/docs/errors/d1`，发给别人能直接落到同一条。
- **相关问答互跳**：每条底部有「相关」按钮，点了自动滚过去并高亮。

写文档时是**按面板真实实现核对的**，不是泛泛而谈：Java 版本区间、20 份备份上限、45 秒优雅停止超时、南京大学镜像优先、Forge 两种启动产物、隧道报错翻译表，都和 `server/` 下的代码对齐。`scripts/docs-check.mjs` 会校验所有交叉引用可解析，避免留下点不动的死链。

---

## AI 助手（自带 API Key）

「AI 助手」页可以接入**你自己的大模型 API**，然后用一句话让 AI 直接操作面板。

它不是一个只会聊天的对话框 —— AI 通过 **26 个工具**动手办事：

| 类别 | 能做什么 |
| --- | --- |
| 开服 | 新建、启动、优雅停止、重启、改 `server.properties`、执行控制台指令 |
| 联机 | 看状态、跑网络诊断、开启/关闭端口映射、设置自动联机 |
| 隧道 | 启动和停止内网穿透（playit / 自建 frps 等） |
| 排查 | 读控制台日志、看服务器和系统状态，定位启动失败和卡顿 |
| 插件 | 在 Modrinth 上搜索并安装 |
| 文件与备份 | 浏览读写实例文件、创建备份 |

典型用法：**「帮我把朋友联机这台开到公网上」**、**「为什么服务器一直起不来」**、**「给服务器加个领地插件」**。

### 接哪些服务

对接的是 **OpenAI 兼容的 `/chat/completions` 协议**，所以一家适配全都通：

DeepSeek、通义千问、智谱 GLM、Kimi、硅基流动、OpenAI，以及**本地 Ollama**（不需要 Key）。任意其它兼容接口选「自定义」填地址和模型名即可。

配置只要三步：选服务商 → 粘 Key → 点「测试连接」。服务地址和模型名都有预设默认值。

### 三个设计上的取舍

**密钥只在本机，且永远不回传。** 存在 `data/ai.json`，接口只返回 `sk-••••••••7890` 这种打码形式。面板只监听 `127.0.0.1`，除了你自己选的那家服务商，Key 不会发给任何第三方。

**危险操作要你点头。** 删服务器、强制结束进程这类不可逆的操作，AI 发起后会弹确认卡写明「要做什么」，点「允许执行」才真的跑。而且**批准这件事由服务端校验**，模型没法自己给自己批准 —— 它连待确认的调用都拿不到。工具是白名单，碰不到任意 shell。

**每一步都看得见。** 每次调用都显示成一行「查看联机状态 → 地址 101.206...:25575」，点开能看到完整参数和返回结果。不是黑盒执行完只给你一句「好了」。

### 零依赖实现

没有引入任何 SDK，就是原生 `fetch` 发 OpenAI 格式的 JSON，自己实现 tool-calling 循环：调模型 → 有 `tool_calls` 就执行 → 结果回灌 → 再调，直到模型给出最终回答。`maxSteps` 兜底（默认 8），防止模型在循环里打转。

---

## 联机（内网穿透）

「联机」标签页负责回答一个问题：**朋友怎么连进来**。它会先诊断你的宽带类型，再决定走哪条路。

### 三条路径

| 你的网络 | 面板怎么做 |
| --- | --- |
| 有独立公网 IP + 路由器开着 UPnP | **自动端口映射**，点一下就通。免费、满速、不经过任何第三方 |
| 有独立公网 IP，但没有 UPnP | 给出路由器管理页地址，引导手动做一次映射 |
| 运营商做了 NAT（CGNAT，或公网 IP 其实是地址池） | 端口映射从原理上就不可能通，只能走**隧道** |

### UPnP 是怎么实现的

纯 Node，零依赖，三步：

1. **SSDP 组播发现**：向 `239.255.255.250:1900` 发 `M-SEARCH`，拿回网关的设备描述地址
2. **解析设备描述 XML**：找到 `WANIPConnection` / `WANPPPConnection` 服务，取出 `controlURL`
3. **SOAP 调用**：`AddPortMapping` 建映射、`GetSpecificPortMappingEntry` 回读确认、`DeletePortMapping` 清理

建完映射后**必须**做一次**公网可达性验证** —— 因为「SOAP 返回成功」和「外面真的连得上」是两件事。验证走多个境外/境内检测节点，任何一个连通即判定可达。

### 联机页怎么设计的

页面只回答一个问题：**「把哪个地址发给朋友」**。所以主卡第一优先就是把能用的地址摆出来，配一个复制按钮；没开好之前，整页只留**一个**主按钮（一键开启联机），其余全部收起来：

| 内容 | 什么时候出现 |
| --- | --- |
| 发给朋友的地址（暗底大字号 + 复制） | 已经验证可连时 |
| 一键开启联机 | 还没开、且服务器在跑 |
| 同一个 WiFi 的地址 | 一直在（同网段的朋友根本不需要联机） |
| 网络诊断结论 / 处理步骤 / 检测节点 | 收进「连接详情」，而且**有内容才出现** —— 一切正常时页面是干净的 |
| 隧道 | 面板判定端口映射走不通时自动出现；否则收成一行「换用隧道试试」的入口 |

### 隧道

已经能连上时不会向你推销隧道；需要它时，它也只让你做一件事：选服务商 → 填几个字段 → 点连接。

**选择方式按「配置难度」排，默认是最简单的那个：**

| 服务商 | 你要填几个字段 |
| --- | --- |
| playit.gg（**默认**） | 1 个 —— 从 playit 网站复制的 Secret Key。免实名 |
| ChmlFrp | 4 个 —— 面板用标准 frp 自动配 |
| 自建 frps | 4 个 —— 你的服务器地址 / 端口 / 密钥 / 公网端口 |
| 已有客户端 | 3 个 —— exe 路径 + 启动参数 + 公网地址 |

**只显示你选中那个服务商的表单。** 改版前是九宫格 + 所有服务商的字段一起铺开（最多 8 个输入框同时可见），用户根本不知道该填哪几个；现在屏幕上最多 4 个，默认 1 个。

樱花 frp 和 OpenFrp 归到一行「需要自己准备客户端 exe 的服务商」折叠区里 —— 它们要你先去服务商网站下载专用客户端，属于最费事的一类，不该和开箱即用的选项并列。

客户端的原始输出默认不显示，失败后才有「看原始输出」的入口。

背后仍然保留全部能力：**自动下载客户端**（frp v0.71.0 / playit v1.0.10，自动选能跑通的 GitHub 镜像）、**自动生成配置**（官方 frp TOML 格式）、**进程接管**、**从日志里解析分配到的公网地址**。

#### 一个必须知道的现实

**不是所有「frp 服务商」都能用官方 frpc 连上。** 国内不少服务商（樱花 frp 是典型）用的是自家改造的客户端和私有协议，官方 frpc 连过去会在登录阶段被直接拒绝。实测樱花节点报的是：

```
connect to server error: invalid configuration in upstream client,
make sure token and user was set correctly
```

加 `user`、加 `metadatas.token`、开关 TLS、一共试了 5 种配置组合，全都无效 —— 因为它压根不是标准 frp 的登录流程。

所以面板里这些服务商标成了 **「专用客户端」**：需要你去他们面板下载他们自己的客户端，把 exe 路径和启动参数填进「已有客户端」模式，面板负责跑起来、接管日志、显示状态。

真正**能全自动配置**的只有两种：
- **自建 frps**（自己的云服务器，100% 标准 frp）
- **playit.gg**（有自己的无头模式，面板能全自动跑通）

#### 错误不再是英文天书

客户端失败时会翻译成人话 + 下一步：

| 客户端原话 | 面板显示 |
| --- | --- |
| `session shutdown` | 节点不支持加密连接 → **自动改用不加密重试一次** |
| `invalid configuration in upstream client` | 节点拒绝了登录 → 提示可能是改造版服务端，引导切到「已有客户端」 |
| `token in login doesn't match` | 密钥不对 → 回面板重新复制 |
| `connection refused` / `i/o timeout` | 节点拒绝连接 / 连不上节点 → 核对地址端口 |

失败时还会顺手把日志里的 ANSI 颜色码洗掉（之前会把 `[0m` 这种残渣漏到界面上），完整客户端输出收在「客户端原始输出」折叠区里。

> 隧道需要你在服务商那儿注册一个免费账号（国内服务商要求实名认证），这一步面板替代不了。注册一次，之后把密钥填进面板，其余全自动。

---

## 目录结构

```
mc一键开服/
├─ 启动.bat / start.bat      一键启动
├─ package.json
├─ server/                   后端（零依赖，纯 Node 内置模块）
│  ├─ index.js               HTTP 服务、静态资源、单实例锁、优雅退出
│  ├─ api.js                 REST 路由 + SSE
│  ├─ ai.js                  AI 助手：工具声明、tool-calling 循环、密钥存储
│  ├─ instance.js            实例生命周期、进程、日志解析、备份
│  ├─ connectivity.js        联机编排：诊断 → 映射 → 验证 → 持久化
│  ├─ upnp.js                UPnP IGD（SSDP + SOAP），零依赖
│  ├─ reachcheck.js          公网可达性验证（多节点交叉确认）
│  ├─ tunnel.js              隧道管理（下载客户端、生成配置、起进程、解析地址）
│  ├─ sources.js             各核心的版本/构建/下载地址解析
│  ├─ modrinth.js            插件搜索与安装
│  ├─ java.js                JVM 扫描与版本需求映射（区间，不是简单下限）
│  ├─ jre.js                按需下载 JRE（国内镜像优先）
│  ├─ properties.js          server.properties 解析/序列化
│  ├─ download.js            带进度、校验、超时与镜像回退的流式下载
│  ├─ store.js               registry.json 原子读写
│  ├─ lock.js                单实例锁
│  ├─ bus.js                 进程内事件总线
│  └─ paths.js               路径与穿越防护
├─ web/                      前端（原生 ES 模块，无构建步骤）
│  ├─ index.html             内联主题引导脚本（防首帧闪白）
│  ├─ css/tokens.css         设计令牌 + 浅色/深色两套语义层
│  ├─ css/app.css            组件样式（只引用语义令牌，无字面色值）
│  └─ js/
│     ├─ app.js              路由与应用外壳
│     ├─ theme.js            三态主题（浅色 / 深色 / 跟随系统）
│     ├─ state.js            全局状态 + SSE 订阅
│     ├─ api.js              fetch 封装
│     ├─ ui.js               hyperscript、图标、Toast、Modal
│     ├─ docs-content.js     官方文档内容（纯数据 + 交叉引用别名表）
│     └─ views/              dashboard / create / instance / market / settings / docs / ai
├─ scripts/
│  ├─ e2e.mjs                端到端自检
│  ├─ ai-e2e.mjs             AI 循环自检（用假模型，不消耗真实 API）
│  ├─ ai-ui-check.mjs        AI 页面浏览器实测（含危险操作确认流程）
│  ├─ docs-check.mjs         文档内容自检：交叉引用是否有死链
│  ├─ connect-check.mjs      联机页运行时检查
│  ├─ theme-shots.mjs        主题与文档页的浏览器实测（16 项断言）
│  ├─ theme-contrast.mjs     两套主题的 WCAG 对比度实算
│  └─ layout-check.mjs       布局几何自检（主题 × 尺寸 × 路由）
├─ scripts/e2e.mjs           端到端自检
└─ data/                     运行时生成
   ├─ registry.json          实例注册表
   ├─ servers/<id>/          每台服务器的完整目录
   ├─ cache/                 下载过的核心缓存
   └─ backups/               zip 备份
```

---

## 自检

面板跑起来之后：

```bash
node scripts/e2e.mjs                 # Paper：真实下载核心 → 启动 → 等 Done → 发指令 → 备份 → 停止
node scripts/forge-e2e.mjs           # Forge 1.20.1：含安装器 → 启动 → forge tps → 停止
node scripts/forge-legacy-e2e.mjs http://127.0.0.1:25580 1.16.5   # 老版本 Forge + 自动补 Java 8
node scripts/connect-e2e.mjs         # 联机全流程：诊断 → 开启映射 → 验证 → 关闭
node scripts/tunnel-test.mjs         # 隧道生命周期（用假客户端，不需要服务商账号）
node scripts/diag-test.mjs           # 客户端报错翻译
node scripts/net-probe.mjs           # 只读网络体检：公网 IP、CGNAT、IPv6、UPnP
node scripts/upnp-test.mjs           # 实测路由器：发现 → 建映射 → 回读 → 删除
node scripts/asia-reach-test.mjs     # 从亚洲多个节点验证端口是否真的对外开放
```

主题与文档相关的三项（不需要真的开服，面板跑着就行）：

```bash
node scripts/ai-e2e.mjs                        # AI 的 tool-calling 循环（起假模型，不花钱）
node scripts/ai-ui-check.mjs                   # AI 页面：发消息 / 工具轨迹 / 危险操作确认 / 深浅色
node scripts/docs-check.mjs                    # 文档交叉引用是否有死链（76 条问答 / 146 处引用）
node scripts/theme-shots.mjs                   # 浏览器实测主题切换、记忆、防闪白、文档搜索与深链
node scripts/theme-contrast.mjs                # 实算两套主题的 WCAG 对比度，低于 4.5:1 直接报错
node scripts/layout-check.mjs                  # 布局几何：横向溢出、文字被裁、可点区域过小
node scripts/connect-check.mjs                 # 联机页：隧道入口、服务商收敛、无 JS 报错
```

`e2e.mjs` 和 `connect-e2e.mjs` 会真的改路由器配置，但都在结束时清理干净。
`tunnel-test.mjs` 用 `scripts/fake-tunnel-client.mjs` 冒充客户端，完全离线可跑。

---

## 设计实现说明

| 设计语言要素 | 落地方式 |
| --- | --- |
| mesh 渐变只在 hero 尺度 | `.hero__mesh` 六段 radial-gradient 模糊叠加，只在启动台和市场页顶部；侧栏与卡片里只把品牌色当纯色点用 |
| 堆叠阴影 + inset 发丝环 | `--e1`…`--e5` 五级，全部由多个小偏移叠出来，从不使用单层重投影 |
| 营销级 pill vs 应用级方角 | hero 的「一键开服」用 `--r-pill`（100px）；应用内的按钮统一 `--r-sm`（6px），同一屏不混用两套尺度 |
| 等宽字体只做技术层 | 眼睛标签、端口、版本号、路径、控制台用 JetBrains Mono；正文与标题一律 Inter |
| 标题句首大写 + 负字距 | hero 48px / `-2.4px`，区块标题 32px / `-1.28px`，卡片标题 24px / `-0.96px` |
| 极性翻转暗带 | 控制台用 `--term` 做整块暗面，是页面里唯一的大面积深色；两套主题下都保持暗色 |
| 层级阶梯 | `--canvas` 卡片 → `--canvas-soft` 页面底 → `--canvas-soft-2` 内嵌区 → `--term` 暗带 |
| 主题一致性 | 浅色是基准，深色只换令牌值；组件样式里没有字面色值，所以不存在「忘了适配某个角落」 |

字号、间距、圆角、阴影全部取自 `tokens.css`，没有散落的魔法数字。

---

## 常见问题

**面板打不开 / 端口被占用**
换个端口：`启动.bat 25999`。

**启动时提示 Java 版本不够**
装 [Eclipse Temurin 21](https://adoptium.net/)，然后到「面板设置 → 重新检测 Java」。

**服务器卡在启动中**
看控制台最后几行。多半是：端口冲突、`server.properties` 里某处写错、或者 Mod 不兼容。到「服务器配置」页把可疑项改回去即可。

**朋友连不进来**
先看「联机」页的诊断结论，它会直接告诉你原因。常见情况：
- 同一局域网 → 发内网 IP（页面上一键复制）
- 有公网 IP → 点「开启联机」，面板自动开端口并验证
- 运营商 NAT / 双重 NAT → 按诊断里的步骤做，或者用隧道

**诊断说「家里有两层路由器」**
说明光猫（或上级路由）也在做 NAT，面板只能配置内网那层。按页面提示去外层设备设一次 DMZ，然后点「重新检测」。

**换了网络 / 换了路由器之后连不上**
面板会比对保存的内网地址和当前内网地址，不一致时直接提示「网线换了，端口映射还是旧的」，点一下就用新地址重新开。重新开启时会先删掉同端口的旧映射，所以不会残留指向旧网段的规则。

**同一个网段有好几台路由器都开着 UPnP**
面板会读系统路由表，**只挑真正的默认网关**那台。挑错了会得到「映射显示成功但外面连不上」这种最难查的故障。

**「重启面板后服务器显示已停止，但其实还在跑」**
这是面板异常退出留下的孤儿进程。新版面板会把它识别成「外部运行中」并给出 PID，可以一键结束。

**双击了两次 `启动.bat`**
第二个进程会自己退出，并把浏览器切到已经在跑的那个面板，不会起两个。

**世界存档在哪**
`data/servers/<实例ID>/<世界名>/`，直接拷走就是完整存档。
