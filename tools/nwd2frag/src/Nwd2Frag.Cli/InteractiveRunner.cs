using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using System.Windows.Forms;
using Nwd2Frag.Core;
using NwcIO;

namespace Nwd2Frag.Cli;

internal static class InteractiveRunner
{
    [DllImport("kernel32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool FreeConsole();

    public static int Run()
    {
        // Hide the transient console window when launched by double-clicking in Explorer
        FreeConsole();

        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);

        string[] inputPaths;
        using (var ofd = new OpenFileDialog
        {
            Title = "Select one or more Navisworks files to compile to .fragbundle",
            Filter = "Navisworks Files (*.nwd;*.nwc;*.nwf)|*.nwd;*.nwc;*.nwf|NWD Files (*.nwd)|*.nwd|NWC Files (*.nwc)|*.nwc|All Files (*.*)|*.*",
            Multiselect = true,
            CheckFileExists = true,
            CheckPathExists = true,
        })
        {
            if (ofd.ShowDialog() != DialogResult.OK || ofd.FileNames.Length == 0)
            {
                return 0; // User cancelled
            }
            inputPaths = ofd.FileNames;
        }

        var streaming = MessageBox.Show(
            "Use adaptive streaming with memory-aware caching? This writes a separate .streaming.fragbundle " +
            "with fast lossless compression. Allow space for temporary files and output above the disk reserve. Choose No for classic mode.",
            "nwd2frag - Adaptive compiler", MessageBoxButtons.YesNoCancel, MessageBoxIcon.Question,
            MessageBoxDefaultButton.Button2);
        if (streaming == DialogResult.Cancel) return 0;

        var modeChoice = streaming == DialogResult.Yes ? DialogResult.Yes : MessageBox.Show(
            "Choose output bundle mode for the selected Navisworks file(s):\n\n" +
            "  • YES    = SVF2-Lite Auto .fragbundle (1 chunk <50 MB, Principal + Spatial Zones >=50 MB) [Recommended]\n" +
            "  • NO     = Split by Navisworks Model Partition (one .frag per appended LcOaPartition model)\n" +
            "  • CANCEL = Abort",
            "nwd2frag - Compile to .fragbundle",
            MessageBoxButtons.YesNoCancel,
            MessageBoxIcon.Question);

        if (modeChoice == DialogResult.Cancel)
        {
            return 0;
        }

        bool hasLargeFile = inputPaths.Any(p =>
        {
            try { return new FileInfo(p).Length >= 500L * 1024 * 1024; }
            catch { return false; }
        });

        var splitMode = streaming == DialogResult.Yes ? SplitMode.Streaming : modeChoice == DialogResult.Yes
            ? SplitMode.AutoBundle
            : SplitMode.ByPartition;

        int zlibLevel = splitMode == SplitMode.Streaming ? 1 : hasLargeFile ? 9 : 6;

        using var cts = new CancellationTokenSource();
        using var form = new ProgressForm(cts);

        string? errorText = null;
        bool cancelled = false;
        var summary = new StringBuilder();

        form.Shown += (_, _) =>
        {
            Task.Run(() =>
            {
                try
                {
                    for (int i = 0; i < inputPaths.Length; i++)
                    {
                        cts.Token.ThrowIfCancellationRequested();
                        string inPath = inputPaths[i];
                        string outDir = Path.Combine(
                            Path.GetDirectoryName(inPath) ?? ".",
                            Path.GetFileNameWithoutExtension(inPath) + (splitMode == SplitMode.Streaming ? ".streaming.fragbundle" : ".fragbundle"));

                        string fileLabel = $"[{i + 1}/{inputPaths.Length}] {Path.GetFileName(inPath)}";
                        form.UpdateProgress(fileLabel, "Starting...", (i * 100) / inputPaths.Length);

                        var opts = new CompileOptions
                        {
                            InputPath = inPath,
                            OutDir = outDir,
                            SplitMode = splitMode,
                            IncludeProperties = true,
                            AdaptiveRoundSegments = false,
                            ZlibLevel = zlibLevel,
                            CancellationToken = cts.Token,
                            OnProgress = (stage, total, msg) =>
                            {
                                int stagePct = Math.Clamp((stage * 100) / Math.Max(1, total), 0, 100);
                                int overallPct = ((i * 100) + stagePct) / inputPaths.Length;
                                form.UpdateProgress(fileLabel, total == 100 ? $"{stage}%  {msg}" : $"[{stage}/{total}] {msg}", overallPct);
                            },
                        };

                        var res = GuardedCompiler.Compile(opts, new ResourceLimits(), (question, position) =>
                            form.Invoke(() => TaskDialog.ShowDialog(form, RecoveryPrompt(question, position))
                                == TaskDialogButton.Yes) is true,
                            () => (NwcLengthUnit?)form.Invoke(() => ChooseUnit(form, Path.GetFileName(inPath))));
                        string bundleFolder = !string.IsNullOrEmpty(res.ManifestPath)
                            ? Path.GetDirectoryName(res.ManifestPath) ?? outDir
                            : res.OutputPath;

                        summary.AppendLine(bundleFolder);
                        summary.AppendLine($"  Chunks:      {res.Chunks.Count} chunk(s) + manifest.json");
                        summary.AppendLine($"  Elements:    {res.ElementsProcessed} (Shells: {res.UniqueShells}, Samples: {res.SamplesCount})");
                        if (Program.DimensionSummary(res.DimensionQuality) is { } dimensions)
                            summary.AppendLine(dimensions);
                        summary.AppendLine(res.GeometryOnly
                            ? "  GEOMETRY ONLY - Original properties and hierarchy unavailable."
                            : $"  Properties:  {res.PropertySetsCount} tab(s)");
                        summary.AppendLine($"  Total Size:  {res.CompressedFragBytes / (1024.0 * 1024.0):0.00} MB (from {res.RawFlatBufferBytes / (1024.0 * 1024.0):0.00} MB FB)");
                        summary.AppendLine($"  Time:        {res.ElapsedSeconds:0.00} s");
                        if (res.Warnings.Count > 0)
                        {
                            summary.AppendLine($"  Warnings:    {res.Warnings.Count} (e.g. {res.Warnings[0]})");
                        }
                        summary.AppendLine();
                    }
                }
                catch (OperationCanceledException)
                {
                    cancelled = true;
                }
                catch (Exception ex)
                {
                    string logPath = Path.Combine(
                        Path.GetDirectoryName(inputPaths[0]) ?? ".",
                        "nwd2frag_error.log");
                    try
                    {
                        File.WriteAllText(logPath, ex.ToString());
                        errorText = $"{ex.GetType().Name}: {ex.Message}\n\nDetails written to:\n{logPath}";
                    }
                    catch
                    {
                        errorText = $"{ex.GetType().Name}: {ex.Message}\n\n{ex.StackTrace}";
                    }
                }
                finally
                {
                    form.FinishAndClose();
                }
            });
        };

        Application.Run(form);

        if (cancelled)
        {
            MessageBox.Show("Compilation was cancelled.", "nwd2frag - Cancelled",
                MessageBoxButtons.OK, MessageBoxIcon.Warning);
            return 1;
        }

        if (!string.IsNullOrEmpty(errorText))
        {
            MessageBox.Show(errorText, "nwd2frag - Conversion Error",
                MessageBoxButtons.OK, MessageBoxIcon.Error);
            return 1;
        }

        MessageBox.Show(summary.ToString().TrimEnd(), "nwd2frag - Conversion Complete",
            MessageBoxButtons.OK, MessageBoxIcon.Information);
        return 0;
    }

    private static NwcLengthUnit? ChooseUnit(Form owner, string fileName)
    {
        var page = new TaskDialogPage
        {
            Caption = "nwd2frag - Unknown model units",
            Heading = "Which unit do the source coordinates use?",
            Text = $"{fileName}\n\nChoose only a verified unit. A wrong choice changes the scale of the entire model. Cancel if unsure.",
            Icon = TaskDialogIcon.Warning,
            AllowCancel = true,
        };
        var units = new Dictionary<TaskDialogButton, NwcLengthUnit>
        {
            [new TaskDialogButton("Metres")] = NwcLengthUnit.Meters,
            [new TaskDialogButton("Feet")] = NwcLengthUnit.Feet,
            [new TaskDialogButton("Millimetres")] = NwcLengthUnit.Millimeters,
            [new TaskDialogButton("Centimetres")] = NwcLengthUnit.Centimeters,
            [new TaskDialogButton("Inches")] = NwcLengthUnit.Inches,
        };
        foreach (var button in units.Keys) page.Buttons.Add(button);
        page.Buttons.Add(TaskDialogButton.Cancel);
        page.DefaultButton = TaskDialogButton.Cancel;
        return units.TryGetValue(TaskDialog.ShowDialog(owner, page), out var unit) ? unit : null;
    }

    internal static TaskDialogPage RecoveryPrompt(string question, int? position)
    {
        var page = new TaskDialogPage
        {
            Caption = "nwd2frag - Model hierarchy unavailable",
            Heading = "Retry with geometry only?",
            Text = question,
            Icon = TaskDialogIcon.Warning,
            Buttons = { TaskDialogButton.Yes, TaskDialogButton.No },
            DefaultButton = TaskDialogButton.No,
            AllowCancel = true,
        };
        if (position is int value)
        {
            page.Text += $"\n\nReader position in decoded stream: {value / 100d:F2}%";
            page.ProgressBar = new TaskDialogProgressBar
            {
                Maximum = 10000,
                Value = value,
                State = TaskDialogProgressBarState.Paused,
            };
        }
        return page;
    }

    private sealed class ProgressForm : Form
    {
        private readonly CancellationTokenSource _cts;
        private readonly Label _lblFile;
        private readonly Label _lblStage;
        private readonly Label _lblTime;
        private readonly ProgressBar _bar;
        private readonly Button _btnCancel;
        private readonly System.Windows.Forms.Timer _timer;
        private readonly Stopwatch _sw = Stopwatch.StartNew();
        private bool _done;

        public ProgressForm(CancellationTokenSource cts)
        {
            _cts = cts;
            Text = "nwd2frag - Compiling Navisworks to .fragbundle";
            FormBorderStyle = FormBorderStyle.FixedDialog;
            StartPosition = FormStartPosition.CenterScreen;
            MaximizeBox = false;
            MinimizeBox = false;
            ClientSize = new System.Drawing.Size(500, 138);

            _lblFile = new Label
            {
                Text = "Preparing...",
                Location = new System.Drawing.Point(16, 14),
                Size = new System.Drawing.Size(468, 20),
                AutoEllipsis = true,
            };

            _lblStage = new Label
            {
                Text = "Initializing...",
                Location = new System.Drawing.Point(16, 38),
                Size = new System.Drawing.Size(468, 20),
                AutoEllipsis = true,
            };

            _bar = new ProgressBar
            {
                Location = new System.Drawing.Point(16, 64),
                Size = new System.Drawing.Size(468, 22),
                Minimum = 0,
                Maximum = 100,
                Style = ProgressBarStyle.Continuous,
            };

            _lblTime = new Label
            {
                Text = "Elapsed: 0.0 s",
                Location = new System.Drawing.Point(16, 98),
                Size = new System.Drawing.Size(220, 20),
            };

            _btnCancel = new Button
            {
                Text = "Cancel",
                Location = new System.Drawing.Point(394, 94),
                Size = new System.Drawing.Size(90, 28),
            };
            _btnCancel.Click += (_, _) => RequestCancel();

            Controls.AddRange([_lblFile, _lblStage, _bar, _lblTime, _btnCancel]);

            _timer = new System.Windows.Forms.Timer { Interval = 250 };
            _timer.Tick += (_, _) =>
            {
                if (!_done) _lblTime.Text = $"Elapsed: {_sw.Elapsed.TotalSeconds:0.0} s";
            };
            _timer.Start();
        }

        public void UpdateProgress(string fileText, string stageText, int percent)
        {
            if (IsDisposed || !IsHandleCreated) return;
            try
            {
                BeginInvoke(() =>
                {
                    if (IsDisposed) return;
                    _lblFile.Text = fileText;
                    _lblStage.Text = stageText;
                    _bar.Value = Math.Clamp(percent, 0, 100);
                });
            }
            catch
            {
                // Ignore race with window closing
            }
        }

        public void FinishAndClose()
        {
            _done = true;
            if (IsDisposed || !IsHandleCreated) return;
            try
            {
                BeginInvoke(() =>
                {
                    _timer.Stop();
                    Close();
                });
            }
            catch
            {
                // Ignore race with window closing
            }
        }

        protected override void OnFormClosing(FormClosingEventArgs e)
        {
            if (!_done)
            {
                e.Cancel = true;
                RequestCancel();
                return;
            }
            _timer.Dispose();
            base.OnFormClosing(e);
        }

        private void RequestCancel()
        {
            _cts.Cancel();
            _btnCancel.Enabled = false;
            _btnCancel.Text = "Cancelling...";
        }
    }
}
