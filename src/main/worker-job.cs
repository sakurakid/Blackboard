// Started once by the Windows utility process, before any project command.
// The only candidate is the owner of our two private pipes. There is no PID
// argument, no lookup by name and no access to other applications' jobs.
using System;
using System.Runtime.InteropServices;
[assembly: System.Reflection.AssemblyTitle("Blackboard worker lifetime")]
[assembly: System.Reflection.AssemblyProduct("Blackboard")]
public static class BlackboardWorker {
    [StructLayout(LayoutKind.Sequential)]
    struct Limits {
        public long processTime, jobTime;
        public uint flags;
        public UIntPtr minWorking, maxWorking;
        public uint active;
        public UIntPtr affinity;
        public uint priority, scheduling;
        public ulong reads, writes, other, readBytes, writeBytes, otherBytes;
        public UIntPtr processMemory, jobMemory, peakProcess, peakJob;
    }
    const string Kernel = "kernel32.dll";
    [DllImport(Kernel, SetLastError = true)]
    static extern IntPtr OpenProcess(uint access, bool inherit, int pid);
    [DllImport(Kernel, SetLastError = true, CharSet = CharSet.Unicode)]
    static extern IntPtr CreateJobObject(IntPtr security, string name);
    [DllImport(Kernel, SetLastError = true)]
    static extern bool SetInformationJobObject(IntPtr job, int type, ref Limits limits, int size);
    [DllImport(Kernel, SetLastError = true)]
    static extern bool DuplicateHandle(IntPtr current, IntPtr src, IntPtr target, out IntPtr copy, uint access, bool inherit, uint options);
    [DllImport(Kernel, SetLastError = true)]
    static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
    [DllImport(Kernel)] static extern bool CloseHandle(IntPtr h);
    [DllImport(Kernel, SetLastError = true)] static extern IntPtr GetStdHandle(int n);
    [DllImport(Kernel, SetLastError = true)] static extern bool GetNamedPipeServerProcessId(IntPtr pipe, out int owner);

    static int Fail(string stage) {
        int code = Marshal.GetLastWin32Error();
        Console.Error.WriteLine(stage + " " + code);
        return 1;
    }

    public static int Main() {
        int pid, peer;
        if (!GetNamedPipeServerProcessId(GetStdHandle(-10), out pid) ||
           !GetNamedPipeServerProcessId(GetStdHandle(-11), out peer)) return Fail("pipe");
        if (pid <= 0 || peer != pid) return 2;
        string nonce = Console.ReadLine();
        Guid value;
        if (!Guid.TryParseExact(nonce, "D", out value)) return 2;
        // The process that started us must still have its end of both
        // private pipes after we pin its handle. Never reopen by PID.
        const uint SetQuota = 0x100, Duplicate = 0x40, Terminate = 0x1;
        IntPtr worker = OpenProcess(SetQuota | Duplicate | Terminate, false, pid);
        if (worker == IntPtr.Zero) return Fail("worker");
        IntPtr job = IntPtr.Zero;
        try {
            Console.WriteLine("ready " + nonce);
            if (Console.ReadLine() != "ack " + nonce) return 2;
            job = CreateJobObject(IntPtr.Zero, null);
            if (job == IntPtr.Zero) return Fail("create");
            Limits limits = new Limits();
            limits.flags = 0x2000; // JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
            if (!SetInformationJobObject(job, 9, ref limits, Marshal.SizeOf(typeof(Limits)))) return Fail("limits");
            // Transfer ownership before assigning. Only the worker must
            // retain the handle: never allow new CLI children to inherit it.
            IntPtr copy;
            if (!DuplicateHandle(new IntPtr(-1), job, worker, out copy, 0, false, 2)) return Fail("transfer");
            if (!AssignProcessToJobObject(job, worker)) return Fail("assign");
            return 0;
        } finally {
            if (job != IntPtr.Zero) CloseHandle(job);
            CloseHandle(worker);
        }
    }
}
