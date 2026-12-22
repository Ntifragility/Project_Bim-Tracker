using System.Collections;
using System.Security.Cryptography;
using System.Text;
using NwcIO.Model;

namespace NwcIO.Internal.Parsing;

// Class 86 has a fixed record layout. Keep the tab and schema identity in
// memory, and retrieve its values in stored order only for the active batch.
internal sealed class PropertySpool : IDisposable
{
    private readonly FileStream _file;
    private readonly Dictionary<(int Id, string Name, string? Key), int> _index = [];
    private readonly List<(int Id, string Name, string? Key)> _schema = [];
    private readonly MemoryStream _buffer = new();
    private readonly BinaryWriter _writer;
    private long _end;

    public PropertySpool(string directory)
    {
        _file = new FileStream(Path.Combine(directory, Path.GetRandomFileName()), FileMode.CreateNew,
            FileAccess.ReadWrite, FileShare.None, 131072, FileOptions.DeleteOnClose);
        _writer = new BinaryWriter(_buffer, Encoding.UTF8, leaveOpen: true);
    }

    public IReadOnlyList<NwcPropertyRecord> Save(string tab, string? tabKey, List<NwcPropertyRecord> records)
    {
        if (records.Count == 0) return [];
        _buffer.SetLength(0);
        foreach (var record in records)
        {
            var field = (record.FirstInt, record.Name, record.InternalName);
            if (!_index.TryGetValue(field, out int id))
            {
                id = _schema.Count;
                _index.Add(field, id);
                _schema.Add(field);
            }
            _writer.Write(id);
            _writer.Write(record.ValueType);
            _writer.Write(record.Value != null);
            if (record.Value != null) _writer.Write(record.Value);
            _writer.Write(record.IntValue.HasValue);
            if (record.IntValue.HasValue) _writer.Write(record.IntValue.Value);
        }
        var bytes = _buffer.GetBuffer().AsSpan(0, checked((int)_buffer.Length));
        long offset = _end;
        _file.Position = offset;
        _file.Write(bytes);
        _end = _file.Position;
        return new StoredTab(this, tab, tabKey, records.Count, offset, bytes.Length, SHA256.HashData(bytes));
    }

    private sealed class StoredTab(PropertySpool store, string tab, string? tabKey, int count,
        long offset, int length, byte[] digest) : IReadOnlyList<NwcPropertyRecord>
    {
        public int Count => count;
        public NwcPropertyRecord this[int index] => Load()[index];
        public IEnumerator<NwcPropertyRecord> GetEnumerator() => Load().GetEnumerator();
        IEnumerator IEnumerable.GetEnumerator() => GetEnumerator();

        private List<NwcPropertyRecord> Load()
        {
            byte[] bytes = GC.AllocateUninitializedArray<byte>(length);
            store._file.Position = offset;
            store._file.ReadExactly(bytes);
            if (!SHA256.HashData(bytes).AsSpan().SequenceEqual(digest))
                throw new InvalidDataException("Property tab failed verification.");
            using var stream = new MemoryStream(bytes, writable: false);
            using var reader = new BinaryReader(stream);
            var result = new List<NwcPropertyRecord>(count);
            for (int i = 0; i < count; i++)
            {
                var field = store._schema[reader.ReadInt32()];
                result.Add(new NwcPropertyRecord
                {
                    FirstInt = field.Id, Tag = 52, Name = field.Name, InternalName = field.Key,
                    Class = tab, TabInternalName = tabKey, ValueType = reader.ReadInt32(),
                    Value = reader.ReadBoolean() ? reader.ReadString() : null,
                    IntValue = reader.ReadBoolean() ? reader.ReadInt64() : null,
                });
            }
            if (stream.Position != length) throw new InvalidDataException("Property count mismatch.");
            return result;
        }
    }

    public void Dispose()
    {
        _file.Dispose();
        _writer.Dispose();
        _buffer.Dispose();
    }
}
