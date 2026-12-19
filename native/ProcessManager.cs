using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Web.Script.Serialization;
using Microsoft.Win32.SafeHandles;

internal static class ProcessManager {
    const uint Query = 0x1000, Terminate = 0x0001, Synchronize = 0x100000;
    static readonly HashSet<string> Protected = new HashSet<string>(StringComparer.OrdinalIgnoreCase) {
        "System", "Registry", "Idle", "Secure System", "Memory Compression", "smss.exe", "csrss.exe",
        "wininit.exe", "winlogon.exe", "services.exe", "lsass.exe", "lsaiso.exe", "svchost.exe",
        "dwm.exe", "explorer.exe", "fontdrvhost.exe", "sihost.exe", "logonui.exe", "taskmgr.exe",
        "shellexperiencehost.exe", "startmenuexperiencehost.exe", "securityhealthservice.exe",
        "msmpeng.exe", "nissrv.exe", "securityhealthsystray.exe", "audiodg.exe", "wudfhost.exe",
        "until 23.exe", "until 23 community.exe", "sys-telemetry.exe", "process-manager.exe", "everything-ipc.exe"
    };
    static readonly int Session = Process.GetCurrentProcess().SessionId;
    static readonly int Self = Process.GetCurrentProcess().Id;
    static readonly JavaScriptSerializer Json = new JavaScriptSerializer { MaxJsonLength = 8388608 };
    [DllImport("kernel32.dll")]
    static extern bool GetSystemTimes(out ulong idle, out ulong kernel, out ulong user);
    [StructLayout(LayoutKind.Sequential)]
    struct MemoryStatus {
        public uint length, load;
        public ulong total, free, page, pageFree, virtualSize, virtualFree, extended;
    }
    [DllImport("kernel32.dll")]
    static extern bool GlobalMemoryStatusEx(ref MemoryStatus value);
    static ulong lastTotal, lastIdle;
    static double? CpuPercent() {
        ulong idle, kernel, user;
        if (!GetSystemTimes(out idle, out kernel, out user)) return null;
        // System kernel time already includes idle time.
        ulong total = kernel + user;
        double? value = null;
        if (lastTotal != 0 && total > lastTotal && idle >= lastIdle)
            value = Math.Round(Math.Max(0, 100.0 - (idle - lastIdle) * 100.0 / (total - lastTotal)), 1);
        lastTotal = total;
        lastIdle = idle;
        return value;
    }
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern SafeProcessHandle OpenProcess(uint access, bool inherit, int pid);
    [DllImport("kernel32.dll")]
    static extern bool GetProcessTimes(SafeProcessHandle h, out long created, out long exited, out long kernel, out long user);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
    static extern bool QueryFullProcessImageName(SafeProcessHandle h, uint flags, StringBuilder name, ref int len);
    [DllImport("kernel32.dll")]
    static extern bool IsProcessCritical(SafeProcessHandle h, out bool critical);
    [DllImport("kernel32.dll")]
    static extern bool ProcessIdToSessionId(int pid, out int session);
    [DllImport("kernel32.dll")]
    static extern bool TerminateProcess(SafeProcessHandle h, uint code);
    [DllImport("kernel32.dll")]
    static extern uint WaitForSingleObject(SafeProcessHandle h, uint ms);
    delegate bool WindowCallback(IntPtr w, IntPtr state);
    [DllImport("user32.dll")]
    static extern bool EnumWindows(WindowCallback f, IntPtr state);
    [DllImport("user32.dll")]
    static extern bool IsWindowVisible(IntPtr w);
    [DllImport("user32.dll")]
    static extern uint GetWindowThreadProcessId(IntPtr w, out int pid);
    [DllImport("user32.dll")]
    static extern IntPtr GetWindow(IntPtr w, uint flag);

    static string Image(SafeProcessHandle h) {
        var text = new StringBuilder(1024);
        int len = text.Capacity;
        return QueryFullProcessImageName(h, 0, text, ref len) ? text.ToString() : "";
    }
    static string Restriction(int pid, string image, SafeProcessHandle h, int session = -1) {
        bool critical;
        if (pid <= 4 || pid == Self || (session < 0 && !ProcessIdToSessionId(pid, out session)) || session == 0 || session != Session) return "system";
        if (image.Length == 0 || h.IsInvalid) return "access";
        if (Protected.Contains(Path.GetFileName(image))) return "protected";
        if (!IsProcessCritical(h, out critical) || critical) return "system";
        return "";
    }
    // Only reuse names for the same creation time, for one snapshot. The
    // separate End command always rechecks image, session and critical flag.
    static Dictionary<int, Tuple<long,string>> images = new Dictionary<int, Tuple<long,string>>();
    static void Snapshot() {
        var visible = new HashSet<int>();
        EnumWindows(delegate(IntPtr w, IntPtr unused) {
            if (IsWindowVisible(w) && GetWindow(w, 4) == IntPtr.Zero) {
                int pid;
                if (GetWindowThreadProcessId(w, out pid) != 0) visible.Add(pid);
            }
            return true;
        }, IntPtr.Zero);
        var rows = new List<object>();
        var nextImages = new Dictionary<int, Tuple<long,string>>(images.Count);
        var tick = Stopwatch.GetTimestamp() * 1000.0 / Stopwatch.Frequency;
        foreach (var p in ProcessSnapshot.Read()) {
            try {
                int pid = p.Id;
                if (pid == Self) continue;
                string name = p.Name;
                long created = 0, exited, kernel, user;
                double? cpuMs = null;
                using (var h = OpenProcess(Query, false, pid)) {
                    if (!h.IsInvalid && GetProcessTimes(h, out created, out exited, out kernel, out user))
                        cpuMs = (kernel + user) / 10000.0;
                    Tuple<long,string> cached;
                    string image = h.IsInvalid ? "" :
                        created > 0 && images.TryGetValue(pid, out cached) && cached.Item1 == created ? cached.Item2 : Image(h);
                    if (image.Length > 0) {
                        name = Path.GetFileName(image);
                        if (created > 0) nextImages[pid] = Tuple.Create(created, image);
                    }
                    string reason = Restriction(pid, image, h, p.Session);
                    if (created <= 0 && reason == "") reason = "access";
                    string kind = reason == "system" || reason == "access" ? "system" : visible.Contains(pid) ? "app" : "background";
                    rows.Add(new { pid, name, image, kind, reason, started = created.ToString(CultureInfo.InvariantCulture),
                        cpuMs, memMb = Math.Round(p.WorkingSet / 1048576.0, 1), threads = p.ThreadCount });
                }
            } catch (InvalidOperationException) { } catch (System.ComponentModel.Win32Exception) { }
        }
        images = nextImages;
        var mem = new MemoryStatus { length = (uint)Marshal.SizeOf(typeof(MemoryStatus)) };
        double? memory = null;
        if (GlobalMemoryStatusEx(ref mem) && mem.total > 0)
            memory = Math.Round(100.0 * (mem.total - mem.free) / mem.total, 1);
        Console.WriteLine(Json.Serialize(new { tick, cores = Environment.ProcessorCount, rows, cpu = CpuPercent(), memory }));
    }
    // Pin the exact process before checking identity. Never reopen by PID after checking.
    static string End(int pid, long expected) {
        if (pid <= 4 || pid == Self || expected <= 0) return "protected";
        using (var h = OpenProcess(Query | Terminate | Synchronize, false, pid)) {
            if (h.IsInvalid) return Marshal.GetLastWin32Error() == 87 ? "gone" : "access";
            long created, exited, kernel, user;
            if (!GetProcessTimes(h, out created, out exited, out kernel, out user)) return "access";
            if (created != expected || WaitForSingleObject(h, 0) != 258) return "gone";
            string reason = Restriction(pid, Image(h), h);
            if (reason.Length != 0) return reason;
            if (!TerminateProcess(h, 1)) return "access";
            return WaitForSingleObject(h, 3000) == 0 ? "ended" : "pending";
        }
    }
    static int Main(string[] args) {
        Console.OutputEncoding = new UTF8Encoding(false);
        try {
            if (args.Length == 1 && args[0] == "list") { Snapshot(); return 0; }
            // This pipe only accepts read requests. Termination still uses a separate,
            // confirmed one-shot command and revalidates the target on its own handle.
            if (args.Length == 1 && args[0] == "serve") {
                while (Console.ReadLine() == "list") Snapshot();
                return 0;
            }
            int pid; long stamp;
            if (args.Length == 3 && args[0] == "end" && Int32.TryParse(args[1], out pid) && Int64.TryParse(args[2], out stamp)) {
                Console.WriteLine(End(pid, stamp)); return 0;
            }
        } catch (Exception e) { Console.Error.WriteLine(e.GetType().Name); }
        return 1;
    }
}
