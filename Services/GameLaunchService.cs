using System.Diagnostics;
using System.IO;
using System.Text;
using System.Text.Json;
using GemCraftLauncher.Models;

namespace GemCraftLauncher.Services;

public sealed class GameLaunchResult
{
    public bool Success { get; init; }
    public string Message { get; init; } = "";
    public int? ProcessId { get; init; }
}

public sealed class GameCrashInfo
{
    public string VersionId { get; init; } = "";
    public int ExitCode { get; init; }
    public string LogTail { get; init; } = "";
    public string? CrashReportPath { get; init; }
    public string? CrashReportContent { get; init; }
    public DateTimeOffset OccurredAt { get; init; } = DateTimeOffset.Now;
}

public sealed class GameLaunchService
{
    private readonly ConfigService _configService;
    private readonly JavaDetector _javaDetector;
    private readonly YggdrasilAuthService _yggdrasilService;

    private readonly List<string> _recentLogs = [];
    private readonly object _logLock = new();
    private Process? _runningProcess;

    public bool IsRunning => _runningProcess is { HasExited: false };
    public GameCrashInfo? LatestCrash { get; private set; }

    public event Action<string>? LogReceived;
    public event Action<bool>? RunningStateChanged;
    public event Action<GameCrashInfo>? GameCrashed;

    public GameLaunchService(
        ConfigService configService,
        JavaDetector javaDetector,
        YggdrasilAuthService yggdrasilService)
    {
        _configService = configService;
        _javaDetector = javaDetector;
        _yggdrasilService = yggdrasilService;
    }

    public string GetRecentLogs(int maxLines = 150)
    {
        lock (_logLock)
        {
            return string.Join(Environment.NewLine, _recentLogs.TakeLast(maxLines));
        }
    }

    public void KillRunningGame()
    {
        try
        {
            if (_runningProcess is { HasExited: false })
            {
                _runningProcess.Kill(entireProcessTree: true);
                AppendLog("[Charger] 已强制终止 Minecraft 进程。");
            }
        }
        catch (Exception ex)
        {
            AppendLog($"[Charger] 终止进程失败: {ex.Message}");
        }
    }

    public async Task<GameLaunchResult> LaunchAsync(InstalledVersionInfo version, AccountInfo account, IReadOnlyList<JavaRuntimeInfo> detectedJavas)
    {
        if (IsRunning)
            return new GameLaunchResult { Success = false, Message = "已有正在运行的 Minecraft 实例，请先关闭后再启动。" };

        var cfg = _configService.Config;
        var java = JavaDetector.SelectBestJava(detectedJavas, version.RequiredJavaVersion, cfg.SelectedJavaPath);
        if (java is null)
            return new GameLaunchResult { Success = false, Message = $"未找到可用的 Java（该版本推荐 Java {version.RequiredJavaVersion}）。请在设置中扫描或手动指定 Java 路径。" };

        lock (_logLock) _recentLogs.Clear();
        AppendLog($"[Charger] 准备启动 Minecraft {version.Id} ({version.LoaderBadge})");
        AppendLog($"[Charger] 玩家: {account.Username} [{account.TypeBadge}] | Java: {java.DisplayName}");

        try
        {
            var mcDir = cfg.MinecraftDir;
            var chain = LoadInheritanceChain(mcDir, version.Id);
            if (chain.Count == 0)
                return new GameLaunchResult { Success = false, Message = $"找不到版本元数据文件: {version.Id}.json" };

            var gameDir = cfg.VersionIsolation ? version.VersionDir : mcDir;
            Directory.CreateDirectory(gameDir);

            var nativesDir = Path.Combine(version.VersionDir, "natives");
            Directory.CreateDirectory(nativesDir);

            // Build classpath and extract natives
            var librariesDir = Path.Combine(mcDir, "libraries");
            var cpEntries = new List<string>();
            var cpSeen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

            foreach (var doc in chain)
            {
                if (!doc.RootElement.TryGetProperty("libraries", out var libs)) continue;
                foreach (var lib in libs.EnumerateArray())
                {
                    if (!MinecraftVersionService.IsRuleAllowedOnWindows(lib)) continue;

                    string? jarPath = ResolveLibraryJarPath(lib, librariesDir);
                    if (jarPath is not null && File.Exists(jarPath) && cpSeen.Add(jarPath))
                    {
                        cpEntries.Add(jarPath);
                        if (jarPath.Contains("natives-windows", StringComparison.OrdinalIgnoreCase))
                            MinecraftVersionService.ExtractNativeJar(jarPath, nativesDir);
                    }

                    // Extract legacy classifier natives if present
                    if (lib.TryGetProperty("natives", out var nativesObj) &&
                        nativesObj.TryGetProperty("windows", out var winKey) &&
                        lib.TryGetProperty("downloads", out var dl) &&
                        dl.TryGetProperty("classifiers", out var clsMap))
                    {
                        var key = winKey.GetString()!.Replace("${arch}", Environment.Is64BitOperatingSystem ? "64" : "32");
                        if (clsMap.TryGetProperty(key, out var cls) && cls.TryGetProperty("path", out var p))
                        {
                            var nativeJar = Path.Combine(librariesDir, p.GetString()!.Replace('/', Path.DirectorySeparatorChar));
                            if (File.Exists(nativeJar))
                                MinecraftVersionService.ExtractNativeJar(nativeJar, nativesDir);
                        }
                    }
                }
            }

            // Client jar (prefer version's own jar, fallback to base jar in chain)
            string? clientJar = null;
            foreach (var doc in chain)
            {
                var id = doc.RootElement.GetProperty("id").GetString()!;
                var candidate = Path.Combine(mcDir, "versions", id, $"{id}.jar");
                if (File.Exists(candidate))
                {
                    clientJar = candidate;
                    break;
                }
            }
            if (clientJar is not null && cpSeen.Add(clientJar))
                cpEntries.Add(clientJar);

            string mainClass = chain
                .Select(d => d.RootElement.TryGetProperty("mainClass", out var m) ? m.GetString() : null)
                .FirstOrDefault(s => !string.IsNullOrWhiteSpace(s))
                ?? "net.minecraft.client.main.Main";

            string assetIndex = chain
                .Select(d => d.RootElement.TryGetProperty("assets", out var a) ? a.GetString()
                           : d.RootElement.TryGetProperty("assetIndex", out var ai) && ai.TryGetProperty("id", out var aid) ? aid.GetString()
                           : null)
                .FirstOrDefault(s => !string.IsNullOrWhiteSpace(s))
                ?? "legacy";

            var vars = new Dictionary<string, string>(StringComparer.Ordinal)
            {
                ["${auth_player_name}"] = account.Username,
                ["${version_name}"] = version.Id,
                ["${game_directory}"] = gameDir,
                ["${assets_root}"] = Path.Combine(mcDir, "assets"),
                ["${game_assets}"] = Path.Combine(mcDir, "assets", "virtual", "legacy"),
                ["${assets_index_name}"] = assetIndex,
                ["${auth_uuid}"] = string.IsNullOrWhiteSpace(account.Uuid) ? ConfigService.OfflineUuid(account.Username) : account.Uuid.Replace("-", ""),
                ["${auth_access_token}"] = string.IsNullOrWhiteSpace(account.AccessToken) ? "00000000000000000000000000000000" : account.AccessToken,
                ["${auth_session}"] = string.IsNullOrWhiteSpace(account.AccessToken) ? "0" : account.AccessToken,
                ["${user_type}"] = account.Type == AccountType.Microsoft ? "msa" : "mojang",
                ["${version_type}"] = "Charger Launcher",
                ["${user_properties}"] = "{}",
                ["${natives_directory}"] = nativesDir,
                ["${launcher_name}"] = "ChargerLauncher",
                ["${launcher_version}"] = "1.0.0",
                ["${classpath}"] = string.Join(";", cpEntries),
                ["${classpath_separator}"] = ";",
                ["${library_directory}"] = librariesDir,
                ["${resolution_width}"] = cfg.WindowWidth.ToString(),
                ["${resolution_height}"] = cfg.WindowHeight.ToString()
            };

            var jvmArgs = new List<string>
            {
                $"-Xms{Math.Clamp(cfg.MinMemoryMb, 256, cfg.MaxMemoryMb)}M",
                $"-Xmx{Math.Max(512, cfg.MaxMemoryMb)}M",
                "-XX:+UnlockExperimentalVMOptions",
                "-Dfml.ignoreInvalidMinecraftCertificates=true",
                "-Dfile.encoding=UTF-8"
            };

            // Add custom JVM args
            if (!string.IsNullOrWhiteSpace(cfg.CustomJvmArgs))
            {
                foreach (var token in SplitArgs(cfg.CustomJvmArgs))
                {
                    if (!jvmArgs.Contains(token)) jvmArgs.Add(token);
                }
            }

            // Authlib-injector for third-party Yggdrasil login!
            if (account.Type == AccountType.Yggdrasil && !string.IsNullOrWhiteSpace(account.YggdrasilServerUrl))
            {
                AppendLog($"[Charger] 检测到第三方外置登录 ({account.YggdrasilServerName})，准备 authlib-injector...");
                var injectorPath = await _yggdrasilService.EnsureAuthlibInjectorAsync();
                jvmArgs.Add($"-javaagent:{injectorPath}={account.YggdrasilServerUrl}");
                var prefetched = await _yggdrasilService.TryFetchPrefetchedMetadataBase64Async(account.YggdrasilServerUrl);
                if (!string.IsNullOrEmpty(prefetched))
                    jvmArgs.Add($"-Dauthlibinjector.yggdrasil.prefetched={prefetched}");
            }

            // Collect JVM args from version chain (base first, child overrides/appends)
            bool hasJvmArgsInJson = false;
            foreach (var doc in chain.AsEnumerable().Reverse())
            {
                if (doc.RootElement.TryGetProperty("arguments", out var argsEl) &&
                    argsEl.TryGetProperty("jvm", out var jvmEl))
                {
                    hasJvmArgsInJson = true;
                    AppendJsonArguments(jvmEl, jvmArgs, vars);
                }
            }

            if (!hasJvmArgsInJson)
            {
                jvmArgs.Add($"-Djava.library.path={nativesDir}");
                jvmArgs.Add("-cp");
                jvmArgs.Add(vars["${classpath}"]);
            }

            // Collect Game args
            var gameArgs = new List<string>();
            bool hasModernGameArgs = false;
            foreach (var doc in chain.AsEnumerable().Reverse())
            {
                if (doc.RootElement.TryGetProperty("arguments", out var argsEl) &&
                    argsEl.TryGetProperty("game", out var gameEl))
                {
                    hasModernGameArgs = true;
                    AppendJsonArguments(gameEl, gameArgs, vars);
                }
            }

            if (!hasModernGameArgs)
            {
                var legacyStr = chain
                    .Select(d => d.RootElement.TryGetProperty("minecraftArguments", out var ma) ? ma.GetString() : null)
                    .FirstOrDefault(s => !string.IsNullOrWhiteSpace(s));
                if (!string.IsNullOrWhiteSpace(legacyStr))
                {
                    foreach (var tok in SplitArgs(legacyStr))
                        gameArgs.Add(ReplaceVars(tok, vars));
                }
            }

            // Custom window size
            if (cfg.WindowWidth > 0 && cfg.WindowHeight > 0 && !gameArgs.Contains("--width"))
            {
                gameArgs.Add("--width");
                gameArgs.Add(cfg.WindowWidth.ToString());
                gameArgs.Add("--height");
                gameArgs.Add(cfg.WindowHeight.ToString());
            }

            // Dispose JSON documents
            foreach (var d in chain) d.Dispose();

            // Use java.exe to capture stdout/stderr reliably while hiding console window
            var launchExe = java.Path;
            if (launchExe.EndsWith("javaw.exe", StringComparison.OrdinalIgnoreCase))
            {
                var javaExe = Path.Combine(Path.GetDirectoryName(launchExe)!, "java.exe");
                if (File.Exists(javaExe)) launchExe = javaExe;
            }

            var psi = new ProcessStartInfo
            {
                FileName = launchExe,
                WorkingDirectory = gameDir,
                UseShellExecute = false,
                RedirectStandardOutput = true,
                RedirectStandardError = true,
                CreateNoWindow = true,
                StandardOutputEncoding = Encoding.UTF8,
                StandardErrorEncoding = Encoding.UTF8
            };

            foreach (var a in jvmArgs) psi.ArgumentList.Add(a);
            psi.ArgumentList.Add(mainClass);
            foreach (var a in gameArgs) psi.ArgumentList.Add(a);

            var crashDir = Path.Combine(gameDir, "crash-reports");
            var beforeCrashes = Directory.Exists(crashDir)
                ? new HashSet<string>(Directory.GetFiles(crashDir, "*.txt"), StringComparer.OrdinalIgnoreCase)
                : new HashSet<string>(StringComparer.OrdinalIgnoreCase);

            var proc = new Process { StartInfo = psi, EnableRaisingEvents = true };
            proc.OutputDataReceived += (_, e) => { if (e.Data is not null) AppendLog(e.Data); };
            proc.ErrorDataReceived += (_, e) => { if (e.Data is not null) AppendLog("[ERR] " + e.Data); };
            proc.Exited += (_, _) =>
            {
                int exitCode = proc.ExitCode;
                AppendLog($"[Charger] Minecraft 进程已退出，退出码: {exitCode}");
                _runningProcess = null;
                RunningStateChanged?.Invoke(false);

                string? newCrashFile = null;
                if (Directory.Exists(crashDir))
                {
                    newCrashFile = Directory.GetFiles(crashDir, "*.txt")
                        .Where(f => !beforeCrashes.Contains(f))
                        .OrderByDescending(File.GetLastWriteTimeUtc)
                        .FirstOrDefault();
                }

                if (exitCode != 0 || newCrashFile is not null)
                {
                    string? crashText = null;
                    if (newCrashFile is not null)
                    {
                        try { crashText = File.ReadAllText(newCrashFile); } catch { }
                    }

                    LatestCrash = new GameCrashInfo
                    {
                        VersionId = version.Id,
                        ExitCode = exitCode,
                        LogTail = GetRecentLogs(120),
                        CrashReportPath = newCrashFile,
                        CrashReportContent = crashText
                    };
                    GameCrashed?.Invoke(LatestCrash);
                }
            };

            if (!proc.Start())
                return new GameLaunchResult { Success = false, Message = "无法启动 Java 进程。" };

            _runningProcess = proc;
            RunningStateChanged?.Invoke(true);
            proc.BeginOutputReadLine();
            proc.BeginErrorReadLine();

            AppendLog($"[Charger] 游戏进程已启动 (PID: {proc.Id})");
            return new GameLaunchResult { Success = true, Message = $"已启动 Minecraft {version.Id} (PID: {proc.Id})", ProcessId = proc.Id };
        }
        catch (Exception ex)
        {
            AppendLog($"[Charger] 启动失败: {ex.Message}");
            return new GameLaunchResult { Success = false, Message = $"启动异常: {ex.Message}" };
        }
    }

    private void AppendLog(string line)
    {
        lock (_logLock)
        {
            _recentLogs.Add(line);
            if (_recentLogs.Count > 2500)
                _recentLogs.RemoveRange(0, 500);
        }
        LogReceived?.Invoke(line);
    }

    private static List<JsonDocument> LoadInheritanceChain(string mcDir, string versionId)
    {
        var list = new List<JsonDocument>();
        var visited = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        string? current = versionId;

        while (!string.IsNullOrWhiteSpace(current) && visited.Add(current))
        {
            var path = Path.Combine(mcDir, "versions", current, $"{current}.json");
            if (!File.Exists(path)) break;
            var doc = JsonDocument.Parse(File.ReadAllText(path));
            list.Add(doc);
            current = doc.RootElement.TryGetProperty("inheritsFrom", out var inh) ? inh.GetString() : null;
        }
        return list;
    }

    private static string? ResolveLibraryJarPath(JsonElement lib, string librariesDir)
    {
        if (lib.TryGetProperty("downloads", out var dl) &&
            dl.TryGetProperty("artifact", out var art) &&
            art.TryGetProperty("path", out var p))
        {
            return Path.Combine(librariesDir, p.GetString()!.Replace('/', Path.DirectorySeparatorChar));
        }

        if (lib.TryGetProperty("name", out var nameProp))
        {
            var rel = MinecraftVersionService.MavenNameToRelativePath(nameProp.GetString()!);
            if (rel is not null)
                return Path.Combine(librariesDir, rel);
        }
        return null;
    }

    private static void AppendJsonArguments(JsonElement arr, List<string> target, Dictionary<string, string> vars)
    {
        foreach (var item in arr.EnumerateArray())
        {
            if (item.ValueKind == JsonValueKind.String)
            {
                target.Add(ReplaceVars(item.GetString()!, vars));
            }
            else if (item.ValueKind == JsonValueKind.Object)
            {
                if (!MinecraftVersionService.IsRuleAllowedOnWindows(item)) continue;
                if (!item.TryGetProperty("value", out var val)) continue;

                if (val.ValueKind == JsonValueKind.String)
                    target.Add(ReplaceVars(val.GetString()!, vars));
                else if (val.ValueKind == JsonValueKind.Array)
                {
                    foreach (var v in val.EnumerateArray())
                    {
                        if (v.ValueKind == JsonValueKind.String)
                            target.Add(ReplaceVars(v.GetString()!, vars));
                    }
                }
            }
        }
    }

    private static string ReplaceVars(string input, Dictionary<string, string> vars)
    {
        var result = input;
        foreach (var kv in vars)
        {
            if (result.Contains(kv.Key, StringComparison.Ordinal))
                result = result.Replace(kv.Key, kv.Value, StringComparison.Ordinal);
        }
        return result;
    }

    private static IEnumerable<string> SplitArgs(string text)
    {
        var list = new List<string>();
        var current = new StringBuilder();
        bool inQuotes = false;
        foreach (char c in text)
        {
            if (c == '"') { inQuotes = !inQuotes; continue; }
            if (char.IsWhiteSpace(c) && !inQuotes)
            {
                if (current.Length > 0) { list.Add(current.ToString()); current.Clear(); }
            }
            else current.Append(c);
        }
        if (current.Length > 0) list.Add(current.ToString());
        return list;
    }
}
