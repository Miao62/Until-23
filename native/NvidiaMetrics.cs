using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;

// The optional Windows driver library is queried in process. No CUDA SDK,
// extra service, per-sample nvidia-smi launch or elevated access is needed.
internal sealed class NvidiaMetrics : IDisposable {
    const string Library = "nvml.dll";
    [StructLayout(LayoutKind.Sequential)]
    struct Utilization { public uint Gpu, Memory; }
    [StructLayout(LayoutKind.Sequential)]
    struct Memory { public ulong Total, Free, Used; }

    [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
    [DllImport(Library, CallingConvention=CallingConvention.Cdecl)] static extern int nvmlInit_v2();
    [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
    [DllImport(Library, CallingConvention=CallingConvention.Cdecl)] static extern int nvmlShutdown();
    [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
    [DllImport(Library, CallingConvention=CallingConvention.Cdecl)] static extern int nvmlDeviceGetHandleByIndex_v2(uint index, out IntPtr device);
    [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
    [DllImport(Library, CallingConvention=CallingConvention.Cdecl, ExactSpelling=true, CharSet=CharSet.Ansi)]
    static extern int nvmlDeviceGetName(IntPtr device, StringBuilder name, uint length);
    [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
    [DllImport(Library, CallingConvention=CallingConvention.Cdecl)] static extern int nvmlDeviceGetUtilizationRates(IntPtr device, out Utilization rates);
    [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
    [DllImport(Library, CallingConvention=CallingConvention.Cdecl)] static extern int nvmlDeviceGetMemoryInfo(IntPtr device, out Memory memory);
    [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
    [DllImport(Library, CallingConvention=CallingConvention.Cdecl)] static extern int nvmlDeviceGetTemperature(IntPtr device, int sensor, out uint temperature);

    IntPtr device;
    string name;
    bool active;

    public NvidiaMetrics() {
        try {
            if (nvmlInit_v2() != 0) return;
            active = true;
            var buffer = new StringBuilder(128);
            if (nvmlDeviceGetHandleByIndex_v2(0, out device) == 0 && nvmlDeviceGetName(device, buffer, (uint)buffer.Capacity) == 0)
                name = buffer.ToString();
            if (string.IsNullOrEmpty(name)) Dispose();
        } catch { Dispose(); }
    }

    public Dictionary<string,object> Read() {
        if (!active) return null;
        try {
            Utilization rates;
            Memory memory;
            uint temperature;
            if (nvmlDeviceGetUtilizationRates(device, out rates) != 0 || nvmlDeviceGetMemoryInfo(device, out memory) != 0 ||
                rates.Gpu > 100 || memory.Total == 0 || memory.Used > memory.Total) return null;
            var row = new Dictionary<string,object> {
                { "name", name }, { "util", rates.Gpu },
                { "vramUsedMb", Math.Round(memory.Used / 1048576.0) },
                { "vramTotalMb", Math.Round(memory.Total / 1048576.0) }
            };
            if (nvmlDeviceGetTemperature(device, 0, out temperature) == 0 && temperature < 150) row["tempC"] = temperature;
            return row;
        } catch { Dispose(); return null; }
    }

    public void Dispose() {
        if (!active) return;
        active = false;
        try { nvmlShutdown(); } catch { }
    }
}
