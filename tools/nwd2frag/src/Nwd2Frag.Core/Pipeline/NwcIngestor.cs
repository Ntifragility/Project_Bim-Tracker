using NwcIO;
using NwcIO.Model;

namespace Nwd2Frag.Core.Pipeline;

public static class NwcIngestor
{
    public static NwcDocument Load(CompileOptions options, List<string> warnings)
    {
        options.CancellationToken.ThrowIfCancellationRequested();

        var progress = options.OnProgress is null
            ? null
            : new Progress<NwcProgress>(p =>
            {
                string detail = p.Total > 0 ? $"{p.Phase} ({p.Completed}/{p.Total})" : p.Phase;
                options.OnProgress(1, 5, $"Reading Navisworks file: {detail}");
            });

        if (options.GeometryOnly)
        {
            warnings.Add("Geometry only. Original Navisworks properties and hierarchy are unavailable.");
        }
        var reader = CreateReaderOptions(options, buildSceneTree: !options.GeometryOnly,
            readProperties: options.IncludeProperties && !options.GeometryOnly);
        return NwcDocument.Open(options.InputPath, reader, progress, options.CancellationToken);
    }

    internal static NwcReaderOptions CreateReaderOptions(
        CompileOptions options,
        bool buildSceneTree,
        bool readProperties) => new()
        {
            ReadPropertyRecords = readProperties,
            ReadGuids = buildSceneTree,
            ReadTransforms = true,
            BuildSceneTree = buildSceneTree,
            ReadMeshes = true,
            ReadMaterials = true,
            ReadMaterialsWithoutSceneTree = !buildSceneTree,
            ReadSavedViewpoints = false,
            ReadSelectionSets = false,
            ReadTimeLiner = false,
            KeepStreamCatalog = false,
            LengthUnit = options.UnitOverride,
            MaxDecompressedStreamBytes = options.MaxDecompressedStreamBytes,
            MaxTotalDecompressedBytes = options.MaxTotalDecompressedBytes,
            MaxMeshVertices = options.MaxMeshVertices,
            Strict = false,
        };
}
