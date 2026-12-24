using Nwd2Frag.Core;

namespace Nwd2Frag.Cli;

internal sealed record DesktopProfile(string Key, string Title, string Description, SplitMode Mode, string Suffix)
{
    internal static readonly DesktopProfile[] All =
    [
        new("Auto", "Classic · Automatic", "Standard fragments. Split larger files into spatial zones.",
            SplitMode.AutoBundle, ".fragbundle"),
        new("Partition", "Classic · Model partitions", "Standard fragments grouped by the source model partitions.",
            SplitMode.ByPartition, ".fragbundle"),
        new("Streaming", "Adaptive · Standard", "Process large models in batches using standard fragments.",
            SplitMode.Streaming, ".streaming.fragbundle"),
        new("P4", "P4 · Shared geometry", "Adaptive streaming with shared geometry and standard fragments. Use for older viewers.",
            SplitMode.Streaming, ".p4.fragbundle"),
        new("P5", "P5 · Compact triangles", "Shared geometry and compact triangles. Requires a P5 or newer viewer on HTTPS or localhost.",
            SplitMode.Streaming, ".p5.fragbundle"),
        new("P6", "P6 · Triangle deltas", "Adds lossless index compression. Requires a P6 or newer viewer on HTTPS or localhost.",
            SplitMode.Streaming, ".p6.fragbundle"),
        new("P7", "P7 · Brotli compression", "Adds Brotli compression. Requires a P7 viewer with its WebAssembly decoder on HTTPS or localhost.",
            SplitMode.Streaming, ".p7.fragbundle"),
    ];

    internal CompileOptions CreateOptions(string input, bool large) => new()
    {
        InputPath = input,
        OutDir = Path.Combine(Path.GetDirectoryName(input) ?? ".", Path.GetFileNameWithoutExtension(input) + Suffix),
        SplitMode = Mode,
        IncludeProperties = true,
        IncludeDimensions = true,
        AdaptiveRoundSegments = false,
        ZlibLevel = Mode == SplitMode.Streaming ? 1 : large ? 9 : 6,
        ShareShells = Key is "P4" or "P5" or "P6" or "P7",
        CompactTriangles = Key is "P5" or "P6" or "P7",
        DeltaTriangles = Key is "P6" or "P7",
        BrotliTriangles = Key == "P7",
    };

    internal static DesktopProfile? Choose(string[] files)
    {
        using var dialog = new Form
        {
            Text = "nwd2frag · Output settings",
            FormBorderStyle = FormBorderStyle.FixedDialog,
            StartPosition = FormStartPosition.CenterScreen,
            ClientSize = new System.Drawing.Size(530, 320),
            MaximizeBox = false,
            MinimizeBox = false,
            AutoScaleMode = AutoScaleMode.Font,
        };
        var heading = new Label { Text = $"Output format for {files.Length} file(s)", Left = 20, Top = 18, Width = 490 };
        var choices = new ComboBox
        {
            Left = 20, Top = 44, Width = 490, DropDownStyle = ComboBoxStyle.DropDownList,
            DisplayMember = nameof(Title), DataSource = All,
        };
        var details = new Label { Left = 20, Top = 82, Width = 490, Height = 52 };
        var destination = new Label { Left = 20, Top = 136, Width = 490, Height = 58, AutoEllipsis = true };
        var note = new Label
        {
            Left = 20, Top = 202, Width = 490, Height = 54,
            Text = "Includes geometry, properties and dimensions. Existing matching files may be replaced. " +
                "The compiler keeps 10 GB free and adjusts its memory limit to available resources.",
        };
        var start = new Button { Text = "Convert", Left = 310, Top = 268, Width = 96, Height = 32, DialogResult = DialogResult.OK };
        var cancel = new Button { Text = "Cancel", Left = 414, Top = 268, Width = 96, Height = 32, DialogResult = DialogResult.Cancel };
        dialog.Controls.AddRange([heading, choices, details, destination, note, start, cancel]);
        dialog.AcceptButton = start;
        dialog.CancelButton = cancel;
        void RefreshProfile()
        {
            if (choices.SelectedItem is not DesktopProfile selected) return;
            details.Text = selected.Description;
            destination.Text = files.Length == 1
                ? "Output folder\n" + selected.CreateOptions(files[0], false).OutDir
                : "Beside each source file\n<model>" + selected.Suffix;
        }
        choices.SelectedIndexChanged += (_, _) => RefreshProfile();
        dialog.Shown += (_, _) => RefreshProfile();
        return dialog.ShowDialog() == DialogResult.OK ? choices.SelectedItem as DesktopProfile : null;
    }
}
