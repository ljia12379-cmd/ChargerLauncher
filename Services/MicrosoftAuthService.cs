using System.Net.Http;
using System.Net.Http.Headers;
using System.Text;
using System.Text.Json;
using GemCraftLauncher.Models;

namespace GemCraftLauncher.Services;

public sealed class MicrosoftDeviceCodeResponse
{
    public string DeviceCode { get; init; } = "";
    public string UserCode { get; init; } = "";
    public string VerificationUri { get; init; } = "https://www.microsoft.com/link";
    public int ExpiresIn { get; init; } = 900;
    public int Interval { get; init; } = 5;
    public string Message { get; init; } = "";
}

public sealed class MicrosoftAuthService
{
    private readonly ConfigService _configService;
    private readonly HttpClient _http;

    public MicrosoftAuthService(ConfigService configService, DownloadManager downloader)
    {
        _configService = configService;
        _http = downloader.Http;
    }

    public async Task<MicrosoftDeviceCodeResponse> RequestDeviceCodeAsync(CancellationToken ct = default)
    {
        var clientId = string.IsNullOrWhiteSpace(_configService.Config.MicrosoftClientId)
            ? "00000000402b5328"
            : _configService.Config.MicrosoftClientId.Trim();

        var form = new Dictionary<string, string>
        {
            ["client_id"] = clientId,
            ["scope"] = "XboxLive.signin offline_access"
        };

        using var resp = await _http.PostAsync(
            "https://login.microsoftonline.com/consumers/oauth2/v2.0/devicecode",
            new FormUrlEncodedContent(form), ct);
        var body = await resp.Content.ReadAsStringAsync(ct);

        if (!resp.IsSuccessStatusCode)
            throw new InvalidOperationException($"获取微软设备代码失败 ({(int)resp.StatusCode}): {body}");

        using var doc = JsonDocument.Parse(body);
        var root = doc.RootElement;
        return new MicrosoftDeviceCodeResponse
        {
            DeviceCode = root.GetProperty("device_code").GetString() ?? "",
            UserCode = root.GetProperty("user_code").GetString() ?? "",
            VerificationUri = root.TryGetProperty("verification_uri", out var u) ? u.GetString() ?? "https://www.microsoft.com/link" : "https://www.microsoft.com/link",
            ExpiresIn = root.TryGetProperty("expires_in", out var e) ? e.GetInt32() : 900,
            Interval = root.TryGetProperty("interval", out var i) ? i.GetInt32() : 5,
            Message = root.TryGetProperty("message", out var m) ? m.GetString() ?? "" : ""
        };
    }

    public async Task<AccountInfo> PollAndCompleteLoginAsync(
        MicrosoftDeviceCodeResponse deviceCode,
        Action<string>? onStatus = null,
        CancellationToken ct = default)
    {
        var clientId = string.IsNullOrWhiteSpace(_configService.Config.MicrosoftClientId)
            ? "00000000402b5328"
            : _configService.Config.MicrosoftClientId.Trim();

        var deadline = DateTimeOffset.UtcNow.AddSeconds(deviceCode.ExpiresIn);
        string msAccessToken = "";
        string msRefreshToken = "";

        while (DateTimeOffset.UtcNow < deadline)
        {
            ct.ThrowIfCancellationRequested();
            await Task.Delay(TimeSpan.FromSeconds(Math.Max(3, deviceCode.Interval)), ct);

            var form = new Dictionary<string, string>
            {
                ["grant_type"] = "urn:ietf:params:oauth:grant-type:device_code",
                ["client_id"] = clientId,
                ["device_code"] = deviceCode.DeviceCode
            };

            using var resp = await _http.PostAsync(
                "https://login.microsoftonline.com/consumers/oauth2/v2.0/token",
                new FormUrlEncodedContent(form), ct);
            var body = await resp.Content.ReadAsStringAsync(ct);

            using var doc = JsonDocument.Parse(body);
            var root = doc.RootElement;

            if (resp.IsSuccessStatusCode)
            {
                msAccessToken = root.GetProperty("access_token").GetString()!;
                msRefreshToken = root.TryGetProperty("refresh_token", out var rt) ? rt.GetString() ?? "" : "";
                break;
            }

            var err = root.TryGetProperty("error", out var errProp) ? errProp.GetString() : "unknown";
            if (err == "authorization_pending")
            {
                onStatus?.Invoke("等待你在浏览器中完成微软授权...");
                continue;
            }
            if (err == "slow_down")
            {
                await Task.Delay(3000, ct);
                continue;
            }

            var desc = root.TryGetProperty("error_description", out var d) ? d.GetString() : body;
            throw new InvalidOperationException($"微软登录失败 ({err}): {desc}");
        }

        if (string.IsNullOrEmpty(msAccessToken))
            throw new TimeoutException("微软授权超时，请重新获取验证码。");

        return await ExchangeMicrosoftTokenForMinecraftAsync(msAccessToken, msRefreshToken, onStatus, ct);
    }

    public async Task<AccountInfo> RefreshAccountAsync(AccountInfo account, CancellationToken ct = default)
    {
        if (string.IsNullOrWhiteSpace(account.RefreshToken))
            throw new InvalidOperationException("该账号缺少 RefreshToken，请重新登录。");

        var clientId = string.IsNullOrWhiteSpace(_configService.Config.MicrosoftClientId)
            ? "00000000402b5328"
            : _configService.Config.MicrosoftClientId.Trim();

        var form = new Dictionary<string, string>
        {
            ["grant_type"] = "refresh_token",
            ["client_id"] = clientId,
            ["refresh_token"] = account.RefreshToken,
            ["scope"] = "XboxLive.signin offline_access"
        };

        using var resp = await _http.PostAsync(
            "https://login.microsoftonline.com/consumers/oauth2/v2.0/token",
            new FormUrlEncodedContent(form), ct);
        var body = await resp.Content.ReadAsStringAsync(ct);
        if (!resp.IsSuccessStatusCode)
            throw new InvalidOperationException($"刷新微软令牌失败: {body}");

        using var doc = JsonDocument.Parse(body);
        var msAccess = doc.RootElement.GetProperty("access_token").GetString()!;
        var msRefresh = doc.RootElement.TryGetProperty("refresh_token", out var rt) ? rt.GetString() ?? account.RefreshToken : account.RefreshToken;

        var refreshed = await ExchangeMicrosoftTokenForMinecraftAsync(msAccess, msRefresh, null, ct);
        refreshed.Id = account.Id;
        return refreshed;
    }

    private async Task<AccountInfo> ExchangeMicrosoftTokenForMinecraftAsync(
        string msAccessToken,
        string msRefreshToken,
        Action<string>? onStatus,
        CancellationToken ct)
    {
        // Step 1: Xbox Live Authenticate
        onStatus?.Invoke("正在验证 Xbox Live 身份...");
        var xblPayload = new
        {
            Properties = new
            {
                AuthMethod = "RPS",
                SiteName = "user.auth.xboxlive.com",
                RpsTicket = $"d={msAccessToken}"
            },
            RelyingParty = "http://auth.xboxlive.com",
            TokenType = "JWT"
        };
        var (xblToken, uhs) = await PostXboxAuthAsync("https://user.auth.xboxlive.com/user/authenticate", xblPayload, ct);

        // Step 2: XSTS Authorize
        onStatus?.Invoke("正在获取 XSTS 安全令牌...");
        var xstsPayload = new
        {
            Properties = new
            {
                SandboxId = "RETAIL",
                UserTokens = new[] { xblToken }
            },
            RelyingParty = "rp://api.minecraftservices.com/",
            TokenType = "JWT"
        };
        var (xstsToken, xstsUhs) = await PostXboxAuthAsync("https://xsts.auth.xboxlive.com/xsts/authorize", xstsPayload, ct);

        // Step 3: Minecraft Services Login
        onStatus?.Invoke("正在登录 Minecraft Services...");
        var mcPayload = JsonSerializer.Serialize(new { identityToken = $"XBL3.0 x={xstsUhs};{xstsToken}" });
        using var mcReq = new HttpRequestMessage(HttpMethod.Post, "https://api.minecraftservices.com/authentication/login_with_xbox")
        {
            Content = new StringContent(mcPayload, Encoding.UTF8, "application/json")
        };
        using var mcResp = await _http.SendAsync(mcReq, ct);
        var mcBody = await mcResp.Content.ReadAsStringAsync(ct);
        if (!mcResp.IsSuccessStatusCode)
            throw new InvalidOperationException($"Minecraft Services 登录失败: {mcBody}");

        using var mcDoc = JsonDocument.Parse(mcBody);
        var mcAccessToken = mcDoc.RootElement.GetProperty("access_token").GetString()!;
        var expiresIn = mcDoc.RootElement.TryGetProperty("expires_in", out var exp) ? exp.GetInt32() : 86400;

        // Step 4: Fetch Minecraft Profile
        onStatus?.Invoke("正在获取正版玩家档案...");
        using var profReq = new HttpRequestMessage(HttpMethod.Get, "https://api.minecraftservices.com/minecraft/profile");
        profReq.Headers.Authorization = new AuthenticationHeaderValue("Bearer", mcAccessToken);
        using var profResp = await _http.SendAsync(profReq, ct);
        var profBody = await profResp.Content.ReadAsStringAsync(ct);

        if (!profResp.IsSuccessStatusCode)
            throw new InvalidOperationException("该微软账号尚未拥有 Minecraft Java 版正版档案（或未创建游戏角色名）。");

        using var profDoc = JsonDocument.Parse(profBody);
        var profRoot = profDoc.RootElement;
        var uuid = profRoot.GetProperty("id").GetString()!;
        var name = profRoot.GetProperty("name").GetString()!;
        string skinUrl = "";
        if (profRoot.TryGetProperty("skins", out var skins) && skins.GetArrayLength() > 0)
            skinUrl = skins[0].TryGetProperty("url", out var su) ? su.GetString() ?? "" : "";

        return new AccountInfo
        {
            Type = AccountType.Microsoft,
            Username = name,
            Uuid = uuid,
            AccessToken = mcAccessToken,
            RefreshToken = msRefreshToken,
            TokenExpiresAt = DateTimeOffset.UtcNow.AddSeconds(expiresIn),
            SkinUrl = skinUrl
        };
    }

    private async Task<(string Token, string Uhs)> PostXboxAuthAsync(string url, object payload, CancellationToken ct)
    {
        var json = JsonSerializer.Serialize(payload);
        using var req = new HttpRequestMessage(HttpMethod.Post, url)
        {
            Content = new StringContent(json, Encoding.UTF8, "application/json")
        };
        req.Headers.Accept.Add(new MediaTypeWithQualityHeaderValue("application/json"));

        using var resp = await _http.SendAsync(req, ct);
        var body = await resp.Content.ReadAsStringAsync(ct);

        if (!resp.IsSuccessStatusCode)
        {
            if (body.Contains("2148916233"))
                throw new InvalidOperationException("该微软账号尚未创建 Xbox 档案，请先登录 xbox.com 创建 Xbox 玩家代号。");
            if (body.Contains("2148916238"))
                throw new InvalidOperationException("未成年人账号需由微软家庭组管理员授权后方可登录。");
            throw new InvalidOperationException($"Xbox 认证失败 ({(int)resp.StatusCode}): {body}");
        }

        using var doc = JsonDocument.Parse(body);
        var token = doc.RootElement.GetProperty("Token").GetString()!;
        var uhs = doc.RootElement
            .GetProperty("DisplayClaims")
            .GetProperty("xui")[0]
            .GetProperty("uhs").GetString()!;
        return (token, uhs);
    }
}
