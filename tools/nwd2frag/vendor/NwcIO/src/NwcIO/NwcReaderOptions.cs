namespace NwcIO;

/// <summary>Options controlling what <see cref="NwcDocument.Open"/> reads and keeps.</summary>
public sealed class NwcReaderOptions
{
    private int _maxExpandedPropertyReferences = Internal.Parsing.HierarchyParser.DefaultMaxExpandedPropertyReferences;

    /// <summary>Optional stable grouping key for StreamMeshBatches. Return a node from the
    /// same tree. This changes batching only and never changes native element links.</summary>
    public Func<Model.NwcNode, Model.NwcNode>? StreamingOwner { get; set; }

    /// <summary>Optional extra decoded chunk budget in bytes, sampled at mesh batch boundaries.</summary>
    public Func<long>? StreamingCacheBudget { get; set; }

    /// <summary>Reports processed and total source fragments, cache reuses and chunk loads.</summary>
    public Action<int, int, long, long>? StreamingProgress { get; set; }

    internal MeshBatchSink? BatchSink { get; private set; }

    internal NwcReaderOptions ForBatches(MeshBatchSink sink)
    {
        var copy = (NwcReaderOptions)MemberwiseClone();
        copy.BatchSink = sink;
        copy.KeepStreamCatalog = false;
        return copy;
    }

    public static NwcReaderOptions Default { get; } = new();

    /// <summary>Parse the scene-tree/property streams (default: true).</summary>
    public bool ReadPropertyRecords { get; set; } = true;

    /// <summary>
    /// Parse GUID tables into <see cref="NwcDocument.Guids"/> (default: true); on files read without a DbCache directory the scene
    /// tree takes its element GUIDs from them too. On a model file read through its DbCache directory, element GUIDs
    /// (<see cref="Model.NwcNode.ElementGuid"/>) are read from <c>LcOpGuidStore</c> whenever the scene tree is built, whatever this
    /// option says, so a malformed store throws <see cref="InvalidDataException"/> with it off as well.
    /// </summary>
    public bool ReadGuids { get; set; } = true;

    /// <summary>Parse 3D transformation streams (default: true).</summary>
    public bool ReadTransforms { get; set; } = true;

    /// <summary>Build the hierarchical scene graph tree (default: true).</summary>
    public bool BuildSceneTree { get; set; } = true;

    /// <summary>Parse 3D meshes from geometry streams (default: true).</summary>
    public bool ReadMeshes { get; set; } = true;

    /// <summary>Extract materials, RGBA colors, and surface parameters (default: true).</summary>
    public bool ReadMaterials { get; set; } = true;

    /// <summary>Also extract fragment materials when <see cref="BuildSceneTree"/> is false (default: false).</summary>
    public bool ReadMaterialsWithoutSceneTree { get; set; }

    /// <summary>Parse saved viewpoints and camera orientation records (default: true).</summary>
    public bool ReadSavedViewpoints { get; set; } = true;

    /// <summary>Parse selection sets and search sets (default: true).</summary>
    public bool ReadSelectionSets { get; set; } = true;

    /// <summary>Parse 4D TimeLiner construction schedule (default: true).</summary>
    public bool ReadTimeLiner { get; set; } = true;

    /// <summary>Keep the stream catalog (offsets, sizes, kinds) in the document (default: true).</summary>
    public bool KeepStreamCatalog { get; set; } = true;

    /// <summary>
    /// Override the document length unit. Null (default) uses a known root partition unit when present,
    /// then applies the existing writer-cache and Revit defaults. Exposed as <see cref="NwcDocument.LengthUnit"/>.
    /// </summary>
    public NwcLengthUnit? LengthUnit { get; set; }

    /// <summary>
    /// Cap on the decompressed size of one container stream (default: 512 MiB). Exceeding it makes
    /// <see cref="NwcDocument.Open(string, NwcReaderOptions?)"/> throw <see cref="InvalidDataException"/>.
    /// </summary>
    public long MaxDecompressedStreamBytes { get; set; } = Internal.Container.NwcContainerReader.DefaultMaxDecompressedStreamBytes;

    /// <summary>
    /// Cap on the decompressed size of all container streams together (default: 2 GiB). Exceeding it makes
    /// <see cref="NwcDocument.Open(string, NwcReaderOptions?)"/> throw <see cref="InvalidDataException"/>.
    /// </summary>
    public long MaxTotalDecompressedBytes { get; set; } = Internal.Container.NwcContainerReader.DefaultMaxTotalDecompressedBytes;

    /// <summary>
    /// Positive cap on the total property records and property tabs referenced by nodes in the expanded DbCache
    /// scene tree (default: 134,217,728). Exceeding it throws <see cref="InvalidDataException"/> before expansion.
    /// Raising the cap can increase memory use.
    /// </summary>
    /// <exception cref="ArgumentOutOfRangeException">The assigned value is zero or negative.</exception>
    public int MaxExpandedPropertyReferences
    {
        get => _maxExpandedPropertyReferences;
        set
        {
            ArgumentOutOfRangeException.ThrowIfNegativeOrZero(value);
            _maxExpandedPropertyReferences = value;
        }
    }

    /// <summary>
    /// Cap on the vertices of one geometry record on the lenient reader path (default: 200,000). Larger records are skipped.
    /// Model files read through their DbCache directory use the strict geometry parser and its own bounds.
    /// </summary>
    public int MaxMeshVertices { get; set; } = Internal.Parsing.MeshParser.MaxPlausibleVertices;

    /// <summary>
    /// Throw <see cref="InvalidDataException"/> when the reader records an error-level diagnostic
    /// (default: false, diagnostics are only recorded).
    /// </summary>
    public bool Strict { get; set; }
}
