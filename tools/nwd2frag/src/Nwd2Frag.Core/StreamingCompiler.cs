using System.Diagnostics;
using NwcIO;
using Nwd2Frag.Core.Model;
using Nwd2Frag.Core.Pipeline;

namespace Nwd2Frag.Core;

internal static class StreamingCompiler
{
    public static CompileResult Compile(CompileOptions options)
    {
        var timer = Stopwatch.StartNew();
        var result = new CompileResult { GeometryOnly = options.GeometryOnly };
        if (options.GeometryOnly)
            result.Warnings.Add("Geometry only. Original Navisworks properties and hierarchy are unavailable.");

        string directory = string.IsNullOrWhiteSpace(options.OutDir)
            ? Path.ChangeExtension(options.InputPath, ".streaming.fragbundle")
            : options.OutDir;
        Directory.CreateDirectory(directory);
        var reader = NwcIngestor.CreateReaderOptions(options, !options.GeometryOnly,
            options.IncludeProperties && !options.GeometryOnly);
        var metadata = new NormalizedScene { SourceFileName = Path.GetFileName(options.InputPath) };
        Vec3d? origin = null;
        uint nextId = 1;
        var seen = new HashSet<string>();
        options.OnProgress?.Invoke(1, 5, "Indexing geometry and reading the hierarchy...");
        NwcDocument.StreamMeshBatches(options.InputPath, reader, directory, 512, WriteBatch, options.CancellationToken);
        options.CancellationToken.ThrowIfCancellationRequested();
        if (result.Chunks.Count == 0) throw new InvalidDataException("No triangle elements to publish.");
        result.ManifestPath = Path.Combine(directory, "manifest.json");
        result.OutputPath = directory;
        FragBundleWriter.WriteManifest(result.ManifestPath, metadata, SplitMode.Streaming, result);
        result.ElapsedSeconds = timer.Elapsed.TotalSeconds;
        options.OnProgress?.Invoke(5, 5, "Streaming conversion complete.");
        return result;

        void WriteBatch(NwcDocument document)
        {
            options.CancellationToken.ThrowIfCancellationRequested();
            int index = result.Chunks.Count;
            var scene = GeometryBuilder.BuildBatch(document, options, ref origin, nextId);
            result.SkippedNonTriangleMeshes += scene.SkippedNonTriangleMeshes;
            result.SkippedHiddenMeshes += scene.SkippedHiddenMeshes;
            result.SkippedFasteners += scene.SkippedFasteners;
            foreach (var warning in scene.Warnings)
            {
                if (warning != "No triangle meshes remained after filtering." && seen.Add(warning))
                    result.Warnings.Add(warning);
            }
            if (scene.Elements.Count == 0) return;
            nextId = scene.MaxLocalId;
            if (index == 0) metadata.CoordinationMatrix = scene.CoordinationMatrix;
            if (metadata.CoordinationMatrix != scene.CoordinationMatrix)
                throw new InvalidDataException("Batch coordinate system changed.");

            string name = $"batch-{index:D6}";
            string file = name + ".frag";
            var bucket = new ChunkBucket { Id = name, Name = name };
            bucket.ElementIndices.AddRange(Enumerable.Range(0, scene.Elements.Count));
            options.OnProgress?.Invoke(4, 5, $"Writing batch {index + 1}, {result.ElementsProcessed} elements written...");
            var (chunk, relations) = FragBundleWriter.PackChunkToFile(scene, bucket,
                FragBundleWriter.BuildSamplesByElement(scene), Path.Combine(directory, file), file,
                index, options.ZlibLevel, options.CancellationToken);
            if (chunk.Elements != scene.Elements.Count || chunk.Samples != scene.Samples.Count)
                throw new InvalidDataException("Incomplete geometry batch.");
            result.Chunks.Add(chunk);
            checked
            {
                result.ElementsProcessed += chunk.Elements;
                result.UniqueShells += chunk.Shells;
                result.SamplesCount += chunk.Samples;
                result.PropertySetsCount += scene.PropertySetsCount;
                result.RelationsCount += relations;
                result.CompressedFragBytes += chunk.CompressedBytes;
                result.RawFlatBufferBytes += chunk.UncompressedBytes;
            }
        }
    }
}
