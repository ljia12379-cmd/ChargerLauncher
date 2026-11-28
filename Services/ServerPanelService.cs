using System.Diagnostics;
using System.IO;
using System.Net.Http;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace GemCraftLauncher.Services;

public sealed class ServerPanelService : IDisposable
{
    private static readonly HttpClient Http = new() { Timeout = TimeSpan.FromSeconds(2) };
    private readonly SemaphoreSlim _gate = new(1, 1);
    private Process? _process;

    public string? PanelDirectory { get; private set; }
    public string PanelUrl { get; private set; } = "http://127.0.0.1:25580";
    public bool IsRunning { get; private set; }
    public string StatusText { get; private set; } = "未启动";
    public string? LastError { get; private set; }

    public event Action? StateChanged;

    public string? ResolvePanelDirectory()
    {
        var candidates = new List<string>
        {
            Path.Combine(AppContext.BaseDirectory, "mc一键开服"),
            Path.Combine(Environment.CurrentDirectory, "mc一键开服")
        };

        var dir = new DirectoryInfo(AppContext.BaseDirectory);
        for (int i = 0; i < 6 && dir is not null; i++, dir = dir.Parent)
        {
            candidates.Add(Path.Combine(dir.FullName, "mc一键开服"));
        }

        foreach (var path in candidates.Distinct(StringComparer.OrdinalIgnoreCase))
        {
            if (File.Exists(Path.Combine(path, "server", "index.js")))
            {
                PanelDirectory = path;
                return path;
            }
        }

        return null;
    }

    public async Task<(bool Ok, string Url, string Message)> EnsureStartedAsync(CancellationToken ct = default)
    {
        await _gate.WaitAsync(ct);
        try
        {
            LastError = null;
            var panelDir = ResolvePanelDirectory();
            if (panelDir is null)
            {
                return Fail("未找到「mc一键开服」面板目录（缺少 server/index.js）");
            }

            // 1. Check if already running (from lock file or default port)
            var existingUrl = await DetectRunningUrlAsync(panelDir, ct);
            if (!string.IsNullOrEmpty(existingUrl))
            {
                PanelUrl = existingUrl;
                IsRunning = true;
                StatusText = $"运行中 · {existingUrl}";
                StateChanged?.Invoke();
                return (true, existingUrl, StatusText);
            }

            // 2. Find Node.js executable
            var nodeExe = FindNodeExecutable();
            if (nodeExe is null)
            {
                return Fail("未检测到 Node.js（需要 Node.js 18+），请先安装 https://nodejs.org/");
            }

            StatusText = "正在启动开服面板…";
            StateChanged?.Invoke();

            var psi = new ProcessStartInfo
            {
                FileName = nodeExe,
                Arguments = "\"server\\index.js\" 25580",
                WorkingDirectory = panelDir,
                UseShellExecute = false,
                CreateNoWindow = true,
                RedirectStandardOutput = true,
                RedirectStandardError = true
            };
            psi.Environment["NO_OPEN"] = "1";
            psi.Environment["PORT"] = "25580";

            var proc = new Process { StartInfo = psi, EnableRaisingEvents = true };
            string? discoveredUrl = null;
            var stderrLines = new List<string>();

            proc.OutputDataReceived += (_, e) =>
            {
                if (string.IsNullOrEmpty(e.Data)) return;
                var m = Regex.Match(e.Data, @"http://127\.0\.0\.1:\d+");
                if (m.Success) discoveredUrl = m.Value;
            };
            proc.ErrorDataReceived += (_, e) =>
            {
                if (!string.IsNullOrWhiteSpace(e.Data))
                {
                    lock (stderrLines) stderrLines.Add(e.Data);
                }
            };
            proc.Exited += (_, _) =>
            {
                if (ReferenceEquals(_process, proc))
                {
                    IsRunning = false;
                    StatusText = "已停止";
                    StateChanged?.Invoke();
                }
            };

            if (!proc.Start())
            {
                return Fail("无法启动 Node.js 开服面板进程");
            }

            _process = proc;
            proc.BeginOutputReadLine();
            proc.BeginErrorReadLine();

            // 3. Poll until panel HTTP server responds
            var deadline = DateTime.UtcNow.AddSeconds(12);
            while (DateTime.UtcNow < deadline && !ct.IsCancellationRequested)
            {
                var probeUrl = discoveredUrl ?? await ReadLockUrlAsync(panelDir) ?? "http://127.0.0.1:25580";
                if (await IsHttpAliveAsync(probeUrl, ct))
                {
                    PanelUrl = probeUrl;
                    IsRunning = true;
                    StatusText = $"运行中 · {probeUrl}";
                    StateChanged?.Invoke();
                    return (true, probeUrl, StatusText);
                }

                if (proc.HasExited)
                {
                    // Single-instance exit? Check if another instance is alive
                    var alive = await DetectRunningUrlAsync(panelDir, ct);
                    if (!string.IsNullOrEmpty(alive))
                    {
                        _process = null;
                        PanelUrl = alive;
                        IsRunning = true;
                        StatusText = $"运行中 · {alive}";
                        StateChanged?.Invoke();
                        return (true, alive, StatusText);
                    }

                    string errDetail;
                    lock (stderrLines) errDetail = string.Join(" | ", stderrLines.TakeLast(3));
                    return Fail(string.IsNullOrWhiteSpace(errDetail)
                        ? $"开服面板进程提前退出（代码 {proc.ExitCode}）"
                        : $"开服面板启动失败：{errDetail}");
                }

                await Task.Delay(250, ct);
            }

            return Fail("等待开服面板响应超时，请点击「重启服务」重试");
        }
        finally
        {
            _gate.Release();
        }
    }

    public async Task<(bool Ok, string Url, string Message)> RestartAsync(CancellationToken ct = default)
    {
        Stop();
        await Task.Delay(400, ct);
        return await EnsureStartedAsync(ct);
    }

    public void Stop()
    {
        try
        {
            if (_process is { HasExited: false } proc)
            {
                proc.Kill(entireProcessTree: true);
                proc.WaitForExit(2000);
            }
        }
        catch
        {
            // Ignore shutdown races
        }
        finally
        {
            _process?.Dispose();
            _process = null;
            IsRunning = false;
            StatusText = "已停止";
            StateChanged?.Invoke();
        }
    }

    private (bool, string, string) Fail(string message)
    {
        LastError = message;
        IsRunning = false;
        StatusText = "启动失败";
        StateChanged?.Invoke();
        return (false, PanelUrl, message);
    }

    private static async Task<string?> DetectRunningUrlAsync(string panelDir, CancellationToken ct)
    {
        var lockUrl = await ReadLockUrlAsync(panelDir);
        if (!string.IsNullOrEmpty(lockUrl) && await IsHttpAliveAsync(lockUrl, ct))
            return lockUrl;

        const string fallback = "http://127.0.0.1:25580";
        if (await IsHttpAliveAsync(fallback, ct))
            return fallback;

        return null;
    }

    private static async Task<string?> ReadLockUrlAsync(string panelDir)
    {
        try
        {
            var lockPath = Path.Combine(panelDir, "data", "panel.lock");
            if (!File.Exists(lockPath)) return null;
            var json = await File.ReadAllTextAsync(lockPath);
            using var doc = JsonDocument.Parse(json);
            if (doc.RootElement.TryGetProperty("url", out var urlProp) && urlProp.ValueKind == JsonValueKind.String)
                return urlProp.GetString();
            if (doc.RootElement.TryGetProperty("port", out var portProp) && portProp.TryGetInt32(out int port))
                return $"http://127.0.0.1:{port}";
        }
        catch
        {
            // Ignore lock parse errors
        }
        return null;
    }

    private static async Task<bool> IsHttpAliveAsync(string url, CancellationToken ct)
    {
        try
        {
            using var res = await Http.GetAsync(url, ct);
            return (int)res.StatusCode < 500;
        }
        catch
        {
            return false;
        }
    }

    private static string? FindNodeExecutable()
    {
        var direct = new[]
        {
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "nodejs", "node.exe"),
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86), "nodejs", "node.exe"),
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Programs", "nodejs", "node.exe")
        };

        var pathEnv = Environment.GetEnvironmentVariable("PATH") ?? string.Empty;
        foreach (var dir in pathEnv.Split(Path.PathSeparator, StringSplitOptions.RemoveEmptyEntries))
        {
            try
            {
                var candidate = Path.Combine(dir.Trim(), "node.exe");
                if (File.Exists(candidate)) return candidate;
            }
            catch { }
        }

        return direct.FirstOrDefault(File.Exists);
    }

    public void Dispose()
    {
        Stop();
        _gate.Dispose();
    }
}
