using System.Globalization;
using System.Text;
using NwcIO.Model;
using Nwd2Frag.Core.Model;

namespace Nwd2Frag.Core.Pipeline;

public static class PropertyProjector
{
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
        var dimPsetCache = new Dictionary<(string? L, string? W, string? H), uint>();

        var provenance = new Dictionary<(string L, string W, string H), uint>();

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

        static string? Measure(float metres, bool supplied)
        {
            if (supplied || metres == 0) return null;
            if (!float.IsFinite(metres) || metres < 0)
                throw new InvalidDataException("Invalid computed dimension in metres.");
            return metres.ToString("R", CultureInfo.InvariantCulture);
        }

        uint GetOrCreateDimPset(string? length, string? width, string? height)
        {
            var key = (length, width, height);
            if (dimPsetCache.TryGetValue(key, out uint psetId)) return psetId;

            var values = new List<uint>(3);
            if (length != null) values.Add(GetOrCreateDimSingleValue("Length", length));
            if (width != null) values.Add(GetOrCreateDimSingleValue("Width", width));
            if (height != null) values.Add(GetOrCreateDimSingleValue("Height", height));

            psetId = checked(nextId++);
            psetCount++;
            scene.PropertyItems[psetId] = ("IFCPROPERTYSET", ["[\"Name\",\"Dimensions\",\"IFCLABEL\"]"]);
            scene.Relations[psetId] = new Dictionary<string, List<uint>>
            {
                ["HasProperties"] = values,
            };
            dimPsetCache.Add(key, psetId);
            return psetId;
        }

        uint DimensionSources(string l, string w, string h)
        {
            if (provenance.TryGetValue((l, w, h), out var id)) return id;
            var values = new List<uint>
            {
                GetOrCreateDimSingleValue("Length Source", l, "IFCLABEL"),
                GetOrCreateDimSingleValue("Width Source", w, "IFCLABEL"),
                GetOrCreateDimSingleValue("Height Source", h, "IFCLABEL"),
            };
            id = checked(nextId++);
            psetCount++;
            scene.PropertyItems[id] = ("IFCPROPERTYSET", ["[\"Name\",\"Dimension Sources\",\"IFCLABEL\"]"]);
            scene.Relations[id] = new Dictionary<string, List<uint>> { ["HasProperties"] = values };
            provenance.Add((l, w, h), id);
            return id;
        }

        static string Source(bool supplied, string? value) =>
            supplied ? "Original" : value != null ? "Calculated" : "Unavailable";

        foreach (var (elem, node) in elementNodes)
        {
            cancellationToken.ThrowIfCancellationRequested();

            elem.AttributeEntries.Add($"[\"Name\",\"{JsonEscape(elem.Name)}\",\"STRING\"]");

            var psetIds = new List<uint>();
            bool hasLength = false, hasWidth = false, hasHeight = false;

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
                        if (tab < elementTabCount && !string.IsNullOrWhiteSpace(valStr))
                        {
                            switch (rec.Name?.Trim().ToUpperInvariant())
                            {
                                case "LENGTH": case "LONGITUD": hasLength = true; break;
                                case "WIDTH": case "ANCHO": case "ANCHURA": hasWidth = true; break;
                                case "HEIGHT": case "ALTO": case "ALTURA": hasHeight = true; break;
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

            if (includeDimensions)
            {
                var l = Measure(elem.PhysicalLengthM, hasLength);
                var w = Measure(elem.PhysicalWidthM, hasWidth);
                var h = Measure(elem.PhysicalHeightM, hasHeight);
                if (l != null || w != null || h != null)
                    psetIds.Add(GetOrCreateDimPset(l, w, h));
                psetIds.Add(DimensionSources(Source(hasLength, l), Source(hasWidth, w), Source(hasHeight, h)));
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
