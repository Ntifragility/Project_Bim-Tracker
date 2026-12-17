using Nwd2Frag.Core;

namespace Nwd2Frag.Cli;

// Keep all incomplete files private to one invocation, on the destination volume.
internal sealed class StagedOutput : IDisposable
{
    private readonly string destination;
    private readonly string staging;
    private readonly bool single;
    private bool retainBackup;

    public StagedOutput(CompileOptions options, ResourceLimits limits)
    {
        single = options.SplitMode == SplitMode.None;
        destination = Path.GetFullPath(single ? options.OutputPath :
            string.IsNullOrWhiteSpace(options.OutDir)
                ? Path.ChangeExtension(options.InputPath, options.SplitMode == SplitMode.Streaming ? ".streaming.fragbundle" : ".fragbundle")
                : options.OutDir);
        var parent = !single && Directory.Exists(destination)
            ? destination : Path.GetDirectoryName(destination) ?? throw new IOException("Invalid output path.");
        var existing = new DirectoryInfo(parent);
        while (!existing.Exists)
            existing = existing.Parent ?? throw new IOException("Output volume unavailable.");
        limits.Check(existing.FullName);
        staging = Path.Combine(parent, ".nwd2frag-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(staging);
    }

    public string DirectoryPath => staging;

    public void Publish(CompileResult result)
    {
        if (result.ElementsProcessed == 0)
            throw new InvalidDataException("No elements were converted. Existing output was left unchanged.");

        if (single)
            File.Move(result.OutputPath, destination, overwrite: true);
        else
        {
            if (!Directory.Exists(destination)) Directory.Move(staging, destination);
            else MergeBundle(result);
            result.ManifestPath = Path.Combine(destination, "manifest.json");
        }
        result.OutputPath = destination;
    }

    private void MergeBundle(CompileResult result)
    {
        // --out-dir can contain unrelated files. Replace only generated names, manifest last.
        string backup = Path.Combine(staging, "backup");
        Directory.CreateDirectory(backup);
        var changes = new Stack<(string Target, string? Original)>();
        try
        {
            foreach (var name in result.Chunks.Select(c => c.File).Append("manifest.json"))
            {
                string target = Path.Combine(destination, name);
                string? original = File.Exists(target) ? Path.Combine(backup, name) : null;
                if (original != null) File.Move(target, original);
                changes.Push((target, original));
                File.Move(Path.Combine(staging, name), target);
            }
        }
        catch
        {
            retainBackup = true;
            try
            {
                foreach (var (target, original) in changes)
                {
                    if (original != null) File.Move(original, target, overwrite: true);
                    else File.Delete(target);
                }
            }
            catch (IOException ex)
            {
                throw new IOException($"Could not finish restoring output. Recovery files remain at {backup}.", ex);
            }
            retainBackup = false;
            throw;
        }
    }

    public void Dispose()
    {
        if (!retainBackup && Directory.Exists(staging)) Directory.Delete(staging, recursive: true);
    }
}
