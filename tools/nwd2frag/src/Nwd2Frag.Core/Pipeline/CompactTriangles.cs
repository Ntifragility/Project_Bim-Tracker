using System.Buffers.Binary;
using System.IO.Compression;
using System.Security.Cryptography;

namespace Nwd2Frag.Core.Pipeline;

internal static class CompactTriangles
{
    internal readonly record struct Vector(int EndOffset, int Count, int Stride);
    private const int MaxRaw = 256 << 20;

    private static int Read(ReadOnlySpan<byte> bytes, int at) =>
        BinaryPrimitives.ReadInt32LittleEndian(bytes[at..]);

    // FlatBuffers builds backwards. Keep the first two profiles literal:
    // their vtable or alignment can differ from the repeated layout.
    private static bool Matches(ReadOnlySpan<byte> raw, int start, int count, int stride,
        CancellationToken token, out int gap)
    {
        int offset = Read(raw, start);
        gap = offset - 4 - (count - 1) * (stride + 4);
        if (gap is < 0 or > 8 || start + gap + count * (stride + 4) > raw.Length) return false;
        int first = start + 4 * count + gap;
        int displacement = Read(raw, first);
        for (int i = 0; i < count; i++)
        {
            if ((i & 8191) == 0) token.ThrowIfCancellationRequested();
            int row = first + i * stride;
            if (Read(raw, start + i * 4) != offset - i * (stride + 4) ||
                Read(raw, row) != displacement + i * stride ||
                Read(raw, row + 4) != 4 || Read(raw, row + 8) != 3 ||
                (stride == 20 && (raw[row + 18] != 0 || raw[row + 19] != 0))) return false;
        }
        return true;
    }

    internal static bool TryWrite(ReadOnlySpan<byte> raw, List<Vector> vectors, string path,
        CompressionLevel level, CancellationToken token, bool delta = false, bool brotli = false)
    {
        if (raw.Length > MaxRaw || vectors.Count == 0) return false;
        delta |= brotli;
        int cursor = 0;
        BinaryWriter? writer = null;
        try
        {
            for (int i = vectors.Count - 1; i >= 0; i--)
            {
                var (endOffset, size, stride) = vectors[i];
                int start = raw.Length - endOffset + 12, count = size - 2;
                if (start < cursor || count < 16 || !Matches(raw, start, count, stride, token, out int gap))
                    continue;
                if (writer == null)
                {
                    token.ThrowIfCancellationRequested();
                    writer = Open(path, level, raw, delta, brotli);
                }
                Literal(writer, raw[cursor..start]);
                int rows = start + 4 * count + gap;
                writer.Write((byte)stride);
                writer.Write(count);
                writer.Write(Read(raw, start));
                writer.Write(Read(raw, rows));
                writer.Write(raw.Slice(rows - gap, gap));
                for (int j = 0; j < count; j++)
                {
                    if ((j & 8191) == 0) token.ThrowIfCancellationRequested();
                    int at = rows + j * stride + 12;
                    if (!delta || j == 0) writer.Write(raw.Slice(at, stride == 20 ? 6 : 12));
                    else WriteDelta(writer, raw, at, stride);
                }
                cursor = rows + count * stride;
            }
            if (writer == null) return false;
            Literal(writer, raw[cursor..]);
            return true;
        }
        finally { writer?.Dispose(); }
    }

    // Subtract each corner independently, wrapping at its original unsigned width.
    private static void WriteDelta(BinaryWriter writer, ReadOnlySpan<byte> raw, int at, int stride)
    {
        Span<byte> encoded = stackalloc byte[12];
        int width = stride == 20 ? 2 : 4;
        for (int k = 0; k < 3 * width; k += width)
        {
            int p = at + k;
            if (width == 2)
            {
                int diff = BinaryPrimitives.ReadUInt16LittleEndian(raw[p..])
                    - BinaryPrimitives.ReadUInt16LittleEndian(raw[(p - stride)..]);
                BinaryPrimitives.WriteUInt16LittleEndian(encoded[k..], unchecked((ushort)diff));
            }
            else BinaryPrimitives.WriteInt32LittleEndian(encoded[k..], unchecked(Read(raw, p) - Read(raw, p - stride)));
        }
        writer.Write(encoded[..(3 * width)]);
    }

    private static BinaryWriter Open(string path, CompressionLevel level, ReadOnlySpan<byte> raw, bool delta, bool brotli)
    {
        var file = File.Create(path);
        try
        {
            file.Write(brotli ? "P7T1"u8 : delta ? "P6T1"u8 : "P5T1"u8);
            Span<byte> length = stackalloc byte[4];
            BinaryPrimitives.WriteInt32LittleEndian(length, raw.Length);
            file.Write(length);
            file.Write(SHA256.HashData(raw));
            Stream codec = brotli ? new BrotliStream(file, CompressionLevel.Optimal)
                : new ZLibStream(file, level);
            return new BinaryWriter(new BufferedStream(codec, 65536));
        }
        catch { file.Dispose(); throw; }
    }

    private static void Literal(BinaryWriter writer, ReadOnlySpan<byte> data)
    {
        if (data.IsEmpty) return;
        writer.Write((byte)0);
        writer.Write(data.Length);
        writer.Write(data);
    }
}
