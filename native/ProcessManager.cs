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
    static string Restriction(int pid, string image, SafeProcessHandle h) {
        int session;
        bool critical;
        if (pid <= 4 || pid == Self || !ProcessIdToSessionId(pid, out session) || session == 0 || session != Session) return "system";
        if (image.Length == 0 || h.IsInvalid) return "access";
        if (Protected.Contains(Path.GetFileName(image))) return "protected";
        if (!IsProcessCritical(h, out critical) || critical) return "system";
        return "";
    }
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
        var tick = Stopwatch.GetTimestamp() * 1000.0 / Stopwatch.Frequency;
        foreach (var p in Process.GetProcesses()) using (p) {
            try {
                int pid = p.Id;
                if (pid == Self) continue;
                string name = p.ProcessName;
                long created = 0, exited, kernel, user;
                double? cpuMs = null;
                using (var h = OpenProcess(Query, false, pid)) {
                    string image = h.IsInvalid ? "" : Image(h);
                    if (image.Length > 0) name = Path.GetFileName(image);
                    if (!h.IsInvalid && GetProcessTimes(h, out created, out exited, out kernel, out user))
                        cpuMs = (kernel + user) / 10000.0;
                    string reason = Restriction(pid, image, h);
                    if (created <= 0 && reason == "") reason = "access";
                    string kind = reason == "system" || reason == "access" ? "system" : visible.Contains(pid) ? "app" : "background";
                    rows.Add(new { pid, name, image, kind, reason, started = created.ToString(CultureInfo.InvariantCulture),
                        cpuMs, memMb = Math.Round(p.WorkingSet64 / 1048576.0, 1), threads = p.Threads.Count });
                }
            } catch (InvalidOperationException) { } catch (System.ComponentModel.Win32Exception) { }
        }
        Console.WriteLine(Json.Serialize(new { tick, cores = Environment.ProcessorCount, rows }));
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
            int pid; long stamp;
            if (args.Length == 3 && args[0] == "end" && Int32.TryParse(args[1], out pid) && Int64.TryParse(args[2], out stamp)) {
                Console.WriteLine(End(pid, stamp)); return 0;
            }
        } catch (Exception e) { Console.Error.WriteLine(e.GetType().Name); }
        return 1;
    }
}
