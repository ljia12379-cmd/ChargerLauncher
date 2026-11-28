using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;
using GemCraftLauncher.Services;
using Microsoft.Web.WebView2.Core;

namespace GemCraftLauncher.Views;

public partial class ServerPanelView : UserControl
{
    private readonly ServerPanelService _service = new();
    private bool _webViewReady;
    private bool _isActivating;
    private bool _lastDarkTheme = true;

    public ServerPanelView()
    {
        InitializeComponent();
        _service.StateChanged += () => Dispatcher.BeginInvoke(UpdateStatusBadge);
    }

    public async Task ActivateAsync(bool isDarkTheme)
    {
        _lastDarkTheme = isDarkTheme;
        if (_isActivating) return;

        if (_service.IsRunning && _webViewReady)
        {
            SyncTheme(isDarkTheme);
            return;
        }

        _isActivating = true;
        try
        {
            ShowOverlay("正在启动 MC 一键开服面板…", "正在检测本地 Node.js 环境并静默拉起开服后端…", showActions: false);
            var (ok, url, msg) = await _service.EnsureStartedAsync();
            UpdateStatusBadge();

            if (!ok)
            {
                ShowOverlay("开服面板未能启动", msg, showActions: true);
                return;
            }

            await NavigatePanelAsync(url, isDarkTheme);
        }
        finally
        {
            _isActivating = false;
        }
    }

    public void SyncTheme(bool isDarkTheme)
    {
        _lastDarkTheme = isDarkTheme;
        ApplyWebViewBackground(isDarkTheme);
        if (_webViewReady && PanelWebView.CoreWebView2 is not null)
        {
            var mode = isDarkTheme ? "dark" : "light";
            _ = PanelWebView.CoreWebView2.ExecuteScriptAsync(
                $"window.__chargerSetTheme && window.__chargerSetTheme('{mode}');");
        }
    }

    public void Shutdown()
    {
        _service.Dispose();
    }

    private async Task NavigatePanelAsync(string baseUrl, bool isDarkTheme)
    {
        try
        {
            ApplyWebViewBackground(isDarkTheme);

            if (!_webViewReady)
            {
                var userDataDir = Path.Combine(
                    Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                    "ChargerLauncher",
                    "WebView2");
                Directory.CreateDirectory(userDataDir);

                var env = await CoreWebView2Environment.CreateAsync(userDataFolder: userDataDir);
                await PanelWebView.EnsureCoreWebView2Async(env);

                PanelWebView.CoreWebView2.Settings.AreDefaultContextMenusEnabled = true;
                PanelWebView.CoreWebView2.Settings.IsStatusBarEnabled = false;
                PanelWebView.CoreWebView2.NewWindowRequested += (_, e) =>
                {
                    if (!string.IsNullOrWhiteSpace(e.Uri))
                    {
                        e.Handled = true;
                        OpenUrlExternal(e.Uri);
                    }
                };
                _webViewReady = true;
            }

            var theme = isDarkTheme ? "dark" : "light";
            PanelWebView.CoreWebView2.Navigate($"{baseUrl.TrimEnd('/')}/?embed=1&theme={theme}");
            OverlayPanel.Visibility = Visibility.Collapsed;
            PanelWebView.Visibility = Visibility.Visible;
        }
        catch (Exception ex)
        {
            ShowOverlay(
                "无法加载内嵌浏览器组件（WebView2）",
                $"开服后端已在 {baseUrl} 运行，你可以点击下方「在浏览器打开」直接使用。\n详细信息：{ex.Message}",
                showActions: true);
        }
    }

    private void ApplyWebViewBackground(bool isDarkTheme)
    {
        try
        {
            PanelWebView.DefaultBackgroundColor = isDarkTheme
                ? System.Drawing.Color.FromArgb(255, 19, 19, 20)
                : System.Drawing.Color.FromArgb(255, 245, 248, 252);
        }
        catch
        {
            // Ignore before handle created
        }
    }

    private void ShowOverlay(string title, string desc, bool showActions)
    {
        OverlayTitle.Text = title;
        OverlayDesc.Text = desc;
        OverlayActions.Visibility = showActions ? Visibility.Visible : Visibility.Collapsed;
        OverlayPanel.Visibility = Visibility.Visible;
        PanelWebView.Visibility = Visibility.Collapsed;
    }

    private void UpdateStatusBadge()
    {
        StatusLabel.Text = _service.StatusText;
        var brushKey = _service.IsRunning
            ? "SuccessBrush"
            : (!string.IsNullOrEmpty(_service.LastError) ? "DangerBrush" : "WarningBrush");
        if (TryFindResource(brushKey) is System.Windows.Media.Brush b)
            StatusDot.Fill = b;
    }

    private void Reload_Click(object sender, RoutedEventArgs e)
    {
        if (_webViewReady && PanelWebView.CoreWebView2 is not null)
        {
            PanelWebView.CoreWebView2.Reload();
        }
        else
        {
            _ = ActivateAsync(_lastDarkTheme);
        }
    }

    private async void Restart_Click(object sender, RoutedEventArgs e)
    {
        ShowOverlay("正在重启开服面板…", "正在重新拉起本地 Node.js 服务…", showActions: false);
        var (ok, url, msg) = await _service.RestartAsync();
        UpdateStatusBadge();
        if (!ok)
        {
            ShowOverlay("重启失败", msg, showActions: true);
            return;
        }
        await NavigatePanelAsync(url, _lastDarkTheme);
    }

    private void Retry_Click(object sender, RoutedEventArgs e)
    {
        _ = ActivateAsync(_lastDarkTheme);
    }

    private void OpenExternal_Click(object sender, RoutedEventArgs e)
    {
        OpenUrlExternal(_service.PanelUrl);
    }

    private static void OpenUrlExternal(string url)
    {
        try
        {
            Process.Start(new ProcessStartInfo(url) { UseShellExecute = true });
        }
        catch { }
    }
}
