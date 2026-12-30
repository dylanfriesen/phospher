// Phosphor Hear: lets the Phosphor page hear what Chrome (or the Spotify app) plays on this PC.
//
// It listens on 127.0.0.1 only, answers only the Phosphor pages listed in Allowed, and captures only while
// a page is connected. Nothing is stored and nothing leaves the computer.
// Built by install.ps1 with the C# compiler that comes with Windows (C# 5, so no newer syntax here).

using System;
using System.Collections.Generic;
using System.IO;
using System.Management;
using System.Net;
using System.Net.Sockets;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Threading;

static class Program
{
    const int Rate = 48000, Channels = 2, FrameBytes = 8;
    static string[] Allowed = { "https://kanto.tail4f3755.ts.net:8462", "https://scope.dylanime.com" };
    static int Port = 8463;
    static int OnlyPid = 0; // for tests

    [MTAThread]
    static int Main(string[] args)
    {
        for (int i = 0; i + 1 < args.Length; i += 2)
        {
            if (args[i] == "--port") Port = int.Parse(args[i + 1]);
            if (args[i] == "--origin") Allowed = new[] { args[i + 1] };
            if (args[i] == "--pid") OnlyPid = int.Parse(args[i + 1]);
        }
        var l = new TcpListener(IPAddress.Loopback, Port);
        try { l.Start(4); }
        catch (SocketException) { return 2; } // already running
        while (true)
        {
            var c = l.AcceptTcpClient();
            var t = new Thread(delegate() { try { Serve(c); } catch (Exception) { } finally { c.Close(); } });
            t.IsBackground = true;
            t.Start();
        }
    }

    // ---- the page's side: one WebSocket, checked by origin ------------------------------------

    static int clients = 0;

    static void Serve(TcpClient c)
    {
        c.NoDelay = true;
        c.ReceiveTimeout = 5000;
        c.SendTimeout = 5000;
        var s = c.GetStream();
        var head = new StringBuilder();
        while (!head.ToString().EndsWith("\r\n\r\n"))
        {
            int b = s.ReadByte();
            if (b < 0 || head.Length > 16384) return;
            head.Append((char)b);
        }
        var lines = head.ToString().Split(new[] { "\r\n" }, StringSplitOptions.None);
        var h = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        for (int i = 1; i < lines.Length; i++)
        {
            int k = lines[i].IndexOf(':');
            if (k > 0) h[lines[i].Substring(0, k).Trim()] = lines[i].Substring(k + 1).Trim();
        }
        string origin, key;
        h.TryGetValue("Origin", out origin);
        h.TryGetValue("Sec-WebSocket-Key", out key);
        bool ok = origin != null && Array.IndexOf(Allowed, origin) >= 0;
        if (!ok || !lines[0].StartsWith("GET /"))
        {
            Text(s, "HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
            return;
        }
        if (lines[0].StartsWith("OPTIONS") || key == null)
        {
            Text(s, "HTTP/1.1 400 Bad Request\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
            return;
        }
        string app = lines[0].Contains("app=spotify") ? "spotify" : "chrome";
        string accept;
        using (var sha = SHA1.Create())
            accept = Convert.ToBase64String(sha.ComputeHash(Encoding.ASCII.GetBytes(key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11")));
        Text(s, "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: " + accept + "\r\n\r\n");
        if (Interlocked.Increment(ref clients) > 4)
        {
            Interlocked.Decrement(ref clients);
            return;
        }
        try { Pump(c, s, app); }
        finally { Interlocked.Decrement(ref clients); }
    }

    static void Text(Stream s, string t)
    {
        var b = Encoding.ASCII.GetBytes(t);
        s.Write(b, 0, b.Length);
    }

    /// One unmasked frame: 2 = samples (interleaved floats), 1 = a short JSON note, 9 = ping.
    static void Send(Stream s, int op, byte[] data, int n)
    {
        int hl = n < 126 ? 2 : 4;
        var f = new byte[hl + n];
        f[0] = (byte)(0x80 | op);
        if (n < 126) f[1] = (byte)n;
        else { f[1] = 126; f[2] = (byte)(n >> 8); f[3] = (byte)n; }
        Buffer.BlockCopy(data, 0, f, hl, n);
        s.Write(f, 0, f.Length);
    }
    static void Note(Stream s, string state)
    {
        var b = Encoding.UTF8.GetBytes("{\"state\":\"" + state + "\",\"rate\":" + Rate + "}");
        Send(s, 1, b, b.Length);
    }

    /// Capture and send until the page goes away. Follows the app when it is closed and opened again.
    static void Pump(TcpClient c, NetworkStream s, string app)
    {
        Capture cap = null;
        int pid = 0;
        string said = null;
        var buf = new byte[Rate / 100 * FrameBytes * 10];
        var silence = new byte[Rate / 100 * FrameBytes];
        var clock = System.Diagnostics.Stopwatch.StartNew();
        long lookAt = 0, sentFrames = 0, base0 = 0, pingAt = 0;
        try
        {
            while (true)
            {
                if (s.DataAvailable)
                {
                    // The page has nothing to say, so whatever arrives other than a pong means goodbye.
                    int op = s.ReadByte() & 15, len = s.ReadByte() & 127;
                    if (op == 8 || len > 125) return;
                    for (int i = 0; i < len + 4; i++) if (s.ReadByte() < 0) return;
                }
                else if (c.Client.Poll(0, SelectMode.SelectRead) && c.Client.Available == 0) return;

                long now = clock.ElapsedMilliseconds;
                if (now >= lookAt)
                {
                    lookAt = now + 2000;
                    int p = Root(app);
                    if (p != pid)
                    {
                        if (cap != null) cap.Dispose();
                        cap = null;
                        pid = p;
                        if (p != 0)
                        {
                            try { cap = new Capture((uint)p); }
                            catch (Exception) { cap = null; pid = 0; }
                        }
                    }
                    string state = cap != null ? "live" : "waiting";
                    if (state != said) Note(s, said = state);
                }
                if (now >= pingAt)
                {
                    pingAt = now + 10000;
                    Send(s, 9, new byte[0], 0); // a page that vanished shows up as a write error
                }

                int n = 0;
                if (cap != null)
                {
                    cap.Wait(20);
                    try { while (n + 1920 * FrameBytes <= buf.Length) { int k = cap.Read(buf, n); if (k == 0) break; n += k; } }
                    catch (Exception) { cap.Dispose(); cap = null; pid = 0; lookAt = 0; }
                }
                else Thread.Sleep(20);

                now = clock.ElapsedMilliseconds;
                if (n > 0)
                {
                    Send(s, 2, buf, n);
                    sentFrames += n / FrameBytes;
                }
                // Windows sends nothing at all while an app is quiet: fill in silence so the picture settles.
                long due = (now - base0) * Rate / 1000;
                if (n > 0 && sentFrames > due) { base0 = now; sentFrames = 0; }
                else if (due - sentFrames > Rate / 1000 * 80)
                {
                    if (n == 0) Send(s, 2, silence, silence.Length);
                    base0 = now - 70;
                    sentFrames = 0;
                }
            }
        }
        finally { if (cap != null) cap.Dispose(); }
    }

    // ---- which program to hear ---------------------------------------------------------------

    /// The app's first process: its helpers, which make the sound, are its children.
    static int Root(string app)
    {
        if (OnlyPid != 0)
        {
            try { return System.Diagnostics.Process.GetProcessById(OnlyPid).HasExited ? 0 : OnlyPid; }
            catch (ArgumentException) { return 0; }
        }
        string name = app == "spotify" ? "Spotify" : "chrome";
        var all = System.Diagnostics.Process.GetProcessesByName(name);
        int best = 0;
        DateTime oldest = DateTime.MaxValue;
        foreach (var p in all)
        {
            try
            {
                // Only the first process owns a window; among several windows' owners take the oldest.
                if (p.MainWindowHandle != IntPtr.Zero && p.StartTime < oldest) { oldest = p.StartTime; best = p.Id; }
            }
            catch (Exception) { }
            finally { p.Dispose(); }
        }
        if (best != 0) return best;
        // Minimised to the tray: no window, so look for the one whose parent is something else.
        try
        {
            using (var q = new ManagementObjectSearcher("SELECT ProcessId, ParentProcessId FROM Win32_Process WHERE Name='" + name + ".exe'"))
            {
                var ids = new HashSet<uint>();
                var rows = new List<uint[]>();
                foreach (ManagementObject o in q.Get())
                {
                    var r = new[] { (uint)o["ProcessId"], (uint)o["ParentProcessId"] };
                    ids.Add(r[0]);
                    rows.Add(r);
                }
                foreach (var r in rows) if (!ids.Contains(r[1])) return (int)r[0];
            }
        }
        catch (Exception) { }
        return 0;
    }
}

// ---- Windows' per-program loopback capture (Windows 10 2004 and later) --------------------------

sealed class Capture : IDisposable
{
    IAudioClient client;
    IAudioCaptureClient grab;
    readonly AutoResetEvent ready = new AutoResetEvent(false);

    public Capture(uint pid)
    {
        // AUDIOCLIENT_ACTIVATION_PARAMS { type = process loopback, pid, mode = include its children }
        IntPtr blob = Marshal.AllocHGlobal(12), var = Marshal.AllocHGlobal(24);
        IntPtr fmt = Marshal.AllocHGlobal(18);
        try
        {
            Marshal.WriteInt32(blob, 0, 1);
            Marshal.WriteInt32(blob, 4, (int)pid);
            Marshal.WriteInt32(blob, 8, 0);
            for (int i = 0; i < 24; i++) Marshal.WriteByte(var, i, 0);
            Marshal.WriteInt16(var, 0, 65); // VT_BLOB
            Marshal.WriteInt32(var, 8, 12);
            Marshal.WriteIntPtr(var, 16, blob);

            var done = new Done();
            IActivateOperation op;
            var iid = typeof(IAudioClient).GUID;
            ActivateAudioInterfaceAsync("VAD\\Process_Loopback", ref iid, var, done, out op);
            if (!done.Signal.WaitOne(5000)) throw new TimeoutException();
            int hr;
            object o;
            op.GetActivateResult(out hr, out o);
            Marshal.ThrowExceptionForHR(hr);
            client = (IAudioClient)o;

            // WAVEFORMATEX: 48 kHz stereo floats
            Marshal.WriteInt16(fmt, 0, 3);
            Marshal.WriteInt16(fmt, 2, 2);
            Marshal.WriteInt32(fmt, 4, 48000);
            Marshal.WriteInt32(fmt, 8, 48000 * 8);
            Marshal.WriteInt16(fmt, 12, 8);
            Marshal.WriteInt16(fmt, 14, 32);
            Marshal.WriteInt16(fmt, 16, 0);
            // loopback | event driven | convert to this format
            Marshal.ThrowExceptionForHR(client.Initialize(0, 0x00020000 | 0x00040000 | unchecked((int)0x80000000) | 0x08000000, 200000, 0, fmt, IntPtr.Zero));
            Marshal.ThrowExceptionForHR(client.SetEventHandle(ready.SafeWaitHandle.DangerousGetHandle()));
            var iidGrab = typeof(IAudioCaptureClient).GUID;
            Marshal.ThrowExceptionForHR(client.GetService(ref iidGrab, out o));
            grab = (IAudioCaptureClient)o;
            Marshal.ThrowExceptionForHR(client.Start());
        }
        catch { Dispose(); throw; }
        finally
        {
            Marshal.FreeHGlobal(blob);
            Marshal.FreeHGlobal(var);
            Marshal.FreeHGlobal(fmt);
        }
    }

    public void Wait(int ms) { ready.WaitOne(ms); }

    /// Copies one packet to `to` at `at`; returns its size in bytes, 0 when there is none.
    public int Read(byte[] to, int at)
    {
        uint frames;
        Marshal.ThrowExceptionForHR(grab.GetNextPacketSize(out frames));
        if (frames == 0 || at + frames * 8 > to.Length) return 0;
        IntPtr data;
        int flags;
        long a, b;
        Marshal.ThrowExceptionForHR(grab.GetBuffer(out data, out frames, out flags, out a, out b));
        int n = (int)frames * 8;
        if ((flags & 2) != 0) Array.Clear(to, at, n); // marked silent
        else Marshal.Copy(data, to, at, n);
        Marshal.ThrowExceptionForHR(grab.ReleaseBuffer(frames));
        return n;
    }

    public void Dispose()
    {
        if (client != null)
        {
            try { client.Stop(); } catch (Exception) { }
            if (grab != null) Marshal.ReleaseComObject(grab);
            Marshal.ReleaseComObject(client);
        }
        grab = null;
        client = null;
    }

    [DllImport("Mmdevapi.dll", ExactSpelling = true, PreserveSig = false)]
    static extern void ActivateAudioInterfaceAsync([MarshalAs(UnmanagedType.LPWStr)] string path, ref Guid iid, IntPtr args, IActivateDone done, out IActivateOperation op);

    [ComVisible(true)]
    class Done : IActivateDone, IAgileObject
    {
        public readonly ManualResetEvent Signal = new ManualResetEvent(false);
        public int ActivateCompleted(IActivateOperation op) { Signal.Set(); return 0; }
    }
}

[ComImport, Guid("94ea2b94-e9cc-49e0-c0ff-ee64ca8f5b90"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IAgileObject { }

[ComImport, Guid("41D949AB-9862-444A-80F6-C261334DA5EB"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IActivateDone { [PreserveSig] int ActivateCompleted(IActivateOperation op); }

[ComImport, Guid("72A22D78-CDE4-431D-B8CC-843A71199B6D"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IActivateOperation { void GetActivateResult(out int hr, [MarshalAs(UnmanagedType.IUnknown)] out object o); }

[ComImport, Guid("1CB9AD4C-DBFA-4c32-B178-C2F568A703B2"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IAudioClient
{
    [PreserveSig] int Initialize(int mode, int flags, long duration, long period, IntPtr format, IntPtr session);
    [PreserveSig] int GetBufferSize(out uint frames);
    [PreserveSig] int GetStreamLatency(out long t);
    [PreserveSig] int GetCurrentPadding(out uint n);
    [PreserveSig] int IsFormatSupported(int mode, IntPtr f, out IntPtr closest);
    [PreserveSig] int GetMixFormat(out IntPtr f);
    [PreserveSig] int GetDevicePeriod(out long a, out long b);
    [PreserveSig] int Start();
    [PreserveSig] int Stop();
    [PreserveSig] int Reset();
    [PreserveSig] int SetEventHandle(IntPtr h);
    [PreserveSig] int GetService(ref Guid iid, [MarshalAs(UnmanagedType.IUnknown)] out object o);
}

[ComImport, Guid("C8ADBD64-E71E-48a0-A4DE-185C395CD317"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IAudioCaptureClient
{
    [PreserveSig] int GetBuffer(out IntPtr data, out uint frames, out int flags, out long devicePos, out long qpc);
    [PreserveSig] int ReleaseBuffer(uint frames);
    [PreserveSig] int GetNextPacketSize(out uint frames);
}
