using Nwd2Frag.Core.Model;
using Nwd2Frag.Core.Pipeline;
using Xunit;

namespace Nwd2Frag.Tests;

public class ShellSharingTests
{
    private static NormalizedScene Scene(uint owner, uint[] indices, float max = 1)
    {
        var scene = new NormalizedScene { SourceFileName = "synthetic.nwd", MaxLocalId = owner + 1 };
        scene.Elements.Add(new() { LocalId = owner, Name = "Face", Category = "Face", PartitionName = "" });
        scene.Shells.Add(new() { Points = [new(0,0,0), new(1,0,0), new(0,1,0)], Indices = indices, MaxX = max, MaxY = 1 });
        scene.Materials.Add(new((byte)owner, 0, 0, 255));
        scene.LocalTransforms.Add(FragTransformData.Identity with { PosX = owner });
        scene.Samples.Add(new(0, 0, 0, 1));
        return scene;
    }

    [Fact]
    public void SharedShellKeepsDistinctPlacementMaterialAndOwner()
    {
        var left = Scene(1, [0,1,2]);
        var right = Scene(2, [0,1,2]);
        Assert.Equal(1, ShellSharing.Join(left, right, default));
        Assert.Single(left.Shells);
        Assert.Equal(2, left.Samples.Count);
        var s = left.Samples[1];
        Assert.Equal(2u, left.Elements[(int)s.ItemIndex].LocalId);
        Assert.Equal(2, left.LocalTransforms[(int)s.LocalTransformIndex].PosX);
        Assert.Equal(2, left.Materials[(int)s.MaterialIndex].R);
        Assert.Equal(0u, s.RepresentationIndex);
    }

    [Fact]
    public void InterleavedNovelAndSharedShellsUseTheCorrectIndices()
    {
        var a = Scene(1, [0,1,2]);
        var b = Scene(2, [0,2,1]);
        b.Shells.Add(Scene(3, [0,1,2]).Shells[0]);
        b.Shells.Add(Scene(4, [1,2,0]).Shells[0]);
        b.Samples.Add(new(0, 0, 1, 1));
        b.Samples.Add(new(0, 0, 2, 1));
        var expected = b.Shells.ToArray();
        Assert.Equal(1, ShellSharing.Join(a, b, default));
        Assert.Equal(3, a.Shells.Count);
        for (int i = 0; i < expected.Length; i++)
        {
            var sample = a.Samples[i + 1];
            Assert.Equal(1u, sample.ItemIndex);
            Assert.Equal(expected[i].Indices, a.Shells[(int)sample.RepresentationIndex].Indices);
        }
    }

    [Fact]
    public void CancellationAndOversizedBatchesCannotStartSharing()
    {
        var a = Scene(1, [0,1,2]);
        var b = Scene(2, [0,1,2]);
        Assert.Throws<OperationCanceledException>(() => ShellSharing.Join(a, b, new CancellationToken(true)));
        Assert.Single(a.Elements);
        b.Samples.AddRange(Enumerable.Repeat(b.Samples[0], 4096));
        Assert.False(ShellSharing.Fits(b));
    }

    [Fact]
    public void DistinctGeometryDoesNotJoin()
    {
        var a = Scene(1, [0,1,2]);
        var b = Scene(2, [0,1,2]);
        b.Shells[0].Points[0] = new(0,0,0.000001f);
        Assert.Equal(0, ShellSharing.Join(a, b, default));
        Assert.Equal(0, ShellSharing.Join(a, Scene(2, [0,2,1]), default));
        Assert.Equal(0, ShellSharing.Join(a, Scene(2, [0,1,2], 2), default));
        Assert.Single(a.Elements);
        Assert.Single(a.Samples);
    }
}
