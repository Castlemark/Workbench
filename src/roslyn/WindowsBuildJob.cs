using System;
using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading.Tasks;

public static class WindowsBuildJob
{
    [StructLayout(LayoutKind.Sequential)]
    private struct BasicLimits
    {
        public long ProcessTime, JobTime;
        public uint Flags;
        public UIntPtr MinWorkingSet, MaxWorkingSet;
        public uint ActiveProcesses;
        public UIntPtr Affinity;
        public uint PriorityClass, SchedulingClass;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct ExtendedLimits
    {
        public BasicLimits Basic;
        public ulong ReadOperations, WriteOperations, OtherOperations, ReadBytes, WriteBytes, OtherBytes;
        public UIntPtr ProcessMemory, JobMemory, PeakProcessMemory, PeakJobMemory;
    }

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern IntPtr CreateJobObject(IntPtr attributes, string name);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool SetInformationJobObject(IntPtr job, int informationClass, ref ExtendedLimits limits, uint size);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);

    [DllImport("kernel32.dll")]
    private static extern IntPtr GetCurrentProcess();

    public static int Run(string executable, string arguments, string directory)
    {
        // Join before launching MSBuild, so it inherits the job before it can create any children.
        // Only this launcher owns the non-inheritable handle. Windows closes it at launcher exit.
        IntPtr job = CreateJobObject(IntPtr.Zero, null);
        if (job == IntPtr.Zero)
            throw new Win32Exception();
        const uint killOnJobClose = 0x2000;
        const int extendedLimitInformation = 9;
        var limits = new ExtendedLimits { Basic = new BasicLimits { Flags = killOnJobClose } };
        if (!SetInformationJobObject(job, extendedLimitInformation, ref limits, (uint)Marshal.SizeOf(typeof(ExtendedLimits)))
            || !AssignProcessToJobObject(job, GetCurrentProcess()))
            throw new Win32Exception();

        var start = new ProcessStartInfo(executable, arguments) {
            WorkingDirectory = directory,
            UseShellExecute = false,
            CreateNoWindow = true,
            RedirectStandardInput = true,
            RedirectStandardOutput = true,
            RedirectStandardError = true
        };
        using (var build = Process.Start(start))
        {
            build.StandardInput.Close();
            Task stdout = build.StandardOutput.BaseStream.CopyToAsync(Console.OpenStandardOutput());
            Task stderr = build.StandardError.BaseStream.CopyToAsync(Console.OpenStandardError());
            build.WaitForExit();
            // Descendants may keep the build's pipes open after MSBuild exits.
            Task.WaitAll(stdout, stderr);
            return build.ExitCode;
        }
    }
}
