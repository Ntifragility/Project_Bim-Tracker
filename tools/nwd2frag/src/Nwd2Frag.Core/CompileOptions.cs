using NwcIO;

namespace Nwd2Frag.Core;

public enum SplitMode
{
    None = 0,
    SingleBundle = 1,
    Spatial = 2,
    ByCategory = 3,
    ByPartition = 4,
    AutoBundle = 5,
    Streaming = 6,
}

public sealed class CompileOptions
{
    public required string InputPath { get; set; }
    public string OutputPath { get; set; } = string.Empty;
    public string OutDir { get; set; } = string.Empty;
    public SplitMode SplitMode { get; set; } = SplitMode.AutoBundle;
    public bool CoordinateToOrigin { get; set; } = true;
    public bool ConvertZUpToYUp { get; set; } = true;
    public bool IncludeProperties { get; set; } = true;
    public bool GeometryOnly { get; set; }
    public bool IncludeDimensions { get; set; } = true; // Computed dimensions are independent of source properties.
    public bool IncludeHidden { get; set; } = false;
    public bool AdaptiveRoundSegments { get; set; } = true;
    public double MinElementSizeMm { get; set; } = 0.0; // >0 skips tiny bolts/fasteners below this bbox diagonal
    public NwcLengthUnit? UnitOverride { get; set; }
    private int? _zlibLevel;
    public int ZlibLevel
    {
        get => _zlibLevel ?? (SplitMode == SplitMode.Streaming ? 1 : 6);
        set => _zlibLevel = value;
    }
    public bool CompactTriangles { get; set; }
    public bool DeltaTriangles { get; set; }
    public bool BrotliTriangles { get; set; }
    public bool ShareShells { get; set; }
    public int MaxParallelChunks { get; set; } = 3;
    public long MaxDecompressedStreamBytes { get; set; } = 1024L * 1024 * 1024; // 1 GiB
    public long MaxTotalDecompressedBytes { get; set; } = 4L * 1024 * 1024 * 1024; // 4 GiB
    public int MaxMeshVertices { get; set; } = 1_000_000;
    public HashSet<string> ExcludeCategories { get; } = new(StringComparer.OrdinalIgnoreCase);
    public HashSet<string> OnlyCategories { get; } = new(StringComparer.OrdinalIgnoreCase);
    [System.Text.Json.Serialization.JsonIgnore]
    public Func<long>? AvailableHeadroom { get; set; }
    [System.Text.Json.Serialization.JsonIgnore]
    public Action<int, int, string>? OnProgress { get; set; }
    [System.Text.Json.Serialization.JsonIgnore]
    public CancellationToken CancellationToken { get; set; }
}
