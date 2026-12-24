using System.ComponentModel;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;

namespace Nwd2Frag.Cli;

internal sealed record ResourceLimits(int MaxRamGiB = 6, int? ReserveGiB = null, long? MaxOutputBytes = null)
{
    // Preserve the historical GiB units of explicit CLI overrides.
    internal const ulong GB = 1_000_000_000;
    internal ulong ReserveBytes => ReserveGiB is int value ? (ulong)value * GiB : 10 * GB;
    internal string ReserveLabel => ReserveGiB is int value ? $"{value} GiB" : "10 GB";

    internal const long GiB = 1L << 30;

    public void Check(string outputDirectory)
    {
        ReadMemory();
        CheckDisk(Environment.SystemDirectory);
        CheckDisk(outputDirectory);
    }

    private static MemoryStatus ReadMemory()
    {
        var memory = new MemoryStatus { Length = (uint)Marshal.SizeOf<MemoryStatus>() };
        if (!GlobalMemoryStatusEx(ref memory)) throw new Win32Exception();
        CheckMemory(memory.AvailablePhysical, memory.AvailableCommit);
        return memory;
    }

    internal static long Headroom(long cap, long used)
    {
        var memory = ReadMemory();
        return Math.Max(0, Math.Min(cap - used, Math.Min(
            (long)memory.AvailablePhysical - 2 * GiB, (long)memory.AvailableCommit - 3 * GiB)));
    }

    internal static void CheckMemory(ulong physical, ulong commit)
    {
        if (physical < 2 * GiB || commit < 3 * GiB)
            throw new IOException($"Low system memory ({physical / (double)GB:F2} GB physical RAM available, " +
                $"{commit / (double)GB:F2} GB Windows commit available). Close other applications and retry. " +
                $"Keep {2 * GiB / (double)GB:F2} GB of RAM and {3 * GiB / (double)GB:F2} GB of commit available.");
    }

    private void CheckDisk(string directory)
    {
        if (!GetDiskFreeSpaceEx(directory, out ulong free, out _, out _)) throw new Win32Exception();
        if (free < ReserveBytes)
            throw new IOException($"Only {free / (double)GB:F2} GB free on the volume containing {directory}. " +
                $"Free up space before converting. The safety reserve is {ReserveLabel}.");
    }

    // The worker waits for its input until the OS has attached and verified the limit.
    public SafeFileHandle CreateJob(out long cap)
    {
        // Leave commit headroom even if a single allocation outruns the monitor.
        cap = Math.Min(MaxRamGiB * GiB, (long)ReadMemory().AvailableCommit - 3 * GiB);
        if (cap < GiB)
            throw new IOException($"Only {Math.Max(0, cap) / (double)GB:F2} GB is available to the worker after reserving system commit. Close unused applications and retry.");
        var job = CreateJobObject(IntPtr.Zero, null);
        if (job.IsInvalid) throw new Win32Exception();
        const uint processMemory = 0x100, killOnClose = 0x2000;
        const int extendedLimitInformation = 9;
        var limits = new ExtendedLimits
        {
            Flags = processMemory | killOnClose,
            ProcessMemoryLimit = (nuint)cap,
        };
        if (SetInformationJobObject(job, extendedLimitInformation, ref limits, Marshal.SizeOf<ExtendedLimits>()))
        {
            if (QueryInformationJobObject(job, extendedLimitInformation, out var actual, Marshal.SizeOf<ExtendedLimits>(), IntPtr.Zero)
                && (actual.Flags & limits.Flags) == limits.Flags && actual.ProcessMemoryLimit == limits.ProcessMemoryLimit)
                return job;
        }
        job.Dispose();
        throw new IOException("Windows could not confirm the worker memory limit. Conversion stopped.");
    }

    public static void Attach(SafeFileHandle job, SafeProcessHandle process)
    {
        if (!AssignProcessToJobObject(job, process))
            throw new Win32Exception(Marshal.GetLastWin32Error(), "Could not apply the Windows memory limit. Conversion stopped.");
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct MemoryStatus
    {
        public uint Length, Load;
        public ulong TotalPhysical, AvailablePhysical, TotalCommit, AvailableCommit;
        public ulong TotalVirtual, AvailableVirtual, AvailableExtendedVirtual;
    }

    // JOBOBJECT_EXTENDED_LIMIT_INFORMATION on the x64 Windows CLI target.
    [StructLayout(LayoutKind.Sequential)]
    private struct ExtendedLimits
    {
        public long ProcessTime, JobTime;
        public uint Flags;
        public nuint MinWorkingSet, MaxWorkingSet;
        public uint ActiveProcesses;
        public nuint Affinity;
        public uint Priority, Scheduling;
        public ulong Reads, Writes, Other, ReadBytes, WriteBytes, OtherBytes;
        public nuint ProcessMemoryLimit, JobMemoryLimit, PeakProcessMemory, PeakJobMemory;
    }

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool GlobalMemoryStatusEx(ref MemoryStatus status);

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool GetDiskFreeSpaceEx(string directory, out ulong free, out ulong total, out ulong totalFree);

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern SafeFileHandle CreateJobObject(IntPtr attributes, string? name);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool SetInformationJobObject(SafeFileHandle job, int type, ref ExtendedLimits limits, int size);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool QueryInformationJobObject(SafeFileHandle job, int type, out ExtendedLimits limits, int size, IntPtr returned);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool AssignProcessToJobObject(SafeFileHandle job, SafeProcessHandle process);
}
