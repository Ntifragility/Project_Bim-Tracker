using Nwd2Frag.Core.Model;

namespace Nwd2Frag.Core.Pipeline;

// These frames are for measurements only. Never change the spatial bounds used by the viewer.
internal static class OrientedDimensions
{
    private readonly record struct V(double X, double Y, double Z)
    {
        public static V operator -(V a, V b) => new(a.X - b.X, a.Y - b.Y, a.Z - b.Z);
        public static V operator +(V a, V b) => new(a.X + b.X, a.Y + b.Y, a.Z + b.Z);
        public static V operator *(V a, double k) => new(a.X * k, a.Y * k, a.Z * k);
        public double Dot(V b) => X * b.X + Y * b.Y + Z * b.Z;
        public V Cross(V b) => new(Y * b.Z - Z * b.Y, Z * b.X - X * b.Z, X * b.Y - Y * b.X);
        public V Unit() => this * (1 / Math.Sqrt(Dot(this)));
    }

    private readonly record struct Frame(V X, V Y, V Z)
    {
        public static Frame From(FragTransformData t)
        {
            var x = new V(t.DirXX, t.DirXY, t.DirXZ);
            var y = new V(t.DirYX, t.DirYY, t.DirYZ);
            return new(x, y, x.Cross(y));
        }

        public V Apply(Vec3f p) => X * p.X + Y * p.Y + Z * p.Z;
        public V Project(V p) => new(X.Dot(p), Y.Dot(p), Z.Dot(p));
    }

    private struct Bounds(Frame axes)
    {
        private V min = new(double.PositiveInfinity, double.PositiveInfinity, double.PositiveInfinity);
        private V max = new(double.NegativeInfinity, double.NegativeInfinity, double.NegativeInfinity);
        public readonly V Size => max - min;
        public void Add(V vertex)
        {
            var p = axes.Project(vertex);
            min = new(Math.Min(min.X, p.X), Math.Min(min.Y, p.Y), Math.Min(min.Z, p.Z));
            max = new(Math.Max(max.X, p.X), Math.Max(max.Y, p.Y), Math.Max(max.Z, p.Z));
        }
    }

    // All samples of one occurrence share a rigid global transform. Stay in its local
    // frame to avoid cancellation far from the origin. No geometry copies or PCA buffers.
    internal static (float Length, float Width, float Height) Measure(
        NormalizedScene scene, int first, int count, CancellationToken cancellation)
    {
        Span<Bounds> boxes = stackalloc Bounds[5];
        boxes[0] = new(Frame.From(FragTransformData.Identity));
        int used = 1;
        V ab = default, ac = default, normal = default;
        double largest = 0;
        for (int i = first; i < first + count; i++)
        {
            cancellation.ThrowIfCancellationRequested();
            var sample = scene.Samples[i];
            var t = scene.LocalTransforms[(int)sample.LocalTransformIndex];
            var frame = Frame.From(t);
            if (count > 1 && i == first)
            {
                var z = frame.Z.Unit();
                boxes[used++] = new(new Frame(frame.X.Unit(), z.Cross(frame.X).Unit(), z));
            }
            var shell = scene.Shells[(int)sample.RepresentationIndex];
            var points = shell.Points;
            var indices = shell.Indices;
            for (int j = 0; j < indices.Length; j += 3)
            {
                if ((j & 16383) == 0) cancellation.ThrowIfCancellationRequested();
                var a = points[indices[j]];
                var b = points[indices[j + 1]];
                var c = points[indices[j + 2]];
                var u = frame.Apply(new(b.X - a.X, b.Y - a.Y, b.Z - a.Z));
                var v = frame.Apply(new(c.X - a.X, c.Y - a.Y, c.Z - a.Z));
                var n = u.Cross(v);
                double area = n.Dot(n);
                if (area <= largest) continue;
                (largest, ab, ac, normal) = (area, u, v, n);
            }
        }

        // Try all three edges, since the longest can be a triangulation diagonal.
        if (largest > 0)
        {
            var z = normal.Unit();
            ReadOnlySpan<V> edges = [ab, ac, ac - ab];
            foreach (var edge in edges)
            {
                var x = edge.Unit();
                boxes[used++] = new(new Frame(x, z.Cross(x).Unit(), z));
            }
        }

        for (int i = first; i < first + count; i++)
        {
            cancellation.ThrowIfCancellationRequested();
            var sample = scene.Samples[i];
            var t = scene.LocalTransforms[(int)sample.LocalTransformIndex];
            var frame = Frame.From(t);
            var offset = new V(t.PosX, t.PosY, t.PosZ);
            var points = scene.Shells[(int)sample.RepresentationIndex].Points;
            for (int j = 0; j < points.Length; j++)
            {
                if ((j & 16383) == 0) cancellation.ThrowIfCancellationRequested();
                var vertex = frame.Apply(points[j]) + offset;
                for (int k = 0; k < used; k++) boxes[k].Add(vertex);
            }
        }

        // Surface area also distinguishes tight rectangles on planar models.
        static double Score(V v) => v.X * v.Y + v.X * v.Z + v.Y * v.Z;
        var size = boxes[0].Size;
        for (int k = 1; k < used; k++)
            if (Score(boxes[k].Size) < Score(size)) size = boxes[k].Size;
        var (l, w, h) = size;
        if (l < w) (l, w) = (w, l);
        if (l < h) (l, h) = (h, l);
        if (w < h) (w, h) = (h, w);
        return ((float)l, (float)w, h <= l * 1e-14 ? 0 : (float)h);
    }
}
