using NwcIO.Internal.Container;
using NwcIO.Internal.Parsing;
using Xunit;

namespace NwcIO.Tests;

public sealed class AdaptiveChunkTests
{
    [Fact]
    public void CacheReusesOnlyMatchingChunksAndHonorsBudgetCuts()
    {
        var chunks = Enumerable.Range(0, 3).Select(i => new LcRawStream
        {
            Index = i,
            SectionIndex = 0,
            FileOffset = i,
            CompressedLength = 1,
            GapBefore = 0,
            ReadPayload = () => ValueTask.FromResult(new byte[] { (byte)i }),
        }).ToArray();
        var index = new GeometryRecordIndex(chunks, default);
        index.SetBudget(1);
        foreach (int id in new[] { 0, 1, 0, 2, 1 })
            Assert.Equal((byte)id, Assert.Single(index.Chunk(id)));
        Assert.Equal(1, index.Hits);
        Assert.Equal(4, index.Loads);
        index.SetBudget(0);
        Assert.Equal((byte)2, Assert.Single(index.Chunk(2)));
        Assert.Equal(5, index.Loads);
    }
}
