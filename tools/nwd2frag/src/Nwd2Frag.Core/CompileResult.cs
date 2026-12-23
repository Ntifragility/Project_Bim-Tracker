namespace Nwd2Frag.Core;

public sealed class ChunkSummary
{
    public required string Id { get; init; }
    public required string Name { get; init; }
    public required string File { get; init; }
    public double ElevationM { get; init; }
    public uint Elements { get; init; }
    public uint Shells { get; init; }
    public uint Samples { get; init; }
    public ulong CompressedBytes { get; init; }
    public ulong UncompressedBytes { get; init; }
    public float MinX { get; init; }
    public float MinY { get; init; }
    public float MinZ { get; init; }
    public float MaxX { get; init; }
    public float MaxY { get; init; }
    public float MaxZ { get; init; }
}

public sealed class CompileResult
{
    public bool GeometryOnly { get; set; }
    public uint ElementsProcessed { get; set; }
    public uint SharedShells { get; set; }
    public uint UniqueShells { get; set; }
    public uint SamplesCount { get; set; }
    public DimensionQuality? DimensionQuality { get; set; }
    public uint PropertySetsCount { get; set; }
    public uint RelationsCount { get; set; }
    public uint SkippedNonTriangleMeshes { get; set; }
    public uint SkippedHiddenMeshes { get; set; }
    public uint SkippedFasteners { get; set; }
    public ulong RawFlatBufferBytes { get; set; }
    public ulong CompressedFragBytes { get; set; }
    public double ElapsedSeconds { get; set; }
    public string OutputPath { get; set; } = string.Empty;
    public string ManifestPath { get; set; } = string.Empty;
    public List<ChunkSummary> Chunks { get; } = [];
    public List<string> Warnings { get; } = [];
}
