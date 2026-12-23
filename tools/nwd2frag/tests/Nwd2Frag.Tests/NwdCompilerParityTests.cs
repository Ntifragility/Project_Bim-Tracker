using System.Diagnostics;
using System.IO.Compression;
using System.Text.Json;
using Google.FlatBuffers;
using NwcIO;
using NwcIO.Model;
using NwcIO.Tests;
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

    private static void CheckQuality(JsonElement root)
    {
        int total = root.GetProperty("totalElements").GetInt32();
        foreach (string name in new[] { "length", "width", "height" })
        {
            var axis = root.GetProperty("dimensionQuality").GetProperty(name);
            Assert.Equal(axis.GetProperty("unavailable").GetInt32(),
                axis.GetProperty("planar").GetInt32() + axis.GetProperty("insufficientExtent").GetInt32());
            Assert.True(axis.GetProperty("thicknessHint").GetInt32() <= axis.GetProperty("planar").GetInt32());
            Assert.Equal(total, axis.GetProperty("original").GetInt32() + axis.GetProperty("calculated").GetInt32()
                + axis.GetProperty("unavailable").GetInt32());
        }
    }

    [Fact]
    public void Compile_SingleFrag_PassesFlatBuffersAndIfc2FragInspect()
    {
        string nwcPath = CreateSyntheticNwc("sample_single.nwc", boxCount: 6);
        string fragPath = Path.Combine(_tempDir, "sample_single.frag");

        var res = NwdCompiler.Compile(new CompileOptions
        {
            InputPath = nwcPath, UnitOverride = NwcLengthUnit.Feet,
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
            InputPath = nwcPath, UnitOverride = NwcLengthUnit.Feet,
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
        CheckQuality(root);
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
            InputPath = nwcPath, UnitOverride = NwcLengthUnit.Feet,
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
    public void DimensionSummary_SeparatesZeroReviewFromTotals()
    {
        Assert.Null(Cli.Program.DimensionSummary(null));
        var quality = new DimensionQuality
        {
            Length = new() { Original = 2, OriginalZero = 2, ReviewEstimate = 1 },
            Width = new() { Original = 1, Calculated = 1 },
            Height = new() { Calculated = 1, Unavailable = 1, Planar = 1, ThicknessHint = 1 },
        };
        var summary = Cli.Program.DimensionSummary(quality);
        Assert.Contains("3 original, 2 calculated, 1 unavailable", summary);
        Assert.Contains("1 of 2 original zeros", summary);
        Assert.Contains("Original thickness fields to review: 1", summary);
        quality.Length.OriginalZero = quality.Length.ReviewEstimate = 0;
        Assert.DoesNotContain("original zeros", Cli.Program.DimensionSummary(quality));
    }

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
        var options = new CompileOptions { InputPath = input, UnitOverride = NwcLengthUnit.Feet, OutputPath = output, SplitMode = SplitMode.None };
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

    [Theory]
    [InlineData(true, false, 2048, 2)]
    [InlineData(false, false, 2048, 2)]
    [InlineData(true, true, 2048, 1)]
    [InlineData(false, true, 2048, 1)]
    [InlineData(true, true, 64, 2)]
    [InlineData(true, true, 2048, 2, 1025)]
    public void StreamingQuality_CountsOccurrencesAcrossSharedMeshesAndBatches(bool enabled, bool share, int mib, int chunks, int count = 513)
    {
        var leaves = Enumerable.Range(0, count).Select(i => new TreeNode($"Item {i}", "Leaf", Slots:
            [new HTab(new Tab("Data", "Data", "data", new Prop("Length", "length", 4, i % 2 == 0 ? "0 mm" : "12 mm")))]));
        var (tree, _) = SyntheticTree.Write(1, new TreeNode("Group", "Group", Children: leaves.ToArray()));
        var fragments = Enumerable.Range(0, count).Select(i =>
            new Frag(2 + i, new Vector3d(i, 0, 0), 1, 2, 4, Rec: 1, SharesGeometryOf: i == 0 ? -1 : 0)).ToArray();
        var result = NwdCompiler.Compile(new CompileOptions
        {
            InputPath = CreateModel(tree, SyntheticFragments.Build(fragments), "quality.nwd"),
            SplitMode = SplitMode.Streaming, UnitOverride = NwcLengthUnit.Feet, IncludeDimensions = enabled,
            ShareShells = share, AvailableHeadroom = () => (long)mib << 20,
        });
        using var manifest = JsonDocument.Parse(File.ReadAllText(result.ManifestPath));
        var root = manifest.RootElement;
        Assert.Equal(chunks, result.Chunks.Count);
        Assert.Equal((uint)count, result.SamplesCount);
        Assert.Equal((uint)chunks, result.UniqueShells);
        Assert.Equal((uint)((count + 511) / 512 - chunks), result.SharedShells);
        Assert.Equal(enabled, root.TryGetProperty("dimensionQuality", out var report));
        if (enabled)
        {
            CheckQuality(root);
            var axis = report.GetProperty("length");
            Assert.Equal(count, axis.GetProperty("original").GetInt32());
            Assert.Equal((count + 1) / 2, axis.GetProperty("originalZero").GetInt32());
            Assert.Equal((count + 1) / 2, axis.GetProperty("reviewEstimate").GetInt32());
        }
        int seen = 0;
        foreach (var chunk in result.Chunks)
        {
            using var stream = new ZLibStream(File.OpenRead(Path.Combine(result.OutputPath, chunk.File)), CompressionMode.Decompress);
            using var raw = new MemoryStream();
            stream.CopyTo(raw);
            var model = Model.GetRootAsModel(new ByteBuffer(raw.ToArray()));
            var items = Enumerable.Range(0, model.LocalIdsLength).ToDictionary(i => model.LocalIds(i));
            var links = Enumerable.Range(0, model.RelationsItemsLength).ToDictionary(i => (uint)model.RelationsItems(i), i =>
            {
                using var data = JsonDocument.Parse(model.Relations(i)!.Value.Data(0)!);
                return data.RootElement.EnumerateArray().Skip(1).Select(v => v.GetUInt32()).ToArray();
            });
            for (int i = 0; i < chunk.Elements; i++, seen++)
            {
                var properties = links[model.LocalIds(i)].SelectMany(set => links[set])
                    .Select(id => model.Attributes(items[id])!.Value)
                    .ToDictionary(a => JsonSerializer.Deserialize<string[]>(a.Data(0)!)![1],
                        a => JsonSerializer.Deserialize<string[]>(a.Data(1)!)![1]);
                bool zero = seen % 2 == 0;
                Assert.Equal(zero ? "0 mm" : "12 mm", properties["Length"]);
                Assert.Equal(enabled && zero, properties.ContainsKey("Estimated Length"));
                if (enabled) Assert.Equal("Original", properties["Length Source"]);
                else Assert.Single(properties);
            }
        }
        Assert.Equal(count, seen);
    }

    [Fact]
    public void Streaming_PreservesOwnersPropertiesAndSharedGeometryAcrossBatches()
    {
        const int count = 513;
        var leaves = Enumerable.Range(0, count).Select(i => new TreeNode($"Item {i}", "Leaf", Slots:
            [new HTab(new Tab("Data", "Data", "data", new Prop("Tag", "tag", 4, $"Tag-{i}")))]));
        var (hierarchy, _) = SyntheticTree.Write(1, new TreeNode("Group", "Group", Children: leaves.ToArray()));
        var fragments = Enumerable.Range(0, count).Select(i =>
            new Frag(2 + i, new Vector3d(i, 0, 0), 1, 2, 4, Rec: 1, SharesGeometryOf: i == 0 ? -1 : 0)).ToArray();
        string path = CreateModel(hierarchy, SyntheticFragments.Build(fragments), "shared.nwd");
        var classic = NwcDocument.Open(path);
        int seen = 0;
        NwcDocument.StreamMeshBatches(path, new NwcReaderOptions(), _tempDir, 7, batch =>
        {
            Assert.InRange(batch.Meshes.Count, 1, 7);
            foreach (var mesh in batch.Meshes)
            {
                var source = classic.Meshes[seen];
                Assert.Equal(source.Id, mesh.Id);
                Assert.Equal(source.GeometryIndex, mesh.GeometryIndex);
                Assert.Equal(source.Transform!.Translation, mesh.Transform!.Translation);
                Assert.Equal(source.Vertices.ToArray(), mesh.Vertices.ToArray());
                Assert.Equal(source.Indices.ToArray(), mesh.Indices.ToArray());
                Assert.Equal(source.Node!.Id, mesh.Node!.Id);
                Assert.Equal($"Tag-{seen}", Assert.Single(mesh.Node.Properties).Value);
                seen++;
            }
        });
        Assert.Equal(count, seen);
        Assert.Single(Directory.GetFiles(_tempDir));
        var run = RunCli(path, "--streaming", "--unit", "ft", "--min-free-gb", "1");
        Assert.True(run.Exit == 0, run.Error);
        string folder = Path.ChangeExtension(path, ".streaming.fragbundle");
        using var manifest = JsonDocument.Parse(File.ReadAllText(Path.Combine(folder, "manifest.json")));
        CheckQuality(manifest.RootElement);
        Assert.Equal(count, manifest.RootElement.GetProperty("totalElements").GetInt32());
        Assert.Equal(2, manifest.RootElement.GetProperty("chunks").GetArrayLength());
        var ids = new HashSet<uint>();
        int verified = 0;
        foreach (var entry in manifest.RootElement.GetProperty("chunks").EnumerateArray())
        {
            string chunk = Path.Combine(folder, entry.GetProperty("file").GetString()!);
            AssertValidFragBinary(chunk, entry.GetProperty("samples").GetInt32());
            using var stream = new ZLibStream(File.OpenRead(chunk), CompressionMode.Decompress);
            using var raw = new MemoryStream();
            stream.CopyTo(raw);
            var model = Model.GetRootAsModel(new ByteBuffer(raw.ToArray()));
            var byId = Enumerable.Range(0, model.LocalIdsLength).ToDictionary(i => model.LocalIds(i));
            foreach (var id in byId.Keys) Assert.True(ids.Add(id));
            var relations = Enumerable.Range(0, model.RelationsItemsLength)
                .ToDictionary(i => (uint)model.RelationsItems(i), i => model.Relations(i)!.Value);
            uint Target(uint owner, string kind)
            {
                using var data = JsonDocument.Parse(relations[owner].Data(0)!);
                Assert.Equal(kind, data.RootElement[0].GetString());
                return data.RootElement[1].GetUInt32();
            }
            for (int i = 0; i < entry.GetProperty("elements").GetInt32(); i++)
            {
                var tab = Target(model.LocalIds(i), "IsDefinedBy");
                var property = Target(tab, "HasProperties");
                using var value = JsonDocument.Parse(model.Attributes(byId[property])!.Value.Data(1)!);
                Assert.Equal($"Tag-{verified++}", value.RootElement[1].GetString());
            }
        }
        Assert.Equal(count, verified);

        static byte[] Unpack(string file)
        {
            using var input = new ZLibStream(File.OpenRead(file), CompressionMode.Decompress);
            using var bytes = new MemoryStream();
            input.CopyTo(bytes);
            return bytes.ToArray();
        }

        foreach (long available in new[] { 0L, 2L << 30 })
        {
            string output = Path.Combine(_tempDir, $"budget-{available}");
            var progress = new List<int>();
            var result = NwdCompiler.Compile(new CompileOptions
            {
                InputPath = path, UnitOverride = NwcLengthUnit.Feet,
                OutDir = output,
                SplitMode = SplitMode.Streaming,
                AvailableHeadroom = () => available,
                ZlibLevel = available == 0 ? 6 : 1,
                OnProgress = (done, total, _) => progress.Add(done * 100 / total),
            });
            Assert.Equal(2, result.Chunks.Count);
            Assert.Equal(100, progress.Last());
            Assert.True(progress.SequenceEqual(progress.Order()));
            Assert.Contains(progress, p => p > 0 && p < 100);
            foreach (var chunk in result.Chunks)
            {
                string expected = Path.Combine(folder, chunk.File);
                string actual = Path.Combine(output, chunk.File);
                Assert.Equal(Unpack(expected), Unpack(actual));
                if (available > 0) Assert.Equal(File.ReadAllBytes(expected), File.ReadAllBytes(actual));
            }
        }
    }

    [Fact]
    public void Streaming_BatchesBySelectedOccurrenceWithoutMutatingSourceNodes()
    {
        var groups = Enumerable.Range(0, 3).Select(i =>
            new TreeNode($"Object {i}", "Product", Children:
                [new TreeNode("A", "Mesh"), new TreeNode("B", "Mesh")]));
        var (tree, _) = SyntheticTree.Write(1, new TreeNode("Import", "Group", Children: groups.ToArray()));
        var fragments = new[] { 3, 4, 6, 7, 9, 10 }.Select((seq, i) =>
            new Frag(seq, new Vector3d(i, 0, 0), 1, 2, 4, Rec: 1, SharesGeometryOf: i == 0 ? -1 : 0)).ToArray();
        string path = CreateModel(tree, SyntheticFragments.Build(fragments), "groups.nwd");
        int batches = 0;
        var reader = new NwcReaderOptions { StreamingOwner = leaf => leaf.Parent! };
        NwcDocument.StreamMeshBatches(path, reader, _tempDir, 1, doc =>
        {
            Assert.Equal(2, doc.Meshes.Count);
            Assert.Equal($"Object {batches++}", doc.Meshes[0].Node!.Parent!.Name);
            Assert.Equal("A", doc.Meshes[0].Node!.Name);
            Assert.Equal("B", doc.Meshes[1].Node!.Name);
            Assert.Null(doc.Meshes[0].Node!.Element);
        });
        Assert.Equal(3, batches);
    }

    [Fact]
    public void ImportedIfc_PicksOccurrencesWithoutSplittingPartsOrLosingPartitionProperties()
    {
        string path = CreateSyntheticNwc("import.nwc", boxCount: 4);
        var doc = NwcDocument.Open(path);
        var partition = new NwcNode { Id = 1, Name = "model.ifc", Class = "LcOaPartition" };
        partition.Element = partition;
        NwcNode Product(int id, string guid) => new()
        {
            Id = id, Name = "Pipe", Class = "lcatfconsumer_Typed_Instance",
            SourceIfcGlobalId = guid, Parent = partition, Element = partition,
        };
        var a = Product(2, "0000000000000000000001");
        var b = Product(3, "0000000000000000000002");
        foreach (var node in new[] { partition, a, b })
            node.Properties.Add(new NwcPropertyRecord
            {
                FirstInt = 1, Tag = 52, Class = "Data", Name = "Tag", ValueType = 4, Value = $"value-{node.Id}",
            });
        for (int i = 0; i < doc.Meshes.Count; i++)
        {
            doc.Meshes[i].Node = new NwcNode
            {
                Id = 10 + i, Class = "lcatfconsumer_Mesh", Name = "Mesh", Element = partition,
                Parent = i == 1 ? b : i == 3 ? partition : a,
            };
        }
        var opts = new CompileOptions { InputPath = path, UnitOverride = NwcLengthUnit.Feet, IncludeDimensions = false };
        var scene = Nwd2Frag.Core.Pipeline.GeometryBuilder.Build(doc, opts);
        Assert.Equal(3, scene.Elements.Count);
        Assert.Equal(doc.Meshes.Count, scene.Samples.Count);
        Assert.Equal(3, scene.Elements.Select(e => e.LocalId).Distinct().Count());
        Assert.Equal(a.SourceIfcGlobalId, scene.Elements[0].Guid);
        Assert.Equal(b.SourceIfcGlobalId, scene.Elements[1].Guid);
        Assert.Equal(2, scene.Samples.Count(s => s.ItemIndex == 0));
        for (int i = 0; i < 3; i++)
        {
            var props = scene.Relations[scene.Elements[i].LocalId]["IsDefinedBy"]
                .SelectMany(id => scene.Relations[id]["HasProperties"])
                .SelectMany(id => scene.PropertyItems[id].AttributeEntries).ToArray();
            Assert.Contains(props, x => x.Contains("value-1"));
            Assert.Equal(i == 0, props.Any(x => x.Contains("value-2")));
            Assert.Equal(i == 1, props.Any(x => x.Contains("value-3")));
        }
    }

    [Fact]
    public void Streaming_InvalidLinkDoesNotPublishStagedData()
    {
        string path = CreateModel(FormatVectors.H1, SyntheticFragments.Build(
            new Frag(2, Vector3d.Zero, 1, 99, 4, Rec: 1)), "bad.nwd");
        string output = Path.ChangeExtension(path, ".streaming.fragbundle");
        Directory.CreateDirectory(output);
        string manifest = Path.Combine(output, "manifest.json");
        File.WriteAllText(manifest, "keep");
        var run = RunCli(path, "--streaming", "--unit", "ft", "--min-free-gb", "1");
        Assert.NotEqual(0, run.Exit);
        Assert.Contains("primitive count", run.Error);
        Assert.Equal("keep", File.ReadAllText(manifest));
        Assert.Single(Directory.GetFileSystemEntries(output));
    }

    // DbCache fixture with a truncated tree and intact fragment and triangle streams.
    private string CreateBrokenHierarchy()
    {
        byte[] tree = FormatVectors.H1[..32];
        System.Buffers.Binary.BinaryPrimitives.WriteInt32LittleEndian(tree.AsSpan(24), 2 << 20);
        return CreateModel(tree, FormatVectors.F1, "broken.nwd");
    }

    private string CreateModel(byte[] tree, byte[] fragments, string fileName)
    {
        string path = Path.Combine(_tempDir, fileName);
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
        Compress(tree);
        Entry("LcOpNwdLogicalHierarchy", offset);
        offset = file.Position;
        Compress(fragments);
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
        var options = new CompileOptions { InputPath = input, UnitOverride = NwcLengthUnit.Feet, OutDir = output };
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
            InputPath = input, UnitOverride = NwcLengthUnit.Feet, OutputPath = output, SplitMode = SplitMode.None,
            OnProgress = (stage, _, _) => { if (stage >= 1) stop.Cancel(); },
            CancellationToken = stop.Token,
        };
        Assert.Throws<OperationCanceledException>(() =>
            Cli.GuardedCompiler.Compile(options, new Cli.ResourceLimits(ReserveGiB: 1)));
        Assert.Equal("keep", File.ReadAllText(output));
        Assert.Empty(Directory.GetDirectories(_tempDir));
    }

    [Fact]
    public void AdaptiveDefaults_PreserveGuardAndCompressionOverrides()
    {
        var limits = new Cli.ResourceLimits();
        Assert.Equal(10_000_000_000UL, limits.ReserveBytes);
        Assert.Equal(6, limits.MaxRamGiB);
        Assert.Equal(1UL << 30, (limits with { ReserveGiB = 1 }).ReserveBytes);
        var options = new CompileOptions { InputPath = "model.nwd" };
        Assert.Equal(6, options.ZlibLevel);
        options.SplitMode = SplitMode.Streaming;
        Assert.Equal(1, options.ZlibLevel);
        options.ZlibLevel = 9;
        Assert.Equal(9, options.ZlibLevel);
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
            InputPath = input, UnitOverride = NwcLengthUnit.Feet, OutputPath = reference, SplitMode = SplitMode.None,
            AdaptiveRoundSegments = false,
        });
        Assert.True(result.PropertySetsCount > 0);
        string output = Path.Combine(_tempDir, "protected.frag");
        var run = RunCli(input, output, "--unit", "ft", "--max-ram-gb", "1", "--min-free-gb", "1");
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
        string[] args = [input, "--unit", "ft", "--out-dir", folder, "--split-spatial", "--min-free-gb", "1"];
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

    [Fact]
    public void UnknownUnitRequiresExplicitScale()
    {
        var path = CreateSyntheticNwc("unitless.nwc", 1);
        var options = new CompileOptions { InputPath = path, SplitMode = SplitMode.None };
        var error = Assert.Throws<Core.Pipeline.UnknownLengthUnitException>(() => NwdCompiler.Compile(options));
        Assert.Contains("--unit", error.Message);
#if WINDOWS
        options.OutputPath = Path.Combine(_tempDir, "unit.frag");
        File.WriteAllText(options.OutputPath, "previous");
        var limits = new Cli.ResourceLimits(ReserveGiB: 1);
        Assert.Throws<OperationCanceledException>(() => Cli.GuardedCompiler.Compile(options, limits, chooseUnit: () => null));
        Assert.Equal("previous", File.ReadAllText(options.OutputPath));
        var result = Cli.GuardedCompiler.Compile(options, limits, chooseUnit: () => NwcLengthUnit.Meters);
        Assert.False(result.GeometryOnly);
        Assert.True(result.ElementsProcessed > 0);
#endif
    }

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
