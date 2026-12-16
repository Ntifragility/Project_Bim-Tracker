using System.Diagnostics;
using System.IO.Compression;
using System.Text.Json;
using Google.FlatBuffers;
using NwcIO;
using NwcIO.Model;
using Nwd2Frag.Core;
using Xunit;

namespace Nwd2Frag.Tests;

public sealed class NwdCompilerParityTests : IDisposable
{
    private readonly string _tempDir;

    public NwdCompilerParityTests()
    {
        _tempDir = Path.Combine(Path.GetTempPath(), "nwd2frag_tests_" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(_tempDir);
    }

    public void Dispose()
    {
        try
        {
            if (Directory.Exists(_tempDir)) Directory.Delete(_tempDir, recursive: true);
        }
        catch
        {
            // Best-effort temp cleanup
        }
    }

    [Fact]
    public void Compile_SingleFrag_PassesFlatBuffersAndIfc2FragInspect()
    {
        string nwcPath = CreateSyntheticNwc("sample_single.nwc", boxCount: 6);
        string fragPath = Path.Combine(_tempDir, "sample_single.frag");

        var res = NwdCompiler.Compile(new CompileOptions
        {
            InputPath = nwcPath,
            OutputPath = fragPath,
            SplitMode = SplitMode.None,
            ZlibLevel = 6,
        });

        Assert.True(File.Exists(fragPath));
        Assert.True(res.ElementsProcessed >= 1);
        Assert.True(res.UniqueShells >= 1);
        Assert.True(res.SamplesCount >= 6);
        Assert.True(res.CompressedFragBytes > 0);

        AssertValidFragBinary(fragPath, expectedMinSamples: 6);
        AssertIfc2FragInspectPasses(fragPath);
    }

    [Fact]
    public void Compile_SpatialBundle_WritesValidManifestAndVerifiedChunks()
    {
        string nwcPath = CreateSyntheticNwc("sample_spatial.nwc", boxCount: 16);
        string bundleDir = Path.Combine(_tempDir, "sample_spatial.fragbundle");

        var res = NwdCompiler.Compile(new CompileOptions
        {
            InputPath = nwcPath,
            OutDir = bundleDir,
            SplitMode = SplitMode.Spatial,
            ZlibLevel = 1,
        });

        Assert.True(File.Exists(res.ManifestPath));
        Assert.True(res.Chunks.Count >= 2);

        using var manifestDoc = JsonDocument.Parse(File.ReadAllText(res.ManifestPath));
        var root = manifestDoc.RootElement;
        Assert.Equal(1, root.GetProperty("version").GetInt32());
        Assert.Equal("fragbundle", root.GetProperty("format").GetString());
        Assert.Equal("spatial", root.GetProperty("splitMode").GetString());
        Assert.Equal("sample_spatial.nwc", root.GetProperty("sourceName").GetString());

        var chunks = root.GetProperty("chunks");
        Assert.Equal(res.Chunks.Count, chunks.GetArrayLength());

        foreach (var ch in res.Chunks)
        {
            string chunkPath = Path.Combine(bundleDir, ch.File);
            Assert.True(File.Exists(chunkPath), $"Missing chunk file {chunkPath}");
            AssertValidFragBinary(chunkPath, expectedMinSamples: 1);
            AssertIfc2FragInspectPasses(chunkPath);
        }
    }

    [Fact]
    public void Compile_NoProps_StillEmitsPhysicalDimensionsLengthWidthHeight()
    {
        string nwcPath = CreateSyntheticNwc("sample_dims.nwc", boxCount: 3);
        string fragPath = Path.Combine(_tempDir, "sample_dims.frag");

        var res = NwdCompiler.Compile(new CompileOptions
        {
            InputPath = nwcPath,
            OutputPath = fragPath,
            SplitMode = SplitMode.None,
            IncludeProperties = false,
            IncludeDimensions = true,
        });

        Assert.True(res.PropertySetsCount >= 1);
        Assert.True(res.RelationsCount >= 2);
        AssertValidFragBinary(fragPath, expectedMinSamples: 3);
        AssertIfc2FragInspectPasses(fragPath);

        byte[] compressed = File.ReadAllBytes(fragPath);
        using var msIn = new MemoryStream(compressed);
        using var zs = new ZLibStream(msIn, CompressionMode.Decompress);
        using var msOut = new MemoryStream();
        zs.CopyTo(msOut);

        var model = Model.GetRootAsModel(new ByteBuffer(msOut.ToArray()));
        bool foundLengthAttr = false;
        for (int i = 0; i < model.AttributesLength; i++)
        {
            var attr = model.Attributes(i)!.Value;
            bool hasNameLength = false;
            bool hasLengthMeasure = false;
            for (int j = 0; j < attr.DataLength; j++)
            {
                string? entry = attr.Data(j);
                if (entry is null) continue;
                if (entry.Contains("\"Length\"")) hasNameLength = true;
                if (entry.Contains("IFCLENGTHMEASURE")) hasLengthMeasure = true;
            }
            if (hasNameLength && hasLengthMeasure)
            {
                foundLengthAttr = true;
                break;
            }
        }
        Assert.True(foundLengthAttr, "Expected Length IFCLENGTHMEASURE attribute in compiled .frag.");
    }

#if WINDOWS
    [Fact]
    public void RecoveryPrompt_ShowsKnownStreamPositionAndDefaultsToNo()
    {
        int? position = Cli.GuardedCompiler.StreamPosition(10000, 487);
        var page = Cli.InteractiveRunner.RecoveryPrompt("Retry?", position);
        Assert.Equal(9513, page.ProgressBar!.Value);
        Assert.Equal(10000, page.ProgressBar.Maximum);
        Assert.Contains($"{95.13:F2}%", page.Text);
        Assert.True(page.Buttons[0] == System.Windows.Forms.TaskDialogButton.Yes);
        Assert.True(page.DefaultButton == page.Buttons[1]);
        Assert.Equal(System.Windows.Forms.TaskDialogProgressBarState.Paused, page.ProgressBar.State);
        var unknown = Cli.InteractiveRunner.RecoveryPrompt("Retry?", null);
        Assert.NotNull(unknown.ProgressBar);
        Assert.Equal(System.Windows.Forms.TaskDialogProgressBarState.None, unknown.ProgressBar.State);
        Assert.DoesNotContain("%", unknown.Text);
        Assert.Null(Cli.GuardedCompiler.StreamPosition(0, 0));
    }

    [Fact]
    public void HierarchyFailure_RequiresFreshConsentAndKeepsOutputProtected()
    {
        string input = CreateBrokenHierarchy();
        string output = Path.Combine(_tempDir, "protected.frag");
        File.WriteAllText(output, "original");
        var options = new CompileOptions { InputPath = input, OutputPath = output, SplitMode = SplitMode.None };
        var limits = new Cli.ResourceLimits(ReserveGiB: 1);
        int prompts = 0;
        bool Approve(string question, int? position)
        {
            prompts++;
            Assert.Equal(8750, position);
            Assert.Contains("LcOpNwdLogicalHierarchy at byte", question);
            Assert.Contains("Decoded stream size: 32 bytes", question);
            Assert.Contains("Reader position: 28 bytes", question);
            Assert.Contains("Remaining in stream: 4 bytes", question);
            Assert.Contains("Interpreted record length: 2,097,152 bytes (2.00 MiB)", question);
            Assert.Contains("broken.nwd", question);
            Assert.Empty(Directory.GetDirectories(_tempDir));
            return true;
        }

        Assert.ThrowsAny<IOException>(() => Cli.GuardedCompiler.Compile(options, limits));
        Assert.Throws<OperationCanceledException>(() =>
            Cli.GuardedCompiler.Compile(options, limits, (question, position) => !Approve(question, position)));
        var error = Assert.Throws<IOException>(() =>
            Cli.GuardedCompiler.Compile(options, limits with { MaxOutputBytes = 1 }, Approve));
        Assert.Contains("Output exceeds", error.Message);
        Assert.Equal("original", File.ReadAllText(output));

        var result = Cli.GuardedCompiler.Compile(options, limits, Approve);
        Assert.True(result.GeometryOnly);
        Assert.Contains(result.Warnings, w => w.Contains("Geometry only"));
        AssertValidFragBinary(output, expectedMinSamples: 1);
        Assert.Equal(3, prompts);
        Assert.Empty(Directory.GetDirectories(_tempDir));
    }

    [Fact]
    public void MissingFile_DoesNotOfferFallback()
    {
        var options = new CompileOptions { InputPath = Path.Combine(_tempDir, "missing.nwd") };
        Assert.Throws<IOException>(() => Cli.GuardedCompiler.Compile(options,
            new Cli.ResourceLimits(ReserveGiB: 1), (_, _) => throw new InvalidOperationException("Unexpected prompt")));
    }

    // DbCache fixture with a truncated tree and intact fragment and triangle streams.
    private string CreateBrokenHierarchy()
    {
        string path = Path.Combine(_tempDir, "broken.nwd");
        using var file = File.Create(path);
        var header = "#LcUStream-V1.1 binary double release utf8 navisworks:448 lizlib\n"u8;
        file.Write(header);
        var directory = new NwcIO.Tests.LcGraphWriter().Int(-1).Int(3);
        long Compress(byte[] data)
        {
            long start = file.Position;
            using (var stream = new ZLibStream(file, CompressionLevel.Optimal, leaveOpen: true))
                stream.Write(data);
            return file.Position - start;
        }
        void Entry(string name, long start, int prefix = 0, int toc = 0) =>
            directory.Str(@"cache\" + name).Int(1).Long(start).Long(file.Position - start).Int(prefix).Int(toc);

        long offset = file.Position;
        byte[] tree = NwcIO.Tests.FormatVectors.H1[..32];
        // The first string claims 2 MiB with only four bytes left.
        System.Buffers.Binary.BinaryPrimitives.WriteInt32LittleEndian(tree.AsSpan(24), 2 << 20);
        Compress(tree);
        Entry("LcOpNwdLogicalHierarchy", offset);
        offset = file.Position;
        Compress(NwcIO.Tests.FormatVectors.F1);
        Entry("LcOpNwdFragments", offset);
        offset = file.Position;
        file.Write(BitConverter.GetBytes(65536));
        byte[] record = NwcIO.Tests.FormatVectors.R1;
        int size = (int)Compress(record);
        int toc = (int)Compress(new NwcIO.Tests.LcGraphWriter().Int(1).Int(1).Int(size).Int(record.Length).ToArray());
        Entry("LcOpNwdGeometry", offset, 4, toc);
        file.Write(header);
        Compress(directory.ToArray());
        return path;
    }

    [Fact]
    public void WindowsCli_OutputLimitDiscardsStaging()
    {
        string input = CreateSyntheticNwc("oversize.nwc", 6);
        string output = Path.Combine(_tempDir, "limited.fragbundle");
        var options = new CompileOptions { InputPath = input, OutDir = output };
        var error = Assert.Throws<IOException>(() =>
            Cli.GuardedCompiler.Compile(options, new Cli.ResourceLimits(ReserveGiB: 1, MaxOutputBytes: 1)));
        Assert.Contains("Output exceeds", error.Message);
        Assert.False(Directory.Exists(output));
        Assert.Empty(Directory.GetDirectories(_tempDir));
    }

    [Theory]
    [InlineData(1, 8)]
    [InlineData(8, 2)]
    public void MemoryGuard_RejectsLowPhysicalOrCommitHeadroom(int physical, int commit)
    {
        Assert.Throws<IOException>(() => Cli.ResourceLimits.CheckMemory((ulong)physical << 30, (ulong)commit << 30));
        Cli.ResourceLimits.CheckMemory(2UL << 30, 3UL << 30);
    }

    [Fact]
    public void WindowsCli_CancellationDuringConversionPreservesOutput()
    {
        string input = CreateSyntheticNwc("cancel.nwc", 16);
        string output = Path.Combine(_tempDir, "cancel.frag");
        File.WriteAllText(output, "keep");
        using var stop = new CancellationTokenSource();
        var options = new CompileOptions
        {
            InputPath = input, OutputPath = output, SplitMode = SplitMode.None,
            OnProgress = (stage, _, _) => { if (stage >= 1) stop.Cancel(); },
            CancellationToken = stop.Token,
        };
        Assert.Throws<OperationCanceledException>(() =>
            Cli.GuardedCompiler.Compile(options, new Cli.ResourceLimits(ReserveGiB: 1)));
        Assert.Equal("keep", File.ReadAllText(output));
        Assert.Empty(Directory.GetDirectories(_tempDir));
    }

    [Fact]
    public void WindowsCli_RejectsLowDiskBeforeReadingOrReplacingOutput()
    {
        string output = Path.Combine(_tempDir, "original.frag");
        File.WriteAllText(output, "keep");
        var run = RunCli("missing.nwc", output, "--min-free-gb", "2147483647");
        Assert.NotEqual(0, run.Exit);
        Assert.Contains("safety reserve", run.Error);
        Assert.Equal("keep", File.ReadAllText(output));
        Assert.Empty(Directory.GetDirectories(_tempDir));
    }

    [Fact]
    public void WindowsCli_ProtectedWorkerMatchesFullDetailConversion()
    {
        string input = CreateSyntheticNwc("full detail.nwc", 6);
        string reference = Path.Combine(_tempDir, "reference.frag");
        var result = NwdCompiler.Compile(new CompileOptions
        {
            InputPath = input, OutputPath = reference, SplitMode = SplitMode.None,
            AdaptiveRoundSegments = false,
        });
        Assert.True(result.PropertySetsCount > 0);
        string output = Path.Combine(_tempDir, "protected.frag");
        var run = RunCli(input, output, "--max-ram-gb", "1", "--min-free-gb", "1");
        Assert.True(run.Exit == 0, run.Error);
        Assert.Equal(File.ReadAllBytes(reference), File.ReadAllBytes(output));
        Assert.Empty(Directory.GetDirectories(_tempDir));
    }

    [Fact]
    public void WindowsCli_BundleRollbackPreservesExistingFiles()
    {
        string input = CreateSyntheticNwc("model.nwc", 16);
        string folder = Path.Combine(_tempDir, "existing");
        Directory.CreateDirectory(folder);
        string[] args = [input, "--out-dir", folder, "--split-spatial", "--min-free-gb", "1"];
        var run = RunCli(args);
        Assert.True(run.Exit == 0, run.Error);
        string chunk = Directory.GetFiles(folder, "*.frag").First();
        File.WriteAllText(chunk, "previous");
        using var locked = File.Open(Path.Combine(folder, "manifest.json"), FileMode.Open, FileAccess.Read, FileShare.None);
        Assert.NotEqual(0, RunCli(args).Exit);
        Assert.Equal("previous", File.ReadAllText(chunk));
        Assert.Empty(Directory.GetDirectories(folder));
    }

    private static (int Exit, string Error) RunCli(params string[] args)
    {
        string exe = Path.Combine(AppContext.BaseDirectory, "nwd2frag.exe");
        var start = new ProcessStartInfo(exe)
        {
            UseShellExecute = false, RedirectStandardError = true, CreateNoWindow = true,
        };
        foreach (var arg in args) start.ArgumentList.Add(arg);
        using var process = Process.Start(start)!;
        string error = process.StandardError.ReadToEnd();
        process.WaitForExit();
        return (process.ExitCode, error);
    }

#endif

    private string CreateSyntheticNwc(string fileName, int boxCount)
    {
        string path = Path.Combine(_tempDir, fileName);
        var builder = new NwcDocumentBuilder()
            .SetFileInfo(fileName);

        for (int i = 0; i < boxCount; i++)
        {
            double x0 = i * 5.0;
            double y0 = (i % 3) * 4.0;
            double z0 = 0.0;
            double size = i == 0 ? 10.0 : 1.5;

            var verts = new Vector3d[]
            {
                new(0, 0, 0),
                new(size, 0, 0),
                new(size, size, 0),
                new(0, size, 0),
                new(0, 0, size),
                new(size, 0, size),
                new(size, size, size),
                new(0, size, size),
            };

            int[] indices =
            [
                0, 2, 1, 0, 3, 2,
                4, 5, 6, 4, 6, 7,
                0, 1, 5, 0, 5, 4,
                2, 3, 7, 2, 7, 6,
                0, 4, 7, 0, 7, 3,
                1, 2, 6, 1, 6, 5,
            ];

            var transform = new NwcTransform
            {
                Id = i + 1,
                Translation = new Vector3d(x0, y0, z0),
                Rotation = Quaterniond.Identity,
                Scale = 1.0,
            };

            builder.AddTransform(transform);
            builder.AddMesh(new NwcMesh
            {
                Id = i + 1,
                Name = $"Box_{i:D2}",
                Vertices = verts,
                Indices = indices,
                Transform = transform,
            });
        }

        var doc = builder.Build();
        NwcWriter.Write(doc, path);
        return path;
    }

    private static void AssertValidFragBinary(string fragPath, int expectedMinSamples)
    {
        byte[] compressed = File.ReadAllBytes(fragPath);
        using var msIn = new MemoryStream(compressed);
        using var zs = new ZLibStream(msIn, CompressionMode.Decompress);
        using var msOut = new MemoryStream();
        zs.CopyTo(msOut);

        byte[] raw = msOut.ToArray();
        var bb = new ByteBuffer(raw);
        Assert.True(new Verifier(bb).VerifyBuffer(null, false, ModelVerify.Verify), "FlatBuffers Model verification failed.");

        var model = Model.GetRootAsModel(bb);
        Assert.True(model.Meshes.HasValue);
        var meshes = model.Meshes!.Value;
        Assert.True(meshes.SamplesLength >= expectedMinSamples);
        Assert.True(meshes.ShellsLength >= 1);
        Assert.True(meshes.MaterialsLength >= 1);
        Assert.True(meshes.GlobalTransformsLength >= 1);
    }

    private static void AssertIfc2FragInspectPasses(string fragPath)
    {
        // Locate reference compiler/build/ifc2frag.exe relative to workspace root
        string? dir = AppContext.BaseDirectory;
        string? inspectExe = null;
        while (!string.IsNullOrEmpty(dir))
        {
            string candidate = Path.Combine(dir, "compiler", "build", "ifc2frag.exe");
            if (File.Exists(candidate))
            {
                inspectExe = candidate;
                break;
            }
            dir = Directory.GetParent(dir)?.FullName;
        }

        if (inspectExe is null) return;

        var psi = new ProcessStartInfo
        {
            FileName = inspectExe,
            Arguments = $"--inspect \"{fragPath}\"",
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            UseShellExecute = false,
            CreateNoWindow = true,
        };

        string currentPath = Environment.GetEnvironmentVariable("PATH") ?? string.Empty;
        if (Directory.Exists(@"C:\tools\winlibs\mingw64\bin"))
        {
            psi.Environment["PATH"] = @"C:\tools\winlibs\mingw64\bin;" + currentPath;
        }

        using var proc = Process.Start(psi)!;
        string stdout = proc.StandardOutput.ReadToEnd();
        string stderr = proc.StandardError.ReadToEnd();
        proc.WaitForExit(15_000);

        Assert.True(proc.ExitCode == 0,
            $"ifc2frag.exe --inspect failed (exit {proc.ExitCode}):\nSTDOUT:\n{stdout}\nSTDERR:\n{stderr}");
        Assert.Contains("Verified @thatopen/fragments Model", stdout);
    }
}
