namespace Nwd2Frag.Core;

public sealed class DimensionQuality
{
    public AxisQuality Length { get; init; } = new();
    public AxisQuality Width { get; init; } = new();
    public AxisQuality Height { get; init; } = new();

    internal void Add(DimensionQuality batch)
    {
        Length.Add(batch.Length);
        Width.Add(batch.Width);
        Height.Add(batch.Height);
    }

    internal void Validate(uint elements)
    {
        foreach (var axis in new[] { Length, Width, Height })
            if ((ulong)axis.Original + axis.Calculated + axis.Unavailable != elements
                || (ulong)axis.Planar + axis.InsufficientExtent != axis.Unavailable
                || axis.ThicknessHint > axis.Planar
                || axis.OriginalZero > axis.Original || axis.ReviewEstimate > axis.OriginalZero)
                throw new InvalidDataException("Dimension counts do not match the published elements.");
    }
}

public sealed class AxisQuality
{
    public uint Original { get; set; }
    public uint Calculated { get; set; }
    public uint Unavailable { get; set; }
    public uint Planar { get; set; }
    public uint InsufficientExtent { get; set; }
    public uint ThicknessHint { get; set; }
    public uint OriginalZero { get; set; }
    public uint ReviewEstimate { get; set; }

    internal void Add(AxisQuality batch)
    {
        checked
        {
            Original += batch.Original;
            Calculated += batch.Calculated;
            Unavailable += batch.Unavailable;
            Planar += batch.Planar;
            InsufficientExtent += batch.InsufficientExtent;
            ThicknessHint += batch.ThicknessHint;
            OriginalZero += batch.OriginalZero;
            ReviewEstimate += batch.ReviewEstimate;
        }
    }
}
