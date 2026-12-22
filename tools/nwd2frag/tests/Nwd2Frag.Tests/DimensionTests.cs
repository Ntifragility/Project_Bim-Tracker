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
        Assert.Equal(3, sets.Count);
        var sources = scene.Relations[sets[2]]["HasProperties"].Select(id =>
            scene.PropertyItems[id].AttributeEntries.Select(s => JsonSerializer.Deserialize<string[]>(s)!).ToArray());
        Assert.All(sources, pair => Assert.Equal(pair[0][1] == axis + " Source" ? "Original" : "Calculated", pair[1][1]));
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

    [Theory]
    [InlineData("0.0 mm", null, 2, true, true)]
    [InlineData("-0,00 m", "0", 2, true, true)]
    [InlineData("0", null, 0, true, false)]
    [InlineData("0", "17 mm", 2, false, false)]
    [InlineData("17 mm", "0", 2, false, false)]
    [InlineData("0.0004 mm", null, 2, false, false)]
    [InlineData("0 kg", null, 2, false, false)]
    [InlineData("0e-3", null, 2, false, false)]
    public void PreserveOriginalAndSeparateZeroReview(string value, string? other, float size, bool zero, bool review)
    {
        var node = new NwcNode { Id = 1, Name = "Panel", Class = "Part" };
        foreach (var text in new[] { value, other })
            if (text != null)
                node.Properties.Add(new NwcPropertyRecord
                {
                    FirstInt = 1, Tag = 52, Class = "Data", Name = "Longitud", ValueType = 4, Value = text,
                });
        var scene = new NormalizedScene { SourceFileName = "test.nwd", MaxLocalId = 2 };
        var item = new ElementItem { LocalId = 1, Name = "Panel", PartitionName = "", Category = "Part",
            PhysicalLengthM = size };
        PropertyProjector.Project(scene, [(item, node)], true, true, default);
        var axis = scene.DimensionQuality!.Length;
        Assert.Equal(1u, axis.Original);
        Assert.Equal(0u, axis.Calculated);
        Assert.Equal(zero ? 1u : 0u, axis.OriginalZero);
        Assert.Equal(review ? 1u : 0u, axis.ReviewEstimate);
        Assert.Equal(1u, scene.DimensionQuality.Height.Unavailable);
        var sets = scene.Relations[1]["IsDefinedBy"];
        var props = scene.Relations[sets[0]]["HasProperties"];
        Assert.Equal(other == null ? 1 : 2, props.Count);
        Assert.Contains($"[\"NominalValue\",\"{value}\",\"IFCTEXT\"]", scene.PropertyItems[props[0]].AttributeEntries);
        Assert.Equal(review ? 3 : 2, sets.Count);
        if (review)
        {
            var estimate = Assert.Single(scene.Relations[sets.Last()]["HasProperties"]);
            Assert.Contains("[\"Name\",\"Estimated Length\",\"IFCLABEL\"]", scene.PropertyItems[estimate].AttributeEntries);
            Assert.Contains("[\"NominalValue\",\"2\",\"IFCLENGTHMEASURE\"]", scene.PropertyItems[estimate].AttributeEntries);
        }
    }

    [Theory]
    [InlineData("Thickness", "3 mm", true)]
    [InlineData("espesor", "2,5 mm", true)]
    [InlineData(" Grosor ", "0", true)]
    [InlineData("Thickness", "  ", false)]
    [InlineData("Diameter", "2 mm", false)]
    public void FlatPanelKeepsThicknessSeparateFromHeight(string name, string value, bool hint)
    {
        var node = new NwcNode { Id = 1, Name = "Panel", Class = "Part" };
        node.Properties.Add(new NwcPropertyRecord
        {
            FirstInt = 1, Tag = 52, Class = "Data", Name = name, ValueType = 4, Value = value,
        });
        var scene = new NormalizedScene { SourceFileName = "test.nwd", MaxLocalId = 4 };
        ElementItem Panel(uint id, float width) => new()
        {
            LocalId = id, Name = "Panel", PartitionName = "", Category = "Part",
            PhysicalLengthM = 8, PhysicalWidthM = width,
        };
        PropertyProjector.Project(scene, [(Panel(1, 2), node), (Panel(2, 2), null), (Panel(3, 0), null)], true, true, default);
        var q = scene.DimensionQuality!;
        Assert.Equal(3u, q.Height.Unavailable);
        Assert.Equal(2u, q.Height.Planar);
        Assert.Equal(1u, q.Height.InsufficientExtent);
        Assert.Equal(1u, q.Width.InsufficientExtent);
        Assert.Equal(hint ? 1u : 0u, q.Height.ThicknessHint);
        string Reason(uint id)
        {
            var set = scene.Relations[id]["IsDefinedBy"].Last();
            var props = scene.Relations[set]["HasProperties"].Select(pid => scene.PropertyItems[pid].AttributeEntries);
            var reason = Assert.Single(props, p => p[0].Contains("Height Reason"));
            return JsonSerializer.Deserialize<string[]>(reason[1])![1];
        }
        Assert.Equal(hint, Reason(1).Contains("thickness property"));
        Assert.DoesNotContain("thickness property", Reason(2));
        Assert.Contains("Insufficient", Reason(3));
        var source = scene.Relations[1]["IsDefinedBy"].First();
        var property = Assert.Single(scene.Relations[source]["HasProperties"]);
        Assert.Equal(value, JsonSerializer.Deserialize<string[]>(scene.PropertyItems[property].AttributeEntries[1])![1]);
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

    [Theory]
    [InlineData(0, 1, 0.25)]
    [InlineData(37, 1, 0.25)]
    [InlineData(45, 2, 0.25)]
    [InlineData(73, 2, 0.0004)]
    [InlineData(30, 2, 0)]
    [InlineData(23, 2, 0.25)]
    public void RotatedPartsRetainTheirSizeWithoutChangingGeometry(double degrees, int parts, double thickness)
    {
        var builder = new NwcDocumentBuilder().SetFileInfo("synthetic.nwc");
        var owner = new NwcNode { Id = 1, Name = "Panel", Class = "Panel" };
        double angle = degrees * Math.PI / 180;
        Vector3d Vertex(double x, double y, double z)
        {
            double a = x * Math.Cos(angle) - y * Math.Sin(angle);
            double b = y * Math.Cos(angle) + x * Math.Sin(angle);
            double tilt = degrees == 23 ? Math.PI / 5 : 0;
            return new(a, b * Math.Cos(tilt) - z * Math.Sin(tilt), b * Math.Sin(tilt) + z * Math.Cos(tilt));
        }

        for (int i = 0; i < parts; i++)
        {
            double x = i * 8.0 / parts, end = (i + 1) * 8.0 / parts;
            builder.AddMesh(new NwcMesh
            {
                Id = i + 1, Name = "Part",
                Vertices = new[]
                {
                    Vertex(x, 0, 0), Vertex(end, 0, 0), Vertex(end, 2, 0), Vertex(x, 2, 0),
                    Vertex(x, 0, thickness), Vertex(end, 0, thickness),
                    Vertex(end, 2, thickness), Vertex(x, 2, thickness),
                },
                Indices = new[] { 0, 1, 2, 0, 2, 3, 4, 6, 5, 4, 7, 6,
                    0, 4, 5, 0, 5, 1, 2, 6, 7, 2, 7, 3, 0, 3, 7, 0, 7, 4, 1, 5, 6, 1, 6, 2 },
            });
        }
        var doc = builder.Build();
        foreach (var mesh in doc.Meshes) mesh.Node = owner;
        var options = new CompileOptions { InputPath = "synthetic.nwc", UnitOverride = NwcLengthUnit.Meters };
        var scene = GeometryBuilder.Build(doc, options);
        var element = Assert.Single(scene.Elements);
        Assert.Equal(8, element.PhysicalLengthM, 4);
        Assert.Equal(2, element.PhysicalWidthM, 4);
        Assert.Equal(thickness, element.PhysicalHeightM, 6);
        var sets = scene.Relations[element.LocalId]["IsDefinedBy"];
        var flags = scene.Relations[sets.Last()]["HasProperties"];
        Assert.Equal(thickness == 0 ? 4 : 3, flags.Count);
        Assert.Equal(thickness == 0 ? 1u : 0u, scene.DimensionQuality!.Height.Planar);
        var origin = scene.PropertyItems[flags[2]].AttributeEntries[1];
        Assert.Equal(thickness == 0 ? "Unavailable" : "Calculated", JsonSerializer.Deserialize<string[]>(origin)![1]);
        Assert.Equal(thickness == 0 ? 2 : 3, scene.Relations[sets.First()]["HasProperties"].Count);

        options.IncludeDimensions = false;
        var reference = GeometryBuilder.Build(doc, options);
        Assert.Empty(reference.PropertyItems);
        Assert.Null(reference.DimensionQuality);
        Assert.Equal(reference.Samples, scene.Samples);
        Assert.Equal(reference.LocalTransforms, scene.LocalTransforms);
        Assert.Equal(reference.Shells.Count, scene.Shells.Count);
        for (int i = 0; i < scene.Shells.Count; i++)
        {
            Assert.Equal(reference.Shells[i].Points, scene.Shells[i].Points);
            Assert.Equal(reference.Shells[i].Indices, scene.Shells[i].Indices);
        }
    }
}
