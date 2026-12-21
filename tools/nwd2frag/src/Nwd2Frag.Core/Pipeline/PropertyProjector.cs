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
        var dimPsetCache = new Dictionary<(string L, string W, string H), uint>();

        uint GetOrCreateDimSingleValue(string propName, string valStr)
        {
            var key = (propName, valStr);
            if (dimSingleValueCache.TryGetValue(key, out uint id)) return id;

            id = checked(nextId++);
            scene.PropertyItems[id] = ("IFCPROPERTYSINGLEVALUE",
            [
                $"[\"Name\",\"{propName}\",\"IFCLABEL\"]",
                $"[\"NominalValue\",\"{valStr}\",\"IFCLENGTHMEASURE\"]",
            ]);
            dimSingleValueCache.Add(key, id);
            return id;
        }

        uint GetOrCreateDimPset(float lengthM, float widthM, float heightM)
        {
            string lStr = Math.Round(lengthM, 3).ToString("0.###", CultureInfo.InvariantCulture);
            string wStr = Math.Round(widthM, 3).ToString("0.###", CultureInfo.InvariantCulture);
            string hStr = Math.Round(heightM, 3).ToString("0.###", CultureInfo.InvariantCulture);

            var key = (lStr, wStr, hStr);
            if (dimPsetCache.TryGetValue(key, out uint psetId)) return psetId;

            uint lId = GetOrCreateDimSingleValue("Length", lStr);
            uint wId = GetOrCreateDimSingleValue("Width", wStr);
            uint hId = GetOrCreateDimSingleValue("Height", hStr);

            psetId = checked(nextId++);
            psetCount++;
            scene.PropertyItems[psetId] = ("IFCPROPERTYSET", ["[\"Name\",\"Dimensions\",\"IFCLABEL\"]"]);
            scene.Relations[psetId] = new Dictionary<string, List<uint>>
            {
                ["HasProperties"] = [lId, wId, hId],
            };
            dimPsetCache.Add(key, psetId);
            return psetId;
        }

        foreach (var (elem, node) in elementNodes)
        {
            cancellationToken.ThrowIfCancellationRequested();

            elem.AttributeEntries.Add($"[\"Name\",\"{JsonEscape(elem.Name)}\",\"STRING\"]");

            var psetIds = new List<uint>();
            bool hasLengthProp = false;

            if (includeProperties && node is not null)
            {
                var tabs = CollectTabs(node);
                if (node.Element is { Class: "LcOaPartition" } partition && partition != node)
                {
                    foreach (var (name, records) in CollectTabs(partition))
                        tabs.Add(($"Partition / {name}", records));
                }
                foreach (var (tabName, records) in tabs)
                {
                    var propIds = new List<uint>();
                    foreach (var rec in records)
                    {
                        var (valStr, valType) = FormatPropertyValue(rec);
                        if (string.IsNullOrEmpty(rec.Name) && string.IsNullOrEmpty(valStr))
                        {
                            continue;
                        }

                        if (rec.Name.Equals("Length", StringComparison.OrdinalIgnoreCase)
                            || rec.Name.Equals("Longitud", StringComparison.OrdinalIgnoreCase))
                        {
                            hasLengthProp = true;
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

            if (includeDimensions && !hasLengthProp && elem.PhysicalLengthM > 0f)
            {
                psetIds.Add(GetOrCreateDimPset(elem.PhysicalLengthM, elem.PhysicalWidthM, elem.PhysicalHeightM));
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
            return (rec.DoubleValue.Value.ToString("G12", CultureInfo.InvariantCulture), "IFCREAL");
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
