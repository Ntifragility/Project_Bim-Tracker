using System.Diagnostics;
using System.Text.Json;
using System.Text.Json.Serialization;
using Nwd2Frag.Core;
using Nwd2Frag.Core.Pipeline;
using NwcIO;

namespace Nwd2Frag.Cli;

internal static class GuardedCompiler
{
    private static readonly JsonSerializerOptions Json = new()
    {
        PreferredObjectCreationHandling = JsonObjectCreationHandling.Populate,
    };

    private const int UnitFailure = 4;
    private const int HierarchyFailure = 3;
    private sealed record HierarchyFailureInfo(string Message, int? BasisPoints);
    private sealed class HierarchyException(HierarchyFailureInfo info) : IOException(info.Message)
    {
        public int? BasisPoints => info.BasisPoints;
    }
    private sealed record Request(CompileOptions Options, string Staging, bool GeometryOnly, long WorkerCap);

    private sealed record Update(int Stage, int Total, string Message, CompileResult? Result = null);

    public static CompileResult Compile(CompileOptions options, ResourceLimits limits,
        Func<string, int?, bool>? confirmGeometryOnly = null, Func<NwcLengthUnit?>? chooseUnit = null)
    {
        CompileResult Run(bool geometryOnly)
        {
            try
            {
                return Attempt(options, limits, geometryOnly);
            }
            catch (UnknownLengthUnitException) when (chooseUnit != null && options.UnitOverride == null)
            {
                options.CancellationToken.ThrowIfCancellationRequested();
                options.UnitOverride = chooseUnit() ?? throw new OperationCanceledException("Unit selection cancelled.");
                return Attempt(options, limits, geometryOnly);
            }
        }

        try
        {
            return Run(geometryOnly: false);
        }
        catch (HierarchyException ex) when (confirmGeometryOnly != null)
        {
            options.CancellationToken.ThrowIfCancellationRequested();
            string question = $"{Path.GetFileName(options.InputPath)}\n\n{ex.Message}\n\n" +
                "Retry this file with geometry only?\n\n" +
                "Original Navisworks properties and the model tree will be missing. " +
                "Element grouping, visibility and materials may differ. " +
                "A successful retry replaces matching output files.\n\n" +
                "Choose No to cancel and keep existing output.";
            if (!confirmGeometryOnly(question, ex.BasisPoints))
                throw new OperationCanceledException("Geometry-only retry declined.", ex);

            // The failed worker, job and staging directory have already been disposed.
            return Run(geometryOnly: true);
        }
    }

    private static CompileResult Attempt(CompileOptions options, ResourceLimits limits, bool geometryOnly)
    {
        options.CancellationToken.ThrowIfCancellationRequested();
        using var output = new StagedOutput(options, limits);
        using var job = limits.CreateJob(out long cap);
        options.OnProgress?.Invoke(0, 5, $"Worker memory cap {cap / 1_000_000_000d:F2} GB, disk reserve {limits.ReserveLabel}.");
        string executable = typeof(Program).Assembly == System.Reflection.Assembly.GetEntryAssembly()
            ? Environment.ProcessPath!
            : Path.Combine(AppContext.BaseDirectory, "nwd2frag.exe");
        var start = new ProcessStartInfo(executable)
        {
            UseShellExecute = false,
            RedirectStandardInput = true,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            CreateNoWindow = true,
        };
        if (Path.GetFileNameWithoutExtension(start.FileName).Equals("dotnet", StringComparison.OrdinalIgnoreCase))
            start.ArgumentList.Add(Path.Combine(AppContext.BaseDirectory, "nwd2frag.dll"));
        start.ArgumentList.Add("--conversion-worker");
        using var worker = Process.Start(start) ?? throw new IOException("Could not start conversion worker.");
        try
        {
            ResourceLimits.Attach(job, worker.SafeHandle);
            var stderr = worker.StandardError.ReadToEndAsync();
            var reader = ReadUpdates(worker.StandardOutput, options);
            worker.StandardInput.WriteLine(JsonSerializer.Serialize(new Request(options, output.DirectoryPath, geometryOnly, cap), Json));
            worker.StandardInput.Close();
            while (!worker.WaitForExit(200))
            {
                if (reader.IsFaulted) reader.GetAwaiter().GetResult();
                Check();
            }
            Check();
            string error = stderr.GetAwaiter().GetResult().Trim();
            if (worker.ExitCode == UnitFailure)
                throw new UnknownLengthUnitException(error);
            if (worker.ExitCode == HierarchyFailure)
            {
                var info = JsonSerializer.Deserialize<HierarchyFailureInfo>(error, Json)!;
                if (!geometryOnly && IsHierarchyError(info.Message))
                    throw new HierarchyException(info);
                error = info.Message;
            }
            if (worker.ExitCode != 0)
            {
                string hint = worker.ExitCode == 2
                    ? " Close unused applications and retry. The limit depends on available Windows commit memory."
                    : "";
                throw new IOException($"Conversion stopped (worker exit {worker.ExitCode}, {cap / 1_000_000_000d:F2} GB memory cap). {error}{hint}");
            }

            var result = reader.GetAwaiter().GetResult() ?? throw new IOException("Missing conversion result.");
            options.CancellationToken.ThrowIfCancellationRequested();
            output.Publish(result);
            return result;

            void Check()
            {
                options.CancellationToken.ThrowIfCancellationRequested();
                limits.Check(output.DirectoryPath);
                if (limits.MaxOutputBytes is long max &&
                    new DirectoryInfo(output.DirectoryPath).EnumerateFiles()
                        .Where(f => f.Extension.Equals(".frag", StringComparison.OrdinalIgnoreCase)
                            || f.Extension.Equals(".p5frag", StringComparison.OrdinalIgnoreCase)
                            || f.Extension.Equals(".p6frag", StringComparison.OrdinalIgnoreCase)
                            || f.Extension.Equals(".p7frag", StringComparison.OrdinalIgnoreCase) || f.Name == "manifest.json")
                        .Sum(f => f.Length) > max)
                    throw new IOException($"Output exceeds the configured {max / 1048576.0:F2} MiB limit.");
            }
        }
        finally
        {
            if (!worker.HasExited)
            {
                worker.Kill();
                worker.WaitForExit();
            }
        }
    }

    private static async Task<CompileResult?> ReadUpdates(StreamReader stdout, CompileOptions options)
    {
        CompileResult? result = null;
        while (await stdout.ReadLineAsync().ConfigureAwait(false) is string line)
        {
            var update = JsonSerializer.Deserialize<Update>(line, Json)!;
            if (update.Result != null) result = update.Result;
            else options.OnProgress?.Invoke(update.Stage, update.Total, update.Message);
        }
        return result;
    }

    private static bool IsHierarchyError(string message) =>
        message.StartsWith("LcOpNwdLogicalHierarchy at byte ", StringComparison.OrdinalIgnoreCase) ||
        message.StartsWith("LcOaPartitionProps at byte ", StringComparison.OrdinalIgnoreCase);

    internal static int? StreamPosition(int total, int remaining) =>
        total > 0 && remaining >= 0 && remaining <= total
            ? (int)Math.Round((total - remaining) * 10000d / total)
            : null;

    private static HierarchyFailureInfo DescribeHierarchyError(InvalidDataException error)
    {
        if (error.Data["NwcIO.StreamBytes"] is not int total ||
            error.Data["NwcIO.RemainingBytes"] is not int remaining ||
            error.Data["NwcIO.RequestedBytes"] is not long requested)
            return new(error.Message, null);

        static string Size(long bytes) => FormattableString.Invariant($"{bytes:N0} bytes ({bytes / 1048576d:N2} MiB)");
        int offset = total - remaining;
        string padding = requested <= remaining ? " (plus alignment padding)" : "";
        string message = $"{error.Message}\n\n" +
            $"Decoded stream size: {Size(total)}\n" +
            $"Reader position: {Size(offset)}\n" +
            $"Remaining in stream: {Size(remaining)}\n" +
            $"Interpreted record length: {Size(requested)}{padding}\n\n" +
            "The record does not fit. This may indicate an unsupported layout or damaged data. " +
            "These sizes do not measure lost geometry or required RAM.";
        return new(message, StreamPosition(total, remaining));
    }

    public static int RunWorker()
    {
        try
        {
            var request = JsonSerializer.Deserialize<Request>(Console.ReadLine()!, Json)!;
            var options = request.Options;
            using var process = Process.GetCurrentProcess();
            options.AvailableHeadroom = () =>
            {
                process.Refresh();
                return ResourceLimits.Headroom(request.WorkerCap, process.PrivateMemorySize64);
            };
            options.GeometryOnly = request.GeometryOnly;
            options.IncludeProperties = !request.GeometryOnly;
            if (options.SplitMode == SplitMode.None)
                options.OutputPath = Path.Combine(request.Staging, Path.GetFileName(options.OutputPath));
            else
                options.OutDir = request.Staging;
            options.OnProgress = (stage, total, message) =>
                Console.WriteLine(JsonSerializer.Serialize(new Update(stage, total, message), Json));
            var result = NwdCompiler.Compile(options);
            Console.WriteLine(JsonSerializer.Serialize(new Update(5, 5, "", result), Json));
            return 0;
        }
        catch (InvalidDataException ex) when (IsHierarchyError(ex.Message))
        {
            Console.Error.WriteLine(JsonSerializer.Serialize(DescribeHierarchyError(ex), Json));
            return HierarchyFailure;
        }
        catch (UnknownLengthUnitException ex)
        {
            Console.Error.WriteLine(ex.Message);
            return UnitFailure;
        }
        catch (OutOfMemoryException)
        {
            Console.Error.WriteLine("Insufficient memory for this model within the worker budget.");
            return 2;
        }
        catch (Exception ex)
        {
            Console.Error.WriteLine(ex.Message);
            return 1;
        }
    }
}
