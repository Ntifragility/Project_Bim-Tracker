using NwcIO;
using NwcIO.Model;
using Nwd2Frag.Core.Model;

namespace Nwd2Frag.Core.Pipeline;

public readonly record struct DecomposedTransform(
    double PosX, double PosY, double PosZ,
    float DirXX, float DirXY, float DirXZ,
    float DirYX, float DirYY, float DirYZ,
    double ScaleX, double ScaleY, double ScaleZ,
    bool HasShear,
    bool IsMirrored);

public sealed class UnknownLengthUnitException(string message) : IOException(message);

public static class CoordinateNormalizer
{
    public static double ResolveScaleToMeters(NwcDocument doc, CompileOptions options, List<string> warnings)
    {
        var unit = options.UnitOverride ?? doc.LengthUnit;
        if (unit.GetMetresPerUnit() is not double scale || !double.IsFinite(scale) || scale <= 0)
            throw new UnknownLengthUnitException($"Unknown document length unit '{unit}'. Specify --unit m, ft, mm, cm or in.");
        return scale;
    }

    /// <summary>Converts a point from Navisworks coordinates (Z-up if convertZUpToYUp) to Fragments Y-up meters.</summary>
    public static Vec3d ConvertPoint(double x, double y, double z, double scaleToMeters, bool convertZUpToYUp)
    {
        double mx = x * scaleToMeters;
        double my = y * scaleToMeters;
        double mz = z * scaleToMeters;
        return convertZUpToYUp
            ? new Vec3d(mx, mz, -my)
            : new Vec3d(mx, my, mz);
    }

    /// <summary>Converts a direction vector from Navisworks coordinates to Fragments Y-up (no scaling).</summary>
    public static Vec3d ConvertDirection(double x, double y, double z, bool convertZUpToYUp)
        => convertZUpToYUp
            ? new Vec3d(x, z, -y)
            : new Vec3d(x, y, z);

    /// <summary>
    /// Decomposes an NwcTransform (row-major 4x4 with translation in m[12..14]) into a Fragments transform
    /// in Y-up meters plus per-axis scales and shear/mirror flags.
    /// </summary>
    public static DecomposedTransform Decompose(NwcTransform? transform, double scaleToMeters, bool convertZUpToYUp)
    {
        if (!double.IsFinite(scaleToMeters) || scaleToMeters <= 0)
            throw new InvalidDataException("Invalid scale to metres.");
        if (transform is null)
        {
            // When no transform is present, local vertices are in Navisworks Z-up; rotate local space into Y-up.
            if (convertZUpToYUp)
            {
                return new DecomposedTransform(
                    0, 0, 0,
                    1, 0, 0,
                    0, 0, -1,
                    scaleToMeters, scaleToMeters, scaleToMeters,
                    HasShear: false,
                    IsMirrored: false);
            }

            return new DecomposedTransform(
                0, 0, 0,
                1, 0, 0,
                0, 1, 0,
                scaleToMeters, scaleToMeters, scaleToMeters,
                HasShear: false,
                IsMirrored: false);
        }

        double[] m = transform.ToMatrix4x4();
        var col0 = ConvertDirection(m[0], m[1], m[2], convertZUpToYUp);
        var col1 = ConvertDirection(m[4], m[5], m[6], convertZUpToYUp);
        var col2 = ConvertDirection(m[8], m[9], m[10], convertZUpToYUp);
        var pos = ConvertPoint(m[12], m[13], m[14], scaleToMeters, convertZUpToYUp);

        double sx = Length(col0);
        double sy = Length(col1);
        double sz = Length(col2);
        double det = Determinant(col0, col1, col2);
        if (!double.IsFinite(det) || det == 0 || !double.IsFinite(sx * scaleToMeters)
            || !double.IsFinite(sy * scaleToMeters) || !double.IsFinite(sz * scaleToMeters)
            || sx <= 0 || sy <= 0 || sz <= 0)
            throw new InvalidDataException("Invalid or singular mesh transform. Check source scales.");

        bool mirrored = det < 0.0;
        if (mirrored)
        {
            sx = -sx;
        }

        var ux = new Vec3d(col0.X / sx, col0.Y / sx, col0.Z / sx);
        var uy = new Vec3d(col1.X / sy, col1.Y / sy, col1.Z / sy);
        var uz = new Vec3d(col2.X / sz, col2.Y / sz, col2.Z / sz);

        bool hasShear = Math.Abs(Dot(ux, uy)) > 1e-2
            || Math.Abs(Dot(ux, uz)) > 1e-2
            || Math.Abs(Dot(uy, uz)) > 1e-2;

        return new DecomposedTransform(
            RoundTo(pos.X, 1e5),
            RoundTo(pos.Y, 1e5),
            RoundTo(pos.Z, 1e5),
            (float)RoundTo(ux.X, 1e3),
            (float)RoundTo(ux.Y, 1e3),
            (float)RoundTo(ux.Z, 1e3),
            (float)RoundTo(uy.X, 1e5),
            (float)RoundTo(uy.Y, 1e5),
            (float)RoundTo(uy.Z, 1e5),
            sx * scaleToMeters,
            sy * scaleToMeters,
            sz * scaleToMeters,
            hasShear,
            mirrored);
    }

    public static bool IsFiniteTransform(NwcTransform? transform)
    {
        if (transform is null) return true;
        double[] m = transform.ToMatrix4x4();
        for (int i = 0; i < 16; i++)
        {
            if (!double.IsFinite(m[i])) return false;
        }
        return true;
    }

    public static double RoundTo(double v, double precision) => Math.Round(v * precision) / precision;

    private static double Length(Vec3d v) => Math.Sqrt(v.X * v.X + v.Y * v.Y + v.Z * v.Z);

    private static double Dot(Vec3d a, Vec3d b) => a.X * b.X + a.Y * b.Y + a.Z * b.Z;

    private static double Determinant(Vec3d c0, Vec3d c1, Vec3d c2)
        => c0.X * (c1.Y * c2.Z - c1.Z * c2.Y)
         - c0.Y * (c1.X * c2.Z - c1.Z * c2.X)
         + c0.Z * (c1.X * c2.Y - c1.Y * c2.X);
}
