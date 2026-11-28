using System.Net.Http;
using System.Net.Http.Headers;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using GemCraftLauncher.Models;

namespace GemCraftLauncher.Services;

public sealed class AiAssistantService
{
    private readonly ConfigService _configService;
    private readonly HttpClient _http;
    private readonly LauncherToolExecutor _toolExecutor;

    private const string DefaultSystemPrompt = """
        你是 Charger Launcher 内置的 AI 副驾驶（Minecraft Java 版智能助手）。
        你可以直接调用工具控制启动器：查看系统/版本/Java状态、查询和下载原版/Fabric/Forge/NeoForge/Quilt 游戏、搜索和安装 Modrinth 模组与整合包、启动游戏、读取并诊断崩溃日志、自动调优 JVM 内存参数以及切换国内镜像源。
        回答规范：
        1. 用简洁清晰的中文回复，重点使用清晰的分点结构。
        2. 当用户明确要求下载、安装、启动、调优、查状态或诊断崩溃时，直接调用对应的工具执行，不要只是口头教用户手动操作。
        3. 诊断崩溃日志时，请给出：① 核心报错原因 ② 最可能涉及的模组/Java/内存问题 ③ 具体可执行的修复步骤。
        """;

    public AiAssistantService(
        ConfigService configService,
        DownloadManager downloader,
        LauncherToolExecutor toolExecutor)
    {
        _configService = configService;
        _http = downloader.Http;
        _toolExecutor = toolExecutor;
    }

    public async Task<(bool Ok, string Message)> TestConnectionAsync(AiSettings settings, CancellationToken ct = default)
    {
        if (string.IsNullOrWhiteSpace(settings.ApiKey))
            return (false, "请先填写 API Key（若使用 Ollama 本地模型，可填任意非空字符如 ollama）。");

        try
        {
            if (settings.Provider == AiProviderType.GeminiNative)
            {
                var url = $"{settings.BaseUrl.TrimEnd('/')}/models/{settings.ModelName.Trim()}:generateContent?key={Uri.EscapeDataString(settings.ApiKey.Trim())}";
                var payload = new
                {
                    contents = new[] { new { role = "user", parts = new[] { new { text = "Reply OK in one word." } } } }
                };
                using var resp = await _http.PostAsync(url, new StringContent(JsonSerializer.Serialize(payload), Encoding.UTF8, "application/json"), ct);
                var body = await resp.Content.ReadAsStringAsync(ct);
                return resp.IsSuccessStatusCode
                    ? (true, $"连接成功！Gemini 模型 {settings.ModelName} 响应正常。")
                    : (false, $"连接失败 ({(int)resp.StatusCode}): {Truncate(body, 220)}");
            }
            else
            {
                var url = BuildOpenAiEndpoint(settings.BaseUrl);
                var payload = new
                {
                    model = settings.ModelName.Trim(),
                    messages = new[] { new { role = "user", content = "Reply OK." } },
                    max_tokens = 16
                };
                using var req = new HttpRequestMessage(HttpMethod.Post, url)
                {
                    Content = new StringContent(JsonSerializer.Serialize(payload), Encoding.UTF8, "application/json")
                };
                req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", settings.ApiKey.Trim());
                using var resp = await _http.SendAsync(req, ct);
                var body = await resp.Content.ReadAsStringAsync(ct);
                return resp.IsSuccessStatusCode
                    ? (true, $"连接成功！模型 {settings.ModelName} 响应正常。")
                    : (false, $"连接失败 ({(int)resp.StatusCode}): {Truncate(body, 220)}");
            }
        }
        catch (Exception ex)
        {
            return (false, $"请求异常: {ex.Message}");
        }
    }

    public async Task SendMessageAsync(
        IReadOnlyList<AiChatMessage> history,
        AiChatMessage assistantReply,
        CancellationToken ct = default)
    {
        var ai = _configService.Config.Ai;
        var hasKey = !string.IsNullOrWhiteSpace(ai.ApiKey);

        if (!hasKey)
        {
            assistantReply.ModelBadge = "本地智能引擎 (未配置 API Key)";
            await HandleLocalSmartFallbackAsync(history, assistantReply, ct);
            return;
        }

        assistantReply.ModelBadge = $"{ai.PresetName} · {ai.ModelName}";
        try
        {
            if (ai.Provider == AiProviderType.GeminiNative)
                await RunGeminiNativeLoopAsync(ai, history, assistantReply, ct);
            else
                await RunOpenAiCompatibleLoopAsync(ai, history, assistantReply, ct);
        }
        catch (Exception ex)
        {
            DownloadManager.RunOnUi(() =>
            {
                assistantReply.IsThinking = false;
                assistantReply.Content = $"⚠️ 调用 AI 接口失败：{ex.Message}\n\n请前往左侧「设置中心」检查 API 地址、模型名称与 API Key，或清空 API Key 切换回免配置的本地智能指令模式。";
            });
        }
    }

    private async Task RunGeminiNativeLoopAsync(
        AiSettings ai,
        IReadOnlyList<AiChatMessage> history,
        AiChatMessage reply,
        CancellationToken ct)
    {
        var sysPrompt = string.IsNullOrWhiteSpace(ai.CustomSystemPrompt) ? DefaultSystemPrompt : ai.CustomSystemPrompt;
        var contents = new List<object>();

        foreach (var msg in history.TakeLast(16))
        {
            if (string.IsNullOrWhiteSpace(msg.Content)) continue;
            contents.Add(new
            {
                role = msg.IsUser ? "user" : "model",
                parts = new object[] { new { text = msg.Content } }
            });
        }

        var toolsDecl = new[] { new { functionDeclarations = BuildToolSchemas(forGemini: true) } };
        var url = $"{ai.BaseUrl.TrimEnd('/')}/models/{ai.ModelName.Trim()}:generateContent?key={Uri.EscapeDataString(ai.ApiKey.Trim())}";

        for (int round = 0; round < 5; round++)
        {
            var payload = new
            {
                systemInstruction = new { parts = new[] { new { text = sysPrompt } } },
                contents,
                tools = toolsDecl,
                generationConfig = new { temperature = ai.Temperature }
            };

            using var resp = await _http.PostAsync(
                url,
                new StringContent(JsonSerializer.Serialize(payload), Encoding.UTF8, "application/json"), ct);
            var body = await resp.Content.ReadAsStringAsync(ct);
            if (!resp.IsSuccessStatusCode)
                throw new InvalidOperationException($"HTTP {(int)resp.StatusCode}: {Truncate(body, 280)}");

            using var doc = JsonDocument.Parse(body);
            var parts = doc.RootElement.GetProperty("candidates")[0].GetProperty("content").GetProperty("parts");

            var textBuilder = new StringBuilder();
            var functionCalls = new List<(string Name, JsonElement Args)>();

            foreach (var part in parts.EnumerateArray())
            {
                if (part.TryGetProperty("text", out var t))
                    textBuilder.Append(t.GetString());
                if (part.TryGetProperty("functionCall", out var fc))
                {
                    var name = fc.GetProperty("name").GetString()!;
                    var args = fc.TryGetProperty("args", out var a) ? a.Clone() : JsonDocument.Parse("{}").RootElement;
                    functionCalls.Add((name, args));
                }
            }

            if (functionCalls.Count == 0)
            {
                var finalText = textBuilder.ToString().Trim();
                DownloadManager.RunOnUi(() =>
                {
                    reply.Content = string.IsNullOrEmpty(finalText) ? "已完成操作。" : finalText;
                    reply.IsThinking = false;
                });
                return;
            }

            // Record model turn with functionCall parts
            var modelParts = functionCalls.Select(fc => (object)new { functionCall = new { name = fc.Name, args = fc.Args } }).ToList();
            contents.Add(new { role = "model", parts = modelParts });

            // Execute tools and feed responses back
            var responseParts = new List<object>();
            foreach (var (name, args) in functionCalls)
            {
                var step = new AiToolStep { Name = LauncherToolExecutor.GetToolFriendlyName(name), Summary = "执行中...", IsRunning = true };
                DownloadManager.RunOnUi(() => reply.ToolSteps.Add(step));

                var (ok, summary, jsonResult) = await _toolExecutor.ExecuteAsync(name, args, ct);
                DownloadManager.RunOnUi(() =>
                {
                    step.IsRunning = false;
                    step.IsSuccess = ok;
                    step.Summary = summary;
                });

                responseParts.Add(new
                {
                    functionResponse = new
                    {
                        name,
                        response = new { result = jsonResult }
                    }
                });
            }

            contents.Add(new { role = "user", parts = responseParts });
        }

        DownloadManager.RunOnUi(() =>
        {
            reply.Content = "已执行完多步操作，请查看上方工具执行记录。";
            reply.IsThinking = false;
        });
    }

    private async Task RunOpenAiCompatibleLoopAsync(
        AiSettings ai,
        IReadOnlyList<AiChatMessage> history,
        AiChatMessage reply,
        CancellationToken ct)
    {
        var sysPrompt = string.IsNullOrWhiteSpace(ai.CustomSystemPrompt) ? DefaultSystemPrompt : ai.CustomSystemPrompt;
        var messages = new List<object>
        {
            new { role = "system", content = sysPrompt }
        };

        foreach (var msg in history.TakeLast(16))
        {
            if (string.IsNullOrWhiteSpace(msg.Content)) continue;
            messages.Add(new { role = msg.IsUser ? "user" : "assistant", content = msg.Content });
        }

        var tools = BuildToolSchemas(forGemini: false);
        var url = BuildOpenAiEndpoint(ai.BaseUrl);

        for (int round = 0; round < 5; round++)
        {
            var payload = new
            {
                model = ai.ModelName.Trim(),
                messages,
                tools,
                temperature = ai.Temperature
            };

            using var req = new HttpRequestMessage(HttpMethod.Post, url)
            {
                Content = new StringContent(JsonSerializer.Serialize(payload), Encoding.UTF8, "application/json")
            };
            req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", ai.ApiKey.Trim());

            using var resp = await _http.SendAsync(req, ct);
            var body = await resp.Content.ReadAsStringAsync(ct);
            if (!resp.IsSuccessStatusCode)
                throw new InvalidOperationException($"HTTP {(int)resp.StatusCode}: {Truncate(body, 280)}");

            using var doc = JsonDocument.Parse(body);
            var msgEl = doc.RootElement.GetProperty("choices")[0].GetProperty("message");
            var contentStr = msgEl.TryGetProperty("content", out var c) && c.ValueKind == JsonValueKind.String ? c.GetString() ?? "" : "";

            if (!msgEl.TryGetProperty("tool_calls", out var toolCalls) || toolCalls.ValueKind != JsonValueKind.Array || toolCalls.GetArrayLength() == 0)
            {
                DownloadManager.RunOnUi(() =>
                {
                    reply.Content = string.IsNullOrWhiteSpace(contentStr) ? "操作已完成。" : contentStr.Trim();
                    reply.IsThinking = false;
                });
                return;
            }

            // Preserve assistant tool_calls message
            messages.Add(JsonSerializer.Deserialize<object>(msgEl.GetRawText())!);

            foreach (var tc in toolCalls.EnumerateArray())
            {
                var callId = tc.GetProperty("id").GetString()!;
                var fn = tc.GetProperty("function");
                var name = fn.GetProperty("name").GetString()!;
                var argsStr = fn.TryGetProperty("arguments", out var a) ? a.GetString() ?? "{}" : "{}";
                JsonElement argsEl;
                try { argsEl = JsonDocument.Parse(string.IsNullOrWhiteSpace(argsStr) ? "{}" : argsStr).RootElement; }
                catch { argsEl = JsonDocument.Parse("{}").RootElement; }

                var step = new AiToolStep { Name = LauncherToolExecutor.GetToolFriendlyName(name), Summary = "执行中...", IsRunning = true };
                DownloadManager.RunOnUi(() => reply.ToolSteps.Add(step));

                var (ok, summary, jsonResult) = await _toolExecutor.ExecuteAsync(name, argsEl, ct);
                DownloadManager.RunOnUi(() =>
                {
                    step.IsRunning = false;
                    step.IsSuccess = ok;
                    step.Summary = summary;
                });

                messages.Add(new
                {
                    role = "tool",
                    tool_call_id = callId,
                    content = jsonResult
                });
            }
        }

        DownloadManager.RunOnUi(() =>
        {
            reply.Content = "工具执行完毕！";
            reply.IsThinking = false;
        });
    }

    /// <summary>
    /// Built-in smart local command router so users can immediately experience AI-driven launcher control
    /// even before configuring an external Gemini/DeepSeek/OpenAI API key.
    /// </summary>
    private async Task HandleLocalSmartFallbackAsync(
        IReadOnlyList<AiChatMessage> history,
        AiChatMessage reply,
        CancellationToken ct)
    {
        var input = history.LastOrDefault(m => m.IsUser)?.Content.Trim() ?? "";
        var lower = input.ToLowerInvariant();

        async Task<(bool Ok, string Summary, string Json)> RunTool(string name, object argsObj)
        {
            var step = new AiToolStep { Name = LauncherToolExecutor.GetToolFriendlyName(name), Summary = "执行中...", IsRunning = true };
            DownloadManager.RunOnUi(() => reply.ToolSteps.Add(step));
            var el = JsonDocument.Parse(JsonSerializer.Serialize(argsObj)).RootElement;
            var res = await _toolExecutor.ExecuteAsync(name, el, ct);
            DownloadManager.RunOnUi(() =>
            {
                step.IsRunning = false;
                step.IsSuccess = res.Ok;
                step.Summary = res.Summary;
            });
            return res;
        }

        string responseText;

        // 1. Crash analysis intent
        if (lower.Contains("崩溃") || lower.Contains("crash") || lower.Contains("报错") || lower.Contains("诊断") || lower.Contains("日志"))
        {
            var (_, _, json) = await RunTool("analyze_latest_crash", new { });
            using var doc = JsonDocument.Parse(json);
            bool hasCrash = doc.RootElement.TryGetProperty("has_crash", out var hc) && hc.GetBoolean();
            if (!hasCrash)
            {
                responseText = "当前尚未检测到新的游戏崩溃记录。\n\n如果你刚刚遇到闪退，启动游戏触发后我会自动捕获退出码与 `crash-reports`；你也可以前往左侧 **「日志与诊断」** 查看实时控制台输出，或在 **「设置中心」** 填入 Gemini / DeepSeek API Key 解锁深度日志堆栈分析。";
            }
            else
            {
                var logTail = doc.RootElement.TryGetProperty("log_tail", out var lt) ? lt.GetString() ?? "" : "";
                var crashContent = doc.RootElement.TryGetProperty("crash_report", out var cr) ? cr.GetString() ?? "" : "";
                var combined = crashContent + "\n" + logTail;
                var hints = DiagnoseCommonCrashPatterns(combined);
                responseText = $"### 崩溃初步诊断结果\n\n{hints}\n\n💡 **提示**：在左侧「设置中心」配置 Gemini 或 DeepSeek API Key 后，我可以逐行精读完整 Mod 堆栈并精准定位冲突模组。";
            }
        }
        // 2. Optimize JVM / Memory
        else if (lower.Contains("优化") || lower.Contains("内存") || lower.Contains("jvm") || lower.Contains("ram") || lower.Contains("卡顿"))
        {
            int? explicitMb = null;
            var gbMatch = Regex.Match(lower, @"(\d+)\s*g");
            if (gbMatch.Success && int.TryParse(gbMatch.Groups[1].Value, out var gb))
                explicitMb = gb * 1024;

            var (_, summary, json) = await RunTool("optimize_jvm_settings", new { max_memory_mb = explicitMb, heavy_modpack = lower.Contains("整合包") });
            using var doc = JsonDocument.Parse(json);
            var maxMb = doc.RootElement.TryGetProperty("max_memory_mb", out var mm) ? mm.GetInt32() : _configService.Config.MaxMemoryMb;
            var totalMb = doc.RootElement.TryGetProperty("system_total_mb", out var tm) ? tm.GetInt32() : 16384;
            responseText = $"已根据你的硬件环境（系统总内存 **{totalMb / 1024.0:F1} GB**）完成智能调优：\n\n" +
                           $"- **最大分配内存 (`-Xmx`)**：`{maxMb} MB`\n" +
                           $"- **垃圾回收器**：已启用低延迟 **Aikar G1GC** 参数组合\n" +
                           $"- **推荐性能优化模组**：如果你使用 Fabric，可以直接对我说 **「安装 Sodium」** 或 **「搜索 Lithium」** 来大幅提升帧率！";
        }
        // 3. Launch game
        else if (lower.Contains("启动") || lower.Contains("开始游戏") || lower.Contains("launch") || lower.Contains("play"))
        {
            var verMatch = Regex.Match(input, @"1\.\d+(\.\d+)?");
            var (ok, summary, _) = await RunTool("launch_game", new { version_id = verMatch.Success ? verMatch.Value : null });
            responseText = ok
                ? $"🚀 **{summary}**\n\n游戏正在后台拉起，你可以在左侧 **「日志与诊断」** 页面实时查看加载进度；如果出现闪退，我会第一时间提醒你进行 AI 诊断。"
                : $"暂时无法启动：{summary}\n\n你可以直接对我说 **「下载 1.21.4 Fabric」** 或 **「下载最新原版」**，我来帮你一键安装！";
        }
        // 4. Download / Install Minecraft version
        else if ((lower.Contains("下载") || lower.Contains("安装") || lower.Contains("download") || lower.Contains("install")) &&
                 (Regex.IsMatch(input, @"1\.\d+") || lower.Contains("原版") || lower.Contains("最新") || lower.Contains("fabric") || lower.Contains("forge") || lower.Contains("neoforge") || lower.Contains("quilt")))
        {
            var verMatch = Regex.Match(input, @"1\.\d+(\.\d+)?");
            var mcVer = verMatch.Success ? verMatch.Value : "latest";
            var loader = lower.Contains("neoforge") ? "neoforge"
                : lower.Contains("forge") ? "forge"
                : lower.Contains("fabric") ? "fabric"
                : lower.Contains("quilt") ? "quilt"
                : "vanilla";

            var (ok, summary, _) = await RunTool("install_minecraft_version", new { minecraft_version = mcVer, loader });
            responseText = ok
                ? $"✅ **{summary}**！\n\n版本已设为当前默认启动版本，并启用版本隔离。接下来你可以直接对我说 **「启动游戏」** 或 **「安装 Sodium 模组」**。"
                : $"安装过程中遇到问题：{summary}";
        }
        // 5. Install or Search Modrinth
        else if (lower.Contains("mod") || lower.Contains("模组") || lower.Contains("整合包") || lower.Contains("光影") || lower.Contains("sodium") || lower.Contains("钠") || lower.Contains("lithium") || lower.Contains("iris") || lower.Contains("搜索"))
        {
            string query = ExtractModQuery(input);
            string projectType = lower.Contains("整合包") ? "modpack" : lower.Contains("光影") ? "shader" : lower.Contains("材质") || lower.Contains("资源包") ? "resourcepack" : "mod";

            if (lower.Contains("安装") || lower.Contains("下载") || lower.Contains("装"))
            {
                var (ok, summary, _) = await RunTool("install_modrinth_project", new { project_slug_or_query = query, project_type = projectType });
                responseText = ok
                    ? $"✅ **{summary}** 已自动匹配当前版本并安装到对应目录！"
                    : $"安装未能完成：{summary}";
            }
            else
            {
                var (_, _, json) = await RunTool("search_modrinth", new { query, project_type = projectType });
                using var doc = JsonDocument.Parse(json);
                var sb = new StringBuilder($"为你从 **Modrinth** 检索到以下热门资源（关键词：`{query}`）：\n\n");
                foreach (var item in doc.RootElement.EnumerateArray().Take(6))
                {
                    var title = item.GetProperty("Title").GetString();
                    var slug = item.GetProperty("Slug").GetString();
                    var desc = item.GetProperty("Description").GetString();
                    sb.AppendLine($"- **{title}** (`{slug}`)：{Truncate(desc ?? "", 70)}");
                }
                sb.AppendLine("\n直接回复 **「安装 <模组名>」** 或前往左侧 **「下载中心」** 即可一键安装！");
                responseText = sb.ToString();
            }
        }
        // 6. Status / Java / Default helpful response
        else
        {
            var (_, _, json) = await RunTool("get_launcher_status", new { });
            using var doc = JsonDocument.Parse(json);
            var ramGb = doc.RootElement.GetProperty("system_ram_mb").GetInt32() / 1024.0;
            var mirror = doc.RootElement.GetProperty("download_source").GetString();
            var verCount = doc.RootElement.GetProperty("installed_versions").GetArrayLength();
            var javaCount = doc.RootElement.GetProperty("detected_javas").GetArrayLength();

            responseText = $"你好！我是 **Charger AI 副驾驶**\n\n" +
                           $"当前启动器环境概况：\n" +
                           $"- **已安装游戏版本**：`{verCount}` 个\n" +
                           $"- **已检测 Java 环境**：`{javaCount}` 个\n" +
                           $"- **系统内存 / 当前分配**：`{ramGb:F1} GB` / `{_configService.Config.MaxMemoryMb} MB`\n" +
                           $"- **下载加速源**：`{mirror}`\n\n" +
                           $"你可以直接用自然语言指挥我，例如：\n" +
                           $"- `下载 1.21.4 Fabric`\n" +
                           $"- `搜索性能优化模组` 或 `安装 Sodium`\n" +
                           $"- `帮我优化 JVM 内存参数`\n" +
                           $"- `分析最近一次崩溃日志` / `启动游戏`\n\n" +
                           $"💡 在左侧 **「设置中心」** 填入 **Gemini / DeepSeek / OpenAI / Ollama** API Key 后，即可解锁完整大语言模型深度对话与智能整合包规划！";
        }

        DownloadManager.RunOnUi(() =>
        {
            reply.Content = responseText;
            reply.IsThinking = false;
        });
    }

    private static string ExtractModQuery(string input)
    {
        if (input.Contains("钠")) return "sodium";
        if (input.Contains("锂")) return "lithium";
        if (input.Contains("光影") && !input.Contains("搜索")) return "iris";
        if (input.Contains("优化") || input.Contains("帧率")) return "sodium";
        var cleaned = Regex.Replace(input, @"(帮我|请|一下|下载|安装|搜索|查找|推荐|一个|模组|mod|整合包|光影|资源包|材质包)", " ", RegexOptions.IgnoreCase).Trim();
        return string.IsNullOrWhiteSpace(cleaned) ? "sodium" : cleaned;
    }

    private static string DiagnoseCommonCrashPatterns(string text)
    {
        var findings = new List<string>();
        if (text.Contains("UnsupportedClassVersionError", StringComparison.OrdinalIgnoreCase))
            findings.Add("1. **Java 版本不匹配 (`UnsupportedClassVersionError`)**：当前选用的 Java 版本过低。Minecraft 1.20.5+ 需要 **Java 21**，1.18–1.20.4 需要 **Java 17**，1.16.5 及以下需要 **Java 8**。请在设置中切换为「自动匹配 Java」。");
        if (text.Contains("OutOfMemoryError", StringComparison.OrdinalIgnoreCase))
            findings.Add("2. **内存溢出 (`OutOfMemoryError`)**：分配给 Minecraft 的堆内存不足。请直接对我说「优化内存为 6G」来调大 `-Xmx`。");
        if (text.Contains("GLFW error", StringComparison.OrdinalIgnoreCase) || text.Contains("OpenGL", StringComparison.OrdinalIgnoreCase))
            findings.Add("3. **显卡驱动 / OpenGL 异常**：检测到图形上下文初始化失败，建议更新显卡驱动，或在笔记本上将 `java.exe` 设为独显高性能运行。");
        if (text.Contains("Mixin", StringComparison.OrdinalIgnoreCase) || text.Contains("Incompatible mod set", StringComparison.OrdinalIgnoreCase) || text.Contains("ModResolutionException", StringComparison.OrdinalIgnoreCase))
            findings.Add("4. **模组依赖或版本冲突 (Mixin / ModResolution)**：存在不兼容的模组或缺少前置模组（例如 Fabric API）。请核对 `mods/` 文件夹中模组对应的游戏版本是否一致。");

        if (findings.Count == 0)
            findings.Add("未能从常见规则直接命中单一报错，建议查看「日志与诊断」页面末尾的 `[ERR]` / `Caused by:` 堆栈，或配置 Gemini/DeepSeek API Key 进行深度语义诊断。");

        return string.Join("\n", findings);
    }

    private static string BuildOpenAiEndpoint(string baseUrl)
    {
        var trimmed = baseUrl.Trim().TrimEnd('/');
        if (trimmed.EndsWith("/chat/completions", StringComparison.OrdinalIgnoreCase))
            return trimmed;
        return trimmed + "/chat/completions";
    }

    private static string Truncate(string s, int max) => s.Length <= max ? s : s[..max] + "...";

    private static object[] BuildToolSchemas(bool forGemini)
    {
        object MakeTool(string name, string desc, object properties, string[] required)
        {
            var schema = new
            {
                type = "object",
                properties,
                required
            };
            return forGemini
                ? new { name, description = desc, parameters = schema }
                : new { type = "function", function = new { name, description = desc, parameters = schema } };
        }

        return
        [
            MakeTool("get_launcher_status", "获取当前启动器已安装版本、Java 运行时、系统内存、当前账号和设置信息。", new { }, []),
            MakeTool("list_available_versions", "获取 Mojang/BMCLAPI 最新可下载的 Minecraft 版本列表。", new
            {
                type = new { type = "string", description = "release, snapshot, or all" },
                limit = new { type = "integer", description = "Max versions to return" }
            }, []),
            MakeTool("install_minecraft_version", "下载并安装指定版本的 Minecraft（支持原版或附加 Fabric/Forge/NeoForge/Quilt 加载器）。", new
            {
                minecraft_version = new { type = "string", description = "Minecraft version id like 1.21.4 or latest" },
                loader = new { type = "string", description = "vanilla, fabric, forge, neoforge, or quilt" }
            }, ["minecraft_version"]),
            MakeTool("search_modrinth", "在 Modrinth 上搜索模组、整合包、光影或资源包。", new
            {
                query = new { type = "string", description = "Search keywords" },
                project_type = new { type = "string", description = "mod, modpack, shader, or resourcepack" },
                minecraft_version = new { type = "string", description = "Optional MC version filter" },
                loader = new { type = "string", description = "Optional loader filter: fabric, forge, neoforge, quilt" }
            }, ["query"]),
            MakeTool("install_modrinth_project", "从 Modrinth 搜索并自动安装指定模组/整合包/光影到目标游戏版本。", new
            {
                project_slug_or_query = new { type = "string", description = "Modrinth slug or name like sodium, lithium, iris" },
                project_type = new { type = "string", description = "mod, modpack, shader, or resourcepack" },
                target_version_id = new { type = "string", description = "Optional installed version id" }
            }, ["project_slug_or_query"]),
            MakeTool("launch_game", "使用当前已选账号启动指定的 Minecraft 游戏版本。", new
            {
                version_id = new { type = "string", description = "Optional version id; omit to launch currently selected version" }
            }, []),
            MakeTool("analyze_latest_crash", "读取最近一次游戏崩溃报告和控制台日志末尾内容，用于诊断闪退原因。", new { }, []),
            MakeTool("optimize_jvm_settings", "根据本机物理内存自动调优 Minecraft 的最大/最小堆内存及 G1GC JVM 参数。", new
            {
                max_memory_mb = new { type = "integer", description = "Optional explicit max memory in MB" },
                heavy_modpack = new { type = "boolean", description = "Whether tuning for a heavy modpack" }
            }, []),
            MakeTool("switch_download_mirror", "切换下载加速源（bmclapi 国内镜像 或 official Mojang 官方源）。", new
            {
                source = new { type = "string", description = "bmclapi or official" }
            }, ["source"])
        ];
    }
}
