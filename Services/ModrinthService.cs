using System.IO;
using System.IO.Compression;
using System.Text.Json;
using System.Web;
using GemCraftLauncher.Models;

namespace GemCraftLauncher.Services;

public sealed class ModrinthService
{
    private const string ApiBase = "https://api.modrinth.com/v2";
    private readonly ConfigService _configService;
    private readonly DownloadManager _downloader;
    private readonly MinecraftVersionService _versionService;
    private readonly ModLoaderService _loaderService;

    public ModrinthService(
        ConfigService configService,
        DownloadManager downloader,
        MinecraftVersionService versionService,
        ModLoaderService loaderService)
    {
        _configService = configService;
        _downloader = downloader;
        _versionService = versionService;
        _loaderService = loaderService;
    }

    public async Task<List<ModrinthProject>> SearchAsync(
        string query,
        string projectType = "mod",
        string? mcVersion = null,
        string? loader = null,
        string index = "relevance",
        int limit = 20,
        CancellationToken ct = default)
    {
        var facets = new List<string[]> { new[] { $"project_type:{projectType}" } };
        if (!string.IsNullOrWhiteSpace(mcVersion) && mcVersion != "全部")
            facets.Add(new[] { $"versions:{mcVersion}" });
        if (!string.IsNullOrWhiteSpace(loader) && loader != "全部" && projectType == "mod")
            facets.Add(new[] { $"categories:{loader.ToLowerInvariant()}" });

        var facetsJson = JsonSerializer.Serialize(facets);
        var url = $"{ApiBase}/search?query={HttpUtility.UrlEncode(query ?? "")}&limit={limit}&index={index}&facets={HttpUtility.UrlEncode(facetsJson)}";

        var json = await _downloader.Http.GetStringAsync(url, ct);
        using var doc = JsonDocument.Parse(json);

        var list = new List<ModrinthProject>();
        foreach (var hit in doc.RootElement.GetProperty("hits").EnumerateArray())
        {
            list.Add(new ModrinthProject
            {
                ProjectId = hit.GetProperty("project_id").GetString() ?? "",
                Slug = hit.GetProperty("slug").GetString() ?? "",
                Title = hit.GetProperty("title").GetString() ?? "",
                Description = hit.TryGetProperty("description", out var d) ? d.GetString() ?? "" : "",
                Author = hit.TryGetProperty("author", out var a) ? a.GetString() ?? "" : "",
                IconUrl = hit.TryGetProperty("icon_url", out var ic) ? ic.GetString() ?? "" : "",
                ProjectType = hit.TryGetProperty("project_type", out var pt) ? pt.GetString() ?? projectType : projectType,
                Downloads = hit.TryGetProperty("downloads", out var dl) ? dl.GetInt64() : 0,
                Categories = hit.TryGetProperty("categories", out var cats)
                    ? cats.EnumerateArray().Select(c => c.GetString() ?? "").Where(s => s.Length > 0).ToList()
                    : [],
                Versions = hit.TryGetProperty("versions", out var vers)
                    ? vers.EnumerateArray().Select(v => v.GetString() ?? "").Where(s => s.Length > 0).ToList()
                    : []
            });
        }
        return list;
    }

    public async Task<List<ModrinthVersionInfo>> GetProjectVersionsAsync(
        string projectIdOrSlug,
        string? mcVersion = null,
        string? loader = null,
        CancellationToken ct = default)
    {
        var queryParams = new List<string>();
        if (!string.IsNullOrWhiteSpace(mcVersion) && mcVersion != "全部")
            queryParams.Add("game_versions=" + HttpUtility.UrlEncode(JsonSerializer.Serialize(new[] { mcVersion })));
        if (!string.IsNullOrWhiteSpace(loader) && loader != "全部" && loader != "vanilla")
            queryParams.Add("loaders=" + HttpUtility.UrlEncode(JsonSerializer.Serialize(new[] { loader.ToLowerInvariant() })));

        var qs = queryParams.Count > 0 ? "?" + string.Join("&", queryParams) : "";
        var url = $"{ApiBase}/project/{projectIdOrSlug}/version{qs}";
        var json = await _downloader.Http.GetStringAsync(url, ct);

        using var doc = JsonDocument.Parse(json);
        var list = new List<ModrinthVersionInfo>();
        foreach (var v in doc.RootElement.EnumerateArray())
        {
            var files = new List<ModrinthVersionFile>();
            if (v.TryGetProperty("files", out var fArr))
            {
                foreach (var f in fArr.EnumerateArray())
                {
                    var sha1 = f.TryGetProperty("hashes", out var h) && h.TryGetProperty("sha1", out var s) ? s.GetString() ?? "" : "";
                    files.Add(new ModrinthVersionFile
                    {
                        Url = f.GetProperty("url").GetString() ?? "",
                        Filename = f.GetProperty("filename").GetString() ?? "",
                        Primary = f.TryGetProperty("primary", out var pr) && pr.GetBoolean(),
                        Size = f.TryGetProperty("size", out var sz) ? sz.GetInt64() : 0,
                        Sha1 = sha1
                    });
                }
            }

            list.Add(new ModrinthVersionInfo
            {
                Id = v.GetProperty("id").GetString() ?? "",
                Name = v.TryGetProperty("name", out var n) ? n.GetString() ?? "" : "",
                VersionNumber = v.TryGetProperty("version_number", out var vn) ? vn.GetString() ?? "" : "",
                GameVersions = v.TryGetProperty("game_versions", out var gv)
                    ? gv.EnumerateArray().Select(x => x.GetString() ?? "").ToList()
                    : [],
                Loaders = v.TryGetProperty("loaders", out var ld)
                    ? ld.EnumerateArray().Select(x => x.GetString() ?? "").ToList()
                    : [],
                Files = files
            });
        }
        return list;
    }

    public async Task<string> InstallProjectAsync(
        ModrinthProject project,
        InstalledVersionInfo? targetVersion,
        IReadOnlyList<JavaRuntimeInfo> detectedJavas)
    {
        if (project.ProjectType == "modpack")
        {
            return await InstallModpackAsync(project, detectedJavas);
        }

        string? mcVer = targetVersion?.BaseVersion;
        string? loader = targetVersion?.Loader switch
        {
            ModLoaderType.Fabric => "fabric",
            ModLoaderType.Forge => "forge",
            ModLoaderType.NeoForge => "neoforge",
            ModLoaderType.Quilt => "quilt",
            _ => null
        };

        var versions = await GetProjectVersionsAsync(project.ProjectId, mcVer, project.ProjectType == "mod" ? loader : null);
        if (versions.Count == 0)
            versions = await GetProjectVersionsAsync(project.ProjectId, mcVer, null);
        if (versions.Count == 0)
            versions = await GetProjectVersionsAsync(project.ProjectId);

        var chosen = versions.FirstOrDefault()
            ?? throw new InvalidOperationException($"未找到 {project.Title} 的可用下载文件。");
        var file = chosen.Files.FirstOrDefault(f => f.Primary) ?? chosen.Files.FirstOrDefault()
            ?? throw new InvalidOperationException("该版本不包含可下载文件。");

        string baseDir = targetVersion?.GameDir ?? _configService.Config.MinecraftDir;
        string subFolder = project.ProjectType switch
        {
            "resourcepack" => "resourcepacks",
            "shader" => "shaderpacks",
            _ => "mods"
        };

        var targetDir = Path.Combine(baseDir, subFolder);
        Directory.CreateDirectory(targetDir);
        var targetPath = Path.Combine(targetDir, file.Filename);

        var tracker = _downloader.CreateTask($"下载 {project.Title}");
        try
        {
            await _downloader.DownloadBatchAsync(
                [new DownloadFileJob(file.Url, targetPath, file.Sha1, file.Size)],
                tracker,
                $"安装 {file.Filename}");

            DownloadManager.RunOnUi(() =>
            {
                tracker.Progress = 100;
                tracker.IsCompleted = true;
                tracker.StatusText = $"已安装到 {subFolder}/{file.Filename}";
                tracker.NotifyDetails();
            });

            return targetPath;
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

    private async Task<string> InstallModpackAsync(ModrinthProject project, IReadOnlyList<JavaRuntimeInfo> detectedJavas)
    {
        var versions = await GetProjectVersionsAsync(project.ProjectId);
        var chosen = versions.FirstOrDefault()
            ?? throw new InvalidOperationException($"整合包 {project.Title} 无可用版本。");
        var file = chosen.Files.FirstOrDefault(f => f.Primary) ?? chosen.Files.First();

        var tracker = _downloader.CreateTask($"安装整合包 {project.Title}");
        var ct = tracker.Cts.Token;

        try
        {
            var tempDir = Path.Combine(_configService.AppDataDir, "temp");
            Directory.CreateDirectory(tempDir);
            var mrpackPath = Path.Combine(tempDir, file.Filename);

            DownloadManager.RunOnUi(() => tracker.StatusText = "下载 .mrpack 整合包描述文件...");
            await _downloader.DownloadSingleWithFallbackAsync(file.Url, mrpackPath, file.Sha1, ct);

            using var zip = ZipFile.OpenRead(mrpackPath);
            var indexEntry = zip.GetEntry("modrinth.index.json")
                ?? throw new InvalidDataException("无效的 .mrpack 文件：缺少 modrinth.index.json");

            using var reader = new StreamReader(indexEntry.Open());
            var indexJson = await reader.ReadToEndAsync(ct);
            using var doc = JsonDocument.Parse(indexJson);
            var root = doc.RootElement;

            var deps = root.GetProperty("dependencies");
            var mcVerId = deps.GetProperty("minecraft").GetString()!;

            ModLoaderType loader = ModLoaderType.Vanilla;
            string? loaderVer = null;
            if (deps.TryGetProperty("fabric-loader", out var fl)) { loader = ModLoaderType.Fabric; loaderVer = fl.GetString(); }
            else if (deps.TryGetProperty("neoforge", out var nf)) { loader = ModLoaderType.NeoForge; loaderVer = nf.GetString(); }
            else if (deps.TryGetProperty("forge", out var fg)) { loader = ModLoaderType.Forge; loaderVer = fg.GetString(); }
            else if (deps.TryGetProperty("quilt-loader", out var ql)) { loader = ModLoaderType.Quilt; loaderVer = ql.GetString(); }

            var remoteVersions = await _versionService.GetRemoteVersionsAsync(ct: ct);
            var remoteMc = remoteVersions.FirstOrDefault(v => v.Id == mcVerId)
                ?? throw new InvalidOperationException($"未找到整合包所需的原版 Minecraft {mcVerId}");

            var installedId = await _loaderService.InstallWithLoaderAsync(
                remoteMc,
                loader,
                loaderVer is not null ? new LoaderVersionOption { Version = loaderVer, RawId = loaderVer } : null,
                detectedJavas);

            var gameDir = _configService.Config.VersionIsolation
                ? Path.Combine(_configService.Config.MinecraftDir, "versions", installedId)
                : _configService.Config.MinecraftDir;

            var jobs = new List<DownloadFileJob>();
            if (root.TryGetProperty("files", out var packFiles))
            {
                foreach (var pf in packFiles.EnumerateArray())
                {
                    var relPath = pf.GetProperty("path").GetString()!.Replace('/', Path.DirectorySeparatorChar);
                    var dlUrl = pf.GetProperty("downloads")[0].GetString()!;
                    var sha1 = pf.TryGetProperty("hashes", out var h) && h.TryGetProperty("sha1", out var s) ? s.GetString() : null;
                    var size = pf.TryGetProperty("fileSize", out var sz) ? sz.GetInt64() : 0;
                    jobs.Add(new DownloadFileJob(dlUrl, Path.Combine(gameDir, relPath), sha1, size));
                }
            }

            await _downloader.DownloadBatchAsync(jobs, tracker, $"下载整合包模组 ({project.Title})");

            // Extract overrides/
            DownloadManager.RunOnUi(() => tracker.StatusText = "解压整合包配置 (overrides)...");
            foreach (var entry in zip.Entries)
            {
                if (string.IsNullOrEmpty(entry.Name)) continue;
                string? rel = null;
                if (entry.FullName.StartsWith("overrides/", StringComparison.OrdinalIgnoreCase))
                    rel = entry.FullName["overrides/".Length..];
                else if (entry.FullName.StartsWith("client-overrides/", StringComparison.OrdinalIgnoreCase))
                    rel = entry.FullName["client-overrides/".Length..];

                if (string.IsNullOrEmpty(rel)) continue;
                var dest = Path.Combine(gameDir, rel.Replace('/', Path.DirectorySeparatorChar));
                Directory.CreateDirectory(Path.GetDirectoryName(dest)!);
                entry.ExtractToFile(dest, overwrite: true);
            }

            DownloadManager.RunOnUi(() =>
            {
                tracker.Progress = 100;
                tracker.IsCompleted = true;
                tracker.StatusText = $"整合包 {project.Title} ({installedId}) 安装完成";
                tracker.NotifyDetails();
            });

            return installedId;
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
