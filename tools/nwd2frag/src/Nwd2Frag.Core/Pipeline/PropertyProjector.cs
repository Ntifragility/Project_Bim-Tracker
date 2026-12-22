using System.Globalization;
using System.Text;
using NwcIO.Model;
using Nwd2Frag.Core.Model;

namespace Nwd2Frag.Core.Pipeline;

public static class PropertyProjector
{
    // Only unambiguous zero literals qualify. Avoid rounding, numeric underflow
    // and guessing at arbitrary source formats or units.
    private static bool IsZero(ReadOnlySpan<char> text)
    {
        text = text.Trim();
        if (text.IsEmpty) return false;
        int i = text[0] is '+' or '-' ? 1 : 0;
        bool digit = false, separator = false;
        for (; i < text.Length; i++)
        {
            if (text[i] == '0') digit = true;
            else if (!separator && text[i] is '.' or ',') separator = true;
            else break;
        }
        if (!digit) return false;
        var unit = text[i..].TrimStart();
        return unit.IsEmpty || unit.Equals("mm", StringComparison.OrdinalIgnoreCase)
            || unit.Equals("cm", StringComparison.OrdinalIgnoreCase)
            || unit.Equals("m", StringComparison.OrdinalIgnoreCase)
            || unit.Equals("ft", StringComparison.OrdinalIgnoreCase)
            || unit.Equals("in", StringComparison.OrdinalIgnoreCase);
    }

    private struct OriginalAxis
    {
        public bool Present;
        public bool AllZero;

        public void Observe(string value)
        {
            AllZero = (!Present || AllZero) && IsZero(value);
            Present = true;
        }
    }

    public static void Project(
        NormalizedScene scene,
        List<(ElementItem Element, NwcNode? Node)> elementNodes,
        bool includeProperties,
        bool includeDimensions,
        CancellationToken cancellationToken)
    {
        uint nextId = Math.Max(scene.MaxLocalId, (uint)scene.Elements.Count + 1);
        uint psetCount = 0;

        // Interning caches so identical Dimensions (e.g. standard pipe/tray sizes) share Psets & SingleValues
        var dimSingleValueCache = new Dictionary<(string Name, string Val), uint>();
        var dimPsetCache = new Dictionary<(string? L, string? W, string? H, bool Review), uint>();

        var provenance = new Dictionary<(string L, string W, string H, bool Planar, bool Hint), uint>();

        uint GetOrCreateDimSingleValue(string propName, string valStr, string type = "IFCLENGTHMEASURE")
        {
            var key = (propName, valStr);
            if (dimSingleValueCache.TryGetValue(key, out uint id)) return id;

            id = checked(nextId++);
            scene.PropertyItems[id] = ("IFCPROPERTYSINGLEVALUE",
            [
                $"[\"Name\",\"{propName}\",\"IFCLABEL\"]",
                $"[\"NominalValue\",\"{valStr}\",\"{type}\"]",
            ]);
            dimSingleValueCache.Add(key, id);
            return id;
        }

        static string? Measure(float metres)
        {
            if (metres == 0) return null;
            if (!float.IsFinite(metres) || metres < 0)
                throw new InvalidDataException("Invalid computed dimension in metres.");
            return metres.ToString("R", CultureInfo.InvariantCulture);
        }

        uint GetOrCreateDimPset(string? length, string? width, string? height, bool review = false)
        {
            var key = (length, width, height, review);
            if (dimPsetCache.TryGetValue(key, out uint psetId)) return psetId;

            var values = new List<uint>(3);
            if (length != null) values.Add(GetOrCreateDimSingleValue(review ? "Estimated Length" : "Length", length));
            if (width != null) values.Add(GetOrCreateDimSingleValue(review ? "Estimated Width" : "Width", width));
            if (height != null) values.Add(GetOrCreateDimSingleValue(review ? "Estimated Height" : "Height", height));

            psetId = checked(nextId++);
            psetCount++;
            string name = review ? "Geometry Estimates for Original Zeros" : "Dimensions";
            scene.PropertyItems[psetId] = ("IFCPROPERTYSET", [$"[\"Name\",\"{name}\",\"IFCLABEL\"]"]);
            scene.Relations[psetId] = new Dictionary<string, List<uint>>
            {
                ["HasProperties"] = values,
            };
            dimPsetCache.Add(key, psetId);
            return psetId;
        }

        uint DimensionSources(string l, string w, string h, bool planar, bool hint)
        {
            var key = (l, w, h, planar, hint);
            if (provenance.TryGetValue(key, out var id)) return id;
            var values = new List<uint>
            {
                GetOrCreateDimSingleValue("Length Source", l, "IFCLABEL"),
                GetOrCreateDimSingleValue("Width Source", w, "IFCLABEL"),
                GetOrCreateDimSingleValue("Height Source", h, "IFCLABEL"),
            };
            const string insufficient = "Insufficient measurable extent";
            if (l == "Unavailable") values.Add(GetOrCreateDimSingleValue("Length Reason", insufficient, "IFCLABEL"));
            if (w == "Unavailable") values.Add(GetOrCreateDimSingleValue("Width Reason", insufficient, "IFCLABEL"));
            if (h == "Unavailable")
            {
                string reason = !planar ? insufficient : hint
                    ? "Planar at measurement precision. Review the original thickness property separately."
                    : "Planar at measurement precision. No measurable thickness.";
                values.Add(GetOrCreateDimSingleValue("Height Reason", reason, "IFCLABEL"));
            }
            id = checked(nextId++);
            psetCount++;
            scene.PropertyItems[id] = ("IFCPROPERTYSET", ["[\"Name\",\"Dimension Sources\",\"IFCLABEL\"]"]);
            scene.Relations[id] = new Dictionary<string, List<uint>> { ["HasProperties"] = values };
            provenance.Add(key, id);
            return id;
        }

        static (string Source, string? Value, string? Review) Resolve(OriginalAxis original, float extent, AxisQuality counts, bool planar = false, bool hint = false)
        {
            if (original.Present)
            {
                counts.Original++;
                if (!original.AllZero) return ("Original", null, null);
                counts.OriginalZero++;
                var estimate = Measure(extent);
                if (estimate != null) counts.ReviewEstimate++;
                return ("Original", null, estimate);
            }
            var value = Measure(extent);
            if (value == null)
            {
                counts.Unavailable++;
                if (planar) counts.Planar++;
                else counts.InsufficientExtent++;
                if (hint) counts.ThicknessHint++;
                return ("Unavailable", null, null);
            }
            counts.Calculated++;
            return ("Calculated", value, null);
        }

        var quality = scene.DimensionQuality = includeDimensions ? new DimensionQuality() : null;

        foreach (var (elem, node) in elementNodes)
        {
            cancellationToken.ThrowIfCancellationRequested();

            elem.AttributeEntries.Add($"[\"Name\",\"{JsonEscape(elem.Name)}\",\"STRING\"]");

            var psetIds = new List<uint>();
            bool hasThickness = false;
            OriginalAxis length = default, width = default, height = default;

            if (includeProperties && node is not null)
            {
                var tabs = CollectTabs(node);
                int elementTabCount = tabs.Count;
                if (node.Element is { Class: "LcOaPartition" } partition && partition != node)
                {
                    foreach (var (name, records) in CollectTabs(partition))
                        tabs.Add(($"Partition / {name}", records));
                }
                for (int tab = 0; tab < tabs.Count; tab++)
                {
                    var (tabName, records) = tabs[tab];
                    var propIds = new List<uint>();
                    foreach (var rec in records)
                    {
                        var (valStr, valType) = FormatPropertyValue(rec);
                        if (string.IsNullOrEmpty(rec.Name) && string.IsNullOrEmpty(valStr))
                        {
                            continue;
                        }

                        // An inherited partition measurement does not describe this occurrence.
                        if (includeDimensions && tab < elementTabCount && !string.IsNullOrWhiteSpace(valStr))
                        {
                            switch (rec.Name?.Trim().ToUpperInvariant())
                            {
                                case "THICKNESS": case "ESPESOR": case "GROSOR": hasThickness = true; break;
                                case "LENGTH": case "LONGITUD": length.Observe(valStr); break;
                                case "WIDTH": case "ANCHO": case "ANCHURA": width.Observe(valStr); break;
                                case "HEIGHT": case "ALTO": case "ALTURA": height.Observe(valStr); break;
                            }
                        }

                        uint propId = checked(nextId++);
                        var entries = new List<string>(2);
                        if (!string.IsNullOrEmpty(rec.Name))
                        {
                            entries.Add($"[\"Name\",\"{JsonEscape(rec.Name)}\",\"IFCLABEL\"]");
                        }
                        if (!string.IsNullOrEmpty(valStr))
                        {
                            entries.Add($"[\"NominalValue\",\"{JsonEscape(valStr)}\",\"{valType}\"]");
                        }

                        scene.PropertyItems[propId] = ("IFCPROPERTYSINGLEVALUE", entries);
                        propIds.Add(propId);
                    }

                    if (propIds.Count == 0) continue;

                    uint psetId = checked(nextId++);
                    psetCount++;
                    scene.PropertyItems[psetId] = ("IFCPROPERTYSET", [$"[\"Name\",\"{JsonEscape(tabName)}\",\"IFCLABEL\"]"]);
                    scene.Relations[psetId] = new Dictionary<string, List<uint>>
                    {
                        ["HasProperties"] = propIds,
                    };
                    psetIds.Add(psetId);
                }
            }

            if (quality != null)
            {
                var l = Resolve(length, elem.PhysicalLengthM, quality.Length);
                var w = Resolve(width, elem.PhysicalWidthM, quality.Width);
                // Only the sorted shortest extent can describe a flat mesh. A
                // thickness property can describe a material layer, not its height.
                bool planar = !height.Present && elem.PhysicalHeightM == 0 &&
                    elem.PhysicalLengthM > 0 && elem.PhysicalWidthM > 0;
                bool hint = planar && hasThickness;
                var h = Resolve(height, elem.PhysicalHeightM, quality.Height, planar, hint);
                if (l.Value != null || w.Value != null || h.Value != null)
                    psetIds.Add(GetOrCreateDimPset(l.Value, w.Value, h.Value));
                psetIds.Add(DimensionSources(l.Source, w.Source, h.Source, planar, hint));
                if (l.Review != null || w.Review != null || h.Review != null)
                    psetIds.Add(GetOrCreateDimPset(l.Review, w.Review, h.Review, review: true));
            }

            if (psetIds.Count > 0)
            {
                scene.Relations[elem.LocalId] = new Dictionary<string, List<uint>>
                {
                    ["IsDefinedBy"] = psetIds,
                };
            }
        }

        scene.MaxLocalId = nextId;
        scene.PropertySetsCount = psetCount;
    }

    private static List<(string TabName, IReadOnlyList<NwcPropertyRecord> Records)> CollectTabs(NwcNode node)
    {
        var result = new List<(string, IReadOnlyList<NwcPropertyRecord>)>();

        if (node.PropertyTabs.Count > 0)
        {
            foreach (var tab in node.PropertyTabs)
            {
                if (tab.Properties.Count == 0) continue;
                string name = !string.IsNullOrWhiteSpace(tab.Name)
                    ? tab.Name
                    : (!string.IsNullOrWhiteSpace(tab.InternalName) ? tab.InternalName : "Properties");
                result.Add((name, tab.Properties));
            }
            return result;
        }

        if (node.Properties.Count > 0)
        {
            var grouped = new Dictionary<string, List<NwcPropertyRecord>>(StringComparer.Ordinal);
            foreach (var rec in node.Properties)
            {
                string tabName = !string.IsNullOrWhiteSpace(rec.TabInternalName)
                    ? rec.TabInternalName
                    : (!string.IsNullOrWhiteSpace(rec.Class) ? rec.Class : "Properties");
                if (!grouped.TryGetValue(tabName, out var list))
                {
                    list = [];
                    grouped.Add(tabName, list);
                }
                list.Add(rec);
            }

            foreach (var (tabName, list) in grouped)
            {
                result.Add((tabName, list));
            }
        }

        return result;
    }

    private static (string Value, string Type) FormatPropertyValue(NwcPropertyRecord rec)
    {
        if (!string.IsNullOrEmpty(rec.Value))
        {
            return (rec.Value, "IFCTEXT");
        }
        if (rec.DoubleValue.HasValue && double.IsFinite(rec.DoubleValue.Value))
        {
            return (rec.DoubleValue.Value.ToString("R", CultureInfo.InvariantCulture), "IFCREAL");
        }
        if (rec.IntValue.HasValue)
        {
            return (rec.IntValue.Value.ToString(CultureInfo.InvariantCulture), "IFCINTEGER");
        }
        return (string.Empty, "IFCTEXT");
    }

    public static string JsonEscape(string s)
    {
        if (string.IsNullOrEmpty(s)) return string.Empty;
        var sb = new StringBuilder(s.Length + 8);
        foreach (char c in s)
        {
            switch (c)
            {
                case '"': sb.Append("\\\""); break;
                case '\\': sb.Append("\\\\"); break;
                case '\b': sb.Append("\\b"); break;
                case '\f': sb.Append("\\f"); break;
                case '\n': sb.Append("\\n"); break;
                case '\r': sb.Append("\\r"); break;
                case '\t': sb.Append("\\t"); break;
                default:
                    if (c < 0x20)
                    {
                        sb.Append($"\\u{(int)c:x4}");
                    }
                    else
                    {
                        sb.Append(c);
                    }
                    break;
            }
        }
        return sb.ToString();
    }
}
