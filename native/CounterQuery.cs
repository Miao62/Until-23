using System;
using System.Runtime.InteropServices;

// Keep native PDH queries open. One collection samples a group of counters
// together, with a single buffer for each wildcard instead of one object per
// engine on every process. English counter paths also work on localized Windows.
internal sealed class CounterQuery : IDisposable {
    const uint Format = 0x200 | 0x8000; // PDH_FMT_DOUBLE | PDH_FMT_NOCAP100
    const uint MoreData = 0x800007D2;

    [StructLayout(LayoutKind.Explicit)]
    struct Value {
        [FieldOffset(0)] public uint Status;
        [FieldOffset(8)] public double Number;
        public bool Valid { get { return Status <= 1 && !double.IsNaN(Number) && !double.IsInfinity(Number); } }
    }
    [StructLayout(LayoutKind.Sequential)]
    struct Item { public IntPtr Name; public Value Data; }

    [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
    [DllImport("pdh.dll")] static extern uint PdhOpenQueryW(IntPtr source, IntPtr user, out IntPtr query);
    [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
    [DllImport("pdh.dll", CharSet=CharSet.Unicode, ExactSpelling=true)]
    static extern uint PdhAddEnglishCounterW(IntPtr query, string path, IntPtr user, out IntPtr counter);
    [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
    [DllImport("pdh.dll")] static extern uint PdhCollectQueryData(IntPtr query);
    [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
    [DllImport("pdh.dll")] static extern uint PdhGetFormattedCounterValue(IntPtr counter, uint format, IntPtr type, out Value value);
    [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
    [DllImport("pdh.dll")] static extern uint PdhGetFormattedCounterArrayW(IntPtr counter, uint format, ref uint bytes, out uint count, IntPtr buffer);
    [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
    [DllImport("pdh.dll")] static extern uint PdhCloseQuery(IntPtr query);

    IntPtr query, buffer;
    uint capacity;
    readonly IntPtr[] counters;
    static readonly int stride = Marshal.SizeOf(typeof(Item));
    public bool Ready { get { return query != IntPtr.Zero; } }

    public CounterQuery(params string[] paths) {
        counters = new IntPtr[paths.Length];
        try {
            if (PdhOpenQueryW(IntPtr.Zero, IntPtr.Zero, out query) != 0) { query = IntPtr.Zero; return; }
            for (int i = 0; i < paths.Length; i++) {
                if (PdhAddEnglishCounterW(query, paths[i], IntPtr.Zero, out counters[i]) != 0) {
                    Dispose(); return;
                }
            }
            if (!Collect()) Dispose();
        } catch { Dispose(); }
    }

    public bool Collect() {
        return Ready && PdhCollectQueryData(query) == 0;
    }

    public double Read(int index) {
        Value value;
        return Ready && PdhGetFormattedCounterValue(counters[index], Format, IntPtr.Zero, out value) == 0
            && value.Valid ? value.Number : 0;
    }

    public bool Each(int index, Action<string,double> add) {
        if (!Ready) return false;
        for (int attempt = 0; attempt < 3; attempt++) {
            uint bytes = capacity, count;
            uint status = PdhGetFormattedCounterArrayW(counters[index], Format, ref bytes, out count, buffer);
            if (status == MoreData) {
                // PDH only guarantees the required size for a zero-size probe.
                uint ignored = 0;
                if (PdhGetFormattedCounterArrayW(counters[index], Format, ref ignored, out count, IntPtr.Zero) != MoreData ||
                    ignored == 0 || ignored > 16 * 1024 * 1024) return false;
                capacity = ignored + 4096;
                var next = Marshal.AllocHGlobal((int)capacity);
                Marshal.FreeHGlobal(buffer);
                buffer = next;
                continue;
            }
            if (status != 0 || count == 0 || count > capacity / stride) return false;
            for (int i = 0; i < count; i++) {
                var item = (Item)Marshal.PtrToStructure(IntPtr.Add(buffer, i * stride), typeof(Item));
                if (item.Data.Valid && item.Data.Number > 0 && item.Name != IntPtr.Zero)
                    add(Marshal.PtrToStringUni(item.Name), item.Data.Number);
            }
            return true;
        }
        return false;
    }

    public void Dispose() {
        if (buffer != IntPtr.Zero) { Marshal.FreeHGlobal(buffer); buffer = IntPtr.Zero; capacity = 0; }
        if (query != IntPtr.Zero) { PdhCloseQuery(query); query = IntPtr.Zero; }
    }
}
