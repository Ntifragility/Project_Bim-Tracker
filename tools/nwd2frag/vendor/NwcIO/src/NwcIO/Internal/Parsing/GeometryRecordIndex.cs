using System.Security.Cryptography;
using NwcIO.Internal.Container;

namespace NwcIO.Internal.Parsing;

// The input remains open read-only for the whole visit. Index the verified
// bytes in the original chunk streams instead of storing another model copy.
internal sealed class GeometryRecordIndex(IReadOnlyList<LcRawStream> chunks, CancellationToken cancellationToken)
{
    private readonly record struct Entry(int Chunk, int Offset, int Length, byte[] Digest);
    private Entry[] _entries = [];
    private int _bits;
    private bool _compact;
    private GeometryLayout _layout;
    private int? _version;
    private int _chunk;
    private int _offset;
    private int _cachedChunk = -1;
    private byte[] _cache = [];

    public int Count { get; private set; }

    public void Begin(int count, int bits, bool compact, GeometryLayout layout, int? version)
    {
        // Layout probes must never share a partial index.
        _entries = new Entry[count];
        Count = _chunk = _offset = 0;
        (_bits, _compact, _layout, _version) = (bits, compact, layout, version);
    }

    public void Append(int index, ReadOnlySpan<byte> bytes)
    {
        if (index != Count) throw new InvalidDataException("Unexpected geometry record order.");
        _entries[index] = new Entry(_chunk, _offset, bytes.Length, SHA256.HashData(bytes));
        int left = bytes.Length;
        while (left > 0)
        {
            if (_chunk >= chunks.Count) throw new InvalidDataException("Incomplete geometry chunks.");
            int size = chunks[_chunk].DecompressedLength;
            int take = Math.Min(left, size - _offset);
            left -= take;
            _offset += take;
            if (_offset == size)
            {
                _offset = 0;
                _chunk++;
            }
        }
        Count++;
    }

    public GeometryRecord Read(int index)
    {
        if (Count != _entries.Length || (uint)index >= (uint)Count)
            throw new InvalidDataException("Incomplete geometry index or missing record.");
        var entry = _entries[index];
        var bytes = ReadBytes(entry);
        Span<byte> hash = stackalloc byte[SHA256.HashSizeInBytes];
        SHA256.HashData(bytes, hash);
        if (!hash.SequenceEqual(entry.Digest))
            throw new InvalidDataException($"Geometry record {index} failed verification.");
        return GeometryRecordParser.Parse(bytes, _bits, _compact, _layout, _version);
    }

    private ReadOnlySpan<byte> ReadBytes(Entry entry)
    {
        int chunk = entry.Chunk;
        var data = Chunk(chunk).AsSpan(entry.Offset);
        if (data.Length >= entry.Length) return data[..entry.Length];

        var copy = GC.AllocateUninitializedArray<byte>(entry.Length);
        data.CopyTo(copy);
        int done = data.Length;
        while (done < copy.Length)
        {
            var next = Chunk(++chunk);
            int take = Math.Min(next.Length, copy.Length - done);
            next.AsSpan(0, take).CopyTo(copy.AsSpan(done));
            done += take;
        }
        return copy;
    }

    private byte[] Chunk(int index)
    {
        cancellationToken.ThrowIfCancellationRequested();
        if (index == _cachedChunk) return _cache;
        if ((uint)index >= (uint)chunks.Count) throw new InvalidDataException("Missing geometry chunk.");
        _cache = chunks[index].Data;
        _cachedChunk = index;
        return _cache;
    }
}
