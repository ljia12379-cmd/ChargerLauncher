using System.Text.Json;
using GemCraftLauncher.Models;

namespace GemCraftLauncher.Services;

public sealed class LauncherToolExecutor
{
    private readonly ConfigService _configService;
    private readonly MinecraftVersionService _versionService;
    private readonly ModLoaderService _loaderService;
    private readonly ModrinthService _modrinthService;
    private readonly GameLaunchService _launchService;
    private readonly JavaDetector _javaDetector;

    public Func<List<JavaRuntimeInfo>>? GetDetectedJavas { get; set; }
    public Action? OnLauncherStateChanged { get; set; }

    public LauncherToolExecutor(
        ConfigService configService,
        MinecraftVersionService versionService,
        ModLoaderService loaderService,
        ModrinthService modrinthService,
        GameLaunchService launchService,
        JavaDetector javaDetector)
    {
        _configService = configService;
        _versionService = versionService;
        _loaderService = loaderService;
        _modrinthService = modrinthService;
        _launchService = launchService;
        _javaDetector = javaDetector;
    }

    public static string GetToolFriendlyName(string name) => name switch
    {
        "get_launcher_status" => "读取启动器与系统状态",
        "list_available_versions" => "查询 Minecraft 可下载版本",
        "install_minecraft_version" => "下载并安装 Minecraft",
        "search_modrinth" => "搜索 Modrinth 模组/资源",
        "install_modrinth_project" => "安装 Modrinth 模组/整合包",
        "launch_game" => "启动 Minecraft 游戏",
        "analyze_latest_crash" => "采集崩溃日志与堆栈信息",
        "optimize_jvm_settings" => "智能调优内存与 JVM 参数",
        "switch_download_mirror" => "切换下载镜像源",
        _ => name
    };

    public async Task<(bool Ok, string Summary, string JsonResult)> ExecuteAsync(
        string toolName,
        JsonElement args,
        CancellationToken ct = default)
    {
        try
        {
            switch (toolName)
            {
                case "get_launcher_status":
                {
                    var installed = _versionService.ScanInstalledVersions();
                    var javas = GetDetectedJavas?.Invoke() ?? await _javaDetector.ScanAllAsync();
                    var acc = _configService.GetSelectedAccount();
                    var cfg = _configService.Config;
                    var payload = new
                    {
                        system_ram_mb = ConfigService.GetSystemTotalMemoryMb(),
                        available_ram_mb = ConfigService.GetSystemAvailableMemoryMb(),
                        configured_max_ram_mb = cfg.MaxMemoryMb,
                        download_source = cfg.DownloadSource.ToString(),
                        version_isolation = cfg.VersionIsolation,
                        active_account = acc is null ? null : new { acc.Username, Type = acc.Type.ToString() },
                        selected_version = cfg.SelectedVersionId,
                        is_game_running = _launchService.IsRunning,
                        has_recent_crash = _launchService.LatestCrash is not null,
                        installed_versions = installed.Select(v => new { v.Id, v.BaseVersion, Loader = v.Loader.ToString(), v.ModCount, v.RequiredJavaVersion }),
                        detected_javas = javas.Select(j => new { j.MajorVersion, j.Version, j.Vendor, j.Path })
                    };
                    return (true, $"已读取 {installed.Count} 个版本、{javas.Count} 个 Java、内存 {ConfigService.GetSystemTotalMemoryMb() / 1024}GB",
                        JsonSerializer.Serialize(payload));
                }

                case "list_available_versions":
                {
                    var typeFilter = GetStr(args, "type") ?? "release";
                    int limit = GetInt(args, "limit") ?? 12;
                    var remote = await _versionService.GetRemoteVersionsAsync(ct: ct);
                    var filtered = typeFilter == "all"
                        ? remote.Take(limit)
                        : remote.Where(v => v.Type.Equals(typeFilter, StringComparison.OrdinalIgnoreCase)).Take(limit);
                    var list = filtered.Select(v => new { v.Id, v.Type, ReleaseDate = v.ReleaseDateText }).ToList();
                    return (true, $"获取到最新 {list.Count} 个 {typeFilter} 版本", JsonSerializer.Serialize(list));
                }

                case "install_minecraft_version":
                {
                    var mcVer = GetStr(args, "minecraft_version") ?? "latest";
                    var loaderStr = (GetStr(args, "loader") ?? "vanilla").ToLowerInvariant();
                    var remote = await _versionService.GetRemoteVersionsAsync(ct: ct);
                    var target = mcVer.Equals("latest", StringComparison.OrdinalIgnoreCase)
                        ? remote.FirstOrDefault(v => v.Type == "release")
                        : remote.FirstOrDefault(v => v.Id.Equals(mcVer, StringComparison.OrdinalIgnoreCase));

                    if (target is null)
                        return (false, $"未找到版本 {mcVer}", JsonSerializer.Serialize(new { error = $"Minecraft version '{mcVer}' not found." }));

                    var loader = loaderStr switch
                    {
                        "fabric" => ModLoaderType.Fabric,
                        "forge" => ModLoaderType.Forge,
                        "neoforge" => ModLoaderType.NeoForge,
                        "quilt" => ModLoaderType.Quilt,
                        _ => ModLoaderType.Vanilla
                    };

                    LoaderVersionOption? loaderOpt = null;
                    if (loader != ModLoaderType.Vanilla)
                    {
                        var opts = await _loaderService.GetLoaderVersionsAsync(target.Id, loader, ct);
                        loaderOpt = opts.FirstOrDefault(o => o.IsStable) ?? opts.FirstOrDefault();
                        if (loaderOpt is null)
                            return (false, $"{target.Id} 暂不支持 {loader}", JsonSerializer.Serialize(new { error = $"No {loader} version found for {target.Id}" }));
                    }

                    var javas = GetDetectedJavas?.Invoke() ?? await _javaDetector.ScanAllAsync();
                    var installedId = await _loaderService.InstallWithLoaderAsync(target, loader, loaderOpt, javas);
                    _configService.Config.SelectedVersionId = installedId;
                    _configService.Save();
                    OnLauncherStateChanged?.Invoke();

                    return (true, $"已成功安装 {installedId}", JsonSerializer.Serialize(new { success = true, installed_version_id = installedId, loader = loader.ToString() }));
                }

                case "search_modrinth":
                {
                    var query = GetStr(args, "query") ?? "";
                    var projectType = GetStr(args, "project_type") ?? "mod";
                    var mcVer = GetStr(args, "minecraft_version");
                    var loader = GetStr(args, "loader");
                    var hits = await _modrinthService.SearchAsync(query, projectType, mcVer, loader, limit: 8, ct: ct);
                    var result = hits.Select(h => new { h.Slug, h.ProjectId, h.Title, h.Description, h.Downloads, h.ProjectType, h.Categories }).ToList();
                    return (true, $"搜索 \"{query}\" 找到 {result.Count} 项结果", JsonSerializer.Serialize(result));
                }

                case "install_modrinth_project":
                {
                    var queryOrSlug = GetStr(args, "project_slug_or_query") ?? "";
                    var projectType = GetStr(args, "project_type") ?? "mod";
                    var targetVerId = GetStr(args, "target_version_id");

                    var installed = _versionService.ScanInstalledVersions();
                    var targetVer = !string.IsNullOrWhiteSpace(targetVerId)
                        ? installed.FirstOrDefault(v => v.Id.Equals(targetVerId, StringComparison.OrdinalIgnoreCase))
                        : installed.FirstOrDefault(v => v.Id == _configService.Config.SelectedVersionId) ?? installed.FirstOrDefault();

                    var hits = await _modrinthService.SearchAsync(
                        queryOrSlug,
                        projectType,
                        targetVer?.BaseVersion,
                        targetVer?.Loader is ModLoaderType.Vanilla or null ? null : targetVer.Loader.ToString().ToLowerInvariant(),
                        limit: 5,
                        ct: ct);

                    var project = hits.FirstOrDefault(h => h.Slug.Equals(queryOrSlug, StringComparison.OrdinalIgnoreCase)) ?? hits.FirstOrDefault();
                    if (project is null)
                        return (false, $"未在 Modrinth 找到 {queryOrSlug}", JsonSerializer.Serialize(new { error = $"Project '{queryOrSlug}' not found" }));

                    var javas = GetDetectedJavas?.Invoke() ?? await _javaDetector.ScanAllAsync();
                    var dest = await _modrinthService.InstallProjectAsync(project, targetVer, javas);
                    OnLauncherStateChanged?.Invoke();

                    return (true, $"已安装 {project.Title}", JsonSerializer.Serialize(new { success = true, project = project.Title, installed_to = dest }));
                }

                case "launch_game":
                {
                    var verId = GetStr(args, "version_id");
                    var installed = _versionService.ScanInstalledVersions();
                    var target = !string.IsNullOrWhiteSpace(verId)
                        ? installed.FirstOrDefault(v => v.Id.Contains(verId, StringComparison.OrdinalIgnoreCase))
                        : installed.FirstOrDefault(v => v.Id == _configService.Config.SelectedVersionId) ?? installed.FirstOrDefault();

                    if (target is null)
                        return (false, "尚未安装任何 Minecraft 版本", JsonSerializer.Serialize(new { error = "No installed Minecraft version found. Please install one first." }));

                    var acc = _configService.GetSelectedAccount();
                    if (acc is null)
                        return (false, "未选择账号", JsonSerializer.Serialize(new { error = "No account configured." }));

                    var javas = GetDetectedJavas?.Invoke() ?? await _javaDetector.ScanAllAsync();
                    var res = await _launchService.LaunchAsync(target, acc, javas);
                    return (res.Success, res.Message, JsonSerializer.Serialize(res));
                }

                case "analyze_latest_crash":
                {
                    var crash = _launchService.LatestCrash;
                    if (crash is null)
                    {
                        var recent = _launchService.GetRecentLogs(80);
                        return (true, "未检测到新的崩溃记录，已读取近期运行日志", JsonSerializer.Serialize(new
                        {
                            has_crash = false,
                            recent_logs = string.IsNullOrWhiteSpace(recent) ? "(当前会话尚无游戏运行日志)" : recent
                        }));
                    }

                    return (true, $"已提取 {crash.VersionId} 崩溃日志 (退出码 {crash.ExitCode})", JsonSerializer.Serialize(new
                    {
                        has_crash = true,
                        version_id = crash.VersionId,
                        exit_code = crash.ExitCode,
                        crash_report_path = crash.CrashReportPath,
                        crash_report = crash.CrashReportContent is { Length: > 3500 } ? crash.CrashReportContent[..3500] : crash.CrashReportContent,
                        log_tail = crash.LogTail.Length > 3500 ? crash.LogTail[^3500..] : crash.LogTail
                    }));
                }

                case "optimize_jvm_settings":
                {
                    int? requestedMb = GetInt(args, "max_memory_mb");
                    bool heavyMods = GetBool(args, "heavy_modpack") ?? false;
                    var totalMb = ConfigService.GetSystemTotalMemoryMb();

                    int recommendedMb = requestedMb ?? (heavyMods
                        ? Math.Clamp((int)(totalMb * 0.50), 4096, 10240)
                        : Math.Clamp((int)(totalMb * 0.35), 2048, 6144));

                    // Snap to 512 MB step
                    recommendedMb = Math.Clamp((recommendedMb / 512) * 512, 1024, Math.Max(2048, totalMb - 2048));
                    var minMb = Math.Min(recommendedMb, 1024);
                    var jvmFlags = "-XX:+UseG1GC -XX:+ParallelRefProcEnabled -XX:MaxGCPauseMillis=200 -XX:+UnlockExperimentalVMOptions -XX:+DisableExplicitGC -XX:G1NewSizePercent=30 -XX:G1MaxNewSizePercent=40 -XX:G1HeapRegionSize=8M -XX:G1ReservePercent=20";

                    _configService.Config.MaxMemoryMb = recommendedMb;
                    _configService.Config.MinMemoryMb = minMb;
                    _configService.Config.CustomJvmArgs = jvmFlags;
                    _configService.Save();
                    OnLauncherStateChanged?.Invoke();

                    return (true, $"已优化内存为 {recommendedMb} MB 并启用 Aikar G1GC 参数", JsonSerializer.Serialize(new
                    {
                        success = true,
                        system_total_mb = totalMb,
                        max_memory_mb = recommendedMb,
                        min_memory_mb = minMb,
                        jvm_args = jvmFlags
                    }));
                }

                case "switch_download_mirror":
                {
                    var mirror = (GetStr(args, "source") ?? "bmclapi").ToLowerInvariant();
                    _configService.Config.DownloadSource = mirror.Contains("official") || mirror.Contains("mojang")
                        ? DownloadSourceType.Official
                        : DownloadSourceType.BmclApi;
                    _configService.Save();
                    OnLauncherStateChanged?.Invoke();
                    return (true, $"下载源已切换为 {_configService.Config.DownloadSource}", JsonSerializer.Serialize(new { source = _configService.Config.DownloadSource.ToString() }));
                }

                default:
                    return (false, $"未知工具: {toolName}", JsonSerializer.Serialize(new { error = $"Unknown tool {toolName}" }));
            }
        }
        catch (Exception ex)
        {
            return (false, $"执行失败: {ex.Message}", JsonSerializer.Serialize(new { error = ex.Message }));
        }
    }

    private static string? GetStr(JsonElement el, string prop)
        => el.ValueKind == JsonValueKind.Object && el.TryGetProperty(prop, out var p) && p.ValueKind == JsonValueKind.String
            ? p.GetString() : null;

    private static int? GetInt(JsonElement el, string prop)
        => el.ValueKind == JsonValueKind.Object && el.TryGetProperty(prop, out var p) && p.TryGetInt32(out var v) ? v : null;

    private static bool? GetBool(JsonElement el, string prop)
        => el.ValueKind == JsonValueKind.Object && el.TryGetProperty(prop, out var p) && (p.ValueKind == JsonValueKind.True || p.ValueKind == JsonValueKind.False)
            ? p.GetBoolean() : null;
}
