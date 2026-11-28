using System.IO;
using System.IO.Compression;
using System.Text.Json;
using GemCraftLauncher.Models;

namespace GemCraftLauncher.Services;

public sealed class MinecraftVersionService
{
    private const string MojangManifestUrl = "https://piston-meta.mojang.com/mc/game/version_manifest_v2.json";
    private readonly ConfigService _configService;
    private readonly DownloadManager _downloader;

    private List<RemoteVersionItem>? _cachedRemoteVersions;

    public MinecraftVersionService(ConfigService configService, DownloadManager downloader)
    {
        _configService = configService;
        _downloader = downloader;
    }

    public async Task<List<RemoteVersionItem>> GetRemoteVersionsAsync(bool forceRefresh = false, CancellationToken ct = default)
    {
        if (!forceRefresh && _cachedRemoteVersions is { Count: > 0 })
            return _cachedRemoteVersions;

        var json = await _downloader.GetStringWithFallbackAsync(MojangManifestUrl, ct);
        using var doc = JsonDocument.Parse(json);
        var list = new List<RemoteVersionItem>();
        foreach (var v in doc.RootElement.GetProperty("versions").EnumerateArray())
        {
            list.Add(new RemoteVersionItem
            {
                Id = v.GetProperty("id").GetString() ?? "",
                Type = v.GetProperty("type").GetString() ?? "release",
                Url = v.GetProperty("url").GetString() ?? "",
                Sha1 = v.TryGetProperty("sha1", out var s) ? s.GetString() ?? "" : "",
                ReleaseTime = v.TryGetProperty("releaseTime", out var rt) && DateTimeOffset.TryParse(rt.GetString(), out var dt)
                    ? dt : DateTimeOffset.MinValue
            });
        }

        _cachedRemoteVersions = list;
        return list;
    }

    public List<InstalledVersionInfo> ScanInstalledVersions()
    {
        var results = new List<InstalledVersionInfo>();
        var mcDir = _configService.Config.MinecraftDir;
        var versionsDir = Path.Combine(mcDir, "versions");
        if (!Directory.Exists(versionsDir)) return results;

        foreach (var dir in Directory.EnumerateDirectories(versionsDir))
        {
            var id = Path.GetFileName(dir);
            var jsonPath = Path.Combine(dir, $"{id}.json");
            if (!File.Exists(jsonPath)) continue;

            try
            {
                using var doc = JsonDocument.Parse(File.ReadAllText(jsonPath));
                var root = doc.RootElement;

                string baseVersion = root.TryGetProperty("inheritsFrom", out var inh)
                    ? inh.GetString() ?? id
                    : id;

                var (loader, loaderVer) = DetectLoader(id, root);

                int requiredJava = 17;
                if (root.TryGetProperty("javaVersion", out var jv) &&
                    jv.TryGetProperty("majorVersion", out var mj))
                {
                    requiredJava = mj.GetInt32();
                }
                else
                {
                    requiredJava = InferRequiredJava(baseVersion);
                }

                string gameDir = _configService.Config.VersionIsolation ? dir : mcDir;
                string modsDir = Path.Combine(gameDir, "mods");
                int modCount = Directory.Exists(modsDir)
                    ? Directory.EnumerateFiles(modsDir, "*.jar").Count()
                    : 0;

                results.Add(new InstalledVersionInfo
                {
                    Id = id,
                    BaseVersion = baseVersion,
                    Loader = loader,
                    LoaderVersion = loaderVer,
                    VersionDir = dir,
                    GameDir = gameDir,
                    ReleaseType = root.TryGetProperty("type", out var t) ? t.GetString() ?? "release" : "release",
                    RequiredJavaVersion = requiredJava,
                    ModCount = modCount,
                    LastPlayed = File.GetLastWriteTime(jsonPath)
                });
            }
            catch { }
        }

        return results.OrderByDescending(v => v.LastPlayed).ToList();
    }

    public async Task InstallVanillaAsync(RemoteVersionItem version, DownloadTaskTracker? existingTracker = null)
    {
        var tracker = existingTracker ?? _downloader.CreateTask($"下载 Minecraft {version.Id}");
        var ct = tracker.Cts.Token;

        try
        {
            var mcDir = _configService.Config.MinecraftDir;
            var versionDir = Path.Combine(mcDir, "versions", version.Id);
            Directory.CreateDirectory(versionDir);

            // 1. Download version JSON
            DownloadManager.RunOnUi(() => tracker.StatusText = $"获取 {version.Id} 版本元数据...");
            var jsonPath = Path.Combine(versionDir, $"{version.Id}.json");
            var versionJsonText = await _downloader.GetStringWithFallbackAsync(version.Url, ct);
            await File.WriteAllTextAsync(jsonPath, versionJsonText, ct);

            using var doc = JsonDocument.Parse(versionJsonText);
            var root = doc.RootElement;

            var jobs = new List<DownloadFileJob>();

            // 2. Client JAR
            if (root.TryGetProperty("downloads", out var downloads) &&
                downloads.TryGetProperty("client", out var client))
            {
                var clientUrl = client.GetProperty("url").GetString()!;
                var clientSha1 = client.TryGetProperty("sha1", out var s) ? s.GetString() : null;
                var clientSize = client.TryGetProperty("size", out var sz) ? sz.GetInt64() : 0;
                jobs.Add(new DownloadFileJob(clientUrl, Path.Combine(versionDir, $"{version.Id}.jar"), clientSha1, clientSize));
            }

            // 3. Libraries & Natives
            var librariesDir = Path.Combine(mcDir, "libraries");
            var nativesToExtract = new List<string>();
            CollectLibraryJobs(root, librariesDir, jobs, nativesToExtract);

            // Download Client + Libraries first
            await _downloader.DownloadBatchAsync(jobs, tracker, $"下载核心与依赖 ({version.Id})");

            // Extract Natives
            if (nativesToExtract.Count > 0)
            {
                DownloadManager.RunOnUi(() => tracker.StatusText = "解压本地原生库 (Natives)...");
                var nativesDir = Path.Combine(versionDir, "natives");
                Directory.CreateDirectory(nativesDir);
                foreach (var nativeJar in nativesToExtract.Distinct(StringComparer.OrdinalIgnoreCase))
                {
                    if (File.Exists(nativeJar))
                        ExtractNativeJar(nativeJar, nativesDir);
                }
            }

            // 4. Asset Index & Objects
            if (root.TryGetProperty("assetIndex", out var assetIndex))
            {
                var idxId = assetIndex.GetProperty("id").GetString()!;
                var idxUrl = assetIndex.GetProperty("url").GetString()!;
                var indexesDir = Path.Combine(mcDir, "assets", "indexes");
                Directory.CreateDirectory(indexesDir);
                var idxPath = Path.Combine(indexesDir, $"{idxId}.json");

                DownloadManager.RunOnUi(() => tracker.StatusText = "获取资源索引 (Assets)...");
                var idxJson = await _downloader.GetStringWithFallbackAsync(idxUrl, ct);
                await File.WriteAllTextAsync(idxPath, idxJson, ct);

                using var idxDoc = JsonDocument.Parse(idxJson);
                var assetJobs = new List<DownloadFileJob>();
                var objectsDir = Path.Combine(mcDir, "assets", "objects");

                if (idxDoc.RootElement.TryGetProperty("objects", out var objects))
                {
                    foreach (var prop in objects.EnumerateObject())
                    {
                        var hash = prop.Value.GetProperty("hash").GetString()!;
                        var size = prop.Value.TryGetProperty("size", out var sz) ? sz.GetInt64() : 0;
                        var prefix = hash[..2];
                        var url = $"https://resources.download.minecraft.net/{prefix}/{hash}";
                        var target = Path.Combine(objectsDir, prefix, hash);
                        assetJobs.Add(new DownloadFileJob(url, target, hash, size));
                    }
                }

                await _downloader.DownloadBatchAsync(assetJobs, tracker, $"下载游戏资源 ({version.Id})");
            }

            if (existingTracker is null)
            {
                DownloadManager.RunOnUi(() =>
                {
                    tracker.Progress = 100;
                    tracker.IsCompleted = true;
                    tracker.StatusText = $"Minecraft {version.Id} 安装完成";
                    tracker.NotifyDetails();
                });
            }
        }
        catch (OperationCanceledException)
        {
            DownloadManager.RunOnUi(() =>
            {
                tracker.IsCancelled = true;
                tracker.StatusText = "已取消";
                tracker.NotifyDetails();
            });
            throw;
        }
        catch (Exception ex)
        {
            if (existingTracker is null)
            {
                DownloadManager.RunOnUi(() =>
                {
                    tracker.IsFailed = true;
                    tracker.StatusText = $"失败: {ex.Message}";
                    tracker.NotifyDetails();
                });
            }
            throw;
        }
    }

    public static void CollectLibraryJobs(
        JsonElement versionRoot,
        string librariesDir,
        List<DownloadFileJob> jobs,
        List<string> nativesToExtract)
    {
        if (!versionRoot.TryGetProperty("libraries", out var libs)) return;

        foreach (var lib in libs.EnumerateArray())
        {
            if (!IsRuleAllowedOnWindows(lib)) continue;

            if (lib.TryGetProperty("downloads", out var dl))
            {
                if (dl.TryGetProperty("artifact", out var art) &&
                    art.TryGetProperty("url", out var urlProp) &&
                    !string.IsNullOrWhiteSpace(urlProp.GetString()))
                {
                    var relPath = art.GetProperty("path").GetString()!.Replace('/', Path.DirectorySeparatorChar);
                    var target = Path.Combine(librariesDir, relPath);
                    var sha1 = art.TryGetProperty("sha1", out var s) ? s.GetString() : null;
                    var size = art.TryGetProperty("size", out var sz) ? sz.GetInt64() : 0;
                    jobs.Add(new DownloadFileJob(urlProp.GetString()!, target, sha1, size));

                    if (relPath.Contains("natives-windows", StringComparison.OrdinalIgnoreCase))
                        nativesToExtract.Add(target);
                }

                // Legacy classifiers (e.g. natives-windows)
                if (lib.TryGetProperty("natives", out var nativesObj) &&
                    nativesObj.TryGetProperty("windows", out var winKeyProp) &&
                    dl.TryGetProperty("classifiers", out var classifiers))
                {
                    var key = winKeyProp.GetString()!.Replace("${arch}", Environment.Is64BitOperatingSystem ? "64" : "32");
                    if (classifiers.TryGetProperty(key, out var cls) &&
                        cls.TryGetProperty("url", out var clsUrl) &&
                        !string.IsNullOrWhiteSpace(clsUrl.GetString()))
                    {
                        var relPath = cls.GetProperty("path").GetString()!.Replace('/', Path.DirectorySeparatorChar);
                        var target = Path.Combine(librariesDir, relPath);
                        var sha1 = cls.TryGetProperty("sha1", out var s) ? s.GetString() : null;
                        var size = cls.TryGetProperty("size", out var sz) ? sz.GetInt64() : 0;
                        jobs.Add(new DownloadFileJob(clsUrl.GetString()!, target, sha1, size));
                        nativesToExtract.Add(target);
                    }
                }
            }
            else if (lib.TryGetProperty("name", out var nameProp))
            {
                // Maven style library (used by Fabric / Quilt / Forge profile JSON)
                var mavenName = nameProp.GetString()!;
                var relPath = MavenNameToRelativePath(mavenName);
                if (relPath is null) continue;
                var baseUrl = lib.TryGetProperty("url", out var u) && !string.IsNullOrWhiteSpace(u.GetString())
                    ? u.GetString()!.TrimEnd('/')
                    : "https://libraries.minecraft.net";
                var fullUrl = $"{baseUrl}/{relPath.Replace(Path.DirectorySeparatorChar, '/')}";
                var target = Path.Combine(librariesDir, relPath);
                jobs.Add(new DownloadFileJob(fullUrl, target));
            }
        }
    }

    public static bool IsRuleAllowedOnWindows(JsonElement element)
    {
        if (!element.TryGetProperty("rules", out var rules)) return true;

        bool allowed = false;
        foreach (var rule in rules.EnumerateArray())
        {
            var action = rule.GetProperty("action").GetString();
            bool matches = true;

            if (rule.TryGetProperty("os", out var os))
            {
                if (os.TryGetProperty("name", out var osName) &&
                    !string.Equals(osName.GetString(), "windows", StringComparison.OrdinalIgnoreCase))
                {
                    matches = false;
                }
                if (os.TryGetProperty("arch", out var arch) &&
                    string.Equals(arch.GetString(), "x86", StringComparison.OrdinalIgnoreCase) &&
                    Environment.Is64BitOperatingSystem)
                {
                    matches = false;
                }
            }

            if (rule.TryGetProperty("features", out _))
            {
                // Skip optional feature rules (like demo user / quick play / custom resolution handled separately)
                matches = false;
            }

            if (matches)
                allowed = string.Equals(action, "allow", StringComparison.OrdinalIgnoreCase);
        }

        return allowed;
    }

    public static string? MavenNameToRelativePath(string mavenName)
    {
        // group:artifact:version[:classifier][@ext]
        string ext = "jar";
        var atIdx = mavenName.IndexOf('@');
        if (atIdx > 0)
        {
            ext = mavenName[(atIdx + 1)..];
            mavenName = mavenName[..atIdx];
        }

        var parts = mavenName.Split(':');
        if (parts.Length < 3) return null;

        var group = parts[0].Replace('.', Path.DirectorySeparatorChar);
        var artifact = parts[1];
        var version = parts[2];
        var classifier = parts.Length > 3 ? "-" + parts[3] : "";
        return Path.Combine(group, artifact, version, $"{artifact}-{version}{classifier}.{ext}");
    }

    public static void ExtractNativeJar(string jarPath, string targetDir)
    {
        try
        {
            using var zip = ZipFile.OpenRead(jarPath);
            foreach (var entry in zip.Entries)
            {
                if (string.IsNullOrEmpty(entry.Name)) continue;
                if (entry.FullName.StartsWith("META-INF/", StringComparison.OrdinalIgnoreCase)) continue;
                if (!entry.Name.EndsWith(".dll", StringComparison.OrdinalIgnoreCase) &&
                    !entry.Name.EndsWith(".so", StringComparison.OrdinalIgnoreCase) &&
                    !entry.Name.EndsWith(".dylib", StringComparison.OrdinalIgnoreCase))
                    continue;

                var dest = Path.Combine(targetDir, entry.Name);
                if (!File.Exists(dest))
                    entry.ExtractToFile(dest, overwrite: true);
            }
        }
        catch { }
    }

    public static (ModLoaderType Loader, string LoaderVersion) DetectLoader(string id, JsonElement root)
    {
        var lower = id.ToLowerInvariant();
        if (lower.Contains("neoforge")) return (ModLoaderType.NeoForge, ExtractAfter(id, "neoforge"));
        if (lower.Contains("forge")) return (ModLoaderType.Forge, ExtractAfter(id, "forge"));
        if (lower.Contains("fabric")) return (ModLoaderType.Fabric, ExtractAfter(id, "fabric-loader-"));
        if (lower.Contains("quilt")) return (ModLoaderType.Quilt, ExtractAfter(id, "quilt-loader-"));

        if (root.TryGetProperty("mainClass", out var mc))
        {
            var cls = mc.GetString() ?? "";
            if (cls.Contains("fabricmc", StringComparison.OrdinalIgnoreCase)) return (ModLoaderType.Fabric, "");
            if (cls.Contains("quiltmc", StringComparison.OrdinalIgnoreCase)) return (ModLoaderType.Quilt, "");
            if (cls.Contains("neoforged", StringComparison.OrdinalIgnoreCase)) return (ModLoaderType.NeoForge, "");
            if (cls.Contains("minecraftforge", StringComparison.OrdinalIgnoreCase) || cls.Contains("cpw.mods", StringComparison.OrdinalIgnoreCase))
                return (ModLoaderType.Forge, "");
        }
        return (ModLoaderType.Vanilla, "");
    }

    private static string ExtractAfter(string text, string marker)
    {
        var idx = text.IndexOf(marker, StringComparison.OrdinalIgnoreCase);
        if (idx < 0) return "";
        var rest = text[(idx + marker.Length)..].TrimStart('-', '_');
        var dash = rest.IndexOf('-');
        return dash > 0 ? rest[..dash] : rest;
    }

    public static int InferRequiredJava(string mcVersion)
    {
        // e.g. 1.21.4 -> 21, 1.20.5+ -> 21, 1.18-1.20.4 -> 17, <=1.16.5 -> 8
        var parts = mcVersion.Split('.');
        if (parts.Length >= 2 && int.TryParse(parts[1], out var minor))
        {
            int patch = parts.Length >= 3 && int.TryParse(new string(parts[2].TakeWhile(char.IsDigit).ToArray()), out var p) ? p : 0;
            if (minor >= 21 || (minor == 20 && patch >= 5)) return 21;
            if (minor >= 17) return 17;
            return 8;
        }
        return 21;
    }
}
