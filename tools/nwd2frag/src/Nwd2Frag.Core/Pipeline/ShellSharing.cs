using System.Runtime.InteropServices;
using Nwd2Frag.Core.Model;

namespace Nwd2Frag.Core.Pipeline;

internal static class ShellSharing
{
    // Hashing is only a lookup accelerator. Never infer identity from a hash,
    // point cloud, triangle count or a source geometry ID alone.
    private sealed class ExactShell : IEqualityComparer<ShellData>
    {
        public static readonly ExactShell Instance = new();

        public int GetHashCode(ShellData shell)
        {
            var hash = new HashCode();
            hash.AddBytes(MemoryMarshal.AsBytes(shell.Points.AsSpan()));
            hash.AddBytes(MemoryMarshal.AsBytes(shell.Indices.AsSpan()));
            return hash.ToHashCode();
        }

        public bool Equals(ShellData? a, ShellData? b) => ReferenceEquals(a, b) ||
            a is not null && b is not null &&
            a.MinX == b.MinX && a.MinY == b.MinY && a.MinZ == b.MinZ &&
            a.MaxX == b.MaxX && a.MaxY == b.MaxY && a.MaxZ == b.MaxZ &&
            a.Indices.AsSpan().SequenceEqual(b.Indices) &&
            MemoryMarshal.AsBytes(a.Points.AsSpan()).SequenceEqual(MemoryMarshal.AsBytes(b.Points.AsSpan()));
    }

    // Bound the optional lookahead separately from the existing hard worker cap.
    public static bool Fits(NormalizedScene scene)
    {
        if (scene.Elements.Count > 512 || scene.Samples.Count > 4096 || scene.PropertyItems.Count > 32768)
            return false;
        long estimate = scene.Samples.Count * 128L + scene.PropertyItems.Count * 256L;
        foreach (var shell in scene.Shells)
            estimate += 128L + 16L * shell.Points.Length + 32L * shell.TriangleCount;
        foreach (var property in scene.PropertyItems.Values)
            foreach (var entry in property.AttributeEntries)
                estimate += 4L * entry.Length;
        return estimate <= 16L << 20;
    }

    // Build a candidate map without touching either scene on a miss.
    public static int Join(NormalizedScene left, NormalizedScene right, CancellationToken token)
    {
        if (left.CoordinationMatrix != right.CoordinationMatrix)
            throw new InvalidDataException("Incompatible batch coordinate systems.");
        var index = new Dictionary<ShellData, uint>(left.Shells.Count, ExactShell.Instance);
        for (int i = 0; i < left.Shells.Count; i++)
        {
            token.ThrowIfCancellationRequested();
            index.TryAdd(left.Shells[i], (uint)i);
        }
        var map = new uint[right.Shells.Count];
        int shared = 0;
        for (int i = 0; i < map.Length; i++)
        {
            token.ThrowIfCancellationRequested();
            if (index.TryGetValue(right.Shells[i], out map[i])) shared++;
            else map[i] = checked((uint)(left.Shells.Count + i - shared));
        }
        if (shared == 0) return 0;

        // GeometryBuilder allocated global element and property IDs before this
        // step. Only the four scene-local sample indices need translation.
        checked
        {
            uint firstNew = (uint)left.Shells.Count;
            for (int i = 0; i < map.Length; i++)
                if (map[i] >= firstNew) left.Shells.Add(right.Shells[i]);
            foreach (var sample in right.Samples)
            {
                token.ThrowIfCancellationRequested();
                left.Samples.Add(new(
                    (uint)left.Elements.Count + sample.ItemIndex,
                    (uint)left.Materials.Count + sample.MaterialIndex,
                    map[sample.RepresentationIndex],
                    (uint)left.LocalTransforms.Count + sample.LocalTransformIndex));
            }
            left.Elements.AddRange(right.Elements);
            left.Materials.AddRange(right.Materials);
            left.LocalTransforms.AddRange(right.LocalTransforms);
            foreach (var pair in right.PropertyItems) left.PropertyItems.Add(pair.Key, pair.Value);
            foreach (var pair in right.Relations) left.Relations.Add(pair.Key, pair.Value);
            left.MaxLocalId = right.MaxLocalId;
        }
        return shared;
    }
}
