using Nwd2Frag.Core.Model;

namespace Nwd2Frag.Core.Pipeline;

public static class ChunkPartitioner
{
    private const long SmallBundleThresholdBytes = 50L * 1024 * 1024;
    private const long MaxPrincipalTriangles = 1_800_000;
    private const long MaxZoneTriangles = 2_000_000;
    private const long EmergencyChunkTriangles = 3_500_000;

    public static SplitMode ResolveEffectiveSplitMode(SplitMode requested, string inputPath)
    {
        if (requested != SplitMode.AutoBundle)
        {
            return requested;
        }

        try
        {
            var info = new FileInfo(inputPath);
            if (info.Exists && info.Length < SmallBundleThresholdBytes)
            {
                return SplitMode.SingleBundle;
            }
        }
        catch
        {
            // Fall through to Spatial if file length cannot be queried
        }

        return SplitMode.Spatial;
    }

    public static List<ChunkBucket> Partition(
        NormalizedScene scene,
        SplitMode effectiveMode,
        List<int>[] samplesByElement)
    {
        var buckets = new Dictionary<string, ChunkBucket>(StringComparer.Ordinal);

        if (effectiveMode == SplitMode.SingleBundle)
        {
            var bucket = new ChunkBucket
            {
                Id = "principal",
                Name = Path.GetFileNameWithoutExtension(scene.SourceFileName),
                ElevationM = 0.0,
            };
            for (int i = 0; i < scene.Elements.Count; i++)
            {
                bucket.ElementIndices.Add(i);
            }
            buckets["00_model"] = bucket;
        }
        else if (effectiveMode == SplitMode.Spatial)
        {
            return PartitionSpatial(scene, samplesByElement);
        }
        else if (effectiveMode == SplitMode.ByPartition)
        {
            for (int i = 0; i < scene.Elements.Count; i++)
            {
                string part = string.IsNullOrWhiteSpace(scene.Elements[i].PartitionName)
                    ? "Default"
                    : scene.Elements[i].PartitionName;
                string key = "part-" + part.ToUpperInvariant();
                if (!buckets.TryGetValue(key, out var b))
                {
                    b = new ChunkBucket { Id = key, Name = part, ElevationM = 0.0 };
                    buckets[key] = b;
                }
                b.ElementIndices.Add(i);
            }

            // If geometry-only fallback collapsed everything to 1 huge partition, switch to Spatial
            if (buckets.Count <= 1 && CountTotalTriangles(scene, samplesByElement) > 500_000)
            {
                return PartitionSpatial(scene, samplesByElement);
            }
        }
        else // ByCategory
        {
            for (int i = 0; i < scene.Elements.Count; i++)
            {
                string cat = string.IsNullOrWhiteSpace(scene.Elements[i].Category)
                    ? "UNCATEGORIZED"
                    : scene.Elements[i].Category;
                string key = "cat-" + cat.ToUpperInvariant();
                if (!buckets.TryGetValue(key, out var b))
                {
                    b = new ChunkBucket { Id = key, Name = cat, ElevationM = 0.0 };
                    buckets[key] = b;
                }
                b.ElementIndices.Add(i);
            }
        }

        var ordered = buckets.Values
            .Where(b => b.ElementIndices.Count > 0)
            .OrderBy(b => b.ElevationM)
            .ThenBy(b => b.Name, StringComparer.Ordinal)
            .ToList();

        return SubdivideOversizedBuckets(ordered, scene, samplesByElement, EmergencyChunkTriangles);
    }

    private static List<ChunkBucket> PartitionSpatial(
        NormalizedScene scene,
        List<int>[] samplesByElement)
    {
        int elemCount = scene.Elements.Count;
        var elemTris = new long[elemCount];
        var metrics = new List<(int ElemIdx, float Extent, long Tris, double Cx, double Cz)>(elemCount);
        long totalTris = 0;

        for (int i = 0; i < elemCount; i++)
        {
            var e = scene.Elements[i];
            long tris = 0;
            foreach (int si in samplesByElement[i])
            {
                tris += scene.Shells[(int)scene.Samples[si].RepresentationIndex].TriangleCount;
            }
            elemTris[i] = tris;
            totalTris += tris;

            float dx = e.MaxX - e.MinX;
            float dy = e.MaxY - e.MinY;
            float dz = e.MaxZ - e.MinZ;
            float diag = MathF.Sqrt(dx * dx + dy * dy + dz * dz);
            double cx = (e.MinX + e.MaxX) * 0.5;
            double cz = (e.MinZ + e.MaxZ) * 0.5;
            metrics.Add((i, diag, tris, cx, cz));
        }

        metrics.Sort((a, b) => b.Extent.CompareTo(a.Extent));

        // Tier 0: single intact id="principal" chunk bounded to min(15% of tris, 1.8M tris)
        long principalTriBudget = Math.Min(Math.Max(1L, (totalTris * 15L) / 100L), MaxPrincipalTriangles);
        int maxPrincipalElems = Math.Max(1, elemCount / 5);
        long singleMeshCap = totalTris > 2_000_000 ? 400_000 : long.MaxValue;
        long principalTris = 0;

        var principal = new ChunkBucket
        {
            Id = "principal",
            Name = "Principal Structure",
            ElevationM = -1e9,
        };

        var detail = new List<(int ElemIdx, long Tris, double Cx, double Cz)>(elemCount);
        foreach (var m in metrics)
        {
            bool fitsBudget = principal.ElementIndices.Count == 0
                || (principalTris < principalTriBudget
                    && principal.ElementIndices.Count < maxPrincipalElems
                    && m.Tris <= singleMeshCap);

            if (fitsBudget)
            {
                principal.ElementIndices.Add(m.ElemIdx);
                principalTris += m.Tris;
            }
            else
            {
                detail.Add((m.ElemIdx, m.Tris, m.Cx, m.Cz));
            }
        }

        var result = new List<ChunkBucket> { principal };
        if (detail.Count == 0) return result;

        // Compute P2-P98 footprint bounds so stray survey outliers cannot crush the grid
        var xs = new List<double>(detail.Count);
        var zs = new List<double>(detail.Count);
        long detailTris = 0;
        foreach (var d in detail)
        {
            xs.Add(d.Cx);
            zs.Add(d.Cz);
            detailTris += d.Tris;
        }
        xs.Sort();
        zs.Sort();

        int p2 = Math.Max(0, (int)(xs.Count * 0.02));
        int p98 = Math.Min(xs.Count - 1, (int)(xs.Count * 0.98));
        double minX = xs[p2], maxX = xs[p98];
        double minZ = zs[p2], maxZ = zs[p98];
        double spanX = Math.Max(1e-3, maxX - minX);
        double spanZ = Math.Max(1e-3, maxZ - minZ);

        // Adaptive grid size based on detail triangle count
        int nx = 1, nz = 1;
        if (detail.Count >= 100)
        {
            if (detailTris > 50_000_000) { nx = 8; nz = 8; }
            else if (detailTris > 20_000_000) { nx = 6; nz = 6; }
            else if (detailTris > 5_000_000) { nx = 4; nz = 4; }
            else if (detail.Count >= 1000) { nx = 3; nz = 3; }
            else { nx = 2; nz = 2; }
        }

        var gridCells = new Dictionary<string, (string Label, double Elev, List<(int ElemIdx, long Tris, double Cx, double Cz)> Items, long Tris)>();
        foreach (var d in detail)
        {
            int ix = Math.Clamp((int)(((d.Cx - minX) / spanX) * nx), 0, nx - 1);
            int iz = Math.Clamp((int)(((d.Cz - minZ) / spanZ) * nz), 0, nz - 1);
            char rowChar = (char)('A' + iz);
            string label = $"Zone {rowChar}{ix + 1}";
            string key = $"zone-{rowChar}{ix + 1}";

            if (!gridCells.TryGetValue(key, out var cell))
            {
                cell = (label, iz * nx + ix + 1, [], 0);
            }
            cell.Items.Add(d);
            cell.Tris += d.Tris;
            gridCells[key] = cell;
        }

        // Recursively Quadtree-split dense cells into tight geographic sub-tiles
        var zoneBuckets = new List<ChunkBucket>(gridCells.Count);
        foreach (var (key, cell) in gridCells.OrderBy(kv => kv.Value.Elev))
        {
            QuadtreeSplit(key, cell.Label, cell.Elev, cell.Items, cell.Tris, depth: 0, zoneBuckets);
        }

        result.AddRange(SubdivideOversizedBuckets(zoneBuckets, scene, samplesByElement, EmergencyChunkTriangles));
        return result;
    }

    private static void QuadtreeSplit(
        string id,
        string name,
        double elevationM,
        List<(int ElemIdx, long Tris, double Cx, double Cz)> items,
        long totalTris,
        int depth,
        List<ChunkBucket> output)
    {
        if (totalTris <= MaxZoneTriangles || items.Count <= 4 || depth >= 3)
        {
            var bucket = new ChunkBucket { Id = id, Name = name, ElevationM = elevationM };
            foreach (var item in items) bucket.ElementIndices.Add(item.ElemIdx);
            output.Add(bucket);
            return;
        }

        // Split around median X and median Z of this cell for balanced geographic quadrants
        var cxs = new List<double>(items.Count);
        var czs = new List<double>(items.Count);
        foreach (var item in items)
        {
            cxs.Add(item.Cx);
            czs.Add(item.Cz);
        }
        cxs.Sort();
        czs.Sort();
        double midX = cxs[cxs.Count / 2];
        double midZ = czs[czs.Count / 2];

        var quads = new List<(int ElemIdx, long Tris, double Cx, double Cz)>[4];
        var quadTris = new long[4];
        for (int q = 0; q < 4; q++) quads[q] = [];

        foreach (var item in items)
        {
            int q = (item.Cx >= midX ? 1 : 0) | (item.Cz >= midZ ? 2 : 0);
            quads[q].Add(item);
            quadTris[q] += item.Tris;
        }

        // Guard against degenerate identical-centroid splits
        int nonEmpty = 0;
        for (int q = 0; q < 4; q++) if (quads[q].Count > 0) nonEmpty++;
        if (nonEmpty <= 1)
        {
            var bucket = new ChunkBucket { Id = id, Name = name, ElevationM = elevationM };
            foreach (var item in items) bucket.ElementIndices.Add(item.ElemIdx);
            output.Add(bucket);
            return;
        }

        ReadOnlySpan<string> suffix = ["SW", "SE", "NW", "NE"];
        for (int q = 0; q < 4; q++)
        {
            if (quads[q].Count == 0) continue;
            QuadtreeSplit(
                $"{id}-{suffix[q]}",
                $"{name} {suffix[q]}",
                elevationM + q * 0.01,
                quads[q],
                quadTris[q],
                depth + 1,
                output);
        }
    }

    private static long CountTotalTriangles(NormalizedScene scene, List<int>[] samplesByElement)
    {
        long total = 0;
        for (int i = 0; i < samplesByElement.Length; i++)
        {
            foreach (int si in samplesByElement[i])
            {
                total += scene.Shells[(int)scene.Samples[si].RepresentationIndex].TriangleCount;
            }
        }
        return total;
    }

    private static List<ChunkBucket> SubdivideOversizedBuckets(
        List<ChunkBucket> buckets,
        NormalizedScene scene,
        List<int>[] samplesByElement,
        long maxTrianglesPerChunk)
    {
        var result = new List<ChunkBucket>(buckets.Count);
        foreach (var b in buckets)
        {
            if (b.Id == "principal")
            {
                result.Add(b);
                continue;
            }

            long bucketTris = 0;
            foreach (int elemIdx in b.ElementIndices)
            {
                foreach (int si in samplesByElement[elemIdx])
                {
                    bucketTris += scene.Shells[(int)scene.Samples[si].RepresentationIndex].TriangleCount;
                }
            }

            if (bucketTris <= maxTrianglesPerChunk || b.ElementIndices.Count <= 1)
            {
                result.Add(b);
                continue;
            }

            int partNum = 1;
            long curTris = 0;
            var current = new ChunkBucket
            {
                Id = $"{b.Id}-p{partNum}",
                Name = $"{b.Name} P{partNum}",
                ElevationM = b.ElevationM,
            };

            foreach (int elemIdx in b.ElementIndices)
            {
                long elemTris = 0;
                foreach (int si in samplesByElement[elemIdx])
                {
                    elemTris += scene.Shells[(int)scene.Samples[si].RepresentationIndex].TriangleCount;
                }

                if (current.ElementIndices.Count > 0 && curTris + elemTris > maxTrianglesPerChunk)
                {
                    result.Add(current);
                    partNum++;
                    curTris = 0;
                    current = new ChunkBucket
                    {
                        Id = $"{b.Id}-p{partNum}",
                        Name = $"{b.Name} P{partNum}",
                        ElevationM = b.ElevationM,
                    };
                }

                current.ElementIndices.Add(elemIdx);
                curTris += elemTris;
            }

            if (current.ElementIndices.Count > 0)
            {
                result.Add(current);
            }
        }
        return result;
    }
}
