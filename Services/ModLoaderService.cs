using System.Diagnostics;
using System.IO;
using System.Text.Json;
using GemCraftLauncher.Models;

namespace GemCraftLauncher.Services;

public sealed class ModLoaderService
{
    private readonly ConfigService _configService;
    private readonly DownloadManager _downloader;
    private readonly MinecraftVersionService _versionService;
    private readonly JavaDetector _javaDetector;

    public ModLoaderService(
        ConfigService configService,
        DownloadManager downloader,
        MinecraftVersionService versionService,
        JavaDetector javaDetector)
    {
        _configService = configService;
        _downloader = downloader;
        _versionService = versionService;
        _javaDetector = javaDetector;
    }

    public async Task<List<LoaderVersionOption>> GetLoaderVersionsAsync(
        string mcVersion,
        ModLoaderType loader,
        CancellationToken ct = default)
    {
        var list = new List<LoaderVersionOption>();
        if (loader == ModLoaderType.Vanilla) return list;

        try
        {
            switch (loader)
            {
                case ModLoaderType.Fabric:
                {
                    var url = $"https://meta.fabricmc.net/v2/versions/loader/{mcVersion}";
                    var json = await _downloader.GetStringWithFallbackAsync(url, ct);
                    using var doc = JsonDocument.Parse(json);
                    foreach (var item in doc.RootElement.EnumerateArray().Take(25))
                    {
                        var l = item.GetProperty("loader");
                        var ver = l.GetProperty("version").GetString() ?? "";
                        var stable = l.TryGetProperty("stable", out var st) && st.GetBoolean();
                        list.Add(new LoaderVersionOption { Version = ver, RawId = ver, IsStable = stable });
                    }
                    break;
                }
                case ModLoaderType.Quilt:
                {
                    var url = $"https://meta.quiltmc.org/v3/versions/loader/{mcVersion}";
                    var json = await _downloader.GetStringWithFallbackAsync(url, ct);
                    using var doc = JsonDocument.Parse(json);
                    foreach (var item in doc.RootElement.EnumerateArray().Take(25))
                    {
                        var l = item.GetProperty("loader");
                        var ver = l.GetProperty("version").GetString() ?? "";
                        list.Add(new LoaderVersionOption { Version = ver, RawId = ver, IsStable = !ver.Contains("beta", StringComparison.OrdinalIgnoreCase) });
                    }
                    break;
                }
                case ModLoaderType.Forge:
                {
                    var url = $"https://bmclapi2.bangbang93.com/forge/minecraft/{mcVersion}";
                    var json = await _downloader.Http.GetStringAsync(url, ct);
                    using var doc = JsonDocument.Parse(json);
                    foreach (var item in doc.RootElement.EnumerateArray().OrderByDescending(x => x.TryGetProperty("build", out var b) ? b.GetInt32() : 0).Take(25))
                    {
                        var ver = item.GetProperty("version").GetString() ?? "";
                        var build = item.TryGetProperty("build", out var b) ? b.GetInt32().ToString() : ver;
                        list.Add(new LoaderVersionOption { Version = ver, RawId = build, IsStable = true });
                    }
                    break;
                }
                case ModLoaderType.NeoForge:
                {
                    var url = $"https://bmclapi2.bangbang93.com/neoforge/list/{mcVersion}";
                    var json = await _downloader.Http.GetStringAsync(url, ct);
                    using var doc = JsonDocument.Parse(json);
                    foreach (var item in doc.RootElement.EnumerateArray().Reverse().Take(25))
                    {
                        var ver = item.GetProperty("version").GetString() ?? "";
                        var raw = item.TryGetProperty("rawVersion", out var rv) ? rv.GetString() ?? ver : ver;
                        list.Add(new LoaderVersionOption
                        {
                            Version = ver,
                            RawId = raw,
                            IsStable = !ver.Contains("beta", StringComparison.OrdinalIgnoreCase)
                        });
                    }
                    break;
                }
            }
        }
        catch { }

        return list;
    }

    public async Task<string> InstallWithLoaderAsync(
        RemoteVersionItem vanillaVersion,
        ModLoaderType loader,
        LoaderVersionOption? loaderOption,
        IReadOnlyList<JavaRuntimeInfo> detectedJavas)
    {
        if (loader == ModLoaderType.Vanilla || loaderOption is null)
        {
            await _versionService.InstallVanillaAsync(vanillaVersion);
            return vanillaVersion.Id;
        }

        var tracker = _downloader.CreateTask($"安装 {vanillaVersion.Id} + {loader} {loaderOption.Version}");
        var ct = tracker.Cts.Token;

        try
        {
            // Step 1: Ensure vanilla base is installed
            await _versionService.InstallVanillaAsync(vanillaVersion, tracker);

            var mcDir = _configService.Config.MinecraftDir;
            var librariesDir = Path.Combine(mcDir, "libraries");

            if (loader is ModLoaderType.Fabric or ModLoaderType.Quilt)
            {
                DownloadManager.RunOnUi(() => tracker.StatusText = $"获取 {loader} 配置文件...");
                var profileUrl = loader == ModLoaderType.Fabric
                    ? $"https://meta.fabricmc.net/v2/versions/loader/{vanillaVersion.Id}/{loaderOption.Version}/profile/json"
                    : $"https://meta.quiltmc.org/v3/versions/loader/{vanillaVersion.Id}/{loaderOption.Version}/profile/json";

                var profileJson = await _downloader.GetStringWithFallbackAsync(profileUrl, ct);
                using var doc = JsonDocument.Parse(profileJson);
                var versionId = doc.RootElement.GetProperty("id").GetString()!;

                var verDir = Path.Combine(mcDir, "versions", versionId);
                Directory.CreateDirectory(verDir);
                await File.WriteAllTextAsync(Path.Combine(verDir, $"{versionId}.json"), profileJson, ct);

                var jobs = new List<DownloadFileJob>();
                var natives = new List<string>();
                MinecraftVersionService.CollectLibraryJobs(doc.RootElement, librariesDir, jobs, natives);
                await _downloader.DownloadBatchAsync(jobs, tracker, $"下载 {loader} 依赖库");

                DownloadManager.RunOnUi(() =>
                {
                    tracker.Progress = 100;
                    tracker.IsCompleted = true;
                    tracker.StatusText = $"{versionId} 安装完成";
                    tracker.NotifyDetails();
                });
                return versionId;
            }
            else
            {
                // Forge / NeoForge official installer execution
                var java = JavaDetector.SelectBestJava(detectedJavas, MinecraftVersionService.InferRequiredJava(vanillaVersion.Id), _configService.Config.SelectedJavaPath)
                    ?? throw new InvalidOperationException("安装 Forge/NeoForge 需要本地 Java 环境，请先安装 Java。");

                var tempDir = Path.Combine(_configService.AppDataDir, "temp");
                Directory.CreateDirectory(tempDir);
                var installerJar = Path.Combine(tempDir, $"{loader.ToString().ToLowerInvariant()}-{vanillaVersion.Id}-{loaderOption.Version}-installer.jar");

                string installerUrl = loader == ModLoaderType.Forge
                    ? $"https://bmclapi2.bangbang93.com/forge/download?mcversion={vanillaVersion.Id}&version={loaderOption.Version}&category=installer&format=jar"
                    : $"https://bmclapi2.bangbang93.com/neoforge/version/{loaderOption.RawId}/download/installer.jar";

                DownloadManager.RunOnUi(() => tracker.StatusText = $"下载 {loader} 安装器...");
                await _downloader.DownloadSingleWithFallbackAsync(installerUrl, installerJar, null, ct);

                // Ensure launcher_profiles.json exists (required by Forge/NeoForge installer)
                var profilesPath = Path.Combine(mcDir, "launcher_profiles.json");
                if (!File.Exists(profilesPath))
                    await File.WriteAllTextAsync(profilesPath, "{\"profiles\":{}}", ct);

                DownloadManager.RunOnUi(() => tracker.StatusText = $"正在运行 {loader} 安装器（处理补丁中，请稍候）...");
                var javaExe = java.Path.EndsWith("javaw.exe", StringComparison.OrdinalIgnoreCase)
                    ? Path.Combine(Path.GetDirectoryName(java.Path)!, "java.exe")
                    : java.Path;
                if (!File.Exists(javaExe)) javaExe = java.Path;

                var beforeDirs = Directory.Exists(Path.Combine(mcDir, "versions"))
                    ? Directory.GetDirectories(Path.Combine(mcDir, "versions")).ToHashSet(StringComparer.OrdinalIgnoreCase)
                    : new HashSet<string>(StringComparer.OrdinalIgnoreCase);

                var psi = new ProcessStartInfo
                {
                    FileName = javaExe,
                    Arguments = $"-jar \"{installerJar}\" --installClient \"{mcDir}\"",
                    WorkingDirectory = mcDir,
                    UseShellExecute = false,
                    RedirectStandardOutput = true,
                    RedirectStandardError = true,
                    CreateNoWindow = true
                };

                using var proc = Process.Start(psi) ?? throw new InvalidOperationException("无法启动安装器进程");
                var outTask = proc.StandardOutput.ReadToEndAsync(ct);
                var errTask = proc.StandardError.ReadToEndAsync(ct);
                await proc.WaitForExitAsync(ct);
                var stdOut = await outTask;
                var stdErr = await errTask;

                if (proc.ExitCode != 0)
                    throw new InvalidOperationException($"{loader} 安装器返回错误码 {proc.ExitCode}: {stdErr.Split('\n').LastOrDefault()}");

                var newDir = Directory.GetDirectories(Path.Combine(mcDir, "versions"))
                    .FirstOrDefault(d => !beforeDirs.Contains(d));
                var installedId = newDir is not null ? Path.GetFileName(newDir) : $"{vanillaVersion.Id}-{loader}-{loaderOption.Version}";

                DownloadManager.RunOnUi(() =>
                {
                    tracker.Progress = 100;
                    tracker.IsCompleted = true;
                    tracker.StatusText = $"{installedId} 安装完成";
                    tracker.NotifyDetails();
                });
                return installedId;
            }
        }
        catch (Exception ex)
        {
            DownloadManager.RunOnUi(() =>
            {
                tracker.IsFailed = true;
                tracker.StatusText = $"失败: {ex.Message}";
                tracker.NotifyDetails();
            });
            throw;
        }
    }
}
