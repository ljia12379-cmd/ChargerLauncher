using System.IO;
using System.Net.Http;
using System.Text;
using System.Text.Json;
using GemCraftLauncher.Models;

namespace GemCraftLauncher.Services;

public sealed class YggdrasilAuthService
{
    private readonly ConfigService _configService;
    private readonly DownloadManager _downloader;
    private readonly HttpClient _http;

    public YggdrasilAuthService(ConfigService configService, DownloadManager downloader)
    {
        _configService = configService;
        _downloader = downloader;
        _http = downloader.Http;
    }

    public async Task<(string ResolvedApiUrl, string ServerName)> ResolveServerAsync(string inputUrl, CancellationToken ct = default)
    {
        var url = inputUrl.Trim();
        if (!url.StartsWith("http://", StringComparison.OrdinalIgnoreCase) &&
            !url.StartsWith("https://", StringComparison.OrdinalIgnoreCase))
        {
            url = "https://" + url;
        }

        // Check ALI header (X-Authlib-Injector-API-Location)
        using var resp = await _http.GetAsync(url, ct);
        if (resp.Headers.TryGetValues("X-Authlib-Injector-API-Location", out var aliValues))
        {
            var ali = aliValues.FirstOrDefault();
            if (!string.IsNullOrWhiteSpace(ali))
            {
                var baseUri = new Uri(url);
                url = new Uri(baseUri, ali).ToString();
            }
        }

        url = url.TrimEnd('/');
        string serverName = new Uri(url).Host;

        try
        {
            var metaJson = await _http.GetStringAsync(url, ct);
            using var doc = JsonDocument.Parse(metaJson);
            if (doc.RootElement.TryGetProperty("meta", out var meta) &&
                meta.TryGetProperty("serverName", out var sn) &&
                !string.IsNullOrWhiteSpace(sn.GetString()))
            {
                serverName = sn.GetString()!;
            }
        }
        catch { }

        return (url, serverName);
    }

    public async Task<List<AccountInfo>> AuthenticateAsync(
        string serverInputUrl,
        string emailOrUsername,
        string password,
        CancellationToken ct = default)
    {
        var (apiUrl, serverName) = await ResolveServerAsync(serverInputUrl, ct);
        var clientToken = Guid.NewGuid().ToString("N");

        var payload = new
        {
            agent = new { name = "Minecraft", version = 1 },
            username = emailOrUsername.Trim(),
            password,
            clientToken,
            requestUser = false
        };

        var json = JsonSerializer.Serialize(payload);
        using var resp = await _http.PostAsync(
            $"{apiUrl}/authserver/authenticate",
            new StringContent(json, Encoding.UTF8, "application/json"), ct);
        var body = await resp.Content.ReadAsStringAsync(ct);

        if (!resp.IsSuccessStatusCode)
        {
            try
            {
                using var errDoc = JsonDocument.Parse(body);
                var msg = errDoc.RootElement.TryGetProperty("errorMessage", out var em) ? em.GetString() : body;
                throw new InvalidOperationException($"外置登录验证失败: {msg}");
            }
            catch (JsonException)
            {
                throw new InvalidOperationException($"外置登录验证失败 ({(int)resp.StatusCode}): {body}");
            }
        }

        using var doc = JsonDocument.Parse(body);
        var root = doc.RootElement;
        var accessToken = root.GetProperty("accessToken").GetString()!;
        var returnedClientToken = root.TryGetProperty("clientToken", out var ctProp) ? ctProp.GetString() ?? clientToken : clientToken;

        var accounts = new List<AccountInfo>();

        if (root.TryGetProperty("selectedProfile", out var sel) && sel.ValueKind == JsonValueKind.Object)
        {
            accounts.Add(new AccountInfo
            {
                Type = AccountType.Yggdrasil,
                Username = sel.GetProperty("name").GetString()!,
                Uuid = sel.GetProperty("id").GetString()!,
                AccessToken = accessToken,
                ClientToken = returnedClientToken,
                YggdrasilServerUrl = apiUrl,
                YggdrasilServerName = serverName
            });
        }
        else if (root.TryGetProperty("availableProfiles", out var profiles) && profiles.ValueKind == JsonValueKind.Array)
        {
            foreach (var p in profiles.EnumerateArray())
            {
                accounts.Add(new AccountInfo
                {
                    Type = AccountType.Yggdrasil,
                    Username = p.GetProperty("name").GetString()!,
                    Uuid = p.GetProperty("id").GetString()!,
                    AccessToken = accessToken,
                    ClientToken = returnedClientToken,
                    YggdrasilServerUrl = apiUrl,
                    YggdrasilServerName = serverName
                });
            }
        }

        if (accounts.Count == 0)
            throw new InvalidOperationException("认证成功，但该皮肤站账号下没有任何角色，请先在皮肤站创建角色。");

        return accounts;
    }

    public async Task<string> EnsureAuthlibInjectorAsync(CancellationToken ct = default)
    {
        var toolsDir = Path.Combine(_configService.AppDataDir, "tools");
        Directory.CreateDirectory(toolsDir);
        var jarPath = Path.Combine(toolsDir, "authlib-injector.jar");
        if (File.Exists(jarPath) && new FileInfo(jarPath).Length > 100_000)
            return jarPath;

        string[] metaUrls =
        [
            "https://bmclapi2.bangbang93.com/mirrors/authlib-injector/artifact/latest.json",
            "https://authlib-injector.yushi.moe/artifact/latest.json"
        ];

        string? downloadUrl = null;
        foreach (var metaUrl in metaUrls)
        {
            try
            {
                var json = await _http.GetStringAsync(metaUrl, ct);
                using var doc = JsonDocument.Parse(json);
                downloadUrl = doc.RootElement.GetProperty("download_url").GetString();
                if (!string.IsNullOrWhiteSpace(downloadUrl)) break;
            }
            catch { }
        }

        if (string.IsNullOrWhiteSpace(downloadUrl))
            throw new IOException("无法获取 authlib-injector 下载地址，请检查网络。");

        await _downloader.DownloadSingleWithFallbackAsync(downloadUrl, jarPath, null, ct);
        return jarPath;
    }

    public async Task<string?> TryFetchPrefetchedMetadataBase64Async(string apiUrl, CancellationToken ct = default)
    {
        try
        {
            var metaJson = await _http.GetStringAsync(apiUrl, ct);
            return Convert.ToBase64String(Encoding.UTF8.GetBytes(metaJson));
        }
        catch
        {
            return null;
        }
    }
}
