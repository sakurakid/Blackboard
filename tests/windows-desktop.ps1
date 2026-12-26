# Windows PowerShell 5.1. Both the launcher and the child load the same desktop checks.
param([switch]$Verify)
$ErrorActionPreference = 'Stop'
if ($env:BB_TEST_DESKTOP -notmatch '^BlackboardTest-[0-9a-f-]{36}$') { throw 'Missing test desktop id' }
Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Text;

public static class TestDesktop {
    [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)]
    struct Startup {
        public int cb;
        public string reserved, desktop, title;
        public int x,y,w,h,xChars,yChars,attrs,flags;
        public short show, reservedSize;
        public IntPtr reserved2,input,output,error;
    }
    [StructLayout(LayoutKind.Sequential)]
    struct ProcessInfo { public IntPtr process,thread; public int pid,tid; }
    [StructLayout(LayoutKind.Sequential)]
    struct Limits {
        public long processTime,jobTime;
        public uint flags;
        public UIntPtr minWorking,maxWorking;
        public uint active;
        public UIntPtr affinity;
        public uint priority,scheduling;
        public ulong reads,writes,other,readBytes,writeBytes,otherBytes;
        public UIntPtr processMemory,jobMemory,peakProcess,peakJob;
    }
    const string User="user32.dll", Kernel="kernel32.dll";
    [DllImport(User, SetLastError=true, CharSet=CharSet.Unicode)]
    static extern IntPtr CreateDesktop(string name,IntPtr device,IntPtr mode,int flags,int rights,IntPtr security);
    [DllImport(User)] static extern bool CloseDesktop(IntPtr desktop);
    [DllImport(User, SetLastError=true)] static extern IntPtr OpenInputDesktop(int flags,bool inherit,int rights);
    [DllImport(User, SetLastError=true)] static extern IntPtr GetThreadDesktop(int id);
    [DllImport(Kernel)] static extern int GetCurrentThreadId();
    [DllImport(User, SetLastError=true, CharSet=CharSet.Unicode)]
    static extern bool GetUserObjectInformation(IntPtr obj,int field,StringBuilder name,int bytes,out int needed);
    [DllImport(Kernel, SetLastError=true, CharSet=CharSet.Unicode)]
    static extern bool CreateProcess(string exe,StringBuilder cmd,IntPtr pa,IntPtr ta,bool inherit,uint flags,
        IntPtr env,string cwd,ref Startup si,out ProcessInfo pi);
    [DllImport(Kernel, SetLastError=true, CharSet=CharSet.Unicode)]
    static extern IntPtr CreateJobObject(IntPtr security,string name);
    [DllImport(Kernel, SetLastError=true)]
    static extern bool SetInformationJobObject(IntPtr job,int type,ref Limits limits,int size);
    [DllImport(Kernel, SetLastError=true)] static extern bool AssignProcessToJobObject(IntPtr job,IntPtr process);
    [DllImport(Kernel, SetLastError=true)] static extern uint ResumeThread(IntPtr thread);
    [DllImport(Kernel, SetLastError=true)] static extern uint WaitForSingleObject(IntPtr handle,uint ms);
    [DllImport(Kernel, SetLastError=true)] static extern bool GetExitCodeProcess(IntPtr process,out int status);
    [DllImport(Kernel)] static extern bool TerminateProcess(IntPtr process,int code);
    [DllImport(Kernel)] static extern bool CloseHandle(IntPtr handle);

    delegate bool Visit(IntPtr window,IntPtr data);
    [DllImport(User)] static extern bool EnumDesktopWindows(IntPtr desk,Visit visit,IntPtr data);
    [DllImport(User)] static extern bool IsWindowVisible(IntPtr window);
    [DllImport(User)] static extern IntPtr GetForegroundWindow();

    static void Check(bool ok) {
        if(!ok) throw new Win32Exception(Marshal.GetLastWin32Error());
    }
    static string Name(IntPtr obj) {
        Check(obj!=IntPtr.Zero);
        var name=new StringBuilder(256);
        int needed;
        Check(GetUserObjectInformation(obj,2,name,512,out needed)); // UOI_NAME
        return name.ToString();
    }
    public static void Verify(string expected) {
        if(Name(GetThreadDesktop(GetCurrentThreadId()))!=expected)
            throw new Exception("Test child is not on the private desktop. Refusing to launch UI.");
        var active=OpenInputDesktop(0,false,1);
        try {
            if(Name(active)==expected) throw new Exception("Test desktop must not be the input desktop.");
        } finally { if(active!=IntPtr.Zero) CloseDesktop(active); }
    }

    public static int Run(string node,string root,string name) {
        var zero=IntPtr.Zero;
        // Read, create windows, enumerate, write. No DESKTOP_SWITCHDESKTOP.
        var desktop=CreateDesktop(name,zero,zero,0,0xC3,zero);
        Check(desktop!=zero);
        var job=zero;
        var pi=new ProcessInfo();
        try {
            job=CreateJobObject(zero,null);
            Check(job!=zero);
            var limits=new Limits { flags=0x2000 }; // JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
            Check(SetInformationJobObject(job,9,ref limits,Marshal.SizeOf(typeof(Limits))));
            var si=new Startup { cb=Marshal.SizeOf(typeof(Startup)),desktop=name,flags=1,show=0 };
            var cmd=new StringBuilder("\""+node+"\" tests/windows-desktop.cjs --child");
            // CREATE_NO_WINDOW | CREATE_SUSPENDED. Bind only this new child to the job.
            Check(CreateProcess(node,cmd,zero,zero,false,0x08000004,zero,root,ref si,out pi));
            try {
                Check(AssignProcessToJobObject(job,pi.process));
                Check(ResumeThread(pi.thread)!=0xffffffff);
            } catch {
                TerminateProcess(pi.process,1);
                throw;
            }
            uint state;
            int visible=0,samples=0;
            while((state=WaitForSingleObject(pi.process,150))==258) {
                // Limit observation to windows on our own desktop.
                bool seen=false,conflict=false;
                var foreground=GetForegroundWindow();
                EnumDesktopWindows(desktop,delegate(IntPtr window,IntPtr data) {
                    seen |= IsWindowVisible(window);
                    conflict |= foreground==window;
                    return true;
                },zero);
                if(conflict) throw new Exception("A test window became the foreground window");
                if(seen) visible++;
                samples++;
            }
            Check(state==0);
            Console.WriteLine("Isolated desktop: {0} samples, {1} with visible UI, no foreground match",samples,visible);
            int code;
            Check(GetExitCodeProcess(pi.process,out code));
            return code;
        } finally {
            if(pi.thread!=zero) CloseHandle(pi.thread);
            if(pi.process!=zero) CloseHandle(pi.process);
            if(job!=zero) CloseHandle(job);
            CloseDesktop(desktop);
        }
    }
}
'@
if ($Verify) {
    [TestDesktop]::Verify($env:BB_TEST_DESKTOP)
    Write-Output 'Verified private non-input Windows desktop'
    exit 0
}
$root = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).ProviderPath
Write-Output 'Starting Windows UI tests on an isolated desktop'
exit ([TestDesktop]::Run($env:BB_TEST_NODE, $root, $env:BB_TEST_DESKTOP))
