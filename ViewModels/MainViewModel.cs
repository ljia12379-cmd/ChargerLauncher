using System.Collections.ObjectModel;
using System.Diagnostics;
using System.IO;
using System.Text;
using System.Windows;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using GemCraftLauncher.Infrastructure;
using GemCraftLauncher.Models;
using GemCraftLauncher.Services;
using Microsoft.Win32;

namespace GemCraftLauncher.ViewModels;

public sealed class MainViewModel : ObservableObject
{
    public ConfigService ConfigService { get; }
    public DownloadManager DownloadManager { get; }
    public JavaDetector JavaDetector { get; }
    public MinecraftVersionService VersionService { get; }
    public ModLoaderService ModLoaderService { get; }
    public ModrinthService ModrinthService { get; }
    public MicrosoftAuthService MicrosoftAuthService { get; }
    public YggdrasilAuthService YggdrasilAuthService { get; }
    public GameLaunchService LaunchService { get; }
    public LauncherToolExecutor ToolExecutor { get; }
    public AiAssistantService AiService { get; }

    // Shell state
    private string _activePage = "AI";
    private bool _isSidebarExpanded = true;
    private bool _isDarkTheme = true;
    private bool _isDownloadDrawerOpen;
    private string _toastMessage = "";
    private bool _isGameRunning;
    private bool _hasCrashAlert;
    private string _crashSummaryBanner = "";

    // AI Chat state
    private string _promptInput = "";
    private bool _isAiBusy;

    // Library state
    private InstalledVersionInfo? _selectedVersion;

    // Download - Game state
    private string _downloadSubTab = "Game";
    private string _versionTypeFilter = "release";
    private string _versionSearchText = "";
    private RemoteVersionItem? _selectedRemoteVersion;
    private ModLoaderType _selectedInstallLoader = ModLoaderType.Vanilla;
    private LoaderVersionOption? _selectedLoaderVersion;
    private bool _isLoadingRemoteVersions;
    private bool _isLoadingLoaders;
    private List<RemoteVersionItem> _allRemoteVersions = [];

    // Download - Modrinth state
    private string _modrinthQuery = "";
    private string _modrinthType = "mod";
    private bool _isSearchingModrinth;

    // Accounts state
    private AccountInfo? _selectedAccount;
    private string _offlineUsername = "";
    private string _msUserCode = "";
    private string _msVerificationUri = "https://www.microsoft.com/link";
    private string _msLoginStatus = "";
    private bool _isMsLoggingIn;
    private CancellationTokenSource? _msLoginCts;
    private string _yggdrasilServerUrl = "https://littleskin.cn/api/yggdrasil";
    private string _yggdrasilEmail = "";
    private string _yggdrasilStatus = "";
    private bool _isYggdrasilLoggingIn;

    // Logs state
    private readonly StringBuilder _logBuffer = new();
    private string _liveLogText = "";

    // Settings state
    private string _aiTestResult = "";
    private bool _isTestingAi;

    public ObservableCollection<AiChatMessage> Messages { get; } = [];
    public ObservableCollection<InstalledVersionInfo> InstalledVersions { get; } = [];
    public ObservableCollection<RemoteVersionItem> FilteredRemoteVersions { get; } = [];
    public ObservableCollection<LoaderVersionOption> LoaderVersions { get; } = [];
    public ObservableCollection<ModrinthProject> ModrinthResults { get; } = [];
    public ObservableCollection<AccountInfo> Accounts { get; } = [];
    public ObservableCollection<JavaRuntimeInfo> DetectedJavas { get; } = [];
    public ObservableCollection<DownloadTaskTracker> DownloadTasks => DownloadManager.Tasks;

    public string[] AiPresets { get; } = ["Google Gemini", "DeepSeek", "OpenAI", "Ollama 本地", "自定义 OpenAI 兼容"];
    public ModLoaderType[] AvailableLoaders { get; } = [ModLoaderType.Vanilla, ModLoaderType.Fabric, ModLoaderType.Forge, ModLoaderType.NeoForge, ModLoaderType.Quilt];

    // Properties
    public string ActivePage { get => _activePage; set { if (SetProperty(ref _activePage, value)) OnPageChanged(value); } }
    public bool IsSidebarExpanded { get => _isSidebarExpanded; set { if (SetProperty(ref _isSidebarExpanded, value)) OnPropertyChanged(nameof(SidebarWidth)); } }
    public double SidebarWidth => IsSidebarExpanded ? 256 : 72;
    // Appearance & Liquid Glass state
    private ImageSource? _backgroundImageSource;

    public bool IsDarkTheme
    {
        get => _isDarkTheme;
        set
        {
            if (SetProperty(ref _isDarkTheme, value))
            {
                ConfigService.Config.IsDarkTheme = value;
                ApplyAppearanceTheme();
                ConfigService.Save();
                OnPropertyChanged(nameof(ThemeIcon));
                NotifyBackgroundVisuals();
            }
        }
    }
    public string ThemeIcon => IsDarkTheme ? "☀" : "🌙";

    public bool EnableLiquidGlass
    {
        get => ConfigService.Config.Appearance.EnableLiquidGlass;
        set
        {
            if (ConfigService.Config.Appearance.EnableLiquidGlass != value)
            {
                ConfigService.Config.Appearance.EnableLiquidGlass = value;
                ApplyAppearanceTheme();
                ConfigService.Save();
                OnPropertyChanged();
                NotifyBackgroundVisuals();
            }
        }
    }

    public string BackgroundPreset
    {
        get => ConfigService.Config.Appearance.BackgroundPreset;
        set
        {
            if (ConfigService.Config.Appearance.BackgroundPreset != value)
            {
                ConfigService.Config.Appearance.BackgroundPreset = value;
                ConfigService.Save();
                OnPropertyChanged();
                NotifyBackgroundVisuals();
            }
        }
    }

    public string CustomBackgroundPath
    {
        get => ConfigService.Config.Appearance.CustomBackgroundPath;
        set
        {
            if (ConfigService.Config.Appearance.CustomBackgroundPath != value)
            {
                ConfigService.Config.Appearance.CustomBackgroundPath = value;
                LoadCustomBackgroundImage();
                ConfigService.Save();
                OnPropertyChanged();
                OnPropertyChanged(nameof(CustomBackgroundDisplayName));
                NotifyBackgroundVisuals();
            }
        }
    }

    public string CustomBackgroundDisplayName => string.IsNullOrWhiteSpace(CustomBackgroundPath)
        ? "未选择本地图片"
        : Path.GetFileName(CustomBackgroundPath);

    public ImageSource? BackgroundImageSource
    {
        get => _backgroundImageSource;
        private set => SetProperty(ref _backgroundImageSource, value);
    }

    public bool HasCustomBackground => BackgroundPreset == "Custom" && BackgroundImageSource is not null;

    public double BackgroundBlurRadius
    {
        get => ConfigService.Config.Appearance.BackgroundBlurRadius;
        set
        {
            ConfigService.Config.Appearance.BackgroundBlurRadius = value;
            OnPropertyChanged();
            OnPropertyChanged(nameof(BackgroundBlurText));
        }
    }
    public string BackgroundBlurText => $"{BackgroundBlurRadius:F0} px";

    public double BackgroundScrimOpacity
    {
        get => ConfigService.Config.Appearance.BackgroundScrimOpacity;
        set
        {
            ConfigService.Config.Appearance.BackgroundScrimOpacity = value;
            OnPropertyChanged();
            OnPropertyChanged(nameof(EffectiveScrimOpacity));
            OnPropertyChanged(nameof(BackgroundScrimText));
        }
    }
    public string BackgroundScrimText => $"{BackgroundScrimOpacity * 100:F0}%";

    public double EffectiveScrimOpacity => HasCustomBackground
        ? BackgroundScrimOpacity
        : (BackgroundPreset == "Pure" ? 0.0 : Math.Clamp(BackgroundScrimOpacity * 0.45, 0.05, 0.55));

    public double GlassOpacity
    {
        get => ConfigService.Config.Appearance.GlassOpacity;
        set
        {
            if (Math.Abs(ConfigService.Config.Appearance.GlassOpacity - value) > 0.005)
            {
                ConfigService.Config.Appearance.GlassOpacity = value;
                ApplyAppearanceTheme();
                OnPropertyChanged();
                OnPropertyChanged(nameof(GlassOpacityText));
            }
        }
    }
    public string GlassOpacityText => $"{GlassOpacity * 100:F0}%";

    public bool ShowLiquidOrbs => EnableLiquidGlass && BackgroundPreset != "Pure";
    public double LiquidOrbsOpacity => HasCustomBackground ? 0.24 : (IsDarkTheme ? 0.52 : 0.34);

    public Brush AmbientCanvasBrush => BuildAmbientCanvasBrush();
    public Brush Orb1Brush => BuildOrbBrush(0);
    public Brush Orb2Brush => BuildOrbBrush(1);
    public Brush Orb3Brush => BuildOrbBrush(2);
    public bool IsDownloadDrawerOpen { get => _isDownloadDrawerOpen; set => SetProperty(ref _isDownloadDrawerOpen, value); }
    public string ToastMessage { get => _toastMessage; set => SetProperty(ref _toastMessage, value); }
    public bool IsGameRunning { get => _isGameRunning; set { if (SetProperty(ref _isGameRunning, value)) OnPropertyChanged(nameof(QuickLaunchButtonText)); } }
    public bool HasCrashAlert { get => _hasCrashAlert; set => SetProperty(ref _hasCrashAlert, value); }
    public string CrashSummaryBanner { get => _crashSummaryBanner; set => SetProperty(ref _crashSummaryBanner, value); }

    public string GreetingHeadline => $"你好，{SelectedAccount?.Username ?? "冒险家"}";
    public bool ShowEmptyGreeting => Messages.Count == 0;
    public string AiModelHeaderText => string.IsNullOrWhiteSpace(ConfigService.Config.Ai.ApiKey)
        ? "Charger 智能本地模式"
        : $"{ConfigService.Config.Ai.PresetName} · {ConfigService.Config.Ai.ModelName}";
    public string QuickLaunchButtonText => IsGameRunning
        ? "停止游戏"
        : SelectedVersion is not null ? $"启动 {SelectedVersion.Id}" : "下载游戏";

    public string PromptInput { get => _promptInput; set => SetProperty(ref _promptInput, value); }
    public bool IsAiBusy { get => _isAiBusy; set => SetProperty(ref _isAiBusy, value); }

    public InstalledVersionInfo? SelectedVersion
    {
        get => _selectedVersion;
        set
        {
            if (SetProperty(ref _selectedVersion, value))
            {
                if (value is not null)
                {
                    ConfigService.Config.SelectedVersionId = value.Id;
                    ConfigService.Save();
                }
                OnPropertyChanged(nameof(QuickLaunchButtonText));
            }
        }
    }

    public string DownloadSubTab { get => _downloadSubTab; set => SetProperty(ref _downloadSubTab, value); }
    public string VersionTypeFilter { get => _versionTypeFilter; set { if (SetProperty(ref _versionTypeFilter, value)) ApplyRemoteVersionFilter(); } }
    public string VersionSearchText { get => _versionSearchText; set { if (SetProperty(ref _versionSearchText, value)) ApplyRemoteVersionFilter(); } }
    public RemoteVersionItem? SelectedRemoteVersion
    {
        get => _selectedRemoteVersion;
        set
        {
            if (SetProperty(ref _selectedRemoteVersion, value))
                _ = LoadLoaderVersionsAsync();
        }
    }
    public ModLoaderType SelectedInstallLoader
    {
        get => _selectedInstallLoader;
        set
        {
            if (SetProperty(ref _selectedInstallLoader, value))
                _ = LoadLoaderVersionsAsync();
        }
    }
    public LoaderVersionOption? SelectedLoaderVersion { get => _selectedLoaderVersion; set => SetProperty(ref _selectedLoaderVersion, value); }
    public bool IsLoadingRemoteVersions { get => _isLoadingRemoteVersions; set => SetProperty(ref _isLoadingRemoteVersions, value); }
    public bool IsLoadingLoaders { get => _isLoadingLoaders; set => SetProperty(ref _isLoadingLoaders, value); }

    public string ModrinthQuery { get => _modrinthQuery; set => SetProperty(ref _modrinthQuery, value); }
    public string ModrinthType { get => _modrinthType; set { if (SetProperty(ref _modrinthType, value)) _ = SearchModrinthAsync(); } }
    public bool IsSearchingModrinth { get => _isSearchingModrinth; set => SetProperty(ref _isSearchingModrinth, value); }

    public AccountInfo? SelectedAccount
    {
        get => _selectedAccount;
        set
        {
            if (SetProperty(ref _selectedAccount, value) && value is not null)
            {
                ConfigService.Config.SelectedAccountId = value.Id;
                ConfigService.Save();
                OnPropertyChanged(nameof(GreetingHeadline));
            }
        }
    }
    public string OfflineUsername { get => _offlineUsername; set => SetProperty(ref _offlineUsername, value); }
    public string MsUserCode { get => _msUserCode; set => SetProperty(ref _msUserCode, value); }
    public string MsVerificationUri { get => _msVerificationUri; set => SetProperty(ref _msVerificationUri, value); }
    public string MsLoginStatus { get => _msLoginStatus; set => SetProperty(ref _msLoginStatus, value); }
    public bool IsMsLoggingIn { get => _isMsLoggingIn; set => SetProperty(ref _isMsLoggingIn, value); }
    public string YggdrasilServerUrl { get => _yggdrasilServerUrl; set => SetProperty(ref _yggdrasilServerUrl, value); }
    public string YggdrasilEmail { get => _yggdrasilEmail; set => SetProperty(ref _yggdrasilEmail, value); }
    public string YggdrasilStatus { get => _yggdrasilStatus; set => SetProperty(ref _yggdrasilStatus, value); }
    public bool IsYggdrasilLoggingIn { get => _isYggdrasilLoggingIn; set => SetProperty(ref _isYggdrasilLoggingIn, value); }

    public string LiveLogText { get => _liveLogText; set => SetProperty(ref _liveLogText, value); }

    // Settings bindings directly mapped to Config
    public int SystemTotalMemoryMb => ConfigService.GetSystemTotalMemoryMb();
    public int MaxMemorySliderLimit => Math.Max(4096, Math.Min(32768, SystemTotalMemoryMb - 1024));

    public string SelectedAiPreset
    {
        get => ConfigService.Config.Ai.PresetName;
        set
        {
            ConfigService.Config.Ai.PresetName = value;
            switch (value)
            {
                case "Google Gemini":
                    ConfigService.Config.Ai.Provider = AiProviderType.GeminiNative;
                    ConfigService.Config.Ai.BaseUrl = "https://generativelanguage.googleapis.com/v1beta";
                    ConfigService.Config.Ai.ModelName = "gemini-2.5-flash";
                    break;
                case "DeepSeek":
                    ConfigService.Config.Ai.Provider = AiProviderType.OpenAiCompatible;
                    ConfigService.Config.Ai.BaseUrl = "https://api.deepseek.com/v1";
                    ConfigService.Config.Ai.ModelName = "deepseek-chat";
                    break;
                case "OpenAI":
                    ConfigService.Config.Ai.Provider = AiProviderType.OpenAiCompatible;
                    ConfigService.Config.Ai.BaseUrl = "https://api.openai.com/v1";
                    ConfigService.Config.Ai.ModelName = "gpt-4o-mini";
                    break;
                case "Ollama 本地":
                    ConfigService.Config.Ai.Provider = AiProviderType.OpenAiCompatible;
                    ConfigService.Config.Ai.BaseUrl = "http://localhost:11434/v1";
                    ConfigService.Config.Ai.ModelName = "qwen2.5:7b";
                    if (string.IsNullOrWhiteSpace(ConfigService.Config.Ai.ApiKey))
                        ConfigService.Config.Ai.ApiKey = "ollama";
                    break;
                default:
                    ConfigService.Config.Ai.Provider = AiProviderType.OpenAiCompatible;
                    break;
            }
            NotifySettingsChanged();
        }
    }

    public string AiBaseUrl { get => ConfigService.Config.Ai.BaseUrl; set { ConfigService.Config.Ai.BaseUrl = value; OnPropertyChanged(); } }
    public string AiApiKey { get => ConfigService.Config.Ai.ApiKey; set { ConfigService.Config.Ai.ApiKey = value; OnPropertyChanged(); OnPropertyChanged(nameof(AiModelHeaderText)); } }
    public string AiModelName { get => ConfigService.Config.Ai.ModelName; set { ConfigService.Config.Ai.ModelName = value; OnPropertyChanged(); OnPropertyChanged(nameof(AiModelHeaderText)); } }
    public string AiTestResult { get => _aiTestResult; set => SetProperty(ref _aiTestResult, value); }
    public bool IsTestingAi { get => _isTestingAi; set => SetProperty(ref _isTestingAi, value); }

    public bool UseBmclApi
    {
        get => ConfigService.Config.DownloadSource == DownloadSourceType.BmclApi;
        set
        {
            ConfigService.Config.DownloadSource = value ? DownloadSourceType.BmclApi : DownloadSourceType.Official;
            ConfigService.Save();
            OnPropertyChanged();
            OnPropertyChanged(nameof(UseOfficialSource));
        }
    }
    public bool UseOfficialSource
    {
        get => ConfigService.Config.DownloadSource == DownloadSourceType.Official;
        set { if (value) UseBmclApi = false; }
    }

    public int MaxDownloadConcurrency { get => ConfigService.Config.MaxDownloadConcurrency; set { ConfigService.Config.MaxDownloadConcurrency = value; OnPropertyChanged(); } }
    public string MinecraftDir { get => ConfigService.Config.MinecraftDir; set { ConfigService.Config.MinecraftDir = value; OnPropertyChanged(); } }
    public bool VersionIsolation { get => ConfigService.Config.VersionIsolation; set { ConfigService.Config.VersionIsolation = value; ConfigService.Save(); RefreshInstalledVersions(); OnPropertyChanged(); } }
    public string SelectedJavaPath { get => ConfigService.Config.SelectedJavaPath; set { ConfigService.Config.SelectedJavaPath = value; ConfigService.Save(); OnPropertyChanged(); } }
    public int MaxMemoryMb { get => ConfigService.Config.MaxMemoryMb; set { ConfigService.Config.MaxMemoryMb = value; OnPropertyChanged(); } }
    public int WindowWidth { get => ConfigService.Config.WindowWidth; set { ConfigService.Config.WindowWidth = value; OnPropertyChanged(); } }
    public int WindowHeight { get => ConfigService.Config.WindowHeight; set { ConfigService.Config.WindowHeight = value; OnPropertyChanged(); } }
    public string CustomJvmArgs { get => ConfigService.Config.CustomJvmArgs; set { ConfigService.Config.CustomJvmArgs = value; OnPropertyChanged(); } }
    public string MicrosoftClientId { get => ConfigService.Config.MicrosoftClientId; set { ConfigService.Config.MicrosoftClientId = value; OnPropertyChanged(); } }

    // Commands
    public RelayCommand ToggleSidebarCommand { get; }
    public RelayCommand ToggleThemeCommand { get; }
    public RelayCommand ToggleDownloadDrawerCommand { get; }
    public RelayCommand NavigateCommand { get; }
    public RelayCommand NewChatCommand { get; }
    public AsyncRelayCommand SendPromptCommand { get; }
    public AsyncRelayCommand QuickPromptCommand { get; }
    public AsyncRelayCommand QuickLaunchOrStopCommand { get; }
    public AsyncRelayCommand LaunchSpecificVersionCommand { get; }
    public RelayCommand RefreshVersionsCommand { get; }
    public RelayCommand OpenVersionFolderCommand { get; }
    public RelayCommand OpenModsFolderCommand { get; }
    public RelayCommand DeleteVersionCommand { get; }
    public AsyncRelayCommand LoadRemoteVersionsCommand { get; }
    public AsyncRelayCommand InstallSelectedVersionCommand { get; }
    public AsyncRelayCommand SearchModrinthCommand { get; }
    public AsyncRelayCommand InstallModrinthProjectCommand { get; }
    public RelayCommand AddOfflineAccountCommand { get; }
    public RelayCommand SelectAccountCommand { get; }
    public RelayCommand DeleteAccountCommand { get; }
    public AsyncRelayCommand StartMicrosoftLoginCommand { get; }
    public RelayCommand CancelMicrosoftLoginCommand { get; }
    public RelayCommand CopyMsCodeAndOpenCommand { get; }
    public AsyncRelayCommand RefreshMicrosoftAccountCommand { get; }
    public RelayCommand SetYggdrasilPresetCommand { get; }
    public RelayCommand ClearLogsCommand { get; }
    public AsyncRelayCommand DiagnoseCrashWithAiCommand { get; }
    public AsyncRelayCommand TestAiConnectionCommand { get; }
    public AsyncRelayCommand RescanJavaCommand { get; }
    public RelayCommand AutoTuneJvmCommand { get; }
    public RelayCommand SaveSettingsCommand { get; }
    public RelayCommand CancelDownloadTaskCommand { get; }
    public RelayCommand SelectBackgroundPresetCommand { get; }
    public RelayCommand BrowseBackgroundImageCommand { get; }
    public RelayCommand ClearBackgroundImageCommand { get; }

    public MainViewModel()
    {
        ConfigService = new ConfigService();
        DownloadManager = new DownloadManager(ConfigService);
        JavaDetector = new JavaDetector();
        VersionService = new MinecraftVersionService(ConfigService, DownloadManager);
        ModLoaderService = new ModLoaderService(ConfigService, DownloadManager, VersionService, JavaDetector);
        ModrinthService = new ModrinthService(ConfigService, DownloadManager, VersionService, ModLoaderService);
        MicrosoftAuthService = new MicrosoftAuthService(ConfigService, DownloadManager);
        YggdrasilAuthService = new YggdrasilAuthService(ConfigService, DownloadManager);
        LaunchService = new GameLaunchService(ConfigService, JavaDetector, YggdrasilAuthService);
        ToolExecutor = new LauncherToolExecutor(ConfigService, VersionService, ModLoaderService, ModrinthService, LaunchService, JavaDetector)
        {
            GetDetectedJavas = () => DetectedJavas.ToList(),
            OnLauncherStateChanged = () => DownloadManager.RunOnUi(() =>
            {
                RefreshInstalledVersions();
                NotifySettingsChanged();
            })
        };
        AiService = new AiAssistantService(ConfigService, DownloadManager, ToolExecutor);

        _isDarkTheme = ConfigService.Config.IsDarkTheme;
        ApplyAppearanceTheme();
        LoadCustomBackgroundImage();

        // Events
        LaunchService.LogReceived += line => DownloadManager.RunOnUi(() =>
        {
            _logBuffer.AppendLine(line);
            if (_logBuffer.Length > 120_000)
                _logBuffer.Remove(0, 40_000);
            LiveLogText = _logBuffer.ToString();
        });
        LaunchService.RunningStateChanged += running => DownloadManager.RunOnUi(() => IsGameRunning = running);
        LaunchService.GameCrashed += crash => DownloadManager.RunOnUi(() =>
        {
            HasCrashAlert = true;
            CrashSummaryBanner = $"检测到 Minecraft {crash.VersionId} 异常退出（退出码 {crash.ExitCode}），点击让 AI 自动诊断崩溃原因！";
            ShowToast($"Minecraft {crash.VersionId} 发生崩溃，可一键 AI 诊断");
        });

        // Init commands
        ToggleSidebarCommand = new RelayCommand(() => IsSidebarExpanded = !IsSidebarExpanded);
        ToggleThemeCommand = new RelayCommand(() => IsDarkTheme = !IsDarkTheme);
        ToggleDownloadDrawerCommand = new RelayCommand(() => IsDownloadDrawerOpen = !IsDownloadDrawerOpen);
        NavigateCommand = new RelayCommand(p => { if (p is string page) ActivePage = page; });
        NewChatCommand = new RelayCommand(() =>
        {
            Messages.Clear();
            ActivePage = "AI";
            OnPropertyChanged(nameof(ShowEmptyGreeting));
        });
        SendPromptCommand = new AsyncRelayCommand(() => SendPromptAsync(PromptInput));
        QuickPromptCommand = new AsyncRelayCommand(p => SendPromptAsync(p?.ToString() ?? ""));
        QuickLaunchOrStopCommand = new AsyncRelayCommand(QuickLaunchOrStopAsync);
        LaunchSpecificVersionCommand = new AsyncRelayCommand(p => LaunchVersionAsync(p as InstalledVersionInfo ?? SelectedVersion));
        RefreshVersionsCommand = new RelayCommand(RefreshInstalledVersions);
        OpenVersionFolderCommand = new RelayCommand(p => OpenFolder((p as InstalledVersionInfo ?? SelectedVersion)?.GameDir ?? ConfigService.Config.MinecraftDir));
        OpenModsFolderCommand = new RelayCommand(p =>
        {
            var baseDir = (p as InstalledVersionInfo ?? SelectedVersion)?.GameDir ?? ConfigService.Config.MinecraftDir;
            var modsDir = Path.Combine(baseDir, "mods");
            Directory.CreateDirectory(modsDir);
            OpenFolder(modsDir);
        });
        DeleteVersionCommand = new RelayCommand(p => DeleteVersion(p as InstalledVersionInfo));
        LoadRemoteVersionsCommand = new AsyncRelayCommand(() => LoadRemoteVersionsAsync(true));
        InstallSelectedVersionCommand = new AsyncRelayCommand(InstallSelectedRemoteVersionAsync);
        SearchModrinthCommand = new AsyncRelayCommand(SearchModrinthAsync);
        InstallModrinthProjectCommand = new AsyncRelayCommand(p => InstallModrinthProjectAsync(p as ModrinthProject));
        AddOfflineAccountCommand = new RelayCommand(AddOfflineAccount);
        SelectAccountCommand = new RelayCommand(p => { if (p is AccountInfo acc) SelectedAccount = acc; });
        DeleteAccountCommand = new RelayCommand(p => DeleteAccount(p as AccountInfo));
        StartMicrosoftLoginCommand = new AsyncRelayCommand(StartMicrosoftLoginAsync);
        CancelMicrosoftLoginCommand = new RelayCommand(() => { _msLoginCts?.Cancel(); IsMsLoggingIn = false; MsLoginStatus = "已取消微软登录"; });
        CopyMsCodeAndOpenCommand = new RelayCommand(() =>
        {
            if (!string.IsNullOrEmpty(MsUserCode)) Clipboard.SetText(MsUserCode);
            OpenUrl(MsVerificationUri);
            ShowToast($"已复制代码 {MsUserCode} 并打开微软验证页");
        });
        RefreshMicrosoftAccountCommand = new AsyncRelayCommand(p => RefreshMicrosoftAccountAsync(p as AccountInfo));
        SetYggdrasilPresetCommand = new RelayCommand(p =>
        {
            if (p is string url) YggdrasilServerUrl = url;
        });
        ClearLogsCommand = new RelayCommand(() => { _logBuffer.Clear(); LiveLogText = ""; HasCrashAlert = false; });
        DiagnoseCrashWithAiCommand = new AsyncRelayCommand(async () =>
        {
            HasCrashAlert = false;
            ActivePage = "AI";
            await SendPromptAsync("请帮我分析最近一次 Minecraft 崩溃日志，指出具体原因和修复方案。");
        });
        TestAiConnectionCommand = new AsyncRelayCommand(TestAiConnectionAsync);
        RescanJavaCommand = new AsyncRelayCommand(ScanJavasAsync);
        AutoTuneJvmCommand = new RelayCommand(AutoTuneJvm);
        SaveSettingsCommand = new RelayCommand(() =>
        {
            ConfigService.Save();
            OnPropertyChanged(nameof(AiModelHeaderText));
            ShowToast("设置已保存");
        });
        CancelDownloadTaskCommand = new RelayCommand(p =>
        {
            if (p is DownloadTaskTracker t && !t.IsCompleted) t.Cts.Cancel();
        });
        SelectBackgroundPresetCommand = new RelayCommand(p =>
        {
            if (p is string preset)
            {
                BackgroundPreset = preset;
                ShowToast(preset == "Custom" ? "已切换为自定义图片背景" : $"背景主题已切换为 {preset}");
            }
        });
        BrowseBackgroundImageCommand = new RelayCommand(BrowseBackgroundImage);
        ClearBackgroundImageCommand = new RelayCommand(() =>
        {
            CustomBackgroundPath = "";
            if (BackgroundPreset == "Custom") BackgroundPreset = "Aurora";
            ShowToast("已清除自定义背景并恢复极光液态背景");
        });

        // Initial load
        LoadAccountsFromConfig();
        RefreshInstalledVersions();
        _ = InitializeAsync();
    }

    private async Task InitializeAsync()
    {
        await ScanJavasAsync();
        await LoadRemoteVersionsAsync(false);
    }

    private void OnPageChanged(string page)
    {
        if (page == "Download")
        {
            if (_allRemoteVersions.Count == 0) _ = LoadRemoteVersionsAsync(false);
            if (ModrinthResults.Count == 0 && DownloadSubTab == "Modrinth") _ = SearchModrinthAsync();
        }
        else if (page == "Library")
        {
            RefreshInstalledVersions();
        }
    }

    public async void ShowToast(string message)
    {
        ToastMessage = message;
        await Task.Delay(3500);
        if (ToastMessage == message) ToastMessage = "";
    }

    private void LoadAccountsFromConfig()
    {
        Accounts.Clear();
        foreach (var a in ConfigService.Config.Accounts) Accounts.Add(a);
        SelectedAccount = ConfigService.GetSelectedAccount();
    }

    public void RefreshInstalledVersions()
    {
        var list = VersionService.ScanInstalledVersions();
        InstalledVersions.Clear();
        foreach (var v in list) InstalledVersions.Add(v);
        SelectedVersion = InstalledVersions.FirstOrDefault(v => v.Id == ConfigService.Config.SelectedVersionId)
                          ?? InstalledVersions.FirstOrDefault();
        OnPropertyChanged(nameof(QuickLaunchButtonText));
    }

    private async Task ScanJavasAsync()
    {
        var found = await JavaDetector.ScanAllAsync();
        DownloadManager.RunOnUi(() =>
        {
            DetectedJavas.Clear();
            foreach (var j in found) DetectedJavas.Add(j);
        });
    }

    // === AI Copilot ===
    private async Task SendPromptAsync(string text)
    {
        var trimmed = text?.Trim() ?? "";
        if (string.IsNullOrEmpty(trimmed) || IsAiBusy) return;

        PromptInput = "";
        IsAiBusy = true;

        var userMsg = new AiChatMessage { Role = "user", Content = trimmed };
        Messages.Add(userMsg);
        OnPropertyChanged(nameof(ShowEmptyGreeting));

        var reply = new AiChatMessage { Role = "assistant", IsThinking = true };
        Messages.Add(reply);

        try
        {
            await AiService.SendMessageAsync(Messages.Where(m => m != reply).ToList(), reply);
        }
        finally
        {
            reply.IsThinking = false;
            IsAiBusy = false;
        }
    }

    // === Launch ===
    private async Task QuickLaunchOrStopAsync()
    {
        if (IsGameRunning)
        {
            LaunchService.KillRunningGame();
            return;
        }

        if (SelectedVersion is null)
        {
            ActivePage = "Download";
            ShowToast("请先下载一个 Minecraft 版本");
            return;
        }

        await LaunchVersionAsync(SelectedVersion);
    }

    private async Task LaunchVersionAsync(InstalledVersionInfo? version)
    {
        if (version is null)
        {
            ShowToast("未选择要启动的版本");
            return;
        }
        var acc = SelectedAccount;
        if (acc is null)
        {
            ActivePage = "Accounts";
            ShowToast("请先添加并选择一个游戏账号");
            return;
        }

        // Auto-refresh Microsoft token if expired
        if (acc.Type == AccountType.Microsoft && acc.TokenExpiresAt.HasValue && acc.TokenExpiresAt.Value < DateTimeOffset.UtcNow.AddMinutes(5))
        {
            try
            {
                ShowToast("正在刷新微软正版令牌...");
                var refreshed = await MicrosoftAuthService.RefreshAccountAsync(acc);
                acc.AccessToken = refreshed.AccessToken;
                acc.RefreshToken = refreshed.RefreshToken;
                acc.TokenExpiresAt = refreshed.TokenExpiresAt;
                ConfigService.Save();
            }
            catch (Exception ex)
            {
                ShowToast($"令牌刷新失败: {ex.Message}");
            }
        }

        HasCrashAlert = false;
        ShowToast($"正在启动 Minecraft {version.Id}...");
        var res = await LaunchService.LaunchAsync(version, acc, DetectedJavas.ToList());
        ShowToast(res.Message);
    }

    private void DeleteVersion(InstalledVersionInfo? version)
    {
        if (version is null) return;
        var res = MessageBox.Show($"确定要删除版本 {version.Id} 吗？\n目录: {version.VersionDir}", "删除确认", MessageBoxButton.YesNo, MessageBoxImage.Warning);
        if (res != MessageBoxResult.Yes) return;
        try
        {
            if (Directory.Exists(version.VersionDir))
                Directory.Delete(version.VersionDir, recursive: true);
            RefreshInstalledVersions();
            ShowToast($"已删除版本 {version.Id}");
        }
        catch (Exception ex)
        {
            ShowToast($"删除失败: {ex.Message}");
        }
    }

    // === Download Center: Versions ===
    private async Task LoadRemoteVersionsAsync(bool force)
    {
        IsLoadingRemoteVersions = true;
        try
        {
            _allRemoteVersions = await VersionService.GetRemoteVersionsAsync(force);
            ApplyRemoteVersionFilter();
            if (SelectedRemoteVersion is null)
                SelectedRemoteVersion = FilteredRemoteVersions.FirstOrDefault();
        }
        catch (Exception ex)
        {
            ShowToast($"获取版本列表失败: {ex.Message}");
        }
        finally
        {
            IsLoadingRemoteVersions = false;
        }
    }

    private void ApplyRemoteVersionFilter()
    {
        var query = VersionSearchText.Trim();
        var filtered = _allRemoteVersions.Where(v =>
            (VersionTypeFilter == "all" || v.Type.Equals(VersionTypeFilter, StringComparison.OrdinalIgnoreCase)) &&
            (string.IsNullOrEmpty(query) || v.Id.Contains(query, StringComparison.OrdinalIgnoreCase)))
            .Take(80);

        var list = filtered.ToList();
        DownloadManager.RunOnUi(() =>
        {
            FilteredRemoteVersions.Clear();
            foreach (var item in list) FilteredRemoteVersions.Add(item);
            if (SelectedRemoteVersion is null)
                SelectedRemoteVersion = FilteredRemoteVersions.FirstOrDefault();
        });
    }

    private async Task LoadLoaderVersionsAsync()
    {
        DownloadManager.RunOnUi(() =>
        {
            LoaderVersions.Clear();
            SelectedLoaderVersion = null;
        });
        if (SelectedRemoteVersion is null || SelectedInstallLoader == ModLoaderType.Vanilla) return;

        IsLoadingLoaders = true;
        try
        {
            var list = await ModLoaderService.GetLoaderVersionsAsync(SelectedRemoteVersion.Id, SelectedInstallLoader);
            DownloadManager.RunOnUi(() =>
            {
                LoaderVersions.Clear();
                foreach (var l in list) LoaderVersions.Add(l);
                SelectedLoaderVersion = LoaderVersions.FirstOrDefault(l => l.IsStable) ?? LoaderVersions.FirstOrDefault();
            });
        }
        finally
        {
            IsLoadingLoaders = false;
        }
    }

    private async Task InstallSelectedRemoteVersionAsync()
    {
        if (SelectedRemoteVersion is null)
        {
            ShowToast("请先在列表中选择一个 Minecraft 版本");
            return;
        }

        IsDownloadDrawerOpen = true;
        try
        {
            var id = await ModLoaderService.InstallWithLoaderAsync(
                SelectedRemoteVersion,
                SelectedInstallLoader,
                SelectedLoaderVersion,
                DetectedJavas.ToList());
            RefreshInstalledVersions();
            SelectedVersion = InstalledVersions.FirstOrDefault(v => v.Id == id) ?? SelectedVersion;
            ShowToast($"Minecraft {id} 安装完成！");
        }
        catch (OperationCanceledException)
        {
            ShowToast("下载已取消");
        }
        catch (Exception ex)
        {
            ShowToast($"安装失败: {ex.Message}");
        }
    }

    // === Download Center: Modrinth ===
    public async Task SearchModrinthAsync()
    {
        IsSearchingModrinth = true;
        try
        {
            var results = await ModrinthService.SearchAsync(
                ModrinthQuery,
                ModrinthType,
                SelectedVersion?.BaseVersion,
                SelectedVersion?.Loader is ModLoaderType.Vanilla or null ? null : SelectedVersion.Loader.ToString().ToLowerInvariant(),
                limit: 24);
            DownloadManager.RunOnUi(() =>
            {
                ModrinthResults.Clear();
                foreach (var r in results) ModrinthResults.Add(r);
            });
        }
        catch (Exception ex)
        {
            ShowToast($"Modrinth 搜索失败: {ex.Message}");
        }
        finally
        {
            IsSearchingModrinth = false;
        }
    }

    private async Task InstallModrinthProjectAsync(ModrinthProject? project)
    {
        if (project is null) return;
        IsDownloadDrawerOpen = true;
        try
        {
            await ModrinthService.InstallProjectAsync(project, SelectedVersion, DetectedJavas.ToList());
            RefreshInstalledVersions();
            ShowToast($"已安装 {project.Title}！");
        }
        catch (Exception ex)
        {
            ShowToast($"安装 {project.Title} 失败: {ex.Message}");
        }
    }

    // === Accounts ===
    private void AddOfflineAccount()
    {
        var name = OfflineUsername.Trim();
        if (string.IsNullOrEmpty(name))
        {
            ShowToast("请输入离线玩家名");
            return;
        }

        var acc = new AccountInfo
        {
            Type = AccountType.Offline,
            Username = name,
            Uuid = ConfigService.OfflineUuid(name)
        };
        ConfigService.Config.Accounts.Add(acc);
        ConfigService.Save();
        Accounts.Add(acc);
        SelectedAccount = acc;
        OfflineUsername = "";
        ShowToast($"已添加离线账号 {name}");
    }

    private void DeleteAccount(AccountInfo? acc)
    {
        if (acc is null) return;
        if (Accounts.Count <= 1)
        {
            ShowToast("至少需要保留一个账号");
            return;
        }
        ConfigService.Config.Accounts.Remove(acc);
        Accounts.Remove(acc);
        if (SelectedAccount == acc) SelectedAccount = Accounts.FirstOrDefault();
        ConfigService.Save();
        ShowToast($"已移除账号 {acc.Username}");
    }

    private async Task StartMicrosoftLoginAsync()
    {
        _msLoginCts?.Cancel();
        _msLoginCts = new CancellationTokenSource();
        IsMsLoggingIn = true;
        MsUserCode = "";
        MsLoginStatus = "正在向微软请求设备验证码...";

        try
        {
            var code = await MicrosoftAuthService.RequestDeviceCodeAsync(_msLoginCts.Token);
            MsUserCode = code.UserCode;
            MsVerificationUri = code.VerificationUri;
            MsLoginStatus = $"请在浏览器输入验证码 {code.UserCode} 并登录微软账号...";

            try { Clipboard.SetText(code.UserCode); } catch { }
            OpenUrl(code.VerificationUri);

            var acc = await MicrosoftAuthService.PollAndCompleteLoginAsync(
                code,
                status => DownloadManager.RunOnUi(() => MsLoginStatus = status),
                _msLoginCts.Token);

            // Replace existing same-UUID Microsoft account if present
            var existing = ConfigService.Config.Accounts.FirstOrDefault(a => a.Type == AccountType.Microsoft && a.Uuid == acc.Uuid);
            if (existing is not null)
            {
                ConfigService.Config.Accounts.Remove(existing);
                Accounts.Remove(existing);
            }

            ConfigService.Config.Accounts.Add(acc);
            ConfigService.Save();
            Accounts.Add(acc);
            SelectedAccount = acc;
            MsLoginStatus = $"正版登录成功！欢迎回来，{acc.Username}";
            MsUserCode = "";
            ShowToast($"微软正版账号 {acc.Username} 登录成功！");
        }
        catch (OperationCanceledException)
        {
            MsLoginStatus = "已取消微软登录";
        }
        catch (Exception ex)
        {
            MsLoginStatus = $"登录失败: {ex.Message}";
        }
        finally
        {
            IsMsLoggingIn = false;
        }
    }

    private async Task RefreshMicrosoftAccountAsync(AccountInfo? acc)
    {
        if (acc is null || acc.Type != AccountType.Microsoft) return;
        try
        {
            ShowToast("正在刷新微软正版会话...");
            var refreshed = await MicrosoftAuthService.RefreshAccountAsync(acc);
            acc.AccessToken = refreshed.AccessToken;
            acc.RefreshToken = refreshed.RefreshToken;
            acc.TokenExpiresAt = refreshed.TokenExpiresAt;
            acc.Username = refreshed.Username;
            ConfigService.Save();
            ShowToast($"已刷新 {acc.Username} 的正版令牌");
        }
        catch (Exception ex)
        {
            ShowToast($"刷新失败: {ex.Message}");
        }
    }

    public async Task LoginYggdrasilAsync(string password)
    {
        if (string.IsNullOrWhiteSpace(YggdrasilServerUrl) || string.IsNullOrWhiteSpace(YggdrasilEmail) || string.IsNullOrEmpty(password))
        {
            YggdrasilStatus = "请完整填写认证服务器地址、邮箱和密码";
            return;
        }

        IsYggdrasilLoggingIn = true;
        YggdrasilStatus = "正在连接 Yggdrasil 外置验证服务器...";
        try
        {
            var profiles = await YggdrasilAuthService.AuthenticateAsync(YggdrasilServerUrl, YggdrasilEmail, password);
            foreach (var p in profiles)
            {
                var dup = ConfigService.Config.Accounts.FirstOrDefault(a => a.Type == AccountType.Yggdrasil && a.Uuid == p.Uuid && a.YggdrasilServerUrl == p.YggdrasilServerUrl);
                if (dup is not null)
                {
                    ConfigService.Config.Accounts.Remove(dup);
                    Accounts.Remove(dup);
                }
                ConfigService.Config.Accounts.Add(p);
                Accounts.Add(p);
            }
            SelectedAccount = profiles[0];
            ConfigService.Save();
            YggdrasilStatus = $"登录成功！已导入 {profiles.Count} 个角色 ({profiles[0].YggdrasilServerName})";
            ShowToast($"第三方账号 {profiles[0].Username} 登录成功！");
        }
        catch (Exception ex)
        {
            YggdrasilStatus = ex.Message;
        }
        finally
        {
            IsYggdrasilLoggingIn = false;
        }
    }

    // === Settings ===
    private async Task TestAiConnectionAsync()
    {
        IsTestingAi = true;
        AiTestResult = "正在测试连接...";
        ConfigService.Save();
        try
        {
            var (_, msg) = await AiService.TestConnectionAsync(ConfigService.Config.Ai);
            AiTestResult = msg;
        }
        finally
        {
            IsTestingAi = false;
        }
    }

    private void AutoTuneJvm()
    {
        var totalMb = ConfigService.GetSystemTotalMemoryMb();
        MaxMemoryMb = Math.Clamp((int)(totalMb * 0.35) / 512 * 512, 2048, 8192);
        CustomJvmArgs = "-XX:+UseG1GC -XX:+ParallelRefProcEnabled -XX:MaxGCPauseMillis=200 -XX:+UnlockExperimentalVMOptions -XX:+DisableExplicitGC -XX:G1NewSizePercent=30 -XX:G1HeapRegionSize=8M";
        ConfigService.Save();
        ShowToast($"已根据 {totalMb / 1024.0:F1}GB 物理内存优化分配 {MaxMemoryMb} MB 与 G1GC 参数");
    }

    private void NotifySettingsChanged()
    {
        OnPropertyChanged(nameof(SelectedAiPreset));
        OnPropertyChanged(nameof(AiBaseUrl));
        OnPropertyChanged(nameof(AiApiKey));
        OnPropertyChanged(nameof(AiModelName));
        OnPropertyChanged(nameof(AiModelHeaderText));
        OnPropertyChanged(nameof(UseBmclApi));
        OnPropertyChanged(nameof(UseOfficialSource));
        OnPropertyChanged(nameof(MaxMemoryMb));
        OnPropertyChanged(nameof(CustomJvmArgs));
    }

    private void ApplyAppearanceTheme()
    {
        var ap = ConfigService.Config.Appearance;
        App.ApplyTheme(_isDarkTheme, ap.EnableLiquidGlass, ap.GlassOpacity);
    }

    private void BrowseBackgroundImage()
    {
        var dlg = new OpenFileDialog
        {
            Title = "选择自定义背景图片",
            Filter = "图片文件 (*.png;*.jpg;*.jpeg;*.webp;*.bmp)|*.png;*.jpg;*.jpeg;*.webp;*.bmp|所有文件 (*.*)|*.*"
        };
        if (dlg.ShowDialog() == true)
        {
            SetCustomBackgroundFromPath(dlg.FileName);
        }
    }

    public void SetCustomBackgroundFromPath(string filePath)
    {
        if (!File.Exists(filePath)) return;
        CustomBackgroundPath = filePath;
        BackgroundPreset = "Custom";
        ShowToast($"已应用背景图片：{Path.GetFileName(filePath)}");
    }

    private void LoadCustomBackgroundImage()
    {
        var path = ConfigService.Config.Appearance.CustomBackgroundPath;
        if (string.IsNullOrWhiteSpace(path) || !File.Exists(path))
        {
            BackgroundImageSource = null;
            return;
        }
        try
        {
            var bmp = new BitmapImage();
            bmp.BeginInit();
            bmp.CacheOption = BitmapCacheOption.OnLoad;
            bmp.UriSource = new Uri(path, UriKind.Absolute);
            bmp.EndInit();
            bmp.Freeze();
            BackgroundImageSource = bmp;
        }
        catch
        {
            BackgroundImageSource = null;
        }
    }

    private void NotifyBackgroundVisuals()
    {
        OnPropertyChanged(nameof(HasCustomBackground));
        OnPropertyChanged(nameof(ShowLiquidOrbs));
        OnPropertyChanged(nameof(LiquidOrbsOpacity));
        OnPropertyChanged(nameof(EffectiveScrimOpacity));
        OnPropertyChanged(nameof(AmbientCanvasBrush));
        OnPropertyChanged(nameof(Orb1Brush));
        OnPropertyChanged(nameof(Orb2Brush));
        OnPropertyChanged(nameof(Orb3Brush));
    }

    private Brush BuildAmbientCanvasBrush()
    {
        if (BackgroundPreset == "Pure")
            return new SolidColorBrush(IsDarkTheme ? Color.FromRgb(0x13, 0x13, 0x14) : Color.FromRgb(0xFF, 0xFF, 0xFF));

        var (c1, c2, c3) = (BackgroundPreset, IsDarkTheme) switch
        {
            ("DeepOcean", true) => (Color.FromRgb(0x07, 0x13, 0x1E), Color.FromRgb(0x0A, 0x1F, 0x33), Color.FromRgb(0x0C, 0x15, 0x24)),
            ("DeepOcean", false) => (Color.FromRgb(0xE0, 0xF2, 0xFE), Color.FromRgb(0xEC, 0xFE, 0xFF), Color.FromRgb(0xE0, 0xE7, 0xFF)),
            ("SunsetSilk", true) => (Color.FromRgb(0x1B, 0x11, 0x20), Color.FromRgb(0x28, 0x16, 0x24), Color.FromRgb(0x16, 0x12, 0x1D)),
            ("SunsetSilk", false) => (Color.FromRgb(0xFF, 0xED, 0xF0), Color.FromRgb(0xFE, 0xF3, 0xE2), Color.FromRgb(0xF3, 0xE8, 0xFF)),
            ("EmeraldMist", true) => (Color.FromRgb(0x0A, 0x19, 0x17), Color.FromRgb(0x0F, 0x24, 0x1E), Color.FromRgb(0x0D, 0x16, 0x1B)),
            ("EmeraldMist", false) => (Color.FromRgb(0xE6, 0xF9, 0xF0), Color.FromRgb(0xEC, 0xFD, 0xF5), Color.FromRgb(0xE0, 0xF2, 0xFE)),
            (_, false) => (Color.FromRgb(0xEC, 0xF2, 0xFF), Color.FromRgb(0xF5, 0xEE, 0xFF), Color.FromRgb(0xFD, 0xF2, 0xF8)),
            _ => (Color.FromRgb(0x0D, 0x10, 0x1A), Color.FromRgb(0x13, 0x16, 0x26), Color.FromRgb(0x14, 0x11, 0x1E))
        };

        var lg = new LinearGradientBrush { StartPoint = new Point(0, 0), EndPoint = new Point(1, 1) };
        lg.GradientStops.Add(new GradientStop(c1, 0.0));
        lg.GradientStops.Add(new GradientStop(c2, 0.52));
        lg.GradientStops.Add(new GradientStop(c3, 1.0));
        return lg;
    }

    private Brush BuildOrbBrush(int idx)
    {
        Color color = (BackgroundPreset, idx) switch
        {
            ("DeepOcean", 0) => Color.FromRgb(0x06, 0xB6, 0xD4),
            ("DeepOcean", 1) => Color.FromRgb(0x25, 0x63, 0xEB),
            ("DeepOcean", 2) => Color.FromRgb(0x0D, 0x94, 0x88),
            ("SunsetSilk", 0) => Color.FromRgb(0xF4, 0x3F, 0x5E),
            ("SunsetSilk", 1) => Color.FromRgb(0xA8, 0x55, 0xF7),
            ("SunsetSilk", 2) => Color.FromRgb(0xF5, 0x9E, 0x0B),
            ("EmeraldMist", 0) => Color.FromRgb(0x10, 0xB9, 0x81),
            ("EmeraldMist", 1) => Color.FromRgb(0x06, 0xB6, 0xD4),
            ("EmeraldMist", 2) => Color.FromRgb(0x34, 0xD3, 0x99),
            (_, 0) => Color.FromRgb(0x42, 0x85, 0xF4),
            (_, 1) => Color.FromRgb(0x9B, 0x72, 0xCB),
            _ => Color.FromRgb(0xE8, 0x65, 0x78)
        };

        var rb = new RadialGradientBrush();
        rb.GradientStops.Add(new GradientStop(Color.FromArgb(0xCC, color.R, color.G, color.B), 0.0));
        rb.GradientStops.Add(new GradientStop(Color.FromArgb(0x44, color.R, color.G, color.B), 0.55));
        rb.GradientStops.Add(new GradientStop(Color.FromArgb(0x00, color.R, color.G, color.B), 1.0));
        return rb;
    }

    private static void OpenFolder(string path)
    {
        try
        {
            Directory.CreateDirectory(path);
            Process.Start(new ProcessStartInfo { FileName = path, UseShellExecute = true });
        }
        catch { }
    }

    private static void OpenUrl(string url)
    {
        try { Process.Start(new ProcessStartInfo { FileName = url, UseShellExecute = true }); } catch { }
    }
}
