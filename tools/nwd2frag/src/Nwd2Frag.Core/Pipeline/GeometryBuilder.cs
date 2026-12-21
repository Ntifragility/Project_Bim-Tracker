using NwcIO;
using NwcIO.Model;
using Nwd2Frag.Core.Model;

namespace Nwd2Frag.Core.Pipeline;

public static class GeometryBuilder
{
    private const double WeldGrid = 1e5; // 1e-5 m (0.01 mm), matching ifc2frag

    private readonly record struct PointKey(long Qx, long Qy, long Qz);
    private readonly record struct ShellCacheKey(int GeometryIndex, long Qsx, long Qsy, long Qsz, bool Mirrored);

    // The old partition-wide shell cache reused the first scale for each
    // quantized key. Retain just those scales across new selection batches,
    // never the geometry arrays or any state from another conversion.
    internal sealed class ImportedScales
    {
        private NwcNode? _partition;
        private readonly Dictionary<ShellCacheKey, (double X, double Y, double Z)> _scales = new();

        internal DecomposedTransform Resolve(NwcMesh mesh, DecomposedTransform transform)
        {
            if (mesh.Node?.Element is not { Class: "LcOaPartition" } partition ||
                mesh.GeometryIndex < 0 || transform.HasShear)
                return transform;
            if (_partition != partition)
            {
                _partition = partition;
                _scales.Clear();
            }

            var key = CacheKey(mesh, transform);
            if (!_scales.TryGetValue(key, out var scale))
            {
                _scales.Add(key, (transform.ScaleX, transform.ScaleY, transform.ScaleZ));
                return transform;
            }
            return transform with { ScaleX = scale.X, ScaleY = scale.Y, ScaleZ = scale.Z };
        }
    }

    private static ShellCacheKey CacheKey(NwcMesh mesh, DecomposedTransform transform) =>
        new(mesh.GeometryIndex, (long)Math.Round(transform.ScaleX * 1e4),
            (long)Math.Round(transform.ScaleY * 1e4), (long)Math.Round(transform.ScaleZ * 1e4),
            transform.IsMirrored);

    private sealed class WelderScratch
    {
        public readonly Dictionary<PointKey, uint> PointMap = new(65536);
        public readonly List<Vec3f> Points = new(65536);
        public readonly List<uint> Tris = new(196608);

        public void Clear()
        {
            PointMap.Clear();
            Points.Clear();
            Tris.Clear();
        }
    }

    public static NormalizedScene Build(NwcDocument doc, CompileOptions options)
    {
        Vec3d? origin = null;
        return BuildBatch(doc, options, ref origin, 1);
    }

    internal static NormalizedScene BuildBatch(NwcDocument doc, CompileOptions options, ref Vec3d? origin, uint firstId, ImportedScales? importedScales = null)
    {
        var scene = new NormalizedScene
        {
            SourceFileName = Path.GetFileName(options.InputPath),
        };

        double scaleToMeters = CoordinateNormalizer.ResolveScaleToMeters(doc, options, scene.Warnings);
        int meshCount = doc.Meshes.Count;

        // 1. Flat-array grouping of valid triangle meshes by logical owning element (zero per-element List allocations)
        int[] nextMeshInElem = new int[meshCount];
        Array.Fill(nextMeshInElem, -1);

        var elemGroupMap = new Dictionary<object, int>(Math.Min(meshCount, 1024));
        var groupHead = new List<int>(Math.Min(meshCount, 1024));
        var groupTail = new List<int>(Math.Min(meshCount, 1024));
        var groupOwner = new List<NwcNode?>(Math.Min(meshCount, 1024));

        for (int i = 0; i < meshCount; i++)
        {
            if ((i & 2047) == 0) options.CancellationToken.ThrowIfCancellationRequested();

            var mesh = doc.Meshes[i];

            if (mesh.Vertices.Count == 0 || mesh.Indices.Count < 3 || mesh.IsPointSet || mesh.Text is not null)
            {
                scene.SkippedNonTriangleMeshes++;
                continue;
            }

            if (!options.IncludeHidden && IsNodeOrAncestorHidden(mesh.Node))
            {
                scene.SkippedHiddenMeshes++;
                continue;
            }

            var ownerNode = mesh.Node?.Element ?? mesh.Node;
            string category = ResolveCategory(ownerNode);

            if (options.ExcludeCategories.Count > 0 && options.ExcludeCategories.Contains(category))
            {
                continue;
            }

            if (options.OnlyCategories.Count > 0 && !options.OnlyCategories.Contains(category))
            {
                continue;
            }

            if (!CoordinateNormalizer.IsFiniteTransform(mesh.Transform))
            {
                scene.Warnings.Add($"Skipped mesh {mesh.Id} due to non-finite transform.");
                continue;
            }

            if (mesh.Node is { } leaf) ownerNode = ResolveOwner(leaf);
            object key = (object?)ownerNode ?? mesh;
            if (!elemGroupMap.TryGetValue(key, out int gIdx))
            {
                gIdx = groupHead.Count;
                elemGroupMap.Add(key, gIdx);
                groupHead.Add(i);
                groupTail.Add(i);
                groupOwner.Add(ownerNode);
            }
            else
            {
                nextMeshInElem[groupTail[gIdx]] = i;
                groupTail[gIdx] = i;
            }
        }

        int groupCount = groupHead.Count;
        if (groupCount == 0)
        {
            scene.Warnings.Add("No triangle meshes remained after filtering.");
            return scene;
        }

        // 2. Compute outlier-proof median (P50) origin shift in Fragments Y-up meters
        double originX = 0, originY = 0, originZ = 0;
        if (options.CoordinateToOrigin)
        {
            if (origin is { } shared)
            {
                (originX, originY, originZ) = shared;
            }
            else
            {
                ComputeMedianOriginShift(doc.Meshes, groupHead, nextMeshInElem, scaleToMeters, options.ConvertZUpToYUp,
                    out originX, out originY, out originZ);
                origin = new Vec3d(originX, originY, originZ);
            }

            scene.CoordinationMatrix = new FragTransformData(
                CoordinateNormalizer.RoundTo(-originX, 1e5),
                CoordinateNormalizer.RoundTo(-originY, 1e5),
                CoordinateNormalizer.RoundTo(-originZ, 1e5),
                1, 0, 0,
                0, 1, 0);
        }

        // 3. Build deduplicated shells, materials, transforms, elements, and samples
        var scratch = new WelderScratch();
        var shellCache = new Dictionary<ShellCacheKey, uint>();
        var materialCache = new Dictionary<FragMaterialData, uint>();
        var localTransformCache = new Dictionary<FragTransformData, uint>
        {
            [FragTransformData.Identity] = 0,
        };

        uint nextLocalId = firstId;
        var elementNodeMap = new List<(ElementItem Element, NwcNode? Node)>(groupCount);
        var meshEntries = new List<(NwcMesh Mesh, DecomposedTransform Decomp, uint ShellIdx, uint MatIdx)>(8);
        double minDiagMeters = options.MinElementSizeMm > 0.0 ? options.MinElementSizeMm * 0.001 : 0.0;

        for (int gIdx = 0; gIdx < groupCount; gIdx++)
        {
            if ((gIdx & 1023) == 0) options.CancellationToken.ThrowIfCancellationRequested();

            var ownerNode = groupOwner[gIdx];
            int firstMeshIdx = groupHead[gIdx];

            // Optional fastener / micro-detail culling before shell building
            if (minDiagMeters > 0.0 && IsTinyElement(doc.Meshes, firstMeshIdx, nextMeshInElem, scaleToMeters, minDiagMeters))
            {
                scene.SkippedFasteners++;
                continue;
            }

            meshEntries.Clear();
            for (int mIdx = firstMeshIdx; mIdx != -1; mIdx = nextMeshInElem[mIdx])
            {
                var mesh = doc.Meshes[mIdx];
                var decomp = CoordinateNormalizer.Decompose(mesh.Transform, scaleToMeters, options.ConvertZUpToYUp);
                if (importedScales is not null)
                    decomp = importedScales.Resolve(mesh, decomp);
                uint shellIdx;

                if (decomp.HasShear)
                {
                    var baked = BuildBakedWorldShell(mesh, scaleToMeters, options.ConvertZUpToYUp, originX, originY, originZ, scratch);
                    if (baked is null) continue;
                    shellIdx = (uint)scene.Shells.Count;
                    scene.Shells.Add(baked);
                    decomp = new DecomposedTransform(originX, originY, originZ, 1, 0, 0, 0, 1, 0, 1, 1, 1, false, false);
                }
                else if (!TryGetOrCreateShell(mesh, decomp, options.AdaptiveRoundSegments, scene.Shells, shellCache, scratch, out shellIdx))
                {
                    continue;
                }

                var matData = ResolveMaterial(mesh, mesh.Node?.Element ?? ownerNode);
                if (!materialCache.TryGetValue(matData, out uint matIdx))
                {
                    matIdx = (uint)scene.Materials.Count;
                    materialCache.Add(matData, matIdx);
                    scene.Materials.Add(matData);
                }

                meshEntries.Add((mesh, decomp, shellIdx, matIdx));
            }

            if (meshEntries.Count == 0)
            {
                continue;
            }

            uint elemLocalId = checked(nextLocalId++);
            uint elemItemIndex = (uint)scene.Elements.Count;

            string elemName = ResolveElementName(ownerNode, meshEntries[0].Mesh, elemLocalId);
            string elemCategory = ResolveCategory(ownerNode);
            string partitionName = ResolvePartitionName(ownerNode, scene.SourceFileName);
            string? guid = ownerNode?.IfcGlobalId
                ?? ownerNode?.SourceIfcGlobalId
                ?? ownerNode?.ElementGuid?.ToString();

            var first = meshEntries[0].Decomp;
            FragTransformData globalTransform;

            float eMinX = float.PositiveInfinity, eMinY = float.PositiveInfinity, eMinZ = float.PositiveInfinity;
            float eMaxX = float.NegativeInfinity, eMaxY = float.NegativeInfinity, eMaxZ = float.NegativeInfinity;

            if (meshEntries.Count == 1)
            {
                globalTransform = new FragTransformData(
                    CoordinateNormalizer.RoundTo(first.PosX - originX, 1e5),
                    CoordinateNormalizer.RoundTo(first.PosY - originY, 1e5),
                    CoordinateNormalizer.RoundTo(first.PosZ - originZ, 1e5),
                    first.DirXX, first.DirXY, first.DirXZ,
                    first.DirYX, first.DirYY, first.DirYZ);

                var sh = scene.Shells[(int)meshEntries[0].ShellIdx];
                AccumulateTransformedBox(sh, globalTransform, FragTransformData.Identity,
                    ref eMinX, ref eMinY, ref eMinZ, ref eMaxX, ref eMaxY, ref eMaxZ);

                scene.Samples.Add(new FragSampleData(elemItemIndex, meshEntries[0].MatIdx, meshEntries[0].ShellIdx, 0));
            }
            else
            {
                double anchorX = first.PosX;
                double anchorY = first.PosY;
                double anchorZ = first.PosZ;
                globalTransform = new FragTransformData(
                    CoordinateNormalizer.RoundTo(anchorX - originX, 1e5),
                    CoordinateNormalizer.RoundTo(anchorY - originY, 1e5),
                    CoordinateNormalizer.RoundTo(anchorZ - originZ, 1e5),
                    1, 0, 0,
                    0, 1, 0);

                foreach (var entry in meshEntries)
                {
                    var lt = new FragTransformData(
                        CoordinateNormalizer.RoundTo(entry.Decomp.PosX - anchorX, 1e5),
                        CoordinateNormalizer.RoundTo(entry.Decomp.PosY - anchorY, 1e5),
                        CoordinateNormalizer.RoundTo(entry.Decomp.PosZ - anchorZ, 1e5),
                        entry.Decomp.DirXX, entry.Decomp.DirXY, entry.Decomp.DirXZ,
                        entry.Decomp.DirYX, entry.Decomp.DirYY, entry.Decomp.DirYZ);

                    if (!localTransformCache.TryGetValue(lt, out uint ltIdx))
                    {
                        ltIdx = (uint)scene.LocalTransforms.Count;
                        localTransformCache.Add(lt, ltIdx);
                        scene.LocalTransforms.Add(lt);
                    }

                    var sh = scene.Shells[(int)entry.ShellIdx];
                    AccumulateTransformedBox(sh, globalTransform, lt,
                        ref eMinX, ref eMinY, ref eMinZ, ref eMaxX, ref eMaxY, ref eMaxZ);

                    scene.Samples.Add(new FragSampleData(elemItemIndex, entry.MatIdx, entry.ShellIdx, ltIdx));
                }
            }

            float wMinX = float.IsFinite(eMinX) ? eMinX : 0f;
            float wMinY = float.IsFinite(eMinY) ? eMinY : 0f;
            float wMinZ = float.IsFinite(eMinZ) ? eMinZ : 0f;
            float wMaxX = float.IsFinite(eMaxX) ? eMaxX : 0f;
            float wMaxY = float.IsFinite(eMaxY) ? eMaxY : 0f;
            float wMaxZ = float.IsFinite(eMaxZ) ? eMaxZ : 0f;

            ComputePhysicalDimensions(meshEntries, scene.Shells,
                wMaxX - wMinX, wMaxY - wMinY, wMaxZ - wMinZ,
                out float physLen, out float physWid, out float physHgt);

            var elem = new ElementItem
            {
                LocalId = elemLocalId,
                Name = elemName,
                Category = elemCategory,
                PartitionName = partitionName,
                Guid = guid,
                GlobalTransform = globalTransform,
                MinX = wMinX,
                MinY = wMinY,
                MinZ = wMinZ,
                MaxX = wMaxX,
                MaxY = wMaxY,
                MaxZ = wMaxZ,
                PhysicalLengthM = physLen,
                PhysicalWidthM = physWid,
                PhysicalHeightM = physHgt,
            };

            scene.Elements.Add(elem);
            elementNodeMap.Add((elem, ownerNode));
        }

        scene.MaxLocalId = nextLocalId;

        // 4. Project Navisworks properties and/or physical Dimensions (Length/Width/Height)
        PropertyProjector.Project(
            scene,
            elementNodeMap,
            options.IncludeProperties && !options.GeometryOnly,
            options.IncludeDimensions,
            options.CancellationToken);

        return scene;
    }

    private static void ComputePhysicalDimensions(
        List<(NwcMesh Mesh, DecomposedTransform Decomp, uint ShellIdx, uint MatIdx)> meshEntries,
        List<ShellData> shells,
        float worldDx,
        float worldDy,
        float worldDz,
        out float lengthM,
        out float widthM,
        out float heightM)
    {
        if (meshEntries.Count == 1)
        {
            var (mesh, decomp, shellIdx, _) = meshEntries[0];
            if (mesh.RoundGeometry is { IsDisk: false, Radius: > 0 } round)
            {
                double dx = (round.End.X - round.Start.X) * decomp.ScaleX;
                double dy = (round.End.Y - round.Start.Y) * decomp.ScaleY;
                double dz = (round.End.Z - round.Start.Z) * decomp.ScaleZ;
                double cylLen = Math.Sqrt(dx * dx + dy * dy + dz * dz);
                double avgScale = (Math.Abs(decomp.ScaleX) + Math.Abs(decomp.ScaleY) + Math.Abs(decomp.ScaleZ)) / 3.0;
                double diam = 2.0 * round.Radius * avgScale;
                lengthM = (float)Math.Max(cylLen, diam);
                widthM = (float)diam;
                heightM = (float)diam;
                return;
            }

            var sh = shells[(int)shellIdx];
            SortDims(sh.MaxX - sh.MinX, sh.MaxY - sh.MinY, sh.MaxZ - sh.MinZ, out lengthM, out widthM, out heightM);
            return;
        }

        SortDims(worldDx, worldDy, worldDz, out lengthM, out widthM, out heightM);
    }

    private static void SortDims(float a, float b, float c, out float longest, out float middle, out float shortest)
    {
        float x = Math.Abs(a), y = Math.Abs(b), z = Math.Abs(c);
        if (x < y) (x, y) = (y, x);
        if (x < z) (x, z) = (z, x);
        if (y < z) (y, z) = (z, y);
        longest = x;
        middle = y;
        shortest = z;
    }

    private static bool TryGetOrCreateShell(
        NwcMesh mesh,
        DecomposedTransform decomp,
        bool adaptiveRoundSegments,
        List<ShellData> shells,
        Dictionary<ShellCacheKey, uint> cache,
        WelderScratch scratch,
        out uint shellIdx)
    {
        if (mesh.GeometryIndex >= 0)
        {
            var cacheKey = CacheKey(mesh, decomp);

            if (cache.TryGetValue(cacheKey, out shellIdx))
            {
                return true;
            }

            var built = BuildShell(mesh, decomp, adaptiveRoundSegments, scratch);
            if (built is null)
            {
                shellIdx = 0;
                return false;
            }

            shellIdx = (uint)shells.Count;
            shells.Add(built);
            cache.Add(cacheKey, shellIdx);
            return true;
        }
        else
        {
            var built = BuildShell(mesh, decomp, adaptiveRoundSegments, scratch);
            if (built is null)
            {
                shellIdx = 0;
                return false;
            }

            shellIdx = (uint)shells.Count;
            shells.Add(built);
            return true;
        }
    }

    private static ShellData? BuildShell(
        NwcMesh mesh,
        DecomposedTransform decomp,
        bool adaptiveRoundSegments,
        WelderScratch scratch)
    {
        if (adaptiveRoundSegments && mesh.RoundGeometry is { Radius: > 0 } round)
        {
            return BuildRoundShellFast(round, decomp.ScaleX, decomp.ScaleY, decomp.ScaleZ, decomp.IsMirrored);
        }

        return BuildWeldedShell(mesh, decomp.ScaleX, decomp.ScaleY, decomp.ScaleZ, decomp.IsMirrored, scratch);
    }

    /// <summary>
    /// Zero-dictionary fast path for parametric cylinders and disks: adaptively picks 6 / 8 / 16 segments
    /// based on world-space radius in meters.
    /// </summary>
    private static ShellData? BuildRoundShellFast(
        NwcRoundGeometry round,
        double sx,
        double sy,
        double sz,
        bool flipWinding)
    {
        double avgScale = (Math.Abs(sx) + Math.Abs(sy) + Math.Abs(sz)) / 3.0;
        double radiusMeters = round.Radius * avgScale;
        int segments = radiusMeters < 0.025 ? 6 : (radiusMeters < 0.25 ? 8 : 16);

        int vertCount = round.IsDisk ? segments + 1 : segments * 2;
        int triCount = round.IsDisk ? segments : segments * 2;

        var points = new Vec3f[vertCount];
        var indices = new uint[triCount * 3];

        float minX = float.PositiveInfinity, minY = float.PositiveInfinity, minZ = float.PositiveInfinity;
        float maxX = float.NegativeInfinity, maxY = float.NegativeInfinity, maxZ = float.NegativeInfinity;

        void SetPoint(int idx, double lx, double ly, double lz)
        {
            float px = (float)(lx * sx);
            float py = (float)(ly * sy);
            float pz = (float)(lz * sz);
            if (px < minX) minX = px;
            if (py < minY) minY = py;
            if (pz < minZ) minZ = pz;
            if (px > maxX) maxX = px;
            if (py > maxY) maxY = py;
            if (pz > maxZ) maxZ = pz;
            points[idx] = new Vec3f(px, py, pz);
        }

        for (int i = 0; i < segments; i++)
        {
            var (sin, cos) = Math.SinCos(Math.Tau * i / segments);
            double ox = (round.U.X * cos + round.V.X * sin) * round.Radius;
            double oy = (round.U.Y * cos + round.V.Y * sin) * round.Radius;
            double oz = (round.U.Z * cos + round.V.Z * sin) * round.Radius;

            SetPoint(i, round.Start.X + ox, round.Start.Y + oy, round.Start.Z + oz);

            uint next = (uint)((i + 1) % segments);
            uint ui = (uint)i;

            if (round.IsDisk)
            {
                uint center = (uint)segments;
                if (flipWinding)
                {
                    indices[3 * i] = center;
                    indices[3 * i + 1] = next;
                    indices[3 * i + 2] = ui;
                }
                else
                {
                    indices[3 * i] = center;
                    indices[3 * i + 1] = ui;
                    indices[3 * i + 2] = next;
                }
            }
            else
            {
                SetPoint(i + segments, round.End.X + ox, round.End.Y + oy, round.End.Z + oz);
                uint uSeg = (uint)segments;
                int c = 6 * i;
                if (flipWinding)
                {
                    indices[c] = ui;
                    indices[c + 1] = ui + uSeg;
                    indices[c + 2] = next;
                    indices[c + 3] = next;
                    indices[c + 4] = ui + uSeg;
                    indices[c + 5] = next + uSeg;
                }
                else
                {
                    indices[c] = ui;
                    indices[c + 1] = next;
                    indices[c + 2] = ui + uSeg;
                    indices[c + 3] = next;
                    indices[c + 4] = next + uSeg;
                    indices[c + 5] = ui + uSeg;
                }
            }
        }

        if (round.IsDisk)
        {
            SetPoint(segments, round.Start.X, round.Start.Y, round.Start.Z);
        }

        if (!float.IsFinite(minX)) return null;

        return new ShellData
        {
            Points = points,
            Indices = indices,
            MinX = minX, MinY = minY, MinZ = minZ,
            MaxX = maxX, MaxY = maxY, MaxZ = maxZ,
        };
    }

    private static ShellData? BuildWeldedShell(
        NwcMesh mesh,
        double sx,
        double sy,
        double sz,
        bool flipWinding,
        WelderScratch scratch)
    {
        var verts = mesh.Vertices;
        var indices = mesh.Indices;
        int vertCount = verts.Count;

        scratch.Clear();
        var pointMap = scratch.PointMap;
        var points = scratch.Points;
        var tris = scratch.Tris;

        float minX = float.PositiveInfinity, minY = float.PositiveInfinity, minZ = float.PositiveInfinity;
        float maxX = float.NegativeInfinity, maxY = float.NegativeInfinity, maxZ = float.NegativeInfinity;

        uint GetPointIdx(int vIdx)
        {
            var v = verts[vIdx];
            double dx = v.X * sx;
            double dy = v.Y * sy;
            double dz = v.Z * sz;
            float px = (float)dx;
            float py = (float)dy;
            float pz = (float)dz;

            if (px < minX) minX = px;
            if (py < minY) minY = py;
            if (pz < minZ) minZ = pz;
            if (px > maxX) maxX = px;
            if (py > maxY) maxY = py;
            if (pz > maxZ) maxZ = pz;

            var key = new PointKey(
                (long)Math.Round(dx * WeldGrid),
                (long)Math.Round(dy * WeldGrid),
                (long)Math.Round(dz * WeldGrid));

            if (pointMap.TryGetValue(key, out uint existing))
            {
                return existing;
            }

            uint idx = (uint)points.Count;
            pointMap.Add(key, idx);
            points.Add(new Vec3f(px, py, pz));
            return idx;
        }

        for (int i = 0; i + 2 < indices.Count; i += 3)
        {
            int a = indices[i];
            int b = indices[i + 1];
            int c = indices[i + 2];
            if ((uint)a >= (uint)vertCount || (uint)b >= (uint)vertCount || (uint)c >= (uint)vertCount)
            {
                continue;
            }

            uint ia = GetPointIdx(a);
            uint ib = GetPointIdx(b);
            uint ic = GetPointIdx(c);
            if (ia == ib || ib == ic || ic == ia)
            {
                continue;
            }

            if (flipWinding)
            {
                tris.Add(ia);
                tris.Add(ic);
                tris.Add(ib);
            }
            else
            {
                tris.Add(ia);
                tris.Add(ib);
                tris.Add(ic);
            }
        }

        if (tris.Count == 0 || points.Count == 0 || !float.IsFinite(minX))
        {
            return null;
        }

        return new ShellData
        {
            Points = [.. points],
            Indices = [.. tris],
            MinX = minX, MinY = minY, MinZ = minZ,
            MaxX = maxX, MaxY = maxY, MaxZ = maxZ,
        };
    }

    private static ShellData? BuildBakedWorldShell(
        NwcMesh mesh,
        double scaleToMeters,
        bool convertZUpToYUp,
        double originX,
        double originY,
        double originZ,
        WelderScratch scratch)
    {
        var worldVerts = mesh.GetWorldVertices();
        var indices = mesh.Indices;
        int vertCount = worldVerts.Count;
        bool flip = mesh.Transform is { Scale: < 0 };

        scratch.Clear();
        var pointMap = scratch.PointMap;
        var points = scratch.Points;
        var tris = scratch.Tris;

        float minX = float.PositiveInfinity, minY = float.PositiveInfinity, minZ = float.PositiveInfinity;
        float maxX = float.NegativeInfinity, maxY = float.NegativeInfinity, maxZ = float.NegativeInfinity;

        uint GetPointIdx(int vIdx)
        {
            var w = worldVerts[vIdx];
            var p = CoordinateNormalizer.ConvertPoint(w.X, w.Y, w.Z, scaleToMeters, convertZUpToYUp);
            double dx = p.X - originX;
            double dy = p.Y - originY;
            double dz = p.Z - originZ;
            float px = (float)dx;
            float py = (float)dy;
            float pz = (float)dz;

            if (px < minX) minX = px;
            if (py < minY) minY = py;
            if (pz < minZ) minZ = pz;
            if (px > maxX) maxX = px;
            if (py > maxY) maxY = py;
            if (pz > maxZ) maxZ = pz;

            var key = new PointKey(
                (long)Math.Round(dx * WeldGrid),
                (long)Math.Round(dy * WeldGrid),
                (long)Math.Round(dz * WeldGrid));

            if (pointMap.TryGetValue(key, out uint existing)) return existing;
            uint idx = (uint)points.Count;
            pointMap.Add(key, idx);
            points.Add(new Vec3f(px, py, pz));
            return idx;
        }

        for (int i = 0; i + 2 < indices.Count; i += 3)
        {
            int a = indices[i];
            int b = indices[i + 1];
            int c = indices[i + 2];
            if ((uint)a >= (uint)vertCount || (uint)b >= (uint)vertCount || (uint)c >= (uint)vertCount) continue;

            uint ia = GetPointIdx(a);
            uint ib = GetPointIdx(b);
            uint ic = GetPointIdx(c);
            if (ia == ib || ib == ic || ic == ia) continue;

            if (flip)
            {
                tris.Add(ia); tris.Add(ic); tris.Add(ib);
            }
            else
            {
                tris.Add(ia); tris.Add(ib); tris.Add(ic);
            }
        }

        if (tris.Count == 0 || points.Count == 0 || !float.IsFinite(minX)) return null;

        return new ShellData
        {
            Points = [.. points],
            Indices = [.. tris],
            MinX = minX, MinY = minY, MinZ = minZ,
            MaxX = maxX, MaxY = maxY, MaxZ = maxZ,
        };
    }

    private static bool IsTinyElement(
        IReadOnlyList<NwcMesh> meshes,
        int firstMeshIdx,
        int[] nextMeshInElem,
        double scaleToMeters,
        double minDiagMeters)
    {
        double minX = double.PositiveInfinity, minY = double.PositiveInfinity, minZ = double.PositiveInfinity;
        double maxX = double.NegativeInfinity, maxY = double.NegativeInfinity, maxZ = double.NegativeInfinity;

        for (int mIdx = firstMeshIdx; mIdx != -1; mIdx = nextMeshInElem[mIdx])
        {
            var bb = meshes[mIdx].GetWorldBoundingBox();
            if (bb.IsEmpty) continue;
            if (bb.Min.X < minX) minX = bb.Min.X;
            if (bb.Min.Y < minY) minY = bb.Min.Y;
            if (bb.Min.Z < minZ) minZ = bb.Min.Z;
            if (bb.Max.X > maxX) maxX = bb.Max.X;
            if (bb.Max.Y > maxY) maxY = bb.Max.Y;
            if (bb.Max.Z > maxZ) maxZ = bb.Max.Z;
        }

        if (!double.IsFinite(minX)) return false;
        double dx = (maxX - minX) * scaleToMeters;
        double dy = (maxY - minY) * scaleToMeters;
        double dz = (maxZ - minZ) * scaleToMeters;
        double diag = Math.Sqrt(dx * dx + dy * dy + dz * dz);
        return diag < minDiagMeters;
    }

    private static void ComputeMedianOriginShift(
        IReadOnlyList<NwcMesh> meshes,
        List<int> groupHead,
        int[] nextMeshInElem,
        double scaleToMeters,
        bool convertZUpToYUp,
        out double originX,
        out double originY,
        out double originZ)
    {
        int groupCount = groupHead.Count;
        int sampleStep = Math.Max(1, groupCount / 32768);
        var xs = new List<double>(Math.Min(groupCount, 32768));
        var ys = new List<double>(Math.Min(groupCount, 32768));
        var zs = new List<double>(Math.Min(groupCount, 32768));

        for (int gIdx = 0; gIdx < groupCount; gIdx += sampleStep)
        {
            var bb = meshes[groupHead[gIdx]].GetWorldBoundingBox();
            if (bb.IsEmpty) continue;
            double cx = (bb.Min.X + bb.Max.X) * 0.5;
            double cy = (bb.Min.Y + bb.Max.Y) * 0.5;
            double cz = (bb.Min.Z + bb.Max.Z) * 0.5;
            var p = CoordinateNormalizer.ConvertPoint(cx, cy, cz, scaleToMeters, convertZUpToYUp);
            if (!double.IsFinite(p.X) || !double.IsFinite(p.Y) || !double.IsFinite(p.Z)) continue;
            xs.Add(p.X);
            ys.Add(p.Y);
            zs.Add(p.Z);
        }

        if (xs.Count == 0)
        {
            originX = originY = originZ = 0;
            return;
        }

        xs.Sort();
        ys.Sort();
        zs.Sort();

        originX = xs[xs.Count / 2];
        originY = ys[Math.Max(0, (int)(ys.Count * 0.02))]; // P2 ground floor, immune to deep survey outliers
        originZ = zs[zs.Count / 2];
    }

    private static void AccumulateTransformedBox(
        ShellData sh,
        in FragTransformData gt,
        in FragTransformData lt,
        ref float minX, ref float minY, ref float minZ,
        ref float maxX, ref float maxY, ref float maxZ)
    {
        double ldzx = lt.DirXY * lt.DirYZ - lt.DirXZ * lt.DirYY;
        double ldzy = lt.DirXZ * lt.DirYX - lt.DirXX * lt.DirYZ;
        double ldzz = lt.DirXX * lt.DirYY - lt.DirXY * lt.DirYX;

        double gdzx = gt.DirXY * gt.DirYZ - gt.DirXZ * gt.DirYY;
        double gdzy = gt.DirXZ * gt.DirYX - gt.DirXX * gt.DirYZ;
        double gdzz = gt.DirXX * gt.DirYY - gt.DirXY * gt.DirYX;

        for (int corner = 0; corner < 8; corner++)
        {
            double sx = (corner & 1) == 0 ? sh.MinX : sh.MaxX;
            double sy = (corner & 2) == 0 ? sh.MinY : sh.MaxY;
            double sz = (corner & 4) == 0 ? sh.MinZ : sh.MaxZ;

            double lx = lt.PosX + sx * lt.DirXX + sy * lt.DirYX + sz * ldzx;
            double ly = lt.PosY + sx * lt.DirXY + sy * lt.DirYY + sz * ldzy;
            double lz = lt.PosZ + sx * lt.DirXZ + sy * lt.DirYZ + sz * ldzz;

            float wx = (float)(gt.PosX + lx * gt.DirXX + ly * gt.DirYX + lz * gdzx);
            float wy = (float)(gt.PosY + lx * gt.DirXY + ly * gt.DirYY + lz * gdzy);
            float wz = (float)(gt.PosZ + lx * gt.DirXZ + ly * gt.DirYZ + lz * gdzz);

            if (wx < minX) minX = wx;
            if (wy < minY) minY = wy;
            if (wz < minZ) minZ = wz;
            if (wx > maxX) maxX = wx;
            if (wy > maxY) maxY = wy;
            if (wz > maxZ) maxZ = wz;
        }
    }

    private static FragMaterialData ResolveMaterial(NwcMesh mesh, NwcNode? ownerNode)
    {
        var mat = mesh.Material ?? ownerNode?.Material;
        if (mat is null)
        {
            return new FragMaterialData(180, 180, 180, 255, RenderedFaces.TWO, Stroke.DEFAULT);
        }

        byte r = (byte)Math.Clamp((int)Math.Round(mat.Color.R * 255.0), 0, 255);
        byte g = (byte)Math.Clamp((int)Math.Round(mat.Color.G * 255.0), 0, 255);
        byte b = (byte)Math.Clamp((int)Math.Round(mat.Color.B * 255.0), 0, 255);
        byte a = (byte)Math.Clamp((int)Math.Round(mat.Color.A * 255.0), 0, 255);
        if (a == 0) a = 255;

        // Avoid pitch-black WebGL voids when Navisworks stores diffuse=(0,0,0) for bitmap-textured or unlit CAD materials
        if (r < 10 && g < 10 && b < 10)
        {
            if (mat.DiffuseTexture is not null)
            {
                r = 135; g = 140; b = 145;
            }
            else
            {
                r = 38; g = 42; b = 48;
            }
        }

        return new FragMaterialData(
            r, g, b, a,
            mat.DoubleSided ? RenderedFaces.TWO : RenderedFaces.ONE,
            Stroke.DEFAULT);
    }

    private static bool IsNodeOrAncestorHidden(NwcNode? node)
    {
        for (var cur = node; cur is not null; cur = cur.Parent)
        {
            if (cur.IsHidden) return true;
        }
        return false;
    }

    private static string ResolveElementName(NwcNode? node, NwcMesh firstMesh, uint localId)
    {
        if (!string.IsNullOrWhiteSpace(node?.Name)) return node.Name;
        if (!string.IsNullOrWhiteSpace(firstMesh.Name)) return firstMesh.Name;
        return $"Element_{localId}";
    }

    // A partition may be the only native element for an entire IFC import.
    // Group by occurrence (node reference), never by display name or shared type.
    internal static NwcNode ResolveOwner(NwcNode leaf)
    {
        var owner = leaf.Element ?? leaf;
        if (owner.Class != "LcOaPartition") return owner;
        for (var node = leaf; node is not null && node != owner; node = node.Parent)
        {
            if (node.Class == "LcOaPartition") break;
            if (node.SourceIfcGlobalId is not null) return node;
        }
        return owner;
    }

    private static string ResolveCategory(NwcNode? node)
    {
        if (node is null) return "NWC_MESH";
        for (var cur = node; cur is not null; cur = cur.Parent)
        {
            if (!string.IsNullOrWhiteSpace(cur.Class)
                && !cur.Class.Equals("LcOaNode", StringComparison.OrdinalIgnoreCase)
                && !cur.Class.Equals("LcOaPartition", StringComparison.OrdinalIgnoreCase))
            {
                return cur.Class.ToUpperInvariant();
            }
        }
        return string.IsNullOrWhiteSpace(node.Class) ? "NWC_ELEMENT" : node.Class.ToUpperInvariant();
    }

    private static string ResolvePartitionName(NwcNode? node, string fallbackFileName)
    {
        for (var cur = node; cur is not null; cur = cur.Parent)
        {
            if (cur.Class.Equals("LcOaPartition", StringComparison.OrdinalIgnoreCase)
                && !string.IsNullOrWhiteSpace(cur.Name))
            {
                return cur.Name;
            }
        }
        return Path.GetFileNameWithoutExtension(fallbackFileName);
    }
}
