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
        reader.StreamingOwner = GeometryBuilder.ResolveOwner;
        var metadata = new NormalizedScene { SourceFileName = Path.GetFileName(options.InputPath) };
        Vec3d? origin = null;
        uint nextId = 1;
        var importedScales = new GeometryBuilder.ImportedScales();
        var seen = new HashSet<string>();
        const long mib = 1L << 20;
        long headroom = 0;
        Task<(ChunkSummary Summary, uint RelCount)>? pending = null;
        NormalizedScene? held = null;
        var processing = new Stopwatch();
        long hits = 0, loads = 0;
        reader.StreamingCacheBudget = () =>
        {
            headroom = options.AvailableHeadroom?.Invoke() ?? 0;
            // Keep room for the next complete owner, property expansion and packing.
            return Math.Clamp((headroom - 512 * mib) / 4, 0, 256 * mib);
        };
        reader.StreamingProgress = (done, total, reused, loaded) =>
        {
            hits = reused;
            loads = loaded;
            processing.Start();
            int percent = total == 0 ? 0 : (int)(100L * done / total);
            string eta = done == 0 || processing.Elapsed.TotalSeconds < 5 ? "estimating" :
                $"~{Math.Ceiling(processing.Elapsed.TotalMinutes * (total - done) / done)} min left";
            options.OnProgress?.Invoke(Math.Min(99, percent), 100,
                $"{done:N0}/{total:N0} fragments | {timer.Elapsed.TotalMinutes:F1} min | {eta}");
        };
        options.OnProgress?.Invoke(0, 100, "Indexing geometry and reading the hierarchy...");
        try
        {
            NwcDocument.StreamMeshBatches(options.InputPath, reader, directory, 512, WriteBatch, options.CancellationToken);
            if (held != null) Emit(held);
        }
        finally
        {
            // No background writer may outlive the staging directory.
            Drain();
        }
        options.CancellationToken.ThrowIfCancellationRequested();
        if (result.Chunks.Count == 0) throw new InvalidDataException("No triangle elements to publish.");
        result.ManifestPath = Path.Combine(directory, "manifest.json");
        result.OutputPath = directory;
        FragBundleWriter.WriteManifest(result.ManifestPath, metadata, SplitMode.Streaming, result);
        result.ElapsedSeconds = timer.Elapsed.TotalSeconds;
        options.OnProgress?.Invoke(100, 100, $"Complete. Geometry chunk loads {loads:N0}, cache reuses {hits:N0}.");
        return result;

        bool CanHold() => (options.AvailableHeadroom?.Invoke() ?? 0) >= 1024 * mib;

        void WriteBatch(NwcDocument document)
        {
            options.CancellationToken.ThrowIfCancellationRequested();
            // With ample headroom, normalize the next scene while the previous
            // detached scene is packed. Drain before assigning the next index.
            if (pending is not null && (options.AvailableHeadroom?.Invoke() ?? 0) < 1024 * mib)
                Drain();
            if (held != null && !CanHold())
            {
                Emit(held);
                held = null;
            }
            var scene = GeometryBuilder.BuildBatch(document, options, ref origin, nextId, importedScales);
            Drain();
            result.SkippedNonTriangleMeshes += scene.SkippedNonTriangleMeshes;
            result.SkippedHiddenMeshes += scene.SkippedHiddenMeshes;
            result.SkippedFasteners += scene.SkippedFasteners;
            foreach (var warning in scene.Warnings)
            {
                if (warning != "No triangle meshes remained after filtering." && seen.Add(warning))
                    result.Warnings.Add(warning);
            }
            if (scene.Elements.Count == 0) return;
            if (scene.DimensionQuality is { } quality)
                (result.DimensionQuality ??= new()).Add(quality);
            checked { result.PropertySetsCount += scene.PropertySetsCount; }
            nextId = scene.MaxLocalId;
            if (result.Chunks.Count == 0 && held == null) metadata.CoordinationMatrix = scene.CoordinationMatrix;
            if (metadata.CoordinationMatrix != scene.CoordinationMatrix)
                throw new InvalidDataException("Batch coordinate system changed.");

            if (options.ShareShells)
            {
                bool eligible = CanHold() && ShellSharing.Fits(scene);
                if (held != null)
                {
                    var previous = held;
                    held = null;
                    int saved = eligible ? ShellSharing.Join(previous, scene, options.CancellationToken) : 0;
                    Emit(previous);
                    if (saved > 0)
                    {
                        result.SharedShells = checked(result.SharedShells + (uint)saved);
                        return;
                    }
                }
                if (eligible && CanHold())
                {
                    held = scene;
                    return;
                }
            }
            Emit(scene);
        }

        void Emit(NormalizedScene scene)
        {
            options.CancellationToken.ThrowIfCancellationRequested();
            int index = result.Chunks.Count;
            string name = $"batch-{index:D6}";
            string file = name + ".frag";
            var bucket = new ChunkBucket { Id = name, Name = name };
            bucket.ElementIndices.AddRange(Enumerable.Range(0, scene.Elements.Count));
            (ChunkSummary, uint) Pack()
            {
                var packed = FragBundleWriter.PackChunkToFile(scene, bucket,
                    FragBundleWriter.BuildSamplesByElement(scene), Path.Combine(directory, file), file,
                    index, options.ZlibLevel, options.CancellationToken, options.CompactTriangles, options.DeltaTriangles, options.BrotliTriangles);
                if (packed.Summary.Elements != scene.Elements.Count || packed.Summary.Samples != scene.Samples.Count)
                    throw new InvalidDataException("Incomplete geometry batch.");
                return packed;
            }

            // Only the detached scene crosses threads. The reader and ID allocation stay serial.
            if (!options.ShareShells && headroom >= 1024 * mib && Environment.ProcessorCount > 1 && options.MaxParallelChunks > 1
                && (options.AvailableHeadroom?.Invoke() ?? 0) >= 1024 * mib)
                pending = Task.Run(Pack, options.CancellationToken);
            else
                Record(Pack());
        }

        void Drain()
        {
            if (pending is null) return;
            var task = pending;
            pending = null;
            Record(task.GetAwaiter().GetResult());
        }

        void Record((ChunkSummary Chunk, uint Relations) packed)
        {
            var (chunk, relations) = packed;
            result.Chunks.Add(chunk);
            checked
            {
                result.ElementsProcessed += chunk.Elements;
                result.UniqueShells += chunk.Shells;
                result.SamplesCount += chunk.Samples;
                result.RelationsCount += relations;
                result.CompressedFragBytes += chunk.CompressedBytes;
                result.RawFlatBufferBytes += chunk.UncompressedBytes;
            }
        }
    }
}
