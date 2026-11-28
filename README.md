# Charger Launcher

<p align="center">
  <strong>液态琉璃美学 × 多模型 AI 副驾驶 · 原生 .NET 9 WPF Minecraft Java 版启动器</strong>
</p>

**Charger Launcher** 是一款基于 **.NET 9 WPF** 构建的现代 Windows 原生 Minecraft Java 版启动器（零外部 NuGet 依赖）。它融合了 **液态琉璃（Liquid Glass）** 视觉材质、60fps 精致交互动效、自定义动态/壁纸背景，以及支持 **Function Calling** 真实操控启动器的多模型 AI 副驾驶。

---

## 核心特性

### 1. 液态琉璃美学与自由背景定制
- **深 / 浅双色液态琉璃（Liquid Glass）**：半透明折射面板、对角镜面高光边框（Specular Rim）、柔和内部光泽与环境阴影，支持一键开关与实时浓淡度调节。
- **动态流光背景 & 自定义壁纸**：内置 5 套动态液态光球预设（极光液态、深海流光、晚霞琉璃、翡翠秘境、极简纯色），支持导入任意本地高清壁纸并实时调节 **GPU 模糊度（Blur）** 与 **压暗遮罩**。
- **60fps 高级感动效**：窗口缩放淡入、侧边栏弹性展开收起、页面上浮转场、首页卡片交错入场、输入框焦点光晕与按钮弹簧按压反馈。

### 2. 多模型 AI 副驾驶（真实操控启动器）
- **多模型通用接入**：支持 **Google Gemini 原生 API** 与所有 **OpenAI 兼容接口**（DeepSeek、OpenAI、Ollama 本地模型、自定义中转站）。
- **Function Calling 工具调用**：AI 可直接执行 9 项启动器操作——体检系统/Java 环境、查询并下载原版及模组加载器、检索并安装 Modrinth 模组/整合包、自动调优 JVM 内存参数、启动游戏、切换镜像源以及读取诊断崩溃日志。
- **免 API Key 本地智能引擎**：未配置外部 API Key 时也能直接使用自然语言控制下载、搜装 Mod、调优内存与基础崩溃诊断。
- **AI 崩溃自动诊断**：游戏异常退出时自动捕获退出码、`crash-reports` 与实时控制台日志，支持一键交由 AI 定位冲突模组与修复方案。

### 3. 全功能账号体系
- **微软正版登录**：完整 OAuth 2.0 Device Code → Xbox Live → XSTS → Minecraft Services 登录流程，支持令牌自动刷新。
- **第三方外置登录（Yggdrasil / authlib-injector）**：内置 LittleSkin 等皮肤站预设、支持 ALI 自动发现，启动时自动下载并注入 `authlib-injector.jar`。
- **离线模式**：标准离线 UUID v3 生成与快速多账号切换。

### 4. 高速下载与模组生态
- **BMCLAPI 国内高速镜像 + Mojang 官方源**：多线程并发下载、SHA-1 完整性校验与镜像失败自动回退。
- **多加载器 & 版本隔离**：支持原版核心与 **Fabric / Forge / NeoForge / Quilt** 安装，自动提取 Natives 并支持独立版本目录隔离。
- **Modrinth 生态直连**：支持模组、`.mrpack` 整合包（自动安装前置版本、下载模组并解压 `overrides`）、光影、资源包检索与一键安装。
- **Java 自动扫描与智能匹配**：自动探测本机 Java 8 / 17 / 21 运行时并按 MC 版本自动匹配。

---

## 环境要求与构建

- Windows 10 / 11 (x64)
- [.NET 9.0 SDK](https://dotnet.microsoft.com/download/dotnet/9.0)

```powershell
# 克隆仓库
git clone https://github.com/ljia12379-cmd/ChargerLauncher.git
cd ChargerLauncher

# 直接运行
dotnet run --project ChargerLauncher.csproj

# 编译 Release 版本
dotnet build ChargerLauncher.csproj -c Release
```

编译产物位于 `bin/Release/net9.0-windows/ChargerLauncher.exe`。

---

## 开源许可与代码签名

本项目基于 [MIT License](LICENSE) 开源。

- **代码签名政策**：详见 [CODE_SIGNING_POLICY.md](CODE_SIGNING_POLICY.md)
- Free code signing provided by [SignPath.io](https://signpath.io/), certificate by [SignPath Foundation](https://signpath.org/).

> 免责声明：Minecraft 是 Mojang Synergies AB / Microsoft 的注册商标，本项目为第三方开源启动器，与 Mojang 或 Microsoft 无官方关联。
