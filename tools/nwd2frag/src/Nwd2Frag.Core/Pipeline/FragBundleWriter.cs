using System.Globalization;
using System.IO.Compression;
using System.Text;
using System.Text.Json;
using Google.FlatBuffers;
using Nwd2Frag.Core.Model;

namespace Nwd2Frag.Core.Pipeline;

public static class FragBundleWriter
{
    private const int UShortMaxPoints = 65000;

    public static void WriteSingleFrag(
        NormalizedScene scene,
        string outputPath,
        CompileOptions options,
        CompileResult result)
    {
        var allIndices = new List<int>(scene.Elements.Count);
        for (int i = 0; i < scene.Elements.Count; i++) allIndices.Add(i);

        var samplesByElement = BuildSamplesByElement(scene);
        var bucket = new ChunkBucket
        {
            Id = "model",
            Name = Path.GetFileNameWithoutExtension(scene.SourceFileName),
            ElevationM = 0.0,
        };
        bucket.ElementIndices.AddRange(allIndices);

        string? dir = Path.GetDirectoryName(outputPath);
        if (!string.IsNullOrEmpty(dir)) Directory.CreateDirectory(dir);

        var (summary, relCount) = PackChunkToFile(
            scene,
            bucket,
            samplesByElement,
            outputPath,
            Path.GetFileName(outputPath),
            0,
            options.ZlibLevel,
            options.CancellationToken);

        result.OutputPath = outputPath;
        result.RawFlatBufferBytes = summary.UncompressedBytes;
        result.CompressedFragBytes = summary.CompressedBytes;
        result.RelationsCount = relCount;
    }

    public static void WriteBundle(
        NormalizedScene scene,
        SplitMode effectiveMode,
        string bundleDir,
        CompileOptions options,
        CompileResult result)
    {
        Directory.CreateDirectory(bundleDir);
        var samplesByElement = BuildSamplesByElement(scene);
        var buckets = ChunkPartitioner.Partition(scene, effectiveMode, samplesByElement);

        int totalChunks = buckets.Count;
        var summaries = new ChunkSummary[totalChunks];
        var relCounts = new uint[totalChunks];

        long totalTris = 0;
        for (int i = 0; i < scene.Samples.Count; i++)
        {
            totalTris += scene.Shells[(int)scene.Samples[i].RepresentationIndex].TriangleCount;
        }

        // For large models (>1M triangles), pack sequentially so only one FlatBufferBuilder is in RAM at a time.
        int maxDegree = totalTris > 1_000_000
            ? 1
            : Math.Clamp(options.MaxParallelChunks, 1, Math.Max(1, Math.Min(3, totalChunks)));

        if (maxDegree == 1)
        {
            for (int ci = 0; ci < totalChunks; ci++)
            {
                var bucket = buckets[ci];
                string chunkFile = $"{ci:D2}_{SanitizeFilename(bucket.Name)}.frag";
                string chunkPath = Path.Combine(bundleDir, chunkFile);

                options.OnProgress?.Invoke(4, 5,
                    $"Packing chunk [{ci + 1}/{totalChunks}] {bucket.Name} ({bucket.ElementIndices.Count} elements)...");

                var (summary, relCount) = PackChunkToFile(
                    scene,
                    bucket,
                    samplesByElement,
                    chunkPath,
                    chunkFile,
                    ci,
                    options.ZlibLevel,
                    options.CancellationToken);

                summaries[ci] = summary;
                relCounts[ci] = relCount;
            }
        }
        else
        {
            var parallelOpts = new ParallelOptions
            {
                MaxDegreeOfParallelism = maxDegree,
                CancellationToken = options.CancellationToken,
            };

            Parallel.For(0, totalChunks, parallelOpts, ci =>
            {
                var bucket = buckets[ci];
                string chunkFile = $"{ci:D2}_{SanitizeFilename(bucket.Name)}.frag";
                string chunkPath = Path.Combine(bundleDir, chunkFile);

                options.OnProgress?.Invoke(4, 5,
                    $"Packing chunk [{ci + 1}/{totalChunks}] {bucket.Name} ({bucket.ElementIndices.Count} elements)...");

                var (summary, relCount) = PackChunkToFile(
                    scene,
                    bucket,
                    samplesByElement,
                    chunkPath,
                    chunkFile,
                    ci,
                    options.ZlibLevel,
                    options.CancellationToken);

                summaries[ci] = summary;
                relCounts[ci] = relCount;
            });
        }

        for (int ci = 0; ci < totalChunks; ci++)
        {
            result.RawFlatBufferBytes += summaries[ci].UncompressedBytes;
            result.CompressedFragBytes += summaries[ci].CompressedBytes;
            result.RelationsCount += relCounts[ci];
            result.Chunks.Add(summaries[ci]);
        }

        string manifestPath = Path.Combine(bundleDir, "manifest.json");
        WriteManifest(manifestPath, scene, effectiveMode, result);
        result.ManifestPath = manifestPath;
        result.OutputPath = bundleDir;
    }

    internal static (ChunkSummary Summary, uint RelCount) PackChunkToFile(
        NormalizedScene scene,
        ChunkBucket bucket,
        List<int>[] samplesByElement,
        string outputPath,
        string fileName,
        int chunkIndex,
        int zlibLevel,
        CancellationToken cancellationToken,
        bool compactTriangles = false, bool deltaTriangles = false, bool brotliTriangles = false)
    {
        cancellationToken.ThrowIfCancellationRequested();

        // Remap chunk-local arrays
        var cMeshesItems = new List<uint>(bucket.ElementIndices.Count);
        var cGlobalTransforms = new List<FragTransformData>(bucket.ElementIndices.Count);
        var cGlobalTransformIds = new List<uint>(bucket.ElementIndices.Count);

        var cLocalTransforms = new List<FragTransformData> { scene.LocalTransforms[0] };
        var cLocalTransformIds = new List<uint> { 0 };
        var ltRemap = new Dictionary<uint, uint> { [0] = 0 };

        var cMaterials = new List<FragMaterialData>();
        var cMaterialIds = new List<uint>();
        var matRemap = new Dictionary<uint, uint>();

        var cShellOrigIndices = new List<uint>();
        var cReprIds = new List<uint>();
        var reprRemap = new Dictionary<uint, uint>();

        var cSamples = new List<FragSampleData>();
        var cSampleIds = new List<uint>();

        var cLocalIds = new List<uint>(bucket.ElementIndices.Count);
        var cCategories = new List<string>(bucket.ElementIndices.Count);
        var cGuids = new List<string>();
        var cGuidsItems = new List<uint>();
        var cOwnerIds = new HashSet<uint>();
        var cElementAttrs = new Dictionary<uint, List<string>>();

        float cMinX = float.PositiveInfinity, cMinY = float.PositiveInfinity, cMinZ = float.PositiveInfinity;
        float cMaxX = float.NegativeInfinity, cMaxY = float.NegativeInfinity, cMaxZ = float.NegativeInfinity;

        foreach (int origElemIdx in bucket.ElementIndices)
        {
            var elem = scene.Elements[origElemIdx];
            uint newItemIdx = (uint)cLocalIds.Count;
            cOwnerIds.Add(elem.LocalId);

            cMeshesItems.Add(newItemIdx);
            cGlobalTransforms.Add(elem.GlobalTransform);
            cGlobalTransformIds.Add((uint)origElemIdx);
            cLocalIds.Add(elem.LocalId);
            cCategories.Add(elem.Category);
            cElementAttrs[elem.LocalId] = elem.AttributeEntries;

            if (!string.IsNullOrEmpty(elem.Guid))
            {
                cGuids.Add(elem.Guid);
                cGuidsItems.Add(newItemIdx);
            }

            if (elem.MinX < cMinX) cMinX = elem.MinX;
            if (elem.MinY < cMinY) cMinY = elem.MinY;
            if (elem.MinZ < cMinZ) cMinZ = elem.MinZ;
            if (elem.MaxX > cMaxX) cMaxX = elem.MaxX;
            if (elem.MaxY > cMaxY) cMaxY = elem.MaxY;
            if (elem.MaxZ > cMaxZ) cMaxZ = elem.MaxZ;

            foreach (int si in samplesByElement[origElemIdx])
            {
                var s = scene.Samples[si];

                if (!matRemap.TryGetValue(s.MaterialIndex, out uint newMat))
                {
                    newMat = (uint)cMaterials.Count;
                    matRemap[s.MaterialIndex] = newMat;
                    cMaterials.Add(scene.Materials[(int)s.MaterialIndex]);
                    cMaterialIds.Add(s.MaterialIndex);
                }

                if (!reprRemap.TryGetValue(s.RepresentationIndex, out uint newRepr))
                {
                    newRepr = (uint)cShellOrigIndices.Count;
                    reprRemap[s.RepresentationIndex] = newRepr;
                    cShellOrigIndices.Add(s.RepresentationIndex);
                    cReprIds.Add(s.RepresentationIndex);
                }

                if (!ltRemap.TryGetValue(s.LocalTransformIndex, out uint newLt))
                {
                    newLt = (uint)cLocalTransforms.Count;
                    ltRemap[s.LocalTransformIndex] = newLt;
                    cLocalTransforms.Add(scene.LocalTransforms[(int)s.LocalTransformIndex]);
                    cLocalTransformIds.Add(s.LocalTransformIndex);
                }

                cSamples.Add(new FragSampleData(newItemIdx, newMat, newRepr, newLt));
                cSampleIds.Add((uint)si);
            }
        }

        // Collect property sets & single values referenced by this chunk's elements
        var cRelsMap = new SortedDictionary<uint, Dictionary<string, List<uint>>>();
        var addedPsets = new HashSet<uint>();
        var addedProps = new HashSet<uint>();

        foreach (uint eid in cOwnerIds)
        {
            if (!scene.Relations.TryGetValue(eid, out var relByName)) continue;
            cRelsMap[eid] = relByName;
            if (!relByName.TryGetValue("IsDefinedBy", out var psetIds)) continue;

            foreach (uint psetId in psetIds)
            {
                if (!addedPsets.Add(psetId)) continue;
                cLocalIds.Add(psetId);
                cCategories.Add("IFCPROPERTYSET");

                if (scene.Relations.TryGetValue(psetId, out var pRelByName))
                {
                    cRelsMap[psetId] = pRelByName;
                    if (pRelByName.TryGetValue("HasProperties", out var propIds))
                    {
                        foreach (uint pid in propIds)
                        {
                            if (!addedProps.Add(pid)) continue;
                            cLocalIds.Add(pid);
                            cCategories.Add("IFCPROPERTYSINGLEVALUE");
                        }
                    }
                }
            }
        }

        // Estimate FlatBuffer initial size (capped at 64 MiB)
        long est = 512 * 1024;
        foreach (uint origShellIdx in cShellOrigIndices)
        {
            var sh = scene.Shells[(int)origShellIdx];
            est += sh.Points.Length * 16L + sh.TriangleCount * 28L + 64L;
        }
        est += cSamples.Count * 32L + cLocalIds.Count * 64L + cRelsMap.Count * 64L;
        est = Math.Min(est + est / 6L, 64L * 1024 * 1024);

        var builder = new FlatBufferBuilder((int)est);

        // 1. Build Shells
        List<CompactTriangles.Vector>? vectors = compactTriangles || deltaTriangles || brotliTriangles ? [] : null;
        var shellOffsets = new Offset<Shell>[cShellOrigIndices.Count];
        for (int i = 0; i < cShellOrigIndices.Count; i++)
        {
            var sh = scene.Shells[(int)cShellOrigIndices[i]];
            int triCount = sh.TriangleCount;

            // Points vector (struct vector -> reverse order)
            Shell.StartPointsVector(builder, sh.Points.Length);
            for (int p = sh.Points.Length - 1; p >= 0; p--)
            {
                var pt = sh.Points[p];
                FloatVector.CreateFloatVector(builder, pt.X, pt.Y, pt.Z);
            }
            var pointsOff = builder.EndVector();

            // Face IDs vector (all 0s, matching ifc2frag)
            var faceIds = new ushort[triCount];
            var faceIdsOff = Shell.CreateProfilesFaceIdsVector(builder, faceIds);

            bool isBig = sh.Points.Length > UShortMaxPoints;
            if (isBig)
            {
                var bigProfiles = new Offset<BigShellProfile>[triCount];
                var triBuf = new uint[3];
                for (int t = 0; t < triCount; t++)
                {
                    triBuf[0] = sh.Indices[t * 3];
                    triBuf[1] = sh.Indices[t * 3 + 1];
                    triBuf[2] = sh.Indices[t * 3 + 2];
                    var idxVec = BigShellProfile.CreateIndicesVector(builder, triBuf);
                    bigProfiles[t] = BigShellProfile.CreateBigShellProfile(builder, idxVec);
                }

                var emptyProfiles = Shell.CreateProfilesVector(builder, []);
                var emptyHoles = Shell.CreateHolesVector(builder, []);
                var bigProfilesOff = Shell.CreateBigProfilesVector(builder, bigProfiles);
                if (triCount >= 18) vectors?.Add(new(bigProfilesOff.Value, triCount, 24));
                var emptyBigHoles = Shell.CreateBigHolesVector(builder, []);

                shellOffsets[i] = Shell.CreateShell(
                    builder,
                    emptyProfiles,
                    emptyHoles,
                    pointsOff,
                    bigProfilesOff,
                    emptyBigHoles,
                    ShellType.BIG,
                    faceIdsOff);
            }
            else
            {
                var profiles = new Offset<ShellProfile>[triCount];
                var triBuf = new ushort[3];
                for (int t = 0; t < triCount; t++)
                {
                    triBuf[0] = (ushort)sh.Indices[t * 3];
                    triBuf[1] = (ushort)sh.Indices[t * 3 + 1];
                    triBuf[2] = (ushort)sh.Indices[t * 3 + 2];
                    var idxVec = ShellProfile.CreateIndicesVector(builder, triBuf);
                    profiles[t] = ShellProfile.CreateShellProfile(builder, idxVec);
                }

                var profilesOff = Shell.CreateProfilesVector(builder, profiles);
                if (triCount >= 18) vectors?.Add(new(profilesOff.Value, triCount, 20));
                var emptyHoles = Shell.CreateHolesVector(builder, []);
                var emptyBigProfiles = Shell.CreateBigProfilesVector(builder, []);
                var emptyBigHoles = Shell.CreateBigHolesVector(builder, []);

                shellOffsets[i] = Shell.CreateShell(
                    builder,
                    profilesOff,
                    emptyHoles,
                    pointsOff,
                    emptyBigProfiles,
                    emptyBigHoles,
                    ShellType.NONE,
                    faceIdsOff);
            }
        }

        // 2. Build Meshes table vectors
        var meshesItemsOff = Meshes.CreateMeshesItemsVector(builder, [.. cMeshesItems]);

        Meshes.StartSamplesVector(builder, cSamples.Count);
        for (int i = cSamples.Count - 1; i >= 0; i--)
        {
            var s = cSamples[i];
            Sample.CreateSample(builder, s.ItemIndex, s.MaterialIndex, s.RepresentationIndex, s.LocalTransformIndex);
        }
        var samplesOff = builder.EndVector();

        Meshes.StartRepresentationsVector(builder, cShellOrigIndices.Count);
        for (int i = cShellOrigIndices.Count - 1; i >= 0; i--)
        {
            var sh = scene.Shells[(int)cShellOrigIndices[i]];
            Representation.CreateRepresentation(
                builder,
                (uint)i,
                sh.MinX, sh.MinY, sh.MinZ,
                sh.MaxX, sh.MaxY, sh.MaxZ,
                RepresentationClass.SHELL);
        }
        var reprsOff = builder.EndVector();

        Meshes.StartMaterialsVector(builder, cMaterials.Count);
        for (int i = cMaterials.Count - 1; i >= 0; i--)
        {
            var m = cMaterials[i];
            Material.CreateMaterial(builder, m.R, m.G, m.B, m.A, m.RenderedFaces, m.Stroke);
        }
        var matsOff = builder.EndVector();

        var emptyCircleExtOff = Meshes.CreateCircleExtrusionsVector(builder, []);
        var shellsVecOff = Meshes.CreateShellsVector(builder, shellOffsets);

        Meshes.StartLocalTransformsVector(builder, cLocalTransforms.Count);
        for (int i = cLocalTransforms.Count - 1; i >= 0; i--)
        {
            var t = cLocalTransforms[i];
            Transform.CreateTransform(builder, t.PosX, t.PosY, t.PosZ, t.DirXX, t.DirXY, t.DirXZ, t.DirYX, t.DirYY, t.DirYZ);
        }
        var localTransOff = builder.EndVector();

        Meshes.StartGlobalTransformsVector(builder, cGlobalTransforms.Count);
        for (int i = cGlobalTransforms.Count - 1; i >= 0; i--)
        {
            var t = cGlobalTransforms[i];
            Transform.CreateTransform(builder, t.PosX, t.PosY, t.PosZ, t.DirXX, t.DirXY, t.DirXZ, t.DirYX, t.DirYY, t.DirYZ);
        }
        var globalTransOff = builder.EndVector();

        var matIdsOff = Meshes.CreateMaterialIdsVector(builder, [.. cMaterialIds]);
        var reprIdsOff = Meshes.CreateRepresentationIdsVector(builder, [.. cReprIds]);
        var sampleIdsOff = Meshes.CreateSampleIdsVector(builder, [.. cSampleIds]);
        var ltIdsOff = Meshes.CreateLocalTransformIdsVector(builder, [.. cLocalTransformIds]);
        var gtIdsOff = Meshes.CreateGlobalTransformIdsVector(builder, [.. cGlobalTransformIds]);

        Meshes.StartMeshes(builder);
        var coords = scene.CoordinationMatrix;
        Meshes.AddCoordinates(builder, Transform.CreateTransform(
            builder,
            coords.PosX, coords.PosY, coords.PosZ,
            coords.DirXX, coords.DirXY, coords.DirXZ,
            coords.DirYX, coords.DirYY, coords.DirYZ));
        Meshes.AddMeshesItems(builder, meshesItemsOff);
        Meshes.AddSamples(builder, samplesOff);
        Meshes.AddRepresentations(builder, reprsOff);
        Meshes.AddMaterials(builder, matsOff);
        Meshes.AddCircleExtrusions(builder, emptyCircleExtOff);
        Meshes.AddShells(builder, shellsVecOff);
        Meshes.AddLocalTransforms(builder, localTransOff);
        Meshes.AddGlobalTransforms(builder, globalTransOff);
        Meshes.AddMaterialIds(builder, matIdsOff);
        Meshes.AddRepresentationIds(builder, reprIdsOff);
        Meshes.AddSampleIds(builder, sampleIdsOff);
        Meshes.AddLocalTransformIds(builder, ltIdsOff);
        Meshes.AddGlobalTransformIds(builder, gtIdsOff);
        var meshesOff = Meshes.EndMeshes(builder);

        // 3. Attributes
        var attrOffsets = new Offset<global::Attribute>[cLocalIds.Count];
        for (int i = 0; i < cLocalIds.Count; i++)
        {
            uint eid = cLocalIds[i];
            List<string>? entries = null;
            if (scene.PropertyItems.TryGetValue(eid, out var propItem))
            {
                entries = propItem.AttributeEntries;
            }
            else if (cElementAttrs.TryGetValue(eid, out var elemEntries))
            {
                entries = elemEntries;
            }

            if (entries is null || entries.Count == 0)
            {
                attrOffsets[i] = global::Attribute.CreateAttribute(
                    builder, global::Attribute.CreateDataVector(builder, []));
            }
            else
            {
                var strOffs = new StringOffset[entries.Count];
                for (int j = 0; j < entries.Count; j++)
                {
                    strOffs[j] = builder.CreateString(entries[j]);
                }
                attrOffsets[i] = global::Attribute.CreateAttribute(
                    builder, global::Attribute.CreateDataVector(builder, strOffs));
            }
        }

        // 4. Relations
        var relOffsets = new List<Offset<Relation>>(cRelsMap.Count);
        var relItems = new List<int>(cRelsMap.Count);
        foreach (var (ownerId, relByName) in cRelsMap)
        {
            var dataOffs = new List<StringOffset>(relByName.Count);
            foreach (var (relName, targets) in relByName)
            {
                if (targets.Count == 0) continue;
                var sb = new StringBuilder();
                sb.Append("[\"").Append(PropertyProjector.JsonEscape(relName)).Append('"');
                foreach (uint tid in targets)
                {
                    sb.Append(',').Append(tid);
                }
                sb.Append(']');
                dataOffs.Add(builder.CreateString(sb.ToString()));
            }
            if (dataOffs.Count > 0)
            {
                relItems.Add((int)ownerId);
                relOffsets.Add(Relation.CreateRelation(builder, Relation.CreateDataVector(builder, [.. dataOffs])));
            }
        }

        // 5. Model root table
        var metaOff = builder.CreateString(
            $"{{\"schema\":\"NWD\",\"compiler\":\"nwd2frag-dotnet\",\"chunk\":\"{PropertyProjector.JsonEscape(bucket.Name)}\"}}");

        var guidStrOffs = new StringOffset[cGuids.Count];
        for (int i = 0; i < cGuids.Count; i++) guidStrOffs[i] = builder.CreateString(cGuids[i]);
        var guidsOff = global::Model.CreateGuidsVector(builder, guidStrOffs);
        var guidsItemsOff = global::Model.CreateGuidsItemsVector(builder, [.. cGuidsItems]);

        var localIdsOff = global::Model.CreateLocalIdsVector(builder, [.. cLocalIds]);

        var catStrOffs = new StringOffset[cCategories.Count];
        for (int i = 0; i < cCategories.Count; i++) catStrOffs[i] = builder.CreateString(cCategories[i]);
        var catsOff = global::Model.CreateCategoriesVector(builder, catStrOffs);

        var attrsVecOff = global::Model.CreateAttributesVector(builder, attrOffsets);
        var relsVecOff = global::Model.CreateRelationsVector(builder, [.. relOffsets]);
        var relItemsOff = global::Model.CreateRelationsItemsVector(builder, [.. relItems]);
        var modelGuidOff = builder.CreateString(MakeDeterministicUuid(scene.MaxLocalId + (uint)chunkIndex + 1));

        var modelOff = global::Model.CreateModel(
            builder,
            metaOff,
            guidsOff,
            guidsItemsOff,
            scene.MaxLocalId,
            localIdsOff,
            catsOff,
            meshesOff,
            attrsVecOff,
            relsVecOff,
            relItemsOff,
            modelGuidOff);

        builder.Finish(modelOff.Value);

        // 6. Zlib-compress FlatBuffer directly to file
        var rawSegment = builder.DataBuffer.ToArraySegment(builder.DataBuffer.Position, builder.Offset);
        ulong rawBytes = (ulong)rawSegment.Count;
        string suffix = brotliTriangles ? ".p7frag" : deltaTriangles ? ".p6frag" : ".p5frag";
        string compactPath = Path.ChangeExtension(outputPath, suffix);
        ulong compBytes;
        if (vectors != null && CompactTriangles.TryWrite(rawSegment.AsSpan(), vectors, compactPath,
            Compression(zlibLevel), cancellationToken, deltaTriangles, brotliTriangles))
        {
            fileName = Path.ChangeExtension(fileName, suffix);
            compBytes = (ulong)new FileInfo(compactPath).Length;
        }
        else compBytes = WriteZlibToFile(rawSegment, outputPath, zlibLevel);

        var summary = new ChunkSummary
        {
            Id = bucket.Id,
            Name = bucket.Name,
            File = fileName,
            ElevationM = bucket.ElevationM is 1e9 or -1e9 ? 0.0 : bucket.ElevationM,
            Elements = (uint)bucket.ElementIndices.Count,
            Shells = (uint)cShellOrigIndices.Count,
            Samples = (uint)cSamples.Count,
            CompressedBytes = compBytes,
            UncompressedBytes = rawBytes,
            MinX = float.IsFinite(cMinX) ? cMinX : 0f,
            MinY = float.IsFinite(cMinY) ? cMinY : 0f,
            MinZ = float.IsFinite(cMinZ) ? cMinZ : 0f,
            MaxX = float.IsFinite(cMaxX) ? cMaxX : 0f,
            MaxY = float.IsFinite(cMaxY) ? cMaxY : 0f,
            MaxZ = float.IsFinite(cMaxZ) ? cMaxZ : 0f,
        };

        return (summary, (uint)relOffsets.Count);
    }

    private static CompressionLevel Compression(int zlibLevel) => zlibLevel <= 1
            ? CompressionLevel.Fastest
            : (zlibLevel >= 8 ? CompressionLevel.SmallestSize : CompressionLevel.Optimal);

    private static ulong WriteZlibToFile(ArraySegment<byte> rawData, string outputPath, int zlibLevel)
    {
        var level = Compression(zlibLevel);
        using var fs = new FileStream(outputPath, FileMode.Create, FileAccess.Write, FileShare.None, 65536);
        using (var zs = new ZLibStream(fs, level, leaveOpen: true))
        {
            zs.Write(rawData.Array!, rawData.Offset, rawData.Count);
        }
        return (ulong)fs.Length;
    }

    internal static void WriteManifest(
        string manifestPath,
        NormalizedScene scene,
        SplitMode effectiveMode,
        CompileResult result)
    {
        string splitModeStr = effectiveMode switch
        {
            SplitMode.Streaming => "streaming",
            SplitMode.SingleBundle => "single",
            SplitMode.Spatial => "spatial",
            SplitMode.ByPartition => "partition",
            _ => "category",
        };

        var c = scene.CoordinationMatrix;
        var sb = new StringBuilder(4096);
        string F(double v) => v.ToString("0.0000", CultureInfo.InvariantCulture);

        sb.AppendLine("{");
        sb.AppendLine("  \"version\": 1,");
        sb.AppendLine("  \"format\": \"fragbundle\",");
        sb.AppendLine($"  \"sourceName\": \"{PropertyProjector.JsonEscape(scene.SourceFileName)}\",");
        sb.AppendLine($"  \"splitMode\": \"{splitModeStr}\",");
        sb.AppendLine("  \"circleSegments\": 12,");
        sb.AppendLine("  \"coordinationMatrix\": {");
        sb.AppendLine($"    \"position\": [{F(c.PosX)}, {F(c.PosY)}, {F(c.PosZ)}],");
        sb.AppendLine($"    \"xDirection\": [{F(c.DirXX)}, {F(c.DirXY)}, {F(c.DirXZ)}],");
        sb.AppendLine($"    \"yDirection\": [{F(c.DirYX)}, {F(c.DirYY)}, {F(c.DirYZ)}]");
        sb.AppendLine("  },");
        sb.AppendLine($"  \"totalElements\": {result.ElementsProcessed},");
        if (result.DimensionQuality is { } quality)
        {
            quality.Validate(result.ElementsProcessed);
            var report = JsonSerializer.Serialize(quality, new JsonSerializerOptions { PropertyNamingPolicy = JsonNamingPolicy.CamelCase });
            sb.AppendLine($"  \"dimensionQuality\": {report},");
        }
        sb.AppendLine($"  \"totalCompressedBytes\": {result.CompressedFragBytes},");
        sb.AppendLine($"  \"totalUncompressedBytes\": {result.RawFlatBufferBytes},");
        sb.AppendLine("  \"chunks\": [");

        for (int i = 0; i < result.Chunks.Count; i++)
        {
            var ch = result.Chunks[i];
            sb.AppendLine("    {");
            sb.AppendLine($"      \"id\": \"{PropertyProjector.JsonEscape(ch.Id)}\",");
            sb.AppendLine($"      \"name\": \"{PropertyProjector.JsonEscape(ch.Name)}\",");
            sb.AppendLine($"      \"file\": \"{PropertyProjector.JsonEscape(ch.File)}\",");
            if (ch.File.EndsWith(".p7frag", StringComparison.Ordinal))
                sb.AppendLine("      \"encoding\": \"P7T1\",");
            else if (ch.File.EndsWith(".p6frag", StringComparison.Ordinal))
                sb.AppendLine("      \"encoding\": \"P6T1\",");
            else if (ch.File.EndsWith(".p5frag", StringComparison.Ordinal))
                sb.AppendLine("      \"encoding\": \"P5T1\",");
            sb.AppendLine($"      \"elevationM\": {F(ch.ElevationM)},");
            sb.AppendLine($"      \"elements\": {ch.Elements},");
            sb.AppendLine($"      \"shells\": {ch.Shells},");
            sb.AppendLine($"      \"samples\": {ch.Samples},");
            sb.AppendLine($"      \"compressedBytes\": {ch.CompressedBytes},");
            sb.AppendLine($"      \"uncompressedBytes\": {ch.UncompressedBytes},");
            sb.AppendLine($"      \"bbox\": {{ \"min\": [{F(ch.MinX)}, {F(ch.MinY)}, {F(ch.MinZ)}], \"max\": [{F(ch.MaxX)}, {F(ch.MaxY)}, {F(ch.MaxZ)}] }}");
            sb.AppendLine(i + 1 < result.Chunks.Count ? "    }," : "    }");
        }

        sb.AppendLine("  ]");
        sb.AppendLine("}");

        File.WriteAllText(manifestPath, sb.ToString(), new UTF8Encoding(encoderShouldEmitUTF8Identifier: false));
    }

    internal static List<int>[] BuildSamplesByElement(NormalizedScene scene)
    {
        var byElem = new List<int>[scene.Elements.Count];
        for (int i = 0; i < byElem.Length; i++) byElem[i] = [];
        for (int si = 0; si < scene.Samples.Count; si++)
        {
            int idx = (int)scene.Samples[si].ItemIndex;
            if ((uint)idx < (uint)byElem.Length) byElem[idx].Add(si);
        }
        return byElem;
    }

    private static string SanitizeFilename(string name)
    {
        var sb = new StringBuilder(name.Length);
        foreach (char c in name)
        {
            if (char.IsLetterOrDigit(c) || c == '_' || c == '-')
            {
                sb.Append(c);
            }
            else if (char.IsWhiteSpace(c) || c == '.' || c == '/')
            {
                sb.Append('_');
            }
        }
        string s = sb.ToString().Trim('_');
        return string.IsNullOrEmpty(s) ? "Chunk" : (s.Length > 48 ? s[..48] : s);
    }

    private static string MakeDeterministicUuid(uint seed)
    {
        uint a = seed * 2654435761u ^ 0xA5A5A5A5u;
        uint b = (seed + 1) * 2246822519u ^ 0x5A5A5A5Au;
        uint c = (seed + 2) * 3266489917u ^ 0x3C3C3C3Cu;
        uint d = (seed + 3) * 668265263u ^ 0xC3C3C3C3u;
        return $"{a:x8}-{(ushort)(b >> 16):x4}-4{(ushort)(b & 0x0FFF):x3}-{(ushort)(0x8000 | (c & 0x3FFF)):x4}-{c >> 16:x4}{d:x8}";
    }
}
