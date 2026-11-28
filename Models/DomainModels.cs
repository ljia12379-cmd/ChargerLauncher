using System.Text.Json.Serialization;

namespace GemCraftLauncher.Models;

public enum AccountType
{
    Offline,
    Microsoft,
    Yggdrasil
}

public enum DownloadSourceType
{
    BmclApi,
    Official
}

public enum AiProviderType
{
    GeminiNative,
    OpenAiCompatible
}

public enum ModLoaderType
{
    Vanilla,
    Fabric,
    Forge,
    NeoForge,
    Quilt
}

public sealed class AccountInfo
{
    public string Id { get; set; } = Guid.NewGuid().ToString("N");
    public AccountType Type { get; set; } = AccountType.Offline;
    public string Username { get; set; } = "Steve";
    public string Uuid { get; set; } = "";
    public string AccessToken { get; set; } = "";
    public string RefreshToken { get; set; } = "";
    public DateTimeOffset? TokenExpiresAt { get; set; }
    public string YggdrasilServerUrl { get; set; } = "";
    public string YggdrasilServerName { get; set; } = "";
    public string ClientToken { get; set; } = "";
    public string SkinUrl { get; set; } = "";

    [JsonIgnore]
    public string TypeBadge => Type switch
    {
        AccountType.Microsoft => "微软正版",
        AccountType.Yggdrasil => string.IsNullOrWhiteSpace(YggdrasilServerName) ? "第三方外置" : YggdrasilServerName,
        _ => "离线模式"
    };

    [JsonIgnore]
    public string Initials => string.IsNullOrWhiteSpace(Username) ? "?" : Username[..Math.Min(2, Username.Length)].ToUpperInvariant();
}

public sealed class JavaRuntimeInfo
{
    public string Path { get; set; } = "";
    public string Version { get; set; } = "";
    public int MajorVersion { get; set; }
    public string Vendor { get; set; } = "Unknown";
    public bool Is64Bit { get; set; } = true;

    [JsonIgnore]
    public string DisplayName => $"Java {MajorVersion} ({Version}) - {Vendor}";
}

public sealed class InstalledVersionInfo
{
    public string Id { get; set; } = "";
    public string BaseVersion { get; set; } = "";
    public ModLoaderType Loader { get; set; } = ModLoaderType.Vanilla;
    public string LoaderVersion { get; set; } = "";
    public string VersionDir { get; set; } = "";
    public string GameDir { get; set; } = "";
    public string ReleaseType { get; set; } = "release";
    public int RequiredJavaVersion { get; set; } = 17;
    public int ModCount { get; set; }
    public DateTimeOffset? LastPlayed { get; set; }

    [JsonIgnore]
    public string LoaderBadge => Loader == ModLoaderType.Vanilla
        ? "原版"
        : string.IsNullOrEmpty(LoaderVersion) ? Loader.ToString() : $"{Loader} {LoaderVersion}";
}

public sealed class RemoteVersionItem
{
    public string Id { get; set; } = "";
    public string Type { get; set; } = "release";
    public string Url { get; set; } = "";
    public DateTimeOffset ReleaseTime { get; set; }
    public string Sha1 { get; set; } = "";

    [JsonIgnore]
    public string TypeLabel => Type switch
    {
        "release" => "正式版",
        "snapshot" => "快照版",
        "old_beta" => "远古 Beta",
        "old_alpha" => "远古 Alpha",
        _ => Type
    };

    [JsonIgnore]
    public string ReleaseDateText => ReleaseTime.LocalDateTime.ToString("yyyy-MM-dd");
}

public sealed class LoaderVersionOption
{
    public string Version { get; set; } = "";
    public string RawId { get; set; } = "";
    public bool IsStable { get; set; } = true;
    public string Display => IsStable ? Version : $"{Version} (Beta)";
}

public sealed class ModrinthProject
{
    public string ProjectId { get; set; } = "";
    public string Slug { get; set; } = "";
    public string Title { get; set; } = "";
    public string Description { get; set; } = "";
    public string Author { get; set; } = "";
    public string IconUrl { get; set; } = "";
    public string ProjectType { get; set; } = "mod";
    public long Downloads { get; set; }
    public List<string> Categories { get; set; } = [];
    public List<string> Versions { get; set; } = [];

    [JsonIgnore]
    public string DownloadsFormatted => Downloads switch
    {
        >= 1_000_000 => $"{Downloads / 1_000_000.0:F1}M 次下载",
        >= 1_000 => $"{Downloads / 1_000.0:F1}K 次下载",
        _ => $"{Downloads} 次下载"
    };

    [JsonIgnore]
    public string CategorySummary => string.Join(" · ", Categories.Take(3));
}

public sealed class ModrinthVersionFile
{
    public string Url { get; set; } = "";
    public string Filename { get; set; } = "";
    public bool Primary { get; set; }
    public long Size { get; set; }
    public string Sha1 { get; set; } = "";
}

public sealed class ModrinthVersionInfo
{
    public string Id { get; set; } = "";
    public string Name { get; set; } = "";
    public string VersionNumber { get; set; } = "";
    public List<string> GameVersions { get; set; } = [];
    public List<string> Loaders { get; set; } = [];
    public List<ModrinthVersionFile> Files { get; set; } = [];
}

public sealed class AiSettings
{
    public AiProviderType Provider { get; set; } = AiProviderType.GeminiNative;
    public string PresetName { get; set; } = "Google Gemini";
    public string BaseUrl { get; set; } = "https://generativelanguage.googleapis.com/v1beta";
    public string ApiKey { get; set; } = "";
    public string ModelName { get; set; } = "gemini-2.5-flash";
    public double Temperature { get; set; } = 0.7;
    public string CustomSystemPrompt { get; set; } = "";
}

public sealed class AppearanceSettings
{
    public bool EnableLiquidGlass { get; set; } = true;
    /// <summary>
    /// Preset key: "Aurora" | "DeepOcean" | "SunsetSilk" | "EmeraldMist" | "Pure" | "Custom"
    /// </summary>
    public string BackgroundPreset { get; set; } = "Aurora";
    public string CustomBackgroundPath { get; set; } = "";
    public double BackgroundBlurRadius { get; set; } = 18.0;
    public double BackgroundScrimOpacity { get; set; } = 0.36;
    public double GlassOpacity { get; set; } = 0.60;
}

public sealed class LauncherConfig
{
    public bool IsDarkTheme { get; set; } = true;
    public AppearanceSettings Appearance { get; set; } = new();
    public string MinecraftDir { get; set; } = "";
    public bool VersionIsolation { get; set; } = true;
    public DownloadSourceType DownloadSource { get; set; } = DownloadSourceType.BmclApi;
    public int MaxDownloadConcurrency { get; set; } = 24;
    public string SelectedJavaPath { get; set; } = "auto";
    public int MaxMemoryMb { get; set; } = 4096;
    public int MinMemoryMb { get; set; } = 1024;
    public int WindowWidth { get; set; } = 1280;
    public int WindowHeight { get; set; } = 720;
    public string CustomJvmArgs { get; set; } = "-XX:+UseG1GC -XX:+UnlockExperimentalVMOptions -XX:G1NewSizePercent=20";
    public string SelectedVersionId { get; set; } = "";
    public string SelectedAccountId { get; set; } = "";
    public string MicrosoftClientId { get; set; } = "00000000402b5328";
    public List<AccountInfo> Accounts { get; set; } = [];
    public AiSettings Ai { get; set; } = new();
}
