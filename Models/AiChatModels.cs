using System.Collections.ObjectModel;
using GemCraftLauncher.Infrastructure;

namespace GemCraftLauncher.Models;

public sealed class AiToolStep : ObservableObject
{
    private string _name = "";
    private string _summary = "";
    private bool _isRunning = true;
    private bool _isSuccess = true;

    public string Name { get => _name; set => SetProperty(ref _name, value); }
    public string Summary { get => _summary; set => SetProperty(ref _summary, value); }
    public bool IsRunning { get => _isRunning; set => SetProperty(ref _isRunning, value); }
    public bool IsSuccess { get => _isSuccess; set => SetProperty(ref _isSuccess, value); }
}

public sealed class AiChatMessage : ObservableObject
{
    private string _role = "assistant"; // "user" | "assistant"
    private string _content = "";
    private bool _isThinking;
    private string _modelBadge = "";

    public string Id { get; } = Guid.NewGuid().ToString("N");
    public DateTimeOffset Timestamp { get; } = DateTimeOffset.Now;

    public string Role { get => _role; set { if (SetProperty(ref _role, value)) OnPropertyChanged(nameof(IsUser)); } }
    public bool IsUser => Role == "user";

    public string Content { get => _content; set => SetProperty(ref _content, value); }
    public bool IsThinking { get => _isThinking; set => SetProperty(ref _isThinking, value); }
    public string ModelBadge { get => _modelBadge; set => SetProperty(ref _modelBadge, value); }

    public ObservableCollection<AiToolStep> ToolSteps { get; } = [];
}
