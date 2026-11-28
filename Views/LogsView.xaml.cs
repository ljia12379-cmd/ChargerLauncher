using System.Windows.Controls;

namespace GemCraftLauncher.Views;

public partial class LogsView : UserControl
{
    public LogsView() => InitializeComponent();

    private void LogTextBox_TextChanged(object sender, TextChangedEventArgs e)
    {
        LogTextBox.ScrollToEnd();
    }
}
