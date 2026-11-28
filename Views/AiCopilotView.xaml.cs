using System.Collections.Specialized;
using System.ComponentModel;
using System.Windows.Controls;
using System.Windows.Input;
using GemCraftLauncher.Infrastructure;
using GemCraftLauncher.ViewModels;

namespace GemCraftLauncher.Views;

public partial class AiCopilotView : UserControl
{
    public AiCopilotView()
    {
        InitializeComponent();
        DataContextChanged += (_, e) =>
        {
            if (e.NewValue is MainViewModel vm)
            {
                vm.Messages.CollectionChanged += Messages_CollectionChanged;
                vm.PropertyChanged += Vm_PropertyChanged;
            }
        };
    }

    public void PlayGreetingEntrance()
    {
        MotionHelper.PlaySlideFadeIn(GreetingText, offsetY: 16, durationMs: 360, delayMs: 20);
        MotionHelper.PlaySlideFadeIn(SubtitleText, offsetY: 14, durationMs: 360, delayMs: 80);
        MotionHelper.PlaySlideFadeIn(Card1, offsetY: 18, durationMs: 360, delayMs: 130);
        MotionHelper.PlaySlideFadeIn(Card2, offsetY: 18, durationMs: 360, delayMs: 180);
        MotionHelper.PlaySlideFadeIn(Card3, offsetY: 18, durationMs: 360, delayMs: 230);
        MotionHelper.PlaySlideFadeIn(Card4, offsetY: 18, durationMs: 360, delayMs: 280);
    }

    private void Vm_PropertyChanged(object? sender, PropertyChangedEventArgs e)
    {
        if (e.PropertyName == nameof(MainViewModel.ShowEmptyGreeting) &&
            DataContext is MainViewModel { ShowEmptyGreeting: true })
        {
            Dispatcher.BeginInvoke(PlayGreetingEntrance);
        }
    }

    private void Messages_CollectionChanged(object? sender, NotifyCollectionChangedEventArgs e)
    {
        Dispatcher.BeginInvoke(() => ChatScrollViewer.ScrollToEnd());
    }

    private void PromptTextBox_PreviewKeyDown(object sender, KeyEventArgs e)
    {
        if (e.Key == Key.Enter && (Keyboard.Modifiers & ModifierKeys.Shift) == 0)
        {
            e.Handled = true;
            if (DataContext is MainViewModel vm && vm.SendPromptCommand.CanExecute(null))
                vm.SendPromptCommand.Execute(null);
        }
    }
}
