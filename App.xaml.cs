using System.IO;
using System.Windows;
using System.Windows.Media;

namespace GemCraftLauncher;

public partial class App : Application
{
    protected override void OnStartup(StartupEventArgs e)
    {
        DispatcherUnhandledException += (_, args) =>
        {
            var logPath = Path.Combine(AppContext.BaseDirectory, "startup_error.log");
            File.WriteAllText(logPath, args.Exception.ToString());
            MessageBox.Show($"启动或运行异常:\n{args.Exception.Message}\n详情已写入 {logPath}", "Charger Launcher Error", MessageBoxButton.OK, MessageBoxImage.Error);
            args.Handled = true;
            Shutdown(1);
        };
        AppDomain.CurrentDomain.UnhandledException += (_, args) =>
        {
            var logPath = Path.Combine(AppContext.BaseDirectory, "startup_error.log");
            File.WriteAllText(logPath, args.ExceptionObject?.ToString() ?? "Unknown error");
        };
        base.OnStartup(e);
    }

    public static void ApplyTheme(bool isDark, bool enableLiquidGlass = true, double glassOpacity = 0.60)
    {
        if (Current is null) return;
        var merged = Current.Resources.MergedDictionaries;
        if (merged.Count == 0) return;

        var packUri = isDark
            ? "pack://application:,,,/ChargerLauncher;component/Themes/DarkTheme.xaml"
            : "pack://application:,,,/ChargerLauncher;component/Themes/LightTheme.xaml";

        var dict = new ResourceDictionary { Source = new Uri(packUri, UriKind.Absolute) };

        if (enableLiquidGlass)
        {
            double g = Math.Clamp(glassOpacity, 0.25, 0.95);

            if (isDark)
            {
                byte sideA = (byte)(255 * Math.Clamp(g * 0.80, 0.22, 0.88));
                byte cardTopA = (byte)(255 * Math.Clamp(g * 0.90, 0.28, 0.92));
                byte cardBotA = (byte)(255 * Math.Clamp(g * 0.72, 0.20, 0.84));
                byte elevA = (byte)(255 * Math.Clamp(g * 0.86, 0.26, 0.90));
                byte hoverA = (byte)(255 * Math.Clamp(g * 0.96, 0.36, 0.94));
                byte bubbleA = (byte)(255 * Math.Clamp(g * 0.92, 0.30, 0.92));

                dict["SidebarBgBrush"] = new LinearGradientBrush(
                    Color.FromArgb(sideA, 0x1A, 0x1E, 0x29),
                    Color.FromArgb((byte)(sideA * 0.86), 0x11, 0x13, 0x1A),
                    new Point(0, 0), new Point(0.2, 1));

                // Translucent diagonal Liquid Glass card surface (luminous top-left catch -> deep frost bottom-right)
                var cardBrush = new LinearGradientBrush { StartPoint = new Point(0, 0), EndPoint = new Point(1, 1) };
                cardBrush.GradientStops.Add(new GradientStop(Color.FromArgb(cardTopA, 0x26, 0x2B, 0x39), 0.0));
                cardBrush.GradientStops.Add(new GradientStop(Color.FromArgb(cardBotA, 0x17, 0x1A, 0x24), 0.55));
                cardBrush.GradientStops.Add(new GradientStop(Color.FromArgb(cardTopA, 0x1D, 0x22, 0x30), 1.0));
                dict["CardBgBrush"] = cardBrush;

                dict["SurfaceElevatedBrush"] = new SolidColorBrush(Color.FromArgb(elevA, 0x26, 0x2C, 0x3A));
                dict["HoverBgBrush"] = new SolidColorBrush(Color.FromArgb(hoverA, 0x35, 0x3D, 0x50));
                dict["UserBubbleBgBrush"] = new SolidColorBrush(Color.FromArgb(bubbleA, 0x27, 0x2E, 0x3F));
                dict["NavActiveBgBrush"] = new LinearGradientBrush(
                    Color.FromArgb(0xCC, 0x0B, 0x57, 0x99),
                    Color.FromArgb(0xB0, 0x2C, 0x45, 0x8F),
                    new Point(0, 0), new Point(1, 1));

                // Specular Liquid Glass rim reflection
                var rim = new LinearGradientBrush { StartPoint = new Point(0, 0), EndPoint = new Point(1, 1) };
                rim.GradientStops.Add(new GradientStop(Color.FromArgb(0x62, 0xFF, 0xFF, 0xFF), 0.0));
                rim.GradientStops.Add(new GradientStop(Color.FromArgb(0x1C, 0xFF, 0xFF, 0xFF), 0.40));
                rim.GradientStops.Add(new GradientStop(Color.FromArgb(0x14, 0xFF, 0xFF, 0xFF), 0.76));
                rim.GradientStops.Add(new GradientStop(Color.FromArgb(0x42, 0xA8, 0xC7, 0xFA), 1.0));
                dict["BorderSubtleBrush"] = rim;

                var strongRim = new LinearGradientBrush { StartPoint = new Point(0, 0), EndPoint = new Point(1, 1) };
                strongRim.GradientStops.Add(new GradientStop(Color.FromArgb(0x96, 0xFF, 0xFF, 0xFF), 0.0));
                strongRim.GradientStops.Add(new GradientStop(Color.FromArgb(0x32, 0xFF, 0xFF, 0xFF), 0.45));
                strongRim.GradientStops.Add(new GradientStop(Color.FromArgb(0x66, 0xA8, 0xC7, 0xFA), 1.0));
                dict["BorderStrongBrush"] = strongRim;
            }
            else
            {
                byte sideA = (byte)(255 * Math.Clamp(g * 0.92, 0.35, 0.92));
                byte cardTopA = (byte)(255 * Math.Clamp(g * 1.05, 0.48, 0.94));
                byte cardBotA = (byte)(255 * Math.Clamp(g * 0.84, 0.35, 0.86));
                byte elevA = (byte)(255 * Math.Clamp(g * 0.92, 0.40, 0.90));
                byte hoverA = (byte)(255 * Math.Clamp(g * 1.02, 0.50, 0.95));

                dict["SidebarBgBrush"] = new LinearGradientBrush(
                    Color.FromArgb(sideA, 0xFF, 0xFF, 0xFF),
                    Color.FromArgb((byte)(sideA * 0.92), 0xEE, 0xF3, 0xFB),
                    new Point(0, 0), new Point(0.2, 1));

                var cardBrush = new LinearGradientBrush { StartPoint = new Point(0, 0), EndPoint = new Point(1, 1) };
                cardBrush.GradientStops.Add(new GradientStop(Color.FromArgb(cardTopA, 0xFF, 0xFF, 0xFF), 0.0));
                cardBrush.GradientStops.Add(new GradientStop(Color.FromArgb(cardBotA, 0xF2, 0xF6, 0xFD), 0.6));
                cardBrush.GradientStops.Add(new GradientStop(Color.FromArgb(cardTopA, 0xFA, 0xFC, 0xFF), 1.0));
                dict["CardBgBrush"] = cardBrush;

                dict["SurfaceElevatedBrush"] = new SolidColorBrush(Color.FromArgb(elevA, 0xF4, 0xF7, 0xFD));
                dict["HoverBgBrush"] = new SolidColorBrush(Color.FromArgb(hoverA, 0xE6, 0xEE, 0xFA));
                dict["UserBubbleBgBrush"] = new SolidColorBrush(Color.FromArgb(elevA, 0xEB, 0xF1, 0xFB));
                dict["NavActiveBgBrush"] = new LinearGradientBrush(
                    Color.FromArgb(0xD8, 0xCC, 0xE0, 0xFF),
                    Color.FromArgb(0xC0, 0xDD, 0xD6, 0xFE),
                    new Point(0, 0), new Point(1, 1));

                var rim = new LinearGradientBrush { StartPoint = new Point(0, 0), EndPoint = new Point(1, 1) };
                rim.GradientStops.Add(new GradientStop(Color.FromArgb(0xF0, 0xFF, 0xFF, 0xFF), 0.0));
                rim.GradientStops.Add(new GradientStop(Color.FromArgb(0x88, 0xC8, 0xD6, 0xEC), 0.50));
                rim.GradientStops.Add(new GradientStop(Color.FromArgb(0xD8, 0xFF, 0xFF, 0xFF), 1.0));
                dict["BorderSubtleBrush"] = rim;

                var strongRim = new LinearGradientBrush { StartPoint = new Point(0, 0), EndPoint = new Point(1, 1) };
                strongRim.GradientStops.Add(new GradientStop(Color.FromArgb(0xFF, 0xFF, 0xFF, 0xFF), 0.0));
                strongRim.GradientStops.Add(new GradientStop(Color.FromArgb(0xAA, 0x9E, 0xB8, 0xE6), 0.5));
                strongRim.GradientStops.Add(new GradientStop(Color.FromArgb(0xEE, 0xFF, 0xFF, 0xFF), 1.0));
                dict["BorderStrongBrush"] = strongRim;
            }
        }

        merged[0] = dict;
    }
}
