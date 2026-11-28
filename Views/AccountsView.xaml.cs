using System.Windows;
using System.Windows.Controls;
using GemCraftLauncher.ViewModels;

namespace GemCraftLauncher.Views;

public partial class AccountsView : UserControl
{
    public AccountsView() => InitializeComponent();

    private async void YggdrasilLogin_Click(object sender, RoutedEventArgs e)
    {
        if (DataContext is MainViewModel vm)
        {
            await vm.LoginYggdrasilAsync(YggdrasilPasswordBox.Password);
        }
    }
}
