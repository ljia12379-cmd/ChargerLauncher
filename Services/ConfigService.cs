using System.IO;
using System.Runtime.InteropServices;
using System.Text.Json;
using GemCraftLauncher.Models;

namespace GemCraftLauncher.Services;

public sealed class ConfigService
{
    private static readonly JsonSerializerOptions JsonOptions = new()
    {
        WriteIndented = true,
        PropertyNameCaseInsensitive = true
    };

    public string AppDataDir { get; }
    public string ConfigPath { get; }
    public LauncherConfig Config { get; private set; }

    public ConfigService()
    {
        AppDataDir = Path.Combine(AppContext.BaseDirectory, "charger_data");
        Directory.CreateDirectory(AppDataDir);
        ConfigPath = Path.Combine(AppDataDir, "config.json");
        Config = Load();
    }

    private LauncherConfig Load()
    {
        LauncherConfig cfg;
        if (File.Exists(ConfigPath))
        {
            try
            {
                var json = File.ReadAllText(ConfigPath);
                cfg = JsonSerializer.Deserialize<LauncherConfig>(json, JsonOptions) ?? new LauncherConfig();
            }
            catch
            {
                cfg = new LauncherConfig();
            }
        }
        else
        {
            cfg = new LauncherConfig();
        }

        if (string.IsNullOrWhiteSpace(cfg.MinecraftDir))
        {
            cfg.MinecraftDir = Path.Combine(AppContext.BaseDirectory, ".minecraft");
        }
        Directory.CreateDirectory(cfg.MinecraftDir);

        if (cfg.Accounts.Count == 0)
        {
            var defaultAcc = new AccountInfo
            {
                Type = AccountType.Offline,
                Username = "Player",
                Uuid = OfflineUuid("Player")
            };
            cfg.Accounts.Add(defaultAcc);
            cfg.SelectedAccountId = defaultAcc.Id;
        }
        else if (string.IsNullOrEmpty(cfg.SelectedAccountId))
        {
            cfg.SelectedAccountId = cfg.Accounts[0].Id;
        }

        var totalMb = GetSystemTotalMemoryMb();
        if (cfg.MaxMemoryMb <= 512 || cfg.MaxMemoryMb > totalMb)
        {
            cfg.MaxMemoryMb = Math.Clamp((int)(totalMb * 0.35), 2048, 8192);
        }

        return cfg;
    }

    public void Save()
    {
        Directory.CreateDirectory(AppDataDir);
        var json = JsonSerializer.Serialize(Config, JsonOptions);
        File.WriteAllText(ConfigPath, json);
    }

    public AccountInfo? GetSelectedAccount()
        => Config.Accounts.FirstOrDefault(a => a.Id == Config.SelectedAccountId) ?? Config.Accounts.FirstOrDefault();

    public static string OfflineUuid(string username)
    {
        var input = System.Text.Encoding.UTF8.GetBytes("OfflinePlayer:" + username);
        var hash = System.Security.Cryptography.MD5.HashData(input);
        hash[6] = (byte)((hash[6] & 0x0f) | 0x30);
        hash[8] = (byte)((hash[8] & 0x3f) | 0x80);
        return Convert.ToHexString(hash).ToLowerInvariant();
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Auto)]
    private struct MemoryStatusEx
    {
        public uint dwLength;
        public uint dwMemoryLoad;
        public ulong ullTotalPhys;
        public ulong ullAvailPhys;
        public ulong ullTotalPageFile;
        public ulong ullAvailPageFile;
        public ulong ullTotalVirtual;
        public ulong ullAvailVirtual;
        public ulong ullAvailExtendedVirtual;
    }

    [DllImport("kernel32.dll", CharSet = CharSet.Auto, SetLastError = true)]
    private static extern bool GlobalMemoryStatusEx(ref MemoryStatusEx lpBuffer);

    public static int GetSystemTotalMemoryMb()
    {
        try
        {
            var mem = new MemoryStatusEx { dwLength = (uint)Marshal.SizeOf<MemoryStatusEx>() };
            if (GlobalMemoryStatusEx(ref mem))
                return (int)(mem.ullTotalPhys / (1024UL * 1024UL));
        }
        catch { }
        return 16384;
    }

    public static int GetSystemAvailableMemoryMb()
    {
        try
        {
            var mem = new MemoryStatusEx { dwLength = (uint)Marshal.SizeOf<MemoryStatusEx>() };
            if (GlobalMemoryStatusEx(ref mem))
                return (int)(mem.ullAvailPhys / (1024UL * 1024UL));
        }
        catch { }
        return 8192;
    }
}
