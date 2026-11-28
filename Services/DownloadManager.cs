using System.Collections.Concurrent;
using System.Collections.ObjectModel;
using System.Diagnostics;
using System.IO;
using System.Net;
using System.Net.Http;
using System.Security.Cryptography;
using System.Windows;
using GemCraftLauncher.Infrastructure;
using GemCraftLauncher.Models;

namespace GemCraftLauncher.Services;

public sealed record DownloadFileJob(string Url, string TargetPath, string? ExpectedSha1 = null, long ExpectedSize = 0);

public sealed class DownloadTaskTracker : ObservableObject
{
    private string _title = "";
    private string _statusText = "准备中...";
    private double _progress;
    private int _completedFiles;
    private int _totalFiles;
    private double _speedMbps;
    private bool _isCompleted;
    private bool _isFailed;
    private bool _isCancelled;

    public string Id { get; } = Guid.NewGuid().ToString("N");
    public CancellationTokenSource Cts { get; } = new();

    public string Title { get => _title; set => SetProperty(ref _title, value); }
    public string StatusText { get => _statusText; set => SetProperty(ref _statusText, value); }
    public double Progress { get => _progress; set => SetProperty(ref _progress, value); }
    public int CompletedFiles { get => _completedFiles; set => SetProperty(ref _completedFiles, value); }
    public int TotalFiles { get => _totalFiles; set => SetProperty(ref _totalFiles, value); }
    public double SpeedMbps { get => _speedMbps; set => SetProperty(ref _speedMbps, value); }
    public bool IsCompleted { get => _isCompleted; set => SetProperty(ref _isCompleted, value); }
    public bool IsFailed { get => _isFailed; set => SetProperty(ref _isFailed, value); }
    public bool IsCancelled { get => _isCancelled; set => SetProperty(ref _isCancelled, value); }

    public string DetailText => TotalFiles > 0
        ? $"{CompletedFiles}/{TotalFiles} 文件 · {SpeedMbps:F1} MB/s"
        : StatusText;

    public void NotifyDetails() => OnPropertyChanged(nameof(DetailText));
}

public sealed class DownloadManager
{
    private readonly ConfigService _configService;
    public HttpClient Http { get; }
    public ObservableCollection<DownloadTaskTracker> Tasks { get; } = [];

    public DownloadManager(ConfigService configService)
    {
        _configService = configService;
        var handler = new SocketsHttpHandler
        {
            MaxConnectionsPerServer = 64,
            PooledConnectionLifetime = TimeSpan.FromMinutes(3),
            AutomaticDecompression = DecompressionMethods.GZip | DecompressionMethods.Deflate
        };
        Http = new HttpClient(handler)
        {
            Timeout = TimeSpan.FromMinutes(3)
        };
        Http.DefaultRequestHeaders.UserAgent.ParseAdd("ChargerLauncher/1.0 (Minecraft Java AI Launcher)");
    }

    public string RewriteUrl(string url)
    {
        if (_configService.Config.DownloadSource != DownloadSourceType.BmclApi)
            return url;

        return url
            .Replace("https://piston-meta.mojang.com", "https://bmclapi2.bangbang93.com", StringComparison.OrdinalIgnoreCase)
            .Replace("https://launchermeta.mojang.com", "https://bmclapi2.bangbang93.com", StringComparison.OrdinalIgnoreCase)
            .Replace("https://launcher.mojang.com", "https://bmclapi2.bangbang93.com", StringComparison.OrdinalIgnoreCase)
            .Replace("https://piston-data.mojang.com", "https://bmclapi2.bangbang93.com", StringComparison.OrdinalIgnoreCase)
            .Replace("https://resources.download.minecraft.net", "https://bmclapi2.bangbang93.com/assets", StringComparison.OrdinalIgnoreCase)
            .Replace("https://libraries.minecraft.net", "https://bmclapi2.bangbang93.com/maven", StringComparison.OrdinalIgnoreCase)
            .Replace("https://maven.fabricmc.net", "https://bmclapi2.bangbang93.com/maven", StringComparison.OrdinalIgnoreCase)
            .Replace("https://meta.fabricmc.net", "https://bmclapi2.bangbang93.com/fabric-meta", StringComparison.OrdinalIgnoreCase)
            .Replace("https://maven.minecraftforge.net", "https://bmclapi2.bangbang93.com/maven", StringComparison.OrdinalIgnoreCase)
            .Replace("https://files.minecraftforge.net/maven", "https://bmclapi2.bangbang93.com/maven", StringComparison.OrdinalIgnoreCase)
            .Replace("https://maven.neoforged.net/releases", "https://bmclapi2.bangbang93.com/maven", StringComparison.OrdinalIgnoreCase);
    }

    public DownloadTaskTracker CreateTask(string title)
    {
        var tracker = new DownloadTaskTracker { Title = title };
        RunOnUi(() => Tasks.Insert(0, tracker));
        return tracker;
    }

    public async Task<string> GetStringWithFallbackAsync(string originalUrl, CancellationToken ct = default)
    {
        var rewritten = RewriteUrl(originalUrl);
        try
        {
            return await Http.GetStringAsync(rewritten, ct);
        }
        catch when (rewritten != originalUrl)
        {
            return await Http.GetStringAsync(originalUrl, ct);
        }
    }

    public async Task DownloadBatchAsync(
        IReadOnlyList<DownloadFileJob> jobs,
        DownloadTaskTracker tracker,
        string stagePrefix = "正在下载")
    {
        var ct = tracker.Cts.Token;
        var distinct = jobs
            .GroupBy(j => Path.GetFullPath(j.TargetPath), StringComparer.OrdinalIgnoreCase)
            .Select(g => g.First())
            .ToList();

        RunOnUi(() =>
        {
            tracker.TotalFiles = distinct.Count;
            tracker.CompletedFiles = 0;
            tracker.StatusText = $"{stagePrefix} ({distinct.Count} 个文件)...";
            tracker.NotifyDetails();
        });

        if (distinct.Count == 0) return;

        int concurrency = Math.Clamp(_configService.Config.MaxDownloadConcurrency, 4, 64);
        using var sem = new SemaphoreSlim(concurrency);
        long bytesDownloaded = 0;
        int completed = 0;
        var sw = Stopwatch.StartNew();
        var errors = new ConcurrentBag<string>();

        var tasks = distinct.Select(async job =>
        {
            await sem.WaitAsync(ct);
            try
            {
                if (IsFileValid(job.TargetPath, job.ExpectedSha1, job.ExpectedSize))
                {
                    var done = Interlocked.Increment(ref completed);
                    UpdateProgress(tracker, done, distinct.Count, Interlocked.Read(ref bytesDownloaded), sw, stagePrefix);
                    return;
                }

                var dir = Path.GetDirectoryName(job.TargetPath);
                if (!string.IsNullOrEmpty(dir)) Directory.CreateDirectory(dir);

                var bytes = await DownloadSingleWithFallbackAsync(job.Url, job.TargetPath, job.ExpectedSha1, ct);
                Interlocked.Add(ref bytesDownloaded, bytes);
                var doneNow = Interlocked.Increment(ref completed);
                UpdateProgress(tracker, doneNow, distinct.Count, Interlocked.Read(ref bytesDownloaded), sw, stagePrefix);
            }
            catch (OperationCanceledException)
            {
                throw;
            }
            catch (Exception ex)
            {
                errors.Add($"{Path.GetFileName(job.TargetPath)}: {ex.Message}");
            }
            finally
            {
                sem.Release();
            }
        });

        await Task.WhenAll(tasks);

        if (!errors.IsEmpty && errors.Count > Math.Max(3, distinct.Count / 10))
        {
            throw new IOException($"部分文件下载失败（共 {errors.Count} 个）: {errors.First()}");
        }
    }

    public async Task<long> DownloadSingleWithFallbackAsync(
        string originalUrl,
        string targetPath,
        string? expectedSha1,
        CancellationToken ct)
    {
        var urls = new List<string>();
        var primary = RewriteUrl(originalUrl);
        urls.Add(primary);
        if (!string.Equals(primary, originalUrl, StringComparison.OrdinalIgnoreCase))
            urls.Add(originalUrl);

        Exception? lastEx = null;
        for (int attempt = 0; attempt < 3; attempt++)
        {
            foreach (var url in urls)
            {
                ct.ThrowIfCancellationRequested();
                var tempPath = targetPath + ".tmp." + Guid.NewGuid().ToString("N")[..6];
                try
                {
                    using var resp = await Http.GetAsync(url, HttpCompletionOption.ResponseHeadersRead, ct);
                    resp.EnsureSuccessStatusCode();

                    long totalRead = 0;
                    await using (var netStream = await resp.Content.ReadAsStreamAsync(ct))
                    await using (var fs = new FileStream(tempPath, FileMode.Create, FileAccess.Write, FileShare.None, 81920, true))
                    {
                        var buffer = new byte[81920];
                        int read;
                        while ((read = await netStream.ReadAsync(buffer, ct)) > 0)
                        {
                            await fs.WriteAsync(buffer.AsMemory(0, read), ct);
                            totalRead += read;
                        }
                    }

                    if (!string.IsNullOrWhiteSpace(expectedSha1))
                    {
                        var actual = ComputeSha1(tempPath);
                        if (!string.Equals(actual, expectedSha1, StringComparison.OrdinalIgnoreCase))
                        {
                            File.Delete(tempPath);
                            throw new IOException($"SHA1 校验失败: {Path.GetFileName(targetPath)}");
                        }
                    }

                    File.Move(tempPath, targetPath, overwrite: true);
                    return totalRead;
                }
                catch (Exception ex) when (ex is not OperationCanceledException)
                {
                    lastEx = ex;
                    try { if (File.Exists(tempPath)) File.Delete(tempPath); } catch { }
                }
            }
            await Task.Delay(300 * (attempt + 1), ct);
        }

        throw lastEx ?? new IOException($"下载失败: {originalUrl}");
    }

    private static bool IsFileValid(string path, string? expectedSha1, long expectedSize)
    {
        if (!File.Exists(path)) return false;
        var fi = new FileInfo(path);
        if (fi.Length == 0) return false;
        if (expectedSize > 0 && fi.Length != expectedSize) return false;
        if (!string.IsNullOrWhiteSpace(expectedSha1))
        {
            return string.Equals(ComputeSha1(path), expectedSha1, StringComparison.OrdinalIgnoreCase);
        }
        return true;
    }

    public static string ComputeSha1(string filePath)
    {
        using var fs = File.OpenRead(filePath);
        var hash = SHA1.HashData(fs);
        return Convert.ToHexString(hash).ToLowerInvariant();
    }

    private static void UpdateProgress(
        DownloadTaskTracker tracker,
        int completed,
        int total,
        long bytes,
        Stopwatch sw,
        string prefix)
    {
        var elapsed = Math.Max(0.2, sw.Elapsed.TotalSeconds);
        var mbps = bytes / (1024.0 * 1024.0) / elapsed;
        var pct = total > 0 ? (double)completed / total * 100.0 : 100.0;
        RunOnUi(() =>
        {
            tracker.CompletedFiles = completed;
            tracker.TotalFiles = total;
            tracker.Progress = pct;
            tracker.SpeedMbps = mbps;
            tracker.StatusText = $"{prefix} {pct:F0}%";
            tracker.NotifyDetails();
        });
    }

    public static void RunOnUi(Action action)
    {
        if (Application.Current?.Dispatcher is { } d)
        {
            if (d.CheckAccess()) action();
            else d.BeginInvoke(action);
        }
        else
        {
            action();
        }
    }
}
