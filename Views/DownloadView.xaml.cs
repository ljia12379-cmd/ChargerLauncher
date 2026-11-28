using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using GemCraftLauncher.ViewModels;

namespace GemCraftLauncher.Views;

public partial class DownloadView : UserControl
{
    public DownloadView() => InitializeComponent();

    private void ModrinthTab_Checked(object sender, RoutedEventArgs e)
    {
        if (DataContext is MainViewModel vm && vm.ModrinthResults.Count == 0)
            _ = vm.SearchModrinthAsync();
    }

    private void ModrinthSearch_KeyDown(object sender, KeyEventArgs e)
    {
        if (e.Key == Key.Enter && DataContext is MainViewModel vm)
            _ = vm.SearchModrinthAsync();
    }
}
