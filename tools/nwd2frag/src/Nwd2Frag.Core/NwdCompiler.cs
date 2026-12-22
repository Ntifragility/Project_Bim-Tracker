using System.Diagnostics;
using Nwd2Frag.Core.Model;
using Nwd2Frag.Core.Pipeline;

namespace Nwd2Frag.Core;

public static class NwdCompiler
{
    public static CompileResult Compile(CompileOptions options)
    {
        if (options.SplitMode == SplitMode.Streaming) return StreamingCompiler.Compile(options);
        var sw = Stopwatch.StartNew();

        options.OnProgress?.Invoke(1, 5, "Reading Navisworks file...");
        NormalizedScene scene = LoadAndNormalize(options);

        // NwcDocument is now out of scope; reclaim LOH buffers before FlatBuffer allocation.
        GC.Collect(GC.MaxGeneration, GCCollectionMode.Aggressive, blocking: true, compacting: true);
        var result = new CompileResult
        {
            GeometryOnly = options.GeometryOnly,
            ElementsProcessed = (uint)scene.Elements.Count,
            UniqueShells = (uint)scene.Shells.Count,
            SamplesCount = (uint)scene.Samples.Count,
            PropertySetsCount = scene.PropertySetsCount,
            DimensionQuality = scene.DimensionQuality,
            SkippedNonTriangleMeshes = scene.SkippedNonTriangleMeshes,
            SkippedHiddenMeshes = scene.SkippedHiddenMeshes,
            SkippedFasteners = scene.SkippedFasteners,
        };
        result.Warnings.AddRange(scene.Warnings);

        if (scene.Elements.Count == 0)
        {
            sw.Stop();
            result.ElapsedSeconds = sw.Elapsed.TotalSeconds;
            return result;
        }

        var effectiveMode = ChunkPartitioner.ResolveEffectiveSplitMode(options.SplitMode, options.InputPath);

        if (effectiveMode == SplitMode.None)
        {
            string outPath = !string.IsNullOrWhiteSpace(options.OutputPath)
                ? options.OutputPath
                : Path.ChangeExtension(options.InputPath, ".frag");

            options.OnProgress?.Invoke(4, 5, $"Packing standalone .frag -> {Path.GetFileName(outPath)}...");
            FragBundleWriter.WriteSingleFrag(scene, outPath, options, result);
        }
        else
        {
            string bundleDir = !string.IsNullOrWhiteSpace(options.OutDir)
                ? options.OutDir
                : Path.Combine(
                    Path.GetDirectoryName(options.InputPath) ?? ".",
                    Path.GetFileNameWithoutExtension(options.InputPath) + ".fragbundle");

            FragBundleWriter.WriteBundle(scene, effectiveMode, bundleDir, options, result);
        }

        sw.Stop();
        result.ElapsedSeconds = sw.Elapsed.TotalSeconds;
        options.OnProgress?.Invoke(5, 5, $"Done in {result.ElapsedSeconds:0.00} s.");
        return result;
    }

    private static NormalizedScene LoadAndNormalize(CompileOptions options)
    {
        var ingestWarnings = new List<string>();
        var doc = NwcIngestor.Load(options, ingestWarnings);
        options.OnProgress?.Invoke(2, 5, $"Normalizing {doc.Meshes.Count} meshes...");
        var scene = GeometryBuilder.Build(doc, options);
        if (ingestWarnings.Count > 0)
        {
            scene.Warnings.InsertRange(0, ingestWarnings);
        }
        options.OnProgress?.Invoke(3, 5,
            $"Built {scene.Elements.Count} elements, {scene.Shells.Count} shells, {scene.Samples.Count} samples.");
        return scene;
    }
}
