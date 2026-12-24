using System.IO.Compression;
using System.Security.Cryptography;
using Nwd2Frag.Core;
using Nwd2Frag.Core.Model;
using Nwd2Frag.Core.Pipeline;
using Xunit;

namespace Nwd2Frag.Tests;

public class CompactTests
{
    [Theory]
    [InlineData(64)]
    [InlineData(65540)]
    public void PackedChunkMatchesOriginal(int vertices)
    {
        var scene = new NormalizedScene { SourceFileName = "synthetic.nwd", MaxLocalId = 2 };
        scene.Elements.Add(new() { LocalId = 1, Name = "Panel", PartitionName = "", Category = "Panel" });
        scene.Materials.Add(new(1, 2, 3, 255));
        scene.Samples.Add(new(0, 0, 0, 0));
        scene.Shells.Add(new()
        {
            Points = Enumerable.Range(0, vertices).Select(i => new Vec3f(i, i % 5, 0)).ToArray(),
            Indices = Enumerable.Range(0, 512).SelectMany(i => new uint[] { (uint)(i % 30), 31, (uint)vertices - 1 }).ToArray(),
        });
        var bucket = new ChunkBucket { Id = "a", Name = "a" };
        bucket.ElementIndices.Add(0);
        var folder = Directory.CreateTempSubdirectory();
        try
        {
            byte[] Pack(string name, bool compact)
            {
                var (chunk, _) = FragBundleWriter.PackChunkToFile(scene, bucket,
                    FragBundleWriter.BuildSamplesByElement(scene), Path.Combine(folder.FullName, name),
                    name, 0, 1, default, compact);
                Assert.Equal(compact, chunk.File.EndsWith(".p5frag", StringComparison.Ordinal));
                return File.ReadAllBytes(Path.Combine(folder.FullName, chunk.File));
            }
            byte[] standard = Pack("original.frag", false), file = Pack("candidate.frag", true);
            Assert.True(file.Length < standard.Length);
            using var src = new ZLibStream(new MemoryStream(standard), CompressionMode.Decompress);
            using var raw = new MemoryStream();
            src.CopyTo(raw);
            Assert.Equal("P5T1"u8.ToArray(), file[..4]);
            Assert.Equal(raw.Length, BitConverter.ToInt32(file, 4));
            Assert.Equal(SHA256.HashData(raw.ToArray()), file[8..40]);
            using var z = new ZLibStream(new MemoryStream(file, 40, file.Length - 40), CompressionMode.Decompress);
            using var commands = new BinaryReader(z);
            using var output = new MemoryStream();
            using var writer = new BinaryWriter(output);
            while (output.Length < raw.Length)
            {
                int tag = commands.ReadByte(), count = commands.ReadInt32();
                if (tag == 0) { writer.Write(commands.ReadBytes(count)); continue; }
                Assert.Equal(vertices > 65535 ? 24 : 20, tag);
                int offset = commands.ReadInt32(), displacement = commands.ReadInt32();
                for (int i = 0; i < count; i++) writer.Write(offset - i * (tag + 4));
                writer.Write(commands.ReadBytes(offset - 4 - (count - 1) * (tag + 4)));
                for (int i = 0; i < count; i++)
                {
                    writer.Write(displacement + i * tag);
                    writer.Write(4);
                    writer.Write(3);
                    writer.Write(commands.ReadBytes(tag == 20 ? 6 : 12));
                    if (tag == 20) writer.Write((ushort)0);
                }
            }
            Assert.Equal(raw.ToArray(), output.ToArray());
        }
        finally { folder.Delete(true); }
    }
}
