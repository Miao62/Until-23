using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Management;
using System.Net.NetworkInformation;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using Microsoft.Win32;

namespace SysTelemetry {
    static class Program {
        [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Auto)]
        struct MEMORYSTATUSEX {
            public uint dwLength;
            public uint dwMemoryLoad;
            public ulong ullTotalPhys;
            public ulong ullAvailPhys;
            public ulong ullTotalPageFile;
            public ulong ullAvailPageFile;
            public ulong ullTotalVirtual;
            public ulong ullAvailVirtual;
            public ulong ullAvailExtendedVirtual;
        }

        [DllImport("kernel32.dll", CharSet = CharSet.Auto, SetLastError = true)]
        static extern bool GlobalMemoryStatusEx(ref MEMORYSTATUSEX lpBuffer);

        [DllImport("kernel32.dll")]
        static extern ulong GetTickCount64();

        static readonly JavaScriptSerializer Json = new JavaScriptSerializer();

        static string GetCpuName() {
            try {
                using (var k = Registry.LocalMachine.OpenSubKey(@"HARDWARE\DESCRIPTION\System\CentralProcessor\0")) {
                    var name = k != null ? k.GetValue("ProcessorNameString") as string : null;
                    if (!string.IsNullOrWhiteSpace(name)) return string.Join(" ", name.Split(new[] { ' ' }, StringSplitOptions.RemoveEmptyEntries));
                }
            } catch { }
            return "Processor";
        }

        static int GetBaseClockMhz() {
            try {
                using (var k = Registry.LocalMachine.OpenSubKey(@"HARDWARE\DESCRIPTION\System\CentralProcessor\0")) {
                    var mhz = k != null ? k.GetValue("~MHz") : null;
                    if (mhz != null) return Convert.ToInt32(mhz);
                }
            } catch { }
            return 0;
        }

        static void DetectFallbackGpuInfo(out string gpuName, out double vramTotalMb) {
            gpuName = "";
            vramTotalMb = 0;
            try {
                using (var root = Registry.LocalMachine.OpenSubKey(@"SYSTEM\CurrentControlSet\Control\Class\{4d36e968-e325-11ce-bfc1-08002be10318}")) {
                    if (root == null) return;
                    foreach (var sub in root.GetSubKeyNames()) {
                        if (sub.Length != 4) continue;
                        using (var k = root.OpenSubKey(sub)) {
                            if (k == null) continue;
                            var desc = (k.GetValue("DriverDesc") as string) ?? "";
                            if (string.IsNullOrWhiteSpace(desc)) continue;
                            var lower = desc.ToLowerInvariant();
                            if (lower.Contains("virtual") || lower.Contains("microsoft basic") || lower.Contains("remote")) continue;
                            double mb = 0;
                            var qw = k.GetValue("HardwareInformation.qwMemorySize");
                            if (qw is long) mb = ((long)qw) / 1048576.0;
                            else if (qw is ulong) mb = ((ulong)qw) / 1048576.0;
                            else {
                                var dw = k.GetValue("HardwareInformation.MemorySize");
                                if (dw is int) mb = ((uint)(int)dw) / 1048576.0;
                                else if (dw is byte[] && ((byte[])dw).Length >= 4) mb = BitConverter.ToUInt32((byte[])dw, 0) / 1048576.0;
                            }
                            if (string.IsNullOrEmpty(gpuName) || mb > vramTotalMb) {
                                gpuName = desc.Trim();
                                vramTotalMb = Math.Round(mb, 0);
                            }
                        }
                    }
                }
            } catch { }
        }

        static string FindNvidiaSmi() {
            string[] paths = {
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.System), "nvidia-smi.exe"),
                @"C:\Program Files\NVIDIA Corporation\NVSMI\nvidia-smi.exe"
            };
            foreach (var p in paths) if (File.Exists(p)) return p;
            return null;
        }

        sealed class GpuUsage {
            public double Engine, Bytes;
            public string ProcessName;
        }

        // Read all instances together. Keep one baseline for rate calculation;
        // new or vanished engines never require per-instance handles.
        sealed class ProcessGpuSampler {
            CounterQuery gpu;
            volatile bool ready;
            PerformanceCounterCategory Engines, Memory;
            InstanceDataCollection previous;
            public readonly Dictionary<int, GpuUsage> Usage = new Dictionary<int, GpuUsage>();
            public DateTime SampleTime;
            public double Total3D;
            public bool HasEngines, HasMemory;

            static InstanceDataCollection Read(PerformanceCounterCategory category, string counter) {
                try { return category.ReadCategory()[counter]; } catch { return null; }
            }

            static int PidOf(string instance) {
                int start = instance.IndexOf("pid_", StringComparison.OrdinalIgnoreCase);
                if (start < 0) return 0;
                start += 4;
                int end = instance.IndexOf('_', start);
                int pid;
                return end > start && int.TryParse(instance.Substring(start, end - start), out pid) ? pid : 0;
            }

            GpuUsage ForPid(int pid) {
                GpuUsage usage;
                if (!Usage.TryGetValue(pid, out usage)) Usage[pid] = usage = new GpuUsage();
                return usage;
            }

            // Wildcard GPU counters can take over a second to initialize.
            // Let CPU, RAM and disk appear without waiting for process VRAM.
            public void Start() {
                var thread = new Thread(delegate() {
                    try {
                        gpu = new CounterQuery(@"\GPU Engine(*)\Utilization Percentage", @"\GPU Process Memory(*)\Dedicated Usage");
                        if (!gpu.Ready) PrimeManaged();
                        ready = true;
                    } catch { /* GPU process counters are optional on older drivers. */ }
                });
                thread.IsBackground = true;
                thread.Start();
            }

            void PrimeManaged() {
                Engines = new PerformanceCounterCategory("GPU Engine");
                Memory = new PerformanceCounterCategory("GPU Process Memory");
                previous = Read(Engines, "Utilization Percentage");
            }

            public void Close() { if (ready) gpu.Dispose(); }

            public void Refresh(string smi) {
                if (!ready) return;
                Usage.Clear();
                SampleTime = DateTime.UtcNow;
                Total3D = 0;
                if (gpu.Ready) {
                    bool collected = gpu.Collect();
                    HasEngines = collected && gpu.Each(0, delegate(string instance, double percent) {
                        int pid = PidOf(instance);
                        if (pid <= 4) return;
                        ForPid(pid).Engine += percent;
                        if (instance.IndexOf("engtype_3D", StringComparison.OrdinalIgnoreCase) >= 0) Total3D += percent;
                    });
                    HasMemory = collected && gpu.Each(1, delegate(string instance, double bytes) {
                        int pid = PidOf(instance);
                        if (pid > 4) ForPid(pid).Bytes += bytes;
                    });
                    if (HasEngines && HasMemory) return;
                    gpu.Dispose();
                    Usage.Clear();
                    Total3D = 0;
                    PrimeManaged();
                }
                var current = Read(Engines, "Utilization Percentage");
                HasEngines = current != null && previous != null;
                if (HasEngines) {
                    foreach (InstanceData item in current.Values) {
                        int pid = PidOf(item.InstanceName);
                        if (pid <= 4 || !previous.Contains(item.InstanceName)) continue;
                        var old = previous[item.InstanceName].Sample;
                        var sample = item.Sample;
                        if (sample.RawValue < old.RawValue) continue;
                        double percent;
                        if (sample.CounterType == PerformanceCounterType.Timer100Ns) {
                            long elapsed = sample.TimeStamp100nSec - old.TimeStamp100nSec;
                            if (elapsed <= 0) continue;
                            percent = 100.0 * (sample.RawValue - old.RawValue) / elapsed;
                        } else {
                            try { percent = CounterSample.Calculate(old, sample); } catch { continue; }
                        }
                        if (!(percent > 0) || double.IsInfinity(percent)) continue;
                        ForPid(pid).Engine += percent;
                        if (item.InstanceName.IndexOf("engtype_3D", StringComparison.OrdinalIgnoreCase) >= 0) Total3D += percent;
                    }
                }
                previous = current;

                var memory = Read(Memory, "Dedicated Usage");
                HasMemory = memory != null;
                if (memory != null) {
                    foreach (InstanceData item in memory.Values) {
                        int pid = PidOf(item.InstanceName);
                        if (pid > 4 && item.RawValue > 0) ForPid(pid).Bytes += item.RawValue;
                    }
                }
                // WDDM already reports dedicated usage across graphics and compute.
                // Keep the CUDA subprocess only for drivers without memory counters.
                if (HasMemory && memory.Count > 0) return;
                string csv = SmiOutput(smi, "--query-compute-apps=pid,used_gpu_memory");
                if (string.IsNullOrEmpty(csv)) return;
                var cuda = new Dictionary<int, double>();
                foreach (string row in csv.Split('\n')) {
                    string[] fields = row.Split(',');
                    int pid; double mb;
                    if (fields.Length != 2 || !int.TryParse(fields[0], out pid) || pid <= 4 ||
                        !double.TryParse(fields[1].Trim(), NumberStyles.Float, CultureInfo.InvariantCulture, out mb) ||
                        !(mb >= 0) || double.IsInfinity(mb)) continue;
                    double prior;
                    cuda.TryGetValue(pid, out prior);
                    cuda[pid] = prior + mb;
                }
                foreach (var pair in cuda) {
                    var usage = ForPid(pair.Key);
                    usage.Bytes = Math.Max(usage.Bytes, pair.Value * 1048576.0);
                }
            }
        }

        // Dedicated usage is summed across LUIDs, so use capacity across all
        // hardware DXGI adapters as the denominator, including hybrid laptops.
        [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
        struct AdapterDesc {
            [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 128)] public string Description;
            public uint Vendor, Device, Subsystem, Revision;
            public UIntPtr DedicatedVideo, DedicatedSystem, Shared;
            public uint LuidLow; public int LuidHigh; public uint Flags;
        }
        [DllImport("dxgi.dll")] static extern int CreateDXGIFactory1(ref Guid iid, out IntPtr factory);
        [UnmanagedFunctionPointer(CallingConvention.StdCall)]
        delegate int EnumAdapter(IntPtr factory, uint index, out IntPtr adapter);
        [UnmanagedFunctionPointer(CallingConvention.StdCall)]
        delegate int GetDesc(IntPtr adapter, out AdapterDesc desc);

        static Delegate ComMethod(IntPtr obj, int slot, Type type) {
            return Marshal.GetDelegateForFunctionPointer(Marshal.ReadIntPtr(Marshal.ReadIntPtr(obj), slot * IntPtr.Size), type);
        }

        static double DedicatedCapacityMb() {
            IntPtr factory = IntPtr.Zero;
            try {
                var iid = new Guid("770aae78-f26f-4dba-a829-253c83d1b387");
                if (CreateDXGIFactory1(ref iid, out factory) != 0) return 0;
                var next = (EnumAdapter)ComMethod(factory, 12, typeof(EnumAdapter));
                double bytes = 0;
                for (uint i = 0; ; i++) {
                    IntPtr adapter;
                    int hr = next(factory, i, out adapter);
                    if (hr == unchecked((int)0x887A0002)) break; // DXGI_ERROR_NOT_FOUND
                    if (hr != 0) return 0;
                    try {
                        AdapterDesc desc;
                        var read = (GetDesc)ComMethod(adapter, 10, typeof(GetDesc));
                        if (read(adapter, out desc) != 0) return 0;
                        if ((desc.Flags & 2) == 0) bytes += desc.DedicatedVideo.ToUInt64();
                    } finally { Marshal.Release(adapter); }
                }
                return Math.Round(bytes / 1048576.0);
            } catch { return 0; }
            finally { if (factory != IntPtr.Zero) Marshal.Release(factory); }
        }

        sealed class AppUsage {
            public string Name;
            public int Count;
            public double Cpu, MemMb, Gpu, VramMb;
            public Dictionary<string,object> Row(ProcessGpuSampler gpu) {
                var row = new Dictionary<string,object> {
                    { "name", Name }, { "count", Count }, { "cpu", Math.Round(Math.Min(100, Cpu), 1) },
                    { "memMb", Math.Round(MemMb) }
                };
                if (gpu.HasEngines) row["gpuPct"] = Math.Round(Math.Min(100, Gpu), 1);
                if (gpu.HasMemory || VramMb > 0) row["vramMb"] = Math.Round(VramMb);
                return row;
            }
            public double GpuScore(double capacity) {
                return Math.Max(Math.Min(100,Gpu) / 40, Math.Max(VramMb / 1536, capacity > 0 ? VramMb / (capacity * 0.30) : 0));
            }
            public int GpuLevel(double capacity) {
                if (GpuScore(capacity) >= 1) return 2;
                return Gpu >= 15 || VramMb >= 512 || (capacity > 0 && VramMb >= capacity * 0.15) ? 1 : 0;
            }
        }

        static string SmiOutput(string path, string query) {
            if (string.IsNullOrEmpty(path)) return null;
            try {
                var psi = new ProcessStartInfo(path, query + " --format=csv,noheader,nounits") {
                    UseShellExecute = false, CreateNoWindow = true, RedirectStandardOutput = true, RedirectStandardError = true
                };
                using (var p = Process.Start(psi)) {
                    var output = p.StandardOutput.ReadToEndAsync();
                    p.StandardError.ReadToEndAsync();
                    if (!p.WaitForExit(1200)) { p.Kill(); return null; }
                    return p.ExitCode == 0 ? output.GetAwaiter().GetResult() : null;
                }
            } catch { return null; }
        }


        static Dictionary<string, object> ReadNvidiaGpu(string smiPath) {
            if (string.IsNullOrEmpty(smiPath)) return null;
            try {
                string csv = SmiOutput(smiPath, "--query-gpu=name,utilization.gpu,memory.used,memory.total,temperature.gpu");
                if (string.IsNullOrWhiteSpace(csv)) return null;
                string line = csv.Split('\n')[0];
                var parts = line.Split(',');
                if (parts.Length < 5) return null;
                double util, memUsed, memTotal, temp;
                double.TryParse(parts[1].Trim(), NumberStyles.Float, CultureInfo.InvariantCulture, out util);
                double.TryParse(parts[2].Trim(), NumberStyles.Float, CultureInfo.InvariantCulture, out memUsed);
                double.TryParse(parts[3].Trim(), NumberStyles.Float, CultureInfo.InvariantCulture, out memTotal);
                double.TryParse(parts[4].Trim(), NumberStyles.Float, CultureInfo.InvariantCulture, out temp);
                return new Dictionary<string, object> {
                    { "name", parts[0].Trim() },
                    { "util", Math.Round(util, 1) },
                    { "vramUsedMb", Math.Round(memUsed, 0) },
                    { "vramTotalMb", Math.Round(memTotal, 0) },
                    { "tempC", Math.Round(temp, 0) }
                };
            } catch {
                return null;
            }
        }

        static Dictionary<string, object> ReadGenericWindowsGpu(string gpuName, double vramTotalMb, double engine3D) {
            if (string.IsNullOrEmpty(gpuName)) return null;
            double util = Math.Max(0, Math.Min(100, Math.Round(engine3D, 1)));

            double usedMb = 0;
            try {
                var cat = new PerformanceCounterCategory("GPU Adapter Memory");
                foreach (var inst in cat.GetInstanceNames()) {
                    using (var c = new PerformanceCounter("GPU Adapter Memory", "Dedicated Usage", inst, true)) {
                        double v = c.NextValue() / 1048576.0;
                        if (v > usedMb) usedMb = v;
                    }
                }
            } catch { }

            return new Dictionary<string, object> {
                { "name", gpuName },
                { "util", util },
                { "vramUsedMb", Math.Round(usedMb, 0) },
                { "vramTotalMb", vramTotalMb },
                { "tempC", 0 }
            };
        }

        static NetworkInterface[] interfaces;
        static DateTime refreshInterfaces;
        static void ReadNetworkTotals(out long rx, out long tx, out string activeName, out long linkMbps) {
            rx = 0; tx = 0; activeName = "Ethernet"; linkMbps = 0;
            long bestTraffic = -1;
            try {
                if (interfaces == null || DateTime.UtcNow >= refreshInterfaces) {
                    interfaces = NetworkInterface.GetAllNetworkInterfaces();
                    refreshInterfaces = DateTime.UtcNow.AddSeconds(10);
                }
                foreach (var ni in interfaces) {
                    if (ni.OperationalStatus != OperationalStatus.Up) continue;
                    if (ni.NetworkInterfaceType == NetworkInterfaceType.Loopback || ni.NetworkInterfaceType == NetworkInterfaceType.Tunnel) continue;
                    var desc = (ni.Description ?? "").ToLowerInvariant();
                    if (desc.Contains("virtual") || desc.Contains("pseudo") || desc.Contains("hyper-v") || desc.Contains("vmware") || desc.Contains("loopback")) continue;
                    var stats = ni.GetIPv4Statistics();
                    long r = stats.BytesReceived;
                    long t = stats.BytesSent;
                    rx += r;
                    tx += t;
                    if (r + t > bestTraffic) {
                        bestTraffic = r + t;
                        activeName = ni.Name;
                        linkMbps = ni.Speed > 0 ? ni.Speed / 1000000L : 0;
                    }
                }
            } catch { interfaces = null; }
        }

        static List<Dictionary<string, object>> ReadDrives() {
            var list = new List<Dictionary<string, object>>();
            try {
                foreach (var d in DriveInfo.GetDrives()) {
                    if (d.DriveType != DriveType.Fixed || !d.IsReady) continue;
                    long total = d.TotalSize;
                    long free = d.AvailableFreeSpace;
                    long used = Math.Max(0, total - free);
                    list.Add(new Dictionary<string, object> {
                        { "name", d.Name.TrimEnd('\\') },
                        { "label", d.VolumeLabel ?? "" },
                        { "usedGb", Math.Round(used / 1073741824.0, 1) },
                        { "totalGb", Math.Round(total / 1073741824.0, 1) },
                        { "percent", total > 0 ? Math.Round(used * 100.0 / total, 1) : 0 }
                    });
                }
            } catch { }
            return list;
        }

        static PerformanceCounter SafeCounter(string cat, string name, string inst) {
            try {
                var c = string.IsNullOrEmpty(inst) ? new PerformanceCounter(cat, name) : new PerformanceCounter(cat, name, inst);
                c.NextValue();
                return c;
            } catch {
                return null;
            }
        }

        static float SafeNext(PerformanceCounter c) {
            if (c == null) return 0f;
            try { return c.NextValue(); } catch { return 0f; }
        }

        // Discover package/core and DIMM temperatures separately. Never treat a GPU,
        // battery or anonymous ACPI thermal zone as a CPU or system-memory reading.
        sealed class ThermalState {
            public double? Cpu, Memory;
            public bool CanAuthorize;
            public DateTime At;
        }
        static volatile ThermalState thermal = new ThermalState();
        static readonly string thermalMapName = "Local\\Until23Temp" + Guid.NewGuid().ToString("N");
        static System.IO.MemoryMappedFiles.MemoryMappedViewAccessor thermalView;
        static volatile bool promptPending;

        static double? Celsius(object value) {
            if (value == null) return null;
            double c;
            if (!double.TryParse(Convert.ToString(value, CultureInfo.InvariantCulture), NumberStyles.Float, CultureInfo.InvariantCulture, out c)) return null;
            return c > 0 && c <= 125 ? (double?)Math.Round(c, 1) : null;
        }

        static void ReadMonitor(string scope, ThermalState reading) {
            try {
                using (var search = new ManagementObjectSearcher(scope, "SELECT Identifier, Name, Value FROM Sensor WHERE SensorType='Temperature'"))
                using (var rows = search.Get()) {
                    double? package = null, core = null;
                    foreach (ManagementObject row in rows) using (row) {
                        var c = Celsius(row["Value"]);
                        if (!c.HasValue) continue;
                        string id = Convert.ToString(row["Identifier"]).ToLowerInvariant();
                        string name = Convert.ToString(row["Name"]).ToLowerInvariant();
                        if (id.StartsWith("/amdcpu/") || id.StartsWith("/intelcpu/")) {
                            if (name.Contains("package") || name.Contains("tctl") || name.Contains("tdie"))
                                package = Math.Max(package ?? 0, c.Value);
                            else if (name.Contains("core")) core = Math.Max(core ?? 0, c.Value);
                        } else if (!id.Contains("gpu") && (name.Contains("dimm") || id.StartsWith("/ram/") || id.StartsWith("/memory/"))) {
                            reading.Memory = Math.Max(reading.Memory ?? 0, c.Value);
                        }
                    }
                    if (!reading.Cpu.HasValue) reading.Cpu = package ?? core;
                }
            } catch (ManagementException) { } catch (UnauthorizedAccessException) { } catch (COMException) { }
        }

        // Lenovo's modern and legacy firmware interfaces both return Celsius.
        static void ReadFirmware(ThermalState reading, bool modern) {
            string className = modern ? "LENOVO_OTHER_METHOD" : "LENOVO_GAMEZONE_DATA";
            string method = modern ? "GetFeatureValue" : "GetCPUTemp";
            try {
                using (var cls = new ManagementClass(@"\\.\root\WMI:" + className)) {
                    cls.Get();
                    if (cls.Methods[method] == null) return;
                    try {
                        using (var rows = cls.GetInstances()) foreach (ManagementObject row in rows) using (row)
                        using (var args = row.GetMethodParameters(method)) {
                            if (modern) args["IDs"] = (uint)0x05040000; // CpuCurrentTemperature
                            using (var result = row.InvokeMethod(method, args, null)) {
                                reading.Cpu = Celsius(result[modern ? "Value" : "Data"]);
                                if (reading.Cpu.HasValue) return;
                            }
                        }
                    } catch (UnauthorizedAccessException) { reading.CanAuthorize = true; }
                    catch (ManagementException e) { if (e.ErrorCode == ManagementStatus.AccessDenied) reading.CanAuthorize = true; }
                    catch (COMException e) { if (e.ErrorCode == unchecked((int)0x80070005) || e.ErrorCode == unchecked((int)0x80041003)) reading.CanAuthorize = true; }
                }
            } catch (ManagementException) { } catch (UnauthorizedAccessException) { } catch (COMException) { }
        }

        static void SensorLoop() {
            while (true) {
                var reading = new ThermalState();
                try {
                    ReadMonitor(@"root\LibreHardwareMonitor", reading);
                    if (!reading.Cpu.HasValue || !reading.Memory.HasValue) ReadMonitor(@"root\OpenHardwareMonitor", reading);
                    if (thermalView != null) {
                        long stamp = thermalView.ReadInt64(8);
                        if (stamp > 0 && Math.Abs(DateTime.UtcNow.Ticks - stamp) < TimeSpan.TicksPerSecond * 15)
                            reading.Cpu = Celsius(thermalView.ReadDouble(0)) ?? reading.Cpu;
                    }
                    if (!reading.Cpu.HasValue) ReadFirmware(reading, true);
                    if (!reading.Cpu.HasValue && !reading.CanAuthorize) ReadFirmware(reading, false);
                } catch { /* A missing provider must not interrupt the telemetry stream. */ }
                reading.At = DateTime.UtcNow;
                thermal = reading;
                Thread.Sleep(4000);
            }
        }

        static void SensorRequests() {
            // This helper is started only after an explicit click and Windows UAC consent.
            // The elevated side can only publish two numeric values into a random, precreated
            // memory mapping. It reads no commands or paths from the unelevated process.
            string line;
            while ((line = Console.ReadLine()) != null) {
                if (line != "read-cpu-temperature" || !thermal.CanAuthorize || thermal.Cpu.HasValue || thermalView == null) continue;
                promptPending = true;
                try {
                    string script = "$ErrorActionPreference='Stop';" +
                        "$owner=[Diagnostics.Process]::GetProcessById(" + Process.GetCurrentProcess().Id + ");" +
                        "$map=[IO.MemoryMappedFiles.MemoryMappedFile]::OpenExisting('" + thermalMapName + "',[IO.MemoryMappedFiles.MemoryMappedFileRights]::Write);" +
                        "$view=$map.CreateViewAccessor(0,16,[IO.MemoryMappedFiles.MemoryMappedFileAccess]::Write);" +
                        "$env:PSModulePath=[IO.Path]::Combine($PSHOME,'Modules');" +
                        "Import-Module ([IO.Path]::Combine($PSHOME,'Modules','CimCmdlets','CimCmdlets.psd1'));" +
                        "function ReadSensor($instance,$method,$arguments,$field){try{" +
                        "$result=Invoke-CimMethod -InputObject $instance -MethodName $method -Arguments $arguments;" +
                        "$value=[double]$result.$field;if($value -gt 0 -and $value -le 125){return $value}}catch{};return 0};" +
                        "$modern=Get-CimInstance -Namespace root/wmi -ClassName LENOVO_OTHER_METHOD -ErrorAction SilentlyContinue;" +
                        "$legacy=Get-CimInstance -Namespace root/wmi -ClassName LENOVO_GAMEZONE_DATA -ErrorAction SilentlyContinue;" +
                        "try{$miss=0;while(!$owner.HasExited){$v=0;foreach($i in $modern){" +
                        "$v=ReadSensor $i 'GetFeatureValue' @{IDs=[uint32]0x05040000} 'Value';if($v){break}};" +
                        "if(!$v){foreach($i in $legacy){$v=ReadSensor $i 'GetCPUTemp' @{} 'Data';if($v){break}}};" +
                        "if($v -gt 0){$view.Write(0,[double]$v);$view.Write(8,[DateTime]::UtcNow.Ticks);$miss=0}" +
                        "else{$miss++;if($miss -ge 3){break}};[Threading.Thread]::Sleep(4000)}}" +
                        "finally{$view.Dispose();$map.Dispose();$owner.Dispose()}";
                    var flags = "-NoLogo -NoProfile -NonInteractive -WindowStyle Hidden -EncodedCommand " + Convert.ToBase64String(Encoding.Unicode.GetBytes(script));
                    var psi = new ProcessStartInfo(Path.Combine(Environment.SystemDirectory, @"WindowsPowerShell\v1.0\powershell.exe"), flags) {
                        UseShellExecute = true, Verb = "runas", WindowStyle = ProcessWindowStyle.Hidden, WorkingDirectory = Environment.SystemDirectory
                    };
                    using (var proc = Process.Start(psi)) proc.WaitForExit();
                } catch { /* A cancelled prompt leaves the current user session running. */ }
                finally { promptPending = false; }
            }
        }

        static void StartTemperatures() {
            try {
                thermalMap = System.IO.MemoryMappedFiles.MemoryMappedFile.CreateNew(thermalMapName, 16);
                thermalView = thermalMap.CreateViewAccessor();
            } catch { }
            new Thread(SensorLoop) { IsBackground = true }.Start();
            if (Console.IsInputRedirected) new Thread(() => { try { SensorRequests(); } catch (IOException) { } }) { IsBackground = true }.Start();
        }
        static System.IO.MemoryMappedFiles.MemoryMappedFile thermalMap;


        static void Main(string[] args) {
            Console.OutputEncoding = new UTF8Encoding(false);
            StartTemperatures();
            int intervalMs = 1200;
            if (args.Length > 0) int.TryParse(args[0], out intervalMs);
            if (intervalMs < 500) intervalMs = 500;
            if (intervalMs > 10000) intervalMs = 10000;

            string cpuName = GetCpuName();
            int baseMhz = GetBaseClockMhz();
            int logicalCores = Environment.ProcessorCount;
            string nvidiaSmi = FindNvidiaSmi();
            var nvidia = new NvidiaMetrics();

            string fallbackGpuName;
            double fallbackGpuVramMb;
            DetectFallbackGpuInfo(out fallbackGpuName, out fallbackGpuVramMb);
            var processGpu = new ProcessGpuSampler();
            double processVramTotalMb = DedicatedCapacityMb();

            var totals = new CounterQuery(@"\Processor(_Total)\% Processor Time",
                @"\Processor Information(_Total)\% Processor Performance", @"\PhysicalDisk(_Total)\Disk Read Bytes/sec",
                @"\PhysicalDisk(_Total)\Disk Write Bytes/sec", @"\PhysicalDisk(_Total)\% Disk Time");
            var cpuCounter = totals.Ready ? null : SafeCounter("Processor", "% Processor Time", "_Total");
            var cpuPerfCounter = totals.Ready ? null : SafeCounter("Processor Information", "% Processor Performance", "_Total");
            var diskReadCounter = totals.Ready ? null : SafeCounter("PhysicalDisk", "Disk Read Bytes/sec", "_Total");
            var diskWriteCounter = totals.Ready ? null : SafeCounter("PhysicalDisk", "Disk Write Bytes/sec", "_Total");
            var diskBusyCounter = totals.Ready ? null : SafeCounter("PhysicalDisk", "% Disk Time", "_Total");
            processGpu.Start();

            long prevRx, prevTx, linkMbps;
            string netName;
            ReadNetworkTotals(out prevRx, out prevTx, out netName, out linkMbps);
            var sw = Stopwatch.StartNew();

            var prevProcCpu = new Dictionary<int, double>();
            var processClock = Stopwatch.StartNew();
            try {
                foreach (var p in ProcessSnapshot.Read()) {
                    long started; double seconds;
                    if (p.Id > 4 && p.Times(out started, out seconds)) prevProcCpu[p.Id] = seconds;
                }
            } catch { }
            long tick = 0;
            List<Dictionary<string, object>> cachedDrives = ReadDrives();
            Dictionary<string, object> cachedGpu = null;

            Thread.Sleep(350);

            while (true) {
                double elapsedSec = Math.Max(0.2, sw.Elapsed.TotalSeconds);
                sw.Restart();

                totals.Collect();
                double cpuPct = Math.Max(0, Math.Min(100, Math.Round(totals.Ready ? totals.Read(0) : SafeNext(cpuCounter), 1)));
                double perfPct = totals.Ready ? totals.Read(1) : SafeNext(cpuPerfCounter);
                double ghz = baseMhz > 0
                    ? Math.Round((baseMhz * (perfPct > 5 ? perfPct / 100.0 : 1.0)) / 1000.0, 2)
                    : 0;

                var mem = new MEMORYSTATUSEX { dwLength = (uint)Marshal.SizeOf(typeof(MEMORYSTATUSEX)) };
                GlobalMemoryStatusEx(ref mem);
                double ramTotalGb = Math.Round(mem.ullTotalPhys / 1073741824.0, 1);
                double ramUsedGb = Math.Round((mem.ullTotalPhys - mem.ullAvailPhys) / 1073741824.0, 1);
                double ramPct = mem.ullTotalPhys > 0 ? Math.Round((mem.ullTotalPhys - mem.ullAvailPhys) * 100.0 / mem.ullTotalPhys, 1) : 0;

                double diskReadMb = Math.Round((totals.Ready ? totals.Read(2) : SafeNext(diskReadCounter)) / 1048576.0, 2);
                double diskWriteMb = Math.Round((totals.Ready ? totals.Read(3) : SafeNext(diskWriteCounter)) / 1048576.0, 2);
                double diskActive = Math.Max(0, Math.Min(100, Math.Round(totals.Ready ? totals.Read(4) : SafeNext(diskBusyCounter), 1)));

                long curRx, curTx;
                ReadNetworkTotals(out curRx, out curTx, out netName, out linkMbps);
                double netDownKb = curRx >= prevRx ? Math.Round((curRx - prevRx) / 1024.0 / elapsedSec, 1) : 0;
                double netUpKb = curTx >= prevTx ? Math.Round((curTx - prevTx) / 1024.0 / elapsedSec, 1) : 0;
                prevRx = curRx;
                prevTx = curTx;

                if (tick % 2 == 0) {
                    processGpu.Refresh(nvidiaSmi);
                    cachedGpu = nvidia.Read() ?? ReadNvidiaGpu(nvidiaSmi) ?? ReadGenericWindowsGpu(fallbackGpuName, fallbackGpuVramMb, processGpu.Total3D);
                }
                if (tick % 20 == 0) cachedDrives = ReadDrives();

                int procCount = 0, threadCount = 0;
                var grouped = new Dictionary<string, AppUsage>(StringComparer.OrdinalIgnoreCase);
                double procElapsed = Math.Max(0.001, processClock.Elapsed.TotalSeconds);
                long previousStamp = DateTime.UtcNow.AddSeconds(-procElapsed).ToFileTimeUtc();
                processClock.Restart();
                try {
                    var procs = ProcessSnapshot.Read();
                    procCount = procs.Count;
                    var nextCpu = new Dictionary<int, double>(procs.Count);
                    foreach (var p in procs) {
                        try {
                            threadCount += p.ThreadCount;
                            int pid = p.Id;
                            if (pid <= 4) continue;
                            string name = p.Name;
                            AppUsage app;
                            if (!grouped.TryGetValue(name, out app)) grouped[name] = app = new AppUsage { Name = name };
                            app.Count++;
                            app.MemMb += p.WorkingSet / 1048576.0;
                            long started; double seconds, prior;
                            if (p.Times(out started, out seconds)) {
                                nextCpu[pid] = seconds;
                                if (prevProcCpu.TryGetValue(pid, out prior) && seconds >= prior &&
                                    started <= previousStamp)
                                    app.Cpu += 100.0 * (seconds - prior) / (procElapsed * logicalCores);
                            }
                            GpuUsage usage;
                            if (processGpu.Usage.TryGetValue(pid, out usage)) {
                                // A cached GPU sample must not be attributed to a recycled PID.
                                if (started > 0) {
                                    if (started > processGpu.SampleTime.ToFileTimeUtc()) continue;
                                } else {
                                    // Protected processes may deny StartTime. Cache only a matching name.
                                    if (tick % 2 == 0) usage.ProcessName = name;
                                    else if (!String.Equals(name, usage.ProcessName, StringComparison.OrdinalIgnoreCase)) continue;
                                }
                                app.Gpu += Math.Min(100, usage.Engine);
                                app.VramMb += usage.Bytes / 1048576.0;
                            }
                        } catch { }
                    }
                    prevProcCpu = nextCpu;
                } catch { }
                // Apply cutoffs after grouping so small browser/render workers are counted.
                foreach (var app in grouped.Values) {
                    app.Cpu = Math.Round(Math.Min(100, app.Cpu), 1);
                    app.Gpu = Math.Round(Math.Min(100, app.Gpu), 1);
                    app.MemMb = Math.Round(app.MemMb);
                    app.VramMb = Math.Round(app.VramMb);
                }
                var apps = grouped.Values.OrderBy(a => a.Name, StringComparer.OrdinalIgnoreCase).ToList();
                var topProcs = apps.Where(a => a.MemMb >= 40 || a.Cpu >= 0.5)
                    .OrderByDescending(a => a.Cpu * 10 + a.MemMb / 200).Take(6).Select(a => a.Row(processGpu)).ToArray();
                var topBy = new {
                    cpu = apps.Where(a => a.Cpu > 0).OrderByDescending(a => a.Cpu).Take(4).Select(a => a.Row(processGpu)).ToArray(),
                    gpu = apps.Where(a => a.Gpu > 0 || a.VramMb >= 64)
                        .OrderByDescending(a => a.GpuLevel(processVramTotalMb)).ThenByDescending(a => a.GpuScore(processVramTotalMb))
                        .ThenByDescending(a => a.Gpu).ThenByDescending(a => a.VramMb).Take(4).Select(a => a.Row(processGpu)).ToArray(),
                    memory = apps.Where(a => a.MemMb >= 1).OrderByDescending(a => a.MemMb).Take(4).Select(a => a.Row(processGpu)).ToArray()
                };


                var payload = new Dictionary<string, object> {
                    { "at", DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() },
                    { "uptimeSec", (long)(GetTickCount64() / 1000UL) },
                    { "cpu", new Dictionary<string, object> {
                        { "name", cpuName },
                        { "percent", cpuPct },
                        { "ghz", ghz },
                        { "cores", logicalCores },
                        { "processes", procCount },
                        { "threads", threadCount }
                    }},
                    { "memory", new Dictionary<string, object> {
                        { "percent", ramPct },
                        { "usedGb", ramUsedGb },
                        { "totalGb", ramTotalGb }
                    }},
                    { "gpu", cachedGpu },
                    { "disk", new Dictionary<string, object> {
                        { "active", diskActive },
                        { "readMb", diskReadMb },
                        { "writeMb", diskWriteMb },
                        { "drives", cachedDrives }
                    }},
                    { "network", new Dictionary<string, object> {
                        { "name", netName },
                        { "downKb", netDownKb },
                        { "upKb", netUpKb },
                        { "linkMbps", linkMbps }
                    }},
                    { "top", topProcs },
                    { "topBy", topBy },
                    { "processVramTotalMb", processVramTotalMb }
                };

                var temperatures = thermal;
                if (DateTime.UtcNow - temperatures.At < TimeSpan.FromSeconds(15)) {
                    var cpu = (Dictionary<string, object>)payload["cpu"];
                    if (temperatures.Cpu.HasValue) cpu["tempC"] = temperatures.Cpu.Value;
                    else if (temperatures.CanAuthorize && thermalView != null) cpu["temperatureAccess"] = promptPending ? "pending" : "available";
                    if (temperatures.Memory.HasValue)
                        ((Dictionary<string, object>)payload["memory"])["tempC"] = temperatures.Memory.Value;
                }

                try {
                    Console.WriteLine(Json.Serialize(payload));
                    Console.Out.Flush();
                } catch {
                    break;
                }

                tick++;
                Thread.Sleep((int)Math.Max(50, intervalMs - sw.ElapsedMilliseconds));
            }
            nvidia.Dispose();
            totals.Dispose();
            processGpu.Close();
        }
    }
}
