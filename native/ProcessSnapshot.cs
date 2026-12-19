using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;

// Both read-only samplers need only the summary of each process. Enumerating
// Process.Threads creates a managed object for every thread on the machine.
internal sealed class ProcessSnapshot {
    public int Id, ThreadCount, Session;
    public long WorkingSet;
    public string Name;

    // The public SYSTEM_PROCESS_INFORMATION prefix through WorkingSetSize.
    // Do not interpret reserved fields. Use GetProcessTimes on the caller's
    // own limited-query handle for CPU and identity, including on fallback.
    [StructLayout(LayoutKind.Sequential)]
    struct Header {
        public uint Next, Threads;
        public long Reserved1, Reserved2, Reserved3, Reserved4, Reserved5, Reserved6;
        public ushort NameLength, NameCapacity;
        public IntPtr Name;
        public int BasePriority;
        public IntPtr Pid, Parent;
        public uint HandleCount, SessionId;
        public IntPtr Reserved7;
        public UIntPtr PeakVirtual, Virtual;
        public uint Reserved8;
        public UIntPtr PeakWorking, Working;
    }

    [DllImport("ntdll.dll")]
    static extern int NtQuerySystemInformation(int kind, IntPtr data, int length, out int actual);
    static int bufferSize = 1024 * 1024;
    static readonly int stride = Marshal.SizeOf(typeof(Header));

    public static List<ProcessSnapshot> Read() {
        try {
            for (int attempt = 0; attempt < 3; attempt++) {
                int bytes = bufferSize, used;
                IntPtr block = Marshal.AllocHGlobal(bytes);
                try {
                    int status = NtQuerySystemInformation(5, block, bytes, out used);
                    if (status == unchecked((int)0xC0000004) && used > bytes && used < 64 * 1024 * 1024) {
                        bufferSize = used + 256 * 1024;
                        continue;
                    }
                    if (status != 0 || used > bytes) break;
                    var list = new List<ProcessSnapshot>(512);
                    int offset = 0;
                    while (offset <= used - stride) {
                        var header = (Header)Marshal.PtrToStructure(IntPtr.Add(block, offset), typeof(Header));
                        long nameOffset = header.Name.ToInt64() - block.ToInt64();
                        if (header.NameLength > 0 && (nameOffset < 0 || nameOffset > used - header.NameLength ||
                            header.NameLength % 2 != 0 || header.NameLength > header.NameCapacity)) break;
                        int pid = header.Pid.ToInt32();
                        string name = header.NameLength == 0 ? (pid == 0 ? "Idle" : "System")
                            : Marshal.PtrToStringUni(header.Name, header.NameLength / 2);
                        if (name.EndsWith(".exe", StringComparison.OrdinalIgnoreCase)) name = name.Substring(0, name.Length - 4);
                        list.Add(new ProcessSnapshot { Id = pid, Name = name, Session = (int)header.SessionId, WorkingSet = checked((long)header.Working.ToUInt64()),
                            ThreadCount = checked((int)header.Threads) });
                        if (header.Next == 0) return list;
                        if (header.Next < stride || header.Next > used - offset) break;
                        offset += (int)header.Next;
                    }
                    break;
                } finally { Marshal.FreeHGlobal(block); }
            }
        } catch (Exception) { /* unsupported Windows data layout, use managed enumeration */ }

        var fallback = new List<ProcessSnapshot>();
        foreach (var p in Process.GetProcesses()) using (p) {
            try {
                fallback.Add(new ProcessSnapshot { Id = p.Id, Name = p.ProcessName, Session = p.SessionId, WorkingSet = p.WorkingSet64, ThreadCount = p.Threads.Count });
            } catch (InvalidOperationException) { } catch (System.ComponentModel.Win32Exception) { }
        }
        return fallback;
    }

    [DllImport("kernel32.dll")]
    static extern SafeProcessHandle OpenProcess(uint access, bool inherit, int pid);
    [DllImport("kernel32.dll")]
    static extern bool GetProcessTimes(SafeProcessHandle process, out long created, out long exited, out long kernel, out long user);

    public bool Times(out long started, out double seconds) {
        started = 0; seconds = 0;
        long exited, kernel, user;
        using (var handle = OpenProcess(0x1000, false, Id)) {
            if (handle.IsInvalid || !GetProcessTimes(handle, out started, out exited, out kernel, out user)) return false;
            seconds = (kernel + user) / 10000000.0;
            return true;
        }
    }
}
