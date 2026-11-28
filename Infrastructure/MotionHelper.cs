using System.Windows;
using System.Windows.Media;
using System.Windows.Media.Animation;

namespace GemCraftLauncher.Infrastructure;

/// <summary>
/// High-craft, restrained 60fps WPF motion helpers (Material 3 / Apple-inspired Cubic & Quintic easing).
/// </summary>
public static class MotionHelper
{
    public static readonly IEasingFunction EaseOutQuint = new QuinticEase { EasingMode = EasingMode.EaseOut };
    public static readonly IEasingFunction EaseOutCubic = new CubicEase { EasingMode = EasingMode.EaseOut };
    public static readonly IEasingFunction EaseInOutCubic = new CubicEase { EasingMode = EasingMode.EaseInOut };

    public static readonly DependencyProperty AnimateOnLoadProperty =
        DependencyProperty.RegisterAttached(
            "AnimateOnLoad",
            typeof(bool),
            typeof(MotionHelper),
            new PropertyMetadata(false, OnAnimateOnLoadChanged));

    public static readonly DependencyProperty StaggerDelayMsProperty =
        DependencyProperty.RegisterAttached(
            "StaggerDelayMs",
            typeof(int),
            typeof(MotionHelper),
            new PropertyMetadata(0));

    public static readonly DependencyProperty SlideOffsetYProperty =
        DependencyProperty.RegisterAttached(
            "SlideOffsetY",
            typeof(double),
            typeof(MotionHelper),
            new PropertyMetadata(14.0));

    public static bool GetAnimateOnLoad(DependencyObject obj) => (bool)obj.GetValue(AnimateOnLoadProperty);
    public static void SetAnimateOnLoad(DependencyObject obj, bool value) => obj.SetValue(AnimateOnLoadProperty, value);

    public static int GetStaggerDelayMs(DependencyObject obj) => (int)obj.GetValue(StaggerDelayMsProperty);
    public static void SetStaggerDelayMs(DependencyObject obj, int value) => obj.SetValue(StaggerDelayMsProperty, value);

    public static double GetSlideOffsetY(DependencyObject obj) => (double)obj.GetValue(SlideOffsetYProperty);
    public static void SetSlideOffsetY(DependencyObject obj, double value) => obj.SetValue(SlideOffsetYProperty, value);

    private static void OnAnimateOnLoadChanged(DependencyObject d, DependencyPropertyChangedEventArgs e)
    {
        if (d is FrameworkElement fe && e.NewValue is true)
        {
            fe.Loaded -= Fe_Loaded;
            fe.Loaded += Fe_Loaded;
        }
    }

    private static void Fe_Loaded(object sender, RoutedEventArgs e)
    {
        if (sender is FrameworkElement fe)
        {
            var delay = GetStaggerDelayMs(fe);
            var offsetY = GetSlideOffsetY(fe);
            PlaySlideFadeIn(fe, offsetY, durationMs: 300, delayMs: delay);
        }
    }

    public static void PlaySlideFadeIn(FrameworkElement element, double offsetY = 16, int durationMs = 280, int delayMs = 0)
    {
        var translate = EnsureTranslateTransform(element);
        var beginTime = TimeSpan.FromMilliseconds(delayMs);
        var duration = TimeSpan.FromMilliseconds(durationMs);

        element.Opacity = 0;
        translate.Y = offsetY;

        var fadeAnim = new DoubleAnimation(0, 1, duration)
        {
            BeginTime = beginTime,
            EasingFunction = EaseOutCubic,
            FillBehavior = FillBehavior.HoldEnd
        };

        var slideAnim = new DoubleAnimation(offsetY, 0, duration)
        {
            BeginTime = beginTime,
            EasingFunction = EaseOutQuint,
            FillBehavior = FillBehavior.HoldEnd
        };

        element.BeginAnimation(UIElement.OpacityProperty, fadeAnim);
        translate.BeginAnimation(TranslateTransform.YProperty, slideAnim);
    }

    public static void PlayScaleFadeIn(FrameworkElement element, double fromScale = 0.96, double offsetY = 10, int durationMs = 280)
    {
        element.RenderTransformOrigin = new Point(0.5, 0.5);
        var (scale, translate) = EnsureScaleAndTranslate(element);
        var duration = TimeSpan.FromMilliseconds(durationMs);

        element.Opacity = 0;
        scale.ScaleX = fromScale;
        scale.ScaleY = fromScale;
        translate.Y = offsetY;

        element.BeginAnimation(UIElement.OpacityProperty, new DoubleAnimation(0, 1, duration) { EasingFunction = EaseOutCubic });
        scale.BeginAnimation(ScaleTransform.ScaleXProperty, new DoubleAnimation(fromScale, 1.0, duration) { EasingFunction = EaseOutQuint });
        scale.BeginAnimation(ScaleTransform.ScaleYProperty, new DoubleAnimation(fromScale, 1.0, duration) { EasingFunction = EaseOutQuint });
        translate.BeginAnimation(TranslateTransform.YProperty, new DoubleAnimation(offsetY, 0, duration) { EasingFunction = EaseOutQuint });
    }

    public static void AnimateWidth(FrameworkElement element, double toWidth, int durationMs = 260)
    {
        var from = double.IsNaN(element.Width) || element.Width <= 0 ? element.ActualWidth : element.Width;
        var anim = new DoubleAnimation(from, toWidth, TimeSpan.FromMilliseconds(durationMs))
        {
            EasingFunction = EaseOutQuint,
            FillBehavior = FillBehavior.HoldEnd
        };
        element.BeginAnimation(FrameworkElement.WidthProperty, anim);
    }

    private static TranslateTransform EnsureTranslateTransform(FrameworkElement element)
    {
        if (element.RenderTransform is TranslateTransform existing && !existing.IsFrozen)
            return existing;

        if (element.RenderTransform is TransformGroup group && !group.IsFrozen)
        {
            foreach (var child in group.Children)
            {
                if (child is TranslateTransform tt && !tt.IsFrozen)
                    return tt;
            }
            var added = new TranslateTransform();
            group.Children.Add(added);
            return added;
        }

        var t = new TranslateTransform();
        element.RenderTransform = t;
        return t;
    }

    private static (ScaleTransform Scale, TranslateTransform Translate) EnsureScaleAndTranslate(FrameworkElement element)
    {
        if (element.RenderTransform is TransformGroup group && !group.IsFrozen)
        {
            ScaleTransform? s = null;
            TranslateTransform? t = null;
            foreach (var child in group.Children)
            {
                if (child is ScaleTransform st && !st.IsFrozen) s = st;
                else if (child is TranslateTransform tt && !tt.IsFrozen) t = tt;
            }
            if (s is not null && t is not null)
                return (s, t);
        }

        var scale = new ScaleTransform(1, 1);
        var translate = new TranslateTransform(0, 0);
        var tg = new TransformGroup();
        tg.Children.Add(scale);
        tg.Children.Add(translate);
        element.RenderTransform = tg;
        return (scale, translate);
    }
}
