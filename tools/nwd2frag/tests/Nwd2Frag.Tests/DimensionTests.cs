using System.Text.Json;
using NwcIO;
using NwcIO.Model;
using Nwd2Frag.Core;
using Nwd2Frag.Core.Model;
using Nwd2Frag.Core.Pipeline;
using Xunit;

namespace Nwd2Frag.Tests;

public class DimensionTests
{
    [Theory]
    [InlineData("Longitud", "Length")]
    [InlineData("Width", "Width")]
    [InlineData("Altura", "Height")]
    public void OriginalMeasurementSuppressesOnlyItsOwnAxis(string original, string axis)
    {
        var node = new NwcNode { Id = 1, Class = "Part", Name = "Part" };
        node.Properties.Add(new NwcPropertyRecord
        {
            FirstInt = 1, Tag = 52, Class = "Data", Name = original, ValueType = 4, Value = "17.000 mm",
        });
        var scene = new NormalizedScene { SourceFileName = "test.nwd", MaxLocalId = 2 };
        var item = new ElementItem
        {
            LocalId = 1, Name = "Part", PartitionName = "", Category = "Part",
            PhysicalLengthM = 1.0000123f, PhysicalWidthM = 0.0004f, PhysicalHeightM = 0.00000012f,
        };
        PropertyProjector.Project(scene, [(item, node)], true, true, default);
        var sets = scene.Relations[1]["IsDefinedBy"];
        Assert.Equal(2, sets.Count);
        var source = Assert.Single(scene.Relations[sets[0]]["HasProperties"]);
        Assert.Contains("[\"NominalValue\",\"17.000 mm\",\"IFCTEXT\"]", scene.PropertyItems[source].AttributeEntries);
        var computed = scene.Relations[sets[1]]["HasProperties"].Select(id =>
            scene.PropertyItems[id].AttributeEntries.Select(s => JsonSerializer.Deserialize<string[]>(s)!).ToArray())
            .ToDictionary(entries => entries[0][1], entries => float.Parse(entries[1][1], System.Globalization.CultureInfo.InvariantCulture));
        var expected = new Dictionary<string, float>
        {
            ["Length"] = item.PhysicalLengthM, ["Width"] = item.PhysicalWidthM, ["Height"] = item.PhysicalHeightM,
        };
        expected.Remove(axis);
        Assert.Equal(expected, computed);
    }

    [Fact]
    public void RejectsUnknownUnitAndInvalidScalesButPreservesMirroring()
    {
        var options = new CompileOptions { InputPath = "test.nwd", UnitOverride = NwcLengthUnit.Unknown };
        Assert.Throws<UnknownLengthUnitException>(() => CoordinateNormalizer.ResolveScaleToMeters(null!, options, []));
        Assert.Throws<InvalidDataException>(() => CoordinateNormalizer.Decompose(null, double.NaN, true));
        Assert.Throws<InvalidDataException>(() => CoordinateNormalizer.Decompose(new NwcTransform { Id = 1, Scale = 0 }, 1, true));
        var scaled = CoordinateNormalizer.Decompose(new NwcTransform { Id = 2, Scale = -2 }, 0.001, true);
        Assert.True(scaled.IsMirrored);
        Assert.Equal(-0.002, scaled.ScaleX);
    }
}
