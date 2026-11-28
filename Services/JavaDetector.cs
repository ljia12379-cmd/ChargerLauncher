using System.Diagnostics;
using System.IO;
using System.Text.RegularExpressions;
using GemCraftLauncher.Models;
using Microsoft.Win32;

namespace GemCraftLauncher.Services;

public sealed class JavaDetector
{
    public async Task<List<JavaRuntimeInfo>> ScanAllAsync()
    {
        var candidatePaths = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

        void TryAddJava(string? exePath)
        {
            if (string.IsNullOrWhiteSpace(exePath)) return;
            var full = Path.GetFullPath(exePath.Trim('"'));
            if (File.Exists(full))
            {
                // Prefer javaw.exe for launching, or keep java.exe if javaw doesn't exist
                var dir = Path.GetDirectoryName(full)!;
                var javaw = Path.Combine(dir, "javaw.exe");
                candidatePaths.Add(File.Exists(javaw) ? javaw : full);
            }
        }

        // 1. JAVA_HOME & PATH
        var javaHome = Environment.GetEnvironmentVariable("JAVA_HOME");
        if (!string.IsNullOrWhiteSpace(javaHome))
            TryAddJava(Path.Combine(javaHome, "bin", "java.exe"));

        var pathEnv = Environment.GetEnvironmentVariable("PATH") ?? "";
        foreach (var entry in pathEnv.Split(';', StringSplitOptions.RemoveEmptyEntries))
        {
            try { TryAddJava(Path.Combine(entry.Trim(), "java.exe")); } catch { }
        }

        // 2. Common install roots
        string[] roots =
        [
            @"C:\Program Files\Java",
            @"C:\Program Files\Microsoft",
            @"C:\Program Files\Eclipse Adoptium",
            @"C:\Program Files\AdoptOpenJDK",
            @"C:\Program Files\Zulu",
            @"C:\Program Files\BellSoft",
            @"C:\Program Files\Amazon Corretto",
            @"C:\Program Files\GraalVM",
            @"C:\Program Files (x86)\Java",
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), @"Packages\Microsoft.4297127D64EC6_8wekyb3d8bbwe\LocalCache\Local\runtime"),
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86), @"Minecraft Launcher\runtime")
        ];

        foreach (var root in roots)
        {
            if (!Directory.Exists(root)) continue;
            try
            {
                foreach (var dir in Directory.EnumerateDirectories(root))
                {
                    TryAddJava(Path.Combine(dir, "bin", "java.exe"));
                    // Check one more level (e.g. runtime/java-runtime-delta/windows-x64/java-runtime-delta/bin)
                    try
                    {
                        foreach (var sub in Directory.EnumerateDirectories(dir))
                        {
                            TryAddJava(Path.Combine(sub, "bin", "java.exe"));
                        }
                    }
                    catch { }
                }
            }
            catch { }
        }

        // 3. Windows Registry
        string[] regKeys =
        [
            @"SOFTWARE\JavaSoft\Java Runtime Environment",
            @"SOFTWARE\JavaSoft\JDK",
            @"SOFTWARE\Eclipse Adoptium\JDK",
            @"SOFTWARE\AdoptOpenJDK\JDK",
            @"SOFTWARE\Azul Systems\Zulu"
        ];
        foreach (var keyPath in regKeys)
        {
            try
            {
                using var key = Registry.LocalMachine.OpenSubKey(keyPath);
                if (key is null) continue;
                foreach (var subName in key.GetSubKeyNames())
                {
                    using var sub = key.OpenSubKey(subName);
                    var home = sub?.GetValue("JavaHome") as string ?? sub?.GetValue("InstallationPath") as string;
                    if (!string.IsNullOrWhiteSpace(home))
                        TryAddJava(Path.Combine(home, "bin", "java.exe"));
                }
            }
            catch { }
        }

        var results = new List<JavaRuntimeInfo>();
        var probeTasks = candidatePaths.Select(ProbeJavaAsync);
        var probed = await Task.WhenAll(probeTasks);
        foreach (var info in probed)
        {
            if (info is not null)
                results.Add(info);
        }

        return results
            .OrderByDescending(j => j.Is64Bit)
            .ThenByDescending(j => j.MajorVersion)
            .ThenBy(j => j.Path)
            .ToList();
    }

    public async Task<JavaRuntimeInfo?> ProbeJavaAsync(string exePath)
    {
        try
        {
            // Probe via java.exe if javaw.exe was passed (javaw doesn't print to stderr)
            var probeExe = exePath;
            if (probeExe.EndsWith("javaw.exe", StringComparison.OrdinalIgnoreCase))
            {
                var javaExe = Path.Combine(Path.GetDirectoryName(probeExe)!, "java.exe");
                if (File.Exists(javaExe)) probeExe = javaExe;
            }

            var psi = new ProcessStartInfo
            {
                FileName = probeExe,
                Arguments = "-version",
                RedirectStandardError = true,
                RedirectStandardOutput = true,
                UseShellExecute = false,
                CreateNoWindow = true
            };

            using var proc = Process.Start(psi);
            if (proc is null) return null;

            var stderr = await proc.StandardError.ReadToEndAsync();
            var stdout = await proc.StandardOutput.ReadToEndAsync();
            await proc.WaitForExitAsync();

            var output = stderr + "\n" + stdout;
            var m = Regex.Match(output, "version\\s+\"([^\"]+)\"");
            if (!m.Success) return null;

            var verStr = m.Groups[1].Value;
            int major = ParseMajorVersion(verStr);
            bool is64 = output.Contains("64-Bit", StringComparison.OrdinalIgnoreCase) || Environment.Is64BitOperatingSystem;
            string vendor = output.Contains("Microsoft", StringComparison.OrdinalIgnoreCase) ? "Microsoft"
                : output.Contains("Temurin", StringComparison.OrdinalIgnoreCase) || output.Contains("Adoptium", StringComparison.OrdinalIgnoreCase) ? "Adoptium"
                : output.Contains("Zulu", StringComparison.OrdinalIgnoreCase) ? "Azul Zulu"
                : output.Contains("Graal", StringComparison.OrdinalIgnoreCase) ? "GraalVM"
                : output.Contains("OpenJDK", StringComparison.OrdinalIgnoreCase) ? "OpenJDK"
                : "Oracle Java";

            return new JavaRuntimeInfo
            {
                Path = exePath,
                Version = verStr,
                MajorVersion = major,
                Vendor = vendor,
                Is64Bit = is64
            };
        }
        catch
        {
            return null;
        }
    }

    public static int ParseMajorVersion(string version)
    {
        if (version.StartsWith("1.", StringComparison.Ordinal))
        {
            var parts = version.Split('.');
            if (parts.Length > 1 && int.TryParse(parts[1], out var v)) return v;
        }
        var m = Regex.Match(version, @"^(\d+)");
        return m.Success && int.TryParse(m.Groups[1].Value, out var major) ? major : 17;
    }

    public static JavaRuntimeInfo? SelectBestJava(IReadOnlyList<JavaRuntimeInfo> runtimes, int requiredMajor, string configuredPath)
    {
        if (!string.IsNullOrWhiteSpace(configuredPath) &&
            !configuredPath.Equals("auto", StringComparison.OrdinalIgnoreCase) &&
            File.Exists(configuredPath))
        {
            return runtimes.FirstOrDefault(r => string.Equals(r.Path, configuredPath, StringComparison.OrdinalIgnoreCase))
                   ?? new JavaRuntimeInfo { Path = configuredPath, MajorVersion = requiredMajor, Version = "Custom" };
        }

        if (runtimes.Count == 0) return null;

        // Exact match first
        var exact = runtimes.FirstOrDefault(r => r.Is64Bit && r.MajorVersion == requiredMajor);
        if (exact is not null) return exact;

        // For MC >= 1.17, newer Java usually works; prefer lowest >= requiredMajor
        if (requiredMajor >= 17)
        {
            var newer = runtimes.Where(r => r.Is64Bit && r.MajorVersion >= requiredMajor)
                .OrderBy(r => r.MajorVersion).FirstOrDefault();
            if (newer is not null) return newer;
        }

        return runtimes.FirstOrDefault(r => r.Is64Bit) ?? runtimes[0];
    }
}
