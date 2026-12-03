using System;
using System.Collections.Generic;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Forms;

namespace EverythingIpc {
    sealed class ReplyWindow : NativeWindow {
        const int WM_COPYDATA = 0x004A;
        public uint ExpectedId;
        public byte[] ReplyData;
        public bool Received;

        [StructLayout(LayoutKind.Sequential)]
        public struct COPYDATASTRUCT {
            public IntPtr dwData;
            public uint cbData;
            public IntPtr lpData;
        }

        [DllImport("user32.dll", SetLastError = true)]
        static extern bool ChangeWindowMessageFilterEx(IntPtr hWnd, uint msg, uint action, IntPtr changeInfo);

        public ReplyWindow() {
            CreateHandle(new CreateParams { Caption = "Until23EverythingReply" });
            try { ChangeWindowMessageFilterEx(Handle, WM_COPYDATA, 1, IntPtr.Zero); } catch { }
        }

        protected override void WndProc(ref Message m) {
            if (m.Msg == WM_COPYDATA) {
                var cds = (COPYDATASTRUCT)Marshal.PtrToStructure(m.LParam, typeof(COPYDATASTRUCT));
                if ((uint)cds.dwData.ToInt64() == ExpectedId && cds.cbData > 0 && cds.lpData != IntPtr.Zero) {
                    ReplyData = new byte[cds.cbData];
                    Marshal.Copy(cds.lpData, ReplyData, 0, (int)cds.cbData);
                    Received = true;
                    m.Result = (IntPtr)1;
                    return;
                }
            }
            base.WndProc(ref m);
        }
    }

    static class Program {
        const uint WM_COPYDATA = 0x004A;
        const uint WM_USER = 0x0400;
        const int EVERYTHING_IPC_COPYDATA_QUERY2W = 18;
        const uint EVERYTHING_IPC_QUERY2_REQUEST_NAME = 0x00000001;
        const uint EVERYTHING_IPC_QUERY2_REQUEST_PATH = 0x00000002;
        const uint EVERYTHING_IPC_QUERY2_REQUEST_SIZE = 0x00000010;
        const uint EVERYTHING_IPC_QUERY2_REQUEST_DATE_MODIFIED = 0x00000040;
        const uint EVERYTHING_IPC_FOLDER = 0x00000001;
        const uint EVERYTHING_IPC_DRIVE = 0x00000002;

        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        static extern IntPtr FindWindowW(string lpClassName, string lpWindowName);

        [DllImport("user32.dll")]
        static extern IntPtr SendMessageW(IntPtr hWnd, uint msg, IntPtr wParam, ref ReplyWindow.COPYDATASTRUCT lParam);

        static readonly JavaScriptSerializer Json = new JavaScriptSerializer { MaxJsonLength = 32 * 1024 * 1024 };

        static long FileTimeToUnixMs(long ft) {
            if (ft <= 0 || ft == -1L || ft == long.MaxValue) return 0;
            try {
                var dt = DateTime.FromFileTimeUtc(ft);
                if (dt.Year < 1970 || dt.Year > 2200) return 0;
                return (long)(dt - new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc)).TotalMilliseconds;
            } catch {
                return 0;
            }
        }

        static Dictionary<string, object> QueryEverything(ReplyWindow win, uint replyId, string query, uint maxResults, uint searchFlags, uint sortType) {
            IntPtr target = FindWindowW("EVERYTHING_TASKBAR_NOTIFICATION", null);
            if (target == IntPtr.Zero) {
                return new Dictionary<string, object> {
                    { "ok", false },
                    { "ready", false },
                    { "loading", false },
                    { "error", "Everything 后台索引进程未运行" },
                    { "total", 0 },
                    { "items", new object[0] }
                };
            }

            byte[] searchBytes = Encoding.Unicode.GetBytes((query ?? "") + "\0");
            uint requestFlags = EVERYTHING_IPC_QUERY2_REQUEST_NAME | EVERYTHING_IPC_QUERY2_REQUEST_PATH |
                                EVERYTHING_IPC_QUERY2_REQUEST_SIZE | EVERYTHING_IPC_QUERY2_REQUEST_DATE_MODIFIED;

            byte[] payload = new byte[28 + searchBytes.Length];
            using (var ms = new MemoryStream(payload))
            using (var bw = new BinaryWriter(ms)) {
                bw.Write((uint)win.Handle.ToInt64());
                bw.Write(replyId);
                bw.Write(searchFlags);
                bw.Write((uint)0);
                bw.Write(maxResults);
                bw.Write(requestFlags);
                bw.Write(sortType);
                bw.Write(searchBytes);
            }

            win.ReplyData = null;
            win.ExpectedId = replyId;
            win.Received = false;

            IntPtr ptr = Marshal.AllocHGlobal(payload.Length);
            try {
                Marshal.Copy(payload, 0, ptr, payload.Length);
                var cds = new ReplyWindow.COPYDATASTRUCT {
                    dwData = new IntPtr(EVERYTHING_IPC_COPYDATA_QUERY2W),
                    cbData = (uint)payload.Length,
                    lpData = ptr
                };
                IntPtr res = SendMessageW(target, WM_COPYDATA, win.Handle, ref cds);
                if (res == IntPtr.Zero) {
                    return new Dictionary<string, object> {
                        { "ok", false }, { "ready", false }, { "loading", true },
                        { "error", "Everything 索引准备中，请稍候…" }, { "total", 0 }, { "items", new object[0] }
                    };
                }
            } finally {
                Marshal.FreeHGlobal(ptr);
            }

            int deadline = Environment.TickCount + 3000;
            while (!win.Received && Environment.TickCount < deadline) {
                Application.DoEvents();
                if (!win.Received) Thread.Sleep(4);
            }

            if (!win.Received || win.ReplyData == null || win.ReplyData.Length < 20) {
                return new Dictionary<string, object> {
                    { "ok", false }, { "ready", false }, { "loading", true },
                    { "error", "Everything 正在同步全盘索引…" }, { "total", 0 }, { "items", new object[0] }
                };
            }

            byte[] buf = win.ReplyData;
            uint totItems = BitConverter.ToUInt32(buf, 0);
            uint numItems = BitConverter.ToUInt32(buf, 4);
            // offset = 8
            uint respFlags = BitConverter.ToUInt32(buf, 12);
            // sortType = 16

            var items = new List<Dictionary<string, object>>((int)numItems);
            for (int i = 0; i < (int)numItems; i++) {
                int entryOff = 20 + i * 8;
                if (entryOff + 8 > buf.Length) break;
                uint flags = BitConverter.ToUInt32(buf, entryOff);
                int dataOff = (int)BitConverter.ToUInt32(buf, entryOff + 4);
                if (dataOff < 20 || dataOff >= buf.Length) continue;

                string name = "";
                string folder = "";
                long size = -1;
                long modified = 0;

                int cursor = dataOff;
                if ((respFlags & EVERYTHING_IPC_QUERY2_REQUEST_NAME) != 0) {
                    if (cursor + 4 > buf.Length) continue;
                    int charLen = (int)BitConverter.ToUInt32(buf, cursor);
                    cursor += 4;
                    int byteLen = charLen * 2;
                    if (cursor + byteLen <= buf.Length) name = Encoding.Unicode.GetString(buf, cursor, byteLen);
                    cursor += byteLen + 2;
                }
                if ((respFlags & EVERYTHING_IPC_QUERY2_REQUEST_PATH) != 0) {
                    if (cursor + 4 > buf.Length) continue;
                    int charLen = (int)BitConverter.ToUInt32(buf, cursor);
                    cursor += 4;
                    int byteLen = charLen * 2;
                    if (cursor + byteLen <= buf.Length) folder = Encoding.Unicode.GetString(buf, cursor, byteLen);
                    cursor += byteLen + 2;
                }
                if ((respFlags & EVERYTHING_IPC_QUERY2_REQUEST_SIZE) != 0) {
                    if (cursor + 8 <= buf.Length) {
                        ulong rawSize = BitConverter.ToUInt64(buf, cursor);
                        size = rawSize == ulong.MaxValue ? -1 : (long)rawSize;
                    }
                    cursor += 8;
                }
                if ((respFlags & EVERYTHING_IPC_QUERY2_REQUEST_DATE_MODIFIED) != 0) {
                    if (cursor + 8 <= buf.Length) {
                        long ft = BitConverter.ToInt64(buf, cursor);
                        modified = FileTimeToUnixMs(ft);
                    }
                    cursor += 8;
                }

                bool isFolder = (flags & (EVERYTHING_IPC_FOLDER | EVERYTHING_IPC_DRIVE)) != 0;
                string fullPath = string.IsNullOrEmpty(folder) ? name : Path.Combine(folder, name);
                items.Add(new Dictionary<string, object> {
                    { "name", name },
                    { "dir", folder },
                    { "path", fullPath },
                    { "isFolder", isFolder },
                    { "size", isFolder ? -1 : size },
                    { "modified", modified }
                });
            }

            return new Dictionary<string, object> {
                { "ok", true },
                { "ready", true },
                { "loading", false },
                { "total", totItems },
                { "items", items }
            };
        }

        [STAThread]
        static void Main() {
            Console.InputEncoding = new UTF8Encoding(false);
            Console.OutputEncoding = new UTF8Encoding(false);
            var win = new ReplyWindow();
            uint seq = 1;
            string line;
            while ((line = Console.ReadLine()) != null) {
                line = line.Trim('\uFEFF', ' ', '\t', '\r', '\n');
                if (line.Length == 0) continue;
                try {
                    var req = Json.DeserializeObject(line) as Dictionary<string, object>;
                    object idObj = req != null && req.ContainsKey("id") ? req["id"] : 0;
                    string q = req != null && req.ContainsKey("q") ? Convert.ToString(req["q"]) : "";
                    uint max = req != null && req.ContainsKey("max") ? Convert.ToUInt32(req["max"]) : 80u;
                    uint flags = req != null && req.ContainsKey("flags") ? Convert.ToUInt32(req["flags"]) : 0u;
                    uint sort = req != null && req.ContainsKey("sort") ? Convert.ToUInt32(req["sort"]) : 14u;
                    if (max < 1) max = 1;
                    if (max > 300) max = 300;
                    var result = QueryEverything(win, seq++, q, max, flags, sort);
                    result["id"] = idObj;
                    Console.WriteLine(Json.Serialize(result));
                    Console.Out.Flush();
                } catch (Exception ex) {
                    Console.WriteLine(Json.Serialize(new Dictionary<string, object> {
                        { "ok", false }, { "ready", false }, { "error", ex.Message }, { "total", 0 }, { "items", new object[0] }
                    }));
                    Console.Out.Flush();
                }
            }
            win.DestroyHandle();
        }
    }
}
