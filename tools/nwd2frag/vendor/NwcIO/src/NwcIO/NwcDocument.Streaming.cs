using NwcIO.Model;

namespace NwcIO;

public sealed partial class NwcDocument
{
    /// <summary>
    /// Visits batches of a DbCache model synchronously. Each mesh retains its original ID,
    /// transform and hierarchy node. Batches keep owners intact and may exceed the target
    /// for a single large owner. Only Meshes, FileInfo and the nodes reachable through
    /// meshes are populated. Read the properties synchronously inside the callback.
    /// Treat nodes as read-only and discard batches after each visit.
    /// Stage output until this method returns successfully.
    /// </summary>
    public static void StreamMeshBatches(string path, NwcReaderOptions options, string scratchDirectory,
        int targetOwners, Action<NwcDocument> visit, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(options);
        ArgumentNullException.ThrowIfNull(visit);
        ArgumentOutOfRangeException.ThrowIfNegativeOrZero(targetOwners);
        if (!options.ReadMeshes || !options.ReadTransforms)
            throw new ArgumentException("Streaming requires meshes and transforms.", nameof(options));

        var sink = new MeshBatchSink(scratchDirectory, targetOwners, visit);
        Open(path, options.ForBatches(sink), null, cancellationToken);
    }
}

internal sealed class MeshBatchSink(string directory, int targetOwners, Action<NwcDocument> visit)
{
    public string Directory { get; } = directory;
    public int TargetOwners { get; } = targetOwners;
    public NwcFileInfo FileInfo { get; set; } = new();

    public void Emit(List<NwcMesh> meshes)
    {
        if (meshes.Count == 0) return;
        visit(NwcDocument.CreateNative(fileInfo: FileInfo, meshes: meshes));
        meshes.Clear();
    }
}
