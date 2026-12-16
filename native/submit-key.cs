using System;
using System.Runtime.InteropServices;

// Writes only to the console belonging to the validated Herdr pane's shell PID.
// No SendInput, foreground activation, or system-wide keyboard events.
internal static class SubmitKey {
    [StructLayout(LayoutKind.Explicit, CharSet = CharSet.Unicode, Size = 20)]
    private struct InputRecord {
        [FieldOffset(0)] public ushort EventType;
        [FieldOffset(4)] public int KeyDown;
        [FieldOffset(8)] public ushort RepeatCount;
        [FieldOffset(10)] public ushort VirtualKey;
        [FieldOffset(12)] public ushort ScanCode;
        [FieldOffset(14)] public char UnicodeChar;
        [FieldOffset(16)] public uint ControlState;
    }
    [DllImport("kernel32.dll")] private static extern bool FreeConsole();
    [DllImport("kernel32.dll", SetLastError = true)] private static extern bool AttachConsole(uint pid);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern IntPtr CreateFile(string name, uint access, uint share, IntPtr security, uint disposition, uint flags, IntPtr template);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool WriteConsoleInputW(IntPtr input, [In] InputRecord[] records, uint count, out uint written);
    [DllImport("kernel32.dll")] private static extern bool CloseHandle(IntPtr handle);
    [DllImport("kernel32.dll")] private static extern uint GetConsoleProcessList([Out] uint[] processes, uint count);

    private static int Main(string[] args) {
        uint pid;
        if (args.Length < 1 || args.Length > 2 || (args.Length == 2 && args[1] != "enter")
            || !uint.TryParse(args[0], out pid) || pid == 0) return 10;
        bool plain = args.Length == 2;
        FreeConsole();
        if (!AttachConsole(pid)) return 11;
        IntPtr input = new IntPtr(-1);
        try {
            uint[] processes = new uint[256];
            uint count = GetConsoleProcessList(processes, (uint)processes.Length);
            if (count == 0 || count > processes.Length || Array.IndexOf(processes, pid) < 0) return 12;
            input = CreateFile("CONIN$", 0xC0000000, 3, IntPtr.Zero, 3, 0, IntPtr.Zero);
            if (input == new IntPtr(-1)) return 13;
            InputRecord down = new InputRecord {
                EventType = 1, KeyDown = 1, RepeatCount = 1,
                VirtualKey = 13, ScanCode = 28, UnicodeChar = '\r',
                ControlState = plain ? 0u : 0x18u // LEFT_CTRL_PRESSED | SHIFT_PRESSED
            };
            InputRecord up = down;
            up.KeyDown = 0;
            InputRecord ctrlDown = new InputRecord { EventType = 1, KeyDown = 1, RepeatCount = 1, VirtualKey = 17, ScanCode = 29, ControlState = 8 };
            InputRecord shiftDown = new InputRecord { EventType = 1, KeyDown = 1, RepeatCount = 1, VirtualKey = 16, ScanCode = 42, ControlState = 24 };
            InputRecord shiftUp = shiftDown;
            shiftUp.KeyDown = 0;
            shiftUp.ControlState = 8;
            InputRecord ctrlUp = ctrlDown;
            ctrlUp.KeyDown = 0;
            ctrlUp.ControlState = 0;
            uint written;
            if (plain) return WriteConsoleInputW(input, new InputRecord[] { down, up }, 2, out written) && written == 2 ? 0 : 14;
            return WriteConsoleInputW(input, new InputRecord[] { ctrlDown, shiftDown, down, up, shiftUp, ctrlUp }, 6, out written) && written == 6 ? 0 : 14;
        } finally {
            if (input != new IntPtr(-1)) CloseHandle(input);
            FreeConsole();
        }
    }
}
