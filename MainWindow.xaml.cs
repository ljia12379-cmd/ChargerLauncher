using System.ComponentModel;
using System.Windows;
using GemCraftLauncher.Infrastructure;
using GemCraftLauncher.ViewModels;

namespace GemCraftLauncher;

public partial class MainWindow : Window
{
    private readonly MainViewModel _vm;

    public MainWindow()
    {
        InitializeComponent();
        _vm = new MainViewModel();
        DataContext = _vm;

        _vm.PropertyChanged += Vm_PropertyChanged;
        Loaded += MainWindow_Loaded;
        Closed += (_, _) => ServerPanelPage.Shutdown();
    }

    private void MainWindow_Loaded(object sender, RoutedEventArgs e)
    {
        MotionHelper.PlayScaleFadeIn(RootGrid, fromScale: 0.982, offsetY: 8, durationMs: 320);
        AiPage.PlayGreetingEntrance();
    }

    private void Vm_PropertyChanged(object? sender, PropertyChangedEventArgs e)
    {
        if (!Dispatcher.CheckAccess())
        {
            Dispatcher.BeginInvoke(() => Vm_PropertyChanged(sender, e));
            return;
        }

        switch (e.PropertyName)
        {
            case nameof(MainViewModel.IsSidebarExpanded):
                MotionHelper.AnimateWidth(SidebarBorder, _vm.SidebarWidth, durationMs: 260);
                break;

            case nameof(MainViewModel.ActivePage):
                AnimateActivePage(_vm.ActivePage);
                if (_vm.ActivePage == "ServerPanel")
                    _ = ServerPanelPage.ActivateAsync(_vm.IsDarkTheme);
                break;

            case nameof(MainViewModel.IsDarkTheme):
                ServerPanelPage.SyncTheme(_vm.IsDarkTheme);
                break;

            case nameof(MainViewModel.IsDownloadDrawerOpen):
                if (_vm.IsDownloadDrawerOpen)
                    MotionHelper.PlayScaleFadeIn(DownloadDrawer, fromScale: 0.95, offsetY: 16, durationMs: 240);
                break;

            case nameof(MainViewModel.ToastMessage):
                if (!string.IsNullOrWhiteSpace(_vm.ToastMessage))
                    MotionHelper.PlaySlideFadeIn(ToastPill, offsetY: 16, durationMs: 240);
                break;

            case nameof(MainViewModel.HasCrashAlert):
                if (_vm.HasCrashAlert)
                    MotionHelper.PlaySlideFadeIn(CrashBanner, offsetY: -16, durationMs: 260);
                break;
        }
    }

    private void AnimateActivePage(string page)
    {
        FrameworkElement? target = page switch
        {
            "AI" => AiPage,
            "Library" => LibraryPage,
            "Download" => DownloadPage,
            "ServerPanel" => ServerPanelPage,
            "Accounts" => AccountsPage,
            "Logs" => LogsPage,
            "Settings" => SettingsPage,
            _ => null
        };

        if (target is not null)
            MotionHelper.PlaySlideFadeIn(target, offsetY: 14, durationMs: 280);
    }

    private void Minimize_Click(object sender, RoutedEventArgs e)
        => WindowState = WindowState.Minimized;

    private void Maximize_Click(object sender, RoutedEventArgs e)
        => WindowState = WindowState == WindowState.Maximized ? WindowState.Normal : WindowState.Maximized;

    private void Close_Click(object sender, RoutedEventArgs e)
        => Close();
}
