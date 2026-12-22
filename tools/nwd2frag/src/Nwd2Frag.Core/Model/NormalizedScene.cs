namespace Nwd2Frag.Core.Model;

public readonly record struct Vec3f(float X, float Y, float Z);
public readonly record struct Vec3d(double X, double Y, double Z);

public readonly record struct FragTransformData(
    double PosX, double PosY, double PosZ,
    float DirXX, float DirXY, float DirXZ,
    float DirYX, float DirYY, float DirYZ)
{
    public static readonly FragTransformData Identity = new(0, 0, 0, 1, 0, 0, 0, 1, 0);
}

public readonly record struct FragMaterialData(
    byte R, byte G, byte B, byte A,
    RenderedFaces RenderedFaces = RenderedFaces.TWO,
    Stroke Stroke = Stroke.DEFAULT);

public readonly record struct FragSampleData(
    uint ItemIndex,
    uint MaterialIndex,
    uint RepresentationIndex,
    uint LocalTransformIndex);

public sealed class ShellData
{
    public required Vec3f[] Points { get; init; }
    public required uint[] Indices { get; init; } // 3 consecutive uints per triangle
    public float MinX { get; init; }
    public float MinY { get; init; }
    public float MinZ { get; init; }
    public float MaxX { get; init; }
    public float MaxY { get; init; }
    public float MaxZ { get; init; }
    public int TriangleCount => Indices.Length / 3;
}

public sealed class ElementItem
{
    public required uint LocalId { get; init; }
    public required string Name { get; init; }
    public required string Category { get; init; }
    public required string PartitionName { get; init; }
    public string? Guid { get; init; }
    public FragTransformData GlobalTransform { get; set; } = FragTransformData.Identity;
    public float MinX { get; set; }
    public float MinY { get; set; }
    public float MinZ { get; set; }
    public float MaxX { get; set; }
    public float MaxY { get; set; }
    public float MaxZ { get; set; }
    public float PhysicalLengthM { get; set; }
    public float PhysicalWidthM { get; set; }
    public float PhysicalHeightM { get; set; }
    public List<string> AttributeEntries { get; } = [];
}

public sealed class NormalizedScene
{
    public required string SourceFileName { get; init; }
    public FragTransformData CoordinationMatrix { get; set; } = FragTransformData.Identity;
    public List<ElementItem> Elements { get; } = [];
    public List<ShellData> Shells { get; } = [];
    public List<FragMaterialData> Materials { get; } = [];
    public List<FragTransformData> LocalTransforms { get; } = [FragTransformData.Identity];
    public List<FragSampleData> Samples { get; } = [];

    /// <summary>Synthetic IFCPROPERTYSET and IFCPROPERTYSINGLEVALUE items keyed by localId.</summary>
    public Dictionary<uint, (string Category, List<string> AttributeEntries)> PropertyItems { get; } = [];

    /// <summary>Relations: ownerLocalId -> relationName ("IsDefinedBy" | "HasProperties") -> target localIds.</summary>
    public Dictionary<uint, Dictionary<string, List<uint>>> Relations { get; } = [];

    public uint MaxLocalId { get; set; }
    public DimensionQuality? DimensionQuality { get; set; }
    public uint PropertySetsCount { get; set; }
    public uint SkippedNonTriangleMeshes { get; set; }
    public uint SkippedHiddenMeshes { get; set; }
    public uint SkippedFasteners { get; set; }
    public List<string> Warnings { get; } = [];
}

public sealed class ChunkBucket
{
    public required string Id { get; init; }
    public required string Name { get; init; }
    public double ElevationM { get; init; }
    public List<int> ElementIndices { get; } = [];
}
