#if WINDOWS
using Nwd2Frag.Cli;
using Nwd2Frag.Core;
using Xunit;

namespace Nwd2Frag.Tests;

public class DesktopProfileTests
{
    [Theory]
    [InlineData("Auto", SplitMode.AutoBundle, ".fragbundle", false, false, false, false)]
    [InlineData("Partition", SplitMode.ByPartition, ".fragbundle", false, false, false, false)]
    [InlineData("Streaming", SplitMode.Streaming, ".streaming.fragbundle", false, false, false, false)]
    [InlineData("P4", SplitMode.Streaming, ".p4.fragbundle", true, false, false, false)]
    [InlineData("P5", SplitMode.Streaming, ".p5.fragbundle", true, true, false, false)]
    [InlineData("P6", SplitMode.Streaming, ".p6.fragbundle", true, true, true, false)]
    [InlineData("P7", SplitMode.Streaming, ".p7.fragbundle", true, true, true, true)]
    public void ProfilePreservesFullConversion(string key, SplitMode mode, string suffix,
        bool share, bool compact, bool delta, bool brotli)
    {
        var options = DesktopProfile.All.Single(p => p.Key == key).CreateOptions("sample.nwd", true);
        Assert.Equal("sample" + suffix, Path.GetFileName(options.OutDir));
        Assert.Equal(mode, options.SplitMode);
        Assert.Equal(mode == SplitMode.Streaming ? 1 : 9, options.ZlibLevel);
        Assert.Equal((share, compact, delta, brotli), (options.ShareShells, options.CompactTriangles,
            options.DeltaTriangles, options.BrotliTriangles));
        Assert.True(options.IncludeProperties && options.IncludeDimensions);
        Assert.False(options.GeometryOnly || options.AdaptiveRoundSegments);
    }
}
#endif
