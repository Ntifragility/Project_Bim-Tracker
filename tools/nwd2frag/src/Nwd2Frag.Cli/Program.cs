using NwcIO;
using Nwd2Frag.Core;

namespace Nwd2Frag.Cli;

internal static class Program
{
    private static readonly string[] SupportedExts = [".nwd", ".nwc", ".nwf"];

    internal static string? DimensionSummary(DimensionQuality? quality)
    {
        if (quality == null) return null;
        long Total(Func<AxisQuality, uint> count) =>
            (long)count(quality.Length) + count(quality.Width) + count(quality.Height);

        var summary = $"  Dimensions: {Total(a => a.Original):N0} original, " +
            $"{Total(a => a.Calculated):N0} calculated, {Total(a => a.Unavailable):N0} unavailable";
        if (quality.Height.Planar > 0)
        {
            summary += Environment.NewLine +
                $"  Planar elements without measurable height: {quality.Height.Planar:N0}.";
            if (quality.Height.ThicknessHint > 0)
                summary += $" Original thickness fields to review: {quality.Height.ThicknessHint:N0}.";
        }
        long zeros = Total(a => a.OriginalZero);
        if (zeros > 0)
            summary += Environment.NewLine +
                $"  Separate geometry estimates for {Total(a => a.ReviewEstimate):N0} of {zeros:N0} original zeros.";
        return summary;
    }

    [STAThread]
    public static int Main(string[] args)
    {
        if (args is ["--conversion-worker"] && Console.IsInputRedirected)
            return GuardedCompiler.RunWorker();

        var limits = new ResourceLimits();
        if (args.Length == 0)
        {
            return InteractiveRunner.Run();
        }

        if (args[0] is "--help" or "-h")
        {
            PrintUsage();
            return 0;
        }

        var baseOpts = new CompileOptions { InputPath = string.Empty, AdaptiveRoundSegments = false };
        var positional = new List<string>();

        for (int i = 0; i < args.Length; i++)
        {
            string flag = args[i];
            switch (flag)
            {
                case "--max-ram-gb":
                case "--min-free-gb":
                case "--max-output-mb":
                    if (++i >= args.Length || !int.TryParse(args[i], out int value) || value <= 0)
                    {
                        Console.Error.WriteLine($"{flag} requires a positive integer.");
                        return 1;
                    }
                    limits = flag switch
                    {
                        "--max-ram-gb" => limits with { MaxRamGiB = value },
                        "--min-free-gb" => limits with { ReserveGiB = value },
                        _ => limits with { MaxOutputBytes = value * 1048576L },
                    };
                    break;
                case "--brotli-triangles":
                    baseOpts.BrotliTriangles = true;
                    goto case "--delta-triangles";
                case "--delta-triangles":
                    baseOpts.DeltaTriangles = true;
                    goto case "--compact-triangles";
                case "--compact-triangles":
                    baseOpts.CompactTriangles = true;
                    break;
                case "--share-shells":
                    baseOpts.ShareShells = true;
                    break;
                case "--streaming":
                    baseOpts.SplitMode = SplitMode.Streaming;
                    break;
                case "--bundle":
                    baseOpts.SplitMode = SplitMode.AutoBundle;
                    break;
                case "--single":
                    baseOpts.SplitMode = SplitMode.None;
                    break;
                case "--split-spatial":
                    baseOpts.SplitMode = SplitMode.Spatial;
                    break;
                case "--split-by-partition":
                    baseOpts.SplitMode = SplitMode.ByPartition;
                    break;
                case "--split-by-category":
                    baseOpts.SplitMode = SplitMode.ByCategory;
                    break;
                case "--out-dir" when i + 1 < args.Length:
                    baseOpts.OutDir = args[++i];
                    break;
                case "--unit" when i + 1 < args.Length:
                    if (!TryParseUnit(args[++i], out var unit))
                    {
                        Console.Error.WriteLine($"Unknown --unit value '{args[i]}'. Use: meters, feet, mm, cm, inches.");
                        return 1;
                    }
                    baseOpts.UnitOverride = unit;
                    break;
                case "--no-origin":
                    baseOpts.CoordinateToOrigin = false;
                    break;
                case "--no-zup-fix":
                    baseOpts.ConvertZUpToYUp = false;
                    break;
                case "--no-props":
                    Console.Error.WriteLine("--no-props is retired. Run without it to try properties first and confirm any geometry-only retry.");
                    return 1;
                case "--no-dims":
                    baseOpts.IncludeDimensions = false;
                    break;
                case "--include-hidden":
                    baseOpts.IncludeHidden = true;
                    break;
                case "--skip-fasteners":
                    baseOpts.MinElementSizeMm = 20.0;
                    break;
                case "--min-size-mm" when i + 1 < args.Length:
                    if (double.TryParse(args[++i], System.Globalization.CultureInfo.InvariantCulture, out double minMm) && minMm >= 0)
                        baseOpts.MinElementSizeMm = minMm;
                    break;
                case "--adaptive-round":
                    baseOpts.AdaptiveRoundSegments = true;
                    break;
                case "--no-adaptive-round":
                    baseOpts.AdaptiveRoundSegments = false;
                    break;
                case "--fast":
                    baseOpts.ZlibLevel = 1;
                    break;
                case "--zlib-level" when i + 1 < args.Length:
                    baseOpts.ZlibLevel = int.TryParse(args[++i], out int zl) ? Math.Clamp(zl, 1, 9) : 6;
                    break;
                case "--threads" when i + 1 < args.Length:
                    baseOpts.MaxParallelChunks = int.TryParse(args[++i], out int th) ? Math.Clamp(th, 1, 8) : 3;
                    break;
                case "--max-stream-mb" when i + 1 < args.Length:
                    if (long.TryParse(args[++i], out long sm) && sm > 0)
                        baseOpts.MaxDecompressedStreamBytes = sm * 1024L * 1024L;
                    break;
                case "--max-total-mb" when i + 1 < args.Length:
                    if (long.TryParse(args[++i], out long tm) && tm > 0)
                        baseOpts.MaxTotalDecompressedBytes = tm * 1024L * 1024L;
                    break;
                case "--exclude" when i + 1 < args.Length:
                    foreach (var c in SplitCsv(args[++i])) baseOpts.ExcludeCategories.Add(c);
                    break;
                case "--only" when i + 1 < args.Length:
                    foreach (var c in SplitCsv(args[++i])) baseOpts.OnlyCategories.Add(c);
                    break;
                default:
                    if (flag.StartsWith("--", StringComparison.Ordinal))
                    {
                        Console.Error.WriteLine($"Unknown option: {flag}");
                        PrintUsage();
                        return 1;
                    }
                    positional.Add(flag);
                    break;
            }
        }

        if (positional.Count == 0)
        {
            PrintUsage();
            return 1;
        }

        if ((baseOpts.CompactTriangles || baseOpts.ShareShells) && baseOpts.SplitMode != SplitMode.Streaming)
        {
            Console.Error.WriteLine("--compact-triangles, --delta-triangles, --brotli-triangles and --share-shells require --streaming.");
            return 1;
        }

        if (args.Contains("--streaming") && (args.Any(a => a is "--single" or "--bundle" or
            "--split-spatial" or "--split-by-category" or "--split-by-partition") ||
            positional.Any(p => p.EndsWith(".frag", StringComparison.OrdinalIgnoreCase))))
        {
            Console.Error.WriteLine("Streaming produces an owner-batched bundle. Use --out-dir without other split modes.");
            return 1;
        }

        var jobs = new List<(string Input, string Output)>();
        if (positional.Count == 2 && !Directory.Exists(positional[0]) &&
            positional[1].EndsWith(".frag", StringComparison.OrdinalIgnoreCase))
        {
            baseOpts.SplitMode = SplitMode.None;
            jobs.Add((positional[0], positional[1]));
        }
        else
        {
            foreach (var p in positional)
            {
                if (Directory.Exists(p))
                {
                    foreach (var file in Directory.EnumerateFiles(p))
                    {
                        if (SupportedExts.Contains(Path.GetExtension(file).ToLowerInvariant()))
                        {
                            jobs.Add((file, Path.ChangeExtension(file, ".frag")));
                        }
                    }
                }
                else
                {
                    jobs.Add((p, Path.ChangeExtension(p, ".frag")));
                }
            }
        }

        if (jobs.Count == 0)
        {
            Console.Error.WriteLine("ERROR: No .nwd/.nwc/.nwf files found to compile.");
            return 1;
        }

        if (baseOpts.SplitMode == SplitMode.Streaming && jobs.Count > 1 && !string.IsNullOrWhiteSpace(baseOpts.OutDir))
        {
            Console.Error.WriteLine("Use a separate output folder per model. Omit --out-dir for multiple inputs.");
            return 1;
        }

        using var cancellation = new CancellationTokenSource();
        Console.CancelKeyPress += (_, e) =>
        {
            e.Cancel = true;
            cancellation.Cancel();
        };
        int failures = 0;
        for (int i = 0; i < jobs.Count; i++)
        {
            var (inPath, outPath) = jobs[i];
            var runOpts = CloneOptions(baseOpts, inPath, outPath);
            runOpts.CancellationToken = cancellation.Token;
            runOpts.OnProgress = (stage, total, msg) =>
                Console.WriteLine($"  [{stage}/{total}] {msg}");

            try
            {
                if (jobs.Count > 1)
                {
                    Console.WriteLine($"=== File [{i + 1}/{jobs.Count}] ===");
                }
                Console.WriteLine($"Compiling {inPath} ...");
                var res = GuardedCompiler.Compile(runOpts, limits,
                    Console.IsInputRedirected ? null : ConfirmGeometryOnly);

                foreach (var w in res.Warnings)
                {
                    Console.Error.WriteLine($"  WARN: {w}");
                }

                if (res.Chunks.Count > 0)
                {
                    Console.WriteLine($"Compiled chunked bundle: {res.ManifestPath}");
                    Console.WriteLine($"  Chunks:      {res.Chunks.Count}");
                    Console.WriteLine($"  Elements:    {res.ElementsProcessed}");
                    Console.WriteLine($"  Shells:      {res.UniqueShells} (Samples: {res.SamplesCount})");
                    Console.WriteLine($"  Psets:       {res.PropertySetsCount} (Relations: {res.RelationsCount})");
                    Console.WriteLine($"  Compressed:  {res.CompressedFragBytes / (1024.0 * 1024.0):0.00} MB (from {res.RawFlatBufferBytes / (1024.0 * 1024.0):0.00} MB FB)");
                    Console.WriteLine($"  Time:        {res.ElapsedSeconds:0.00} s");
                }
                else
                {
                    Console.WriteLine($"Compiled {inPath} -> {res.OutputPath}");
                    Console.WriteLine($"  Elements:    {res.ElementsProcessed}");
                    Console.WriteLine($"  Shells:      {res.UniqueShells} (Samples: {res.SamplesCount})");
                    Console.WriteLine($"  Psets:       {res.PropertySetsCount} (Relations: {res.RelationsCount})");
                    Console.WriteLine($"  Compressed:  {res.CompressedFragBytes / (1024.0 * 1024.0):0.00} MB (from {res.RawFlatBufferBytes / (1024.0 * 1024.0):0.00} MB FB)");
                    Console.WriteLine($"  Time:        {res.ElapsedSeconds:0.00} s");
                }
                if (baseOpts.ShareShells)
                    Console.WriteLine($"  Duplicate shells avoided: {res.SharedShells}");
                if (DimensionSummary(res.DimensionQuality) is { } dimensions)
                    Console.WriteLine(dimensions);
            }
            catch (OperationCanceledException)
            {
                Console.Error.WriteLine("Conversion cancelled.");
                return 1;
            }
            catch (Exception ex)
            {
                Console.Error.WriteLine($"ERROR ({inPath}): {ex.Message}");
                failures++;
            }
        }

        return failures == 0 ? 0 : 1;
    }

    private static bool ConfirmGeometryOnly(string question, int? position)
    {
        Console.Error.WriteLine(question);
        if (position is int value)
        {
            string bar = new string('#', value / 250).PadRight(40, '-');
            Console.Error.WriteLine($"Reader position in decoded stream: [{bar}] {value / 100d:F2}%");
        }
        Console.Error.Write("Retry with geometry only? [y/N] ");
        string? answer = Console.ReadLine()?.Trim();
        return string.Equals(answer, "y", StringComparison.OrdinalIgnoreCase) ||
            string.Equals(answer, "yes", StringComparison.OrdinalIgnoreCase);
    }

    private static CompileOptions CloneOptions(CompileOptions src, string inputPath, string outputPath)
    {
        var copy = new CompileOptions
        {
            InputPath = inputPath,
            OutputPath = outputPath,
            OutDir = src.OutDir,
            SplitMode = src.SplitMode,
            CoordinateToOrigin = src.CoordinateToOrigin,
            ConvertZUpToYUp = src.ConvertZUpToYUp,
            IncludeProperties = src.IncludeProperties,
            IncludeDimensions = src.IncludeDimensions,
            IncludeHidden = src.IncludeHidden,
            AdaptiveRoundSegments = src.AdaptiveRoundSegments,
            MinElementSizeMm = src.MinElementSizeMm,
            UnitOverride = src.UnitOverride,
            ZlibLevel = src.ZlibLevel,
            CompactTriangles = src.CompactTriangles,
            DeltaTriangles = src.DeltaTriangles,
            BrotliTriangles = src.BrotliTriangles,
            ShareShells = src.ShareShells,
            MaxParallelChunks = src.MaxParallelChunks,
            MaxDecompressedStreamBytes = src.MaxDecompressedStreamBytes,
            MaxTotalDecompressedBytes = src.MaxTotalDecompressedBytes,
            MaxMeshVertices = src.MaxMeshVertices,
        };
        foreach (var c in src.ExcludeCategories) copy.ExcludeCategories.Add(c);
        foreach (var c in src.OnlyCategories) copy.OnlyCategories.Add(c);
        return copy;
    }

    private static bool TryParseUnit(string raw, out NwcLengthUnit unit)
    {
        switch (raw.Trim().ToLowerInvariant())
        {
            case "m":
            case "meter":
            case "meters":
            case "metre":
            case "metres":
                unit = NwcLengthUnit.Meters;
                return true;
            case "ft":
            case "foot":
            case "feet":
                unit = NwcLengthUnit.Feet;
                return true;
            case "mm":
            case "millimeter":
            case "millimeters":
                unit = NwcLengthUnit.Millimeters;
                return true;
            case "cm":
            case "centimeter":
            case "centimeters":
                unit = NwcLengthUnit.Centimeters;
                return true;
            case "in":
            case "inch":
            case "inches":
                unit = NwcLengthUnit.Inches;
                return true;
            default:
                unit = NwcLengthUnit.Unknown;
                return false;
        }
    }

    private static IEnumerable<string> SplitCsv(string csv)
        => csv.Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries);

    private static void PrintUsage()
    {
        Console.WriteLine("""
            nwd2frag - Native .NET .nwd/.nwc/.nwf -> @thatopen/fragments (.frag / .fragbundle) compiler
            Usage:
              nwd2frag <input.nwd> [output.frag] [options]
              nwd2frag <a.nwd> <b.nwc> ... [options]       (batch files or folders)

            Options:
              --max-ram-gb <N>         Windows worker commit limit in GiB (default: 6)
              --min-free-gb <N>        Reserve on system and output volumes in GiB (default reserve: 10 GB)
              --max-output-mb <N>      Maximum published output per model in MiB (optional)
              --brotli-triangles       Write P7 Brotli chunks (implies delta, streaming only)
              --delta-triangles        Write P6 delta chunks (implies compact, streaming only)
              --compact-triangles      Write P5 chunks for compatible viewers (streaming only)
              --share-shells           Reuse exact meshes across adjacent streaming batches
              --streaming              Experimental owner-batched DbCache bundle
              --bundle                 Output SVF2-Lite .fragbundle/ (auto: 1 chunk <50 MB, spatial >=50 MB) [default]
              --single                 Output a single standalone .frag file
              --split-spatial          Output SVF2-Lite .fragbundle/ (Principal Structure + Spatial X-Z Grid)
              --split-by-partition     Output .fragbundle/ with one .frag per Navisworks LcOaPartition model
              --split-by-category      Output .fragbundle/ grouped by element category/class
              --out-dir <folder>       Custom output directory for .fragbundle/
              --unit <m|ft|mm|cm|in>   Override document length unit
              --no-origin              Disable COORDINATE_TO_ORIGIN shift
              --no-zup-fix             Disable Navisworks Z-up -> Y-up axis conversion
              Hierarchy failures prompt for a geometry-only retry in an interactive terminal only.
              --no-dims                Skip computed physical Dimensions (Length/Width/Height)
              --include-hidden         Include nodes marked IsHidden in Navisworks
              --skip-fasteners         Skip micro-elements < 20 mm (bolts, nuts, washers)
              --min-size-mm <mm>       Custom minimum element diagonal in mm (default: 0)
              --no-adaptive-round      Keep native cylinder/disk tessellation (default)
              --adaptive-round         Opt into reduced 6/8/16 segment tessellation
              --fast                   Use zlib level 1 (faster, slightly larger)
              --zlib-level <1-9>       Set lossless compression (streaming: 1, classic: 6)
              --threads <N>            Max parallel chunk packers (default: 3)
              --max-stream-mb <MB>     Cap for single decompressed Navisworks stream (default: 1024)
              --max-total-mb <MB>      Cap for total decompressed Navisworks streams (default: 4096)
              --exclude <C1,C2,...>    Skip element categories
              --only <C1,C2,...>       Compile only listed element categories
            """);
    }
}
