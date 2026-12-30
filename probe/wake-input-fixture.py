import ctypes
import json
import sys
from pathlib import Path

mode, output = sys.argv[1:3]
kernel = ctypes.windll.kernel32
kernel.GetStdHandle.restype = ctypes.c_void_p
handle = kernel.GetStdHandle(-10)
current = ctypes.c_uint()
kernel.GetConsoleMode(handle, ctypes.byref(current))
kernel.SetConsoleMode(handle, current.value | 7)
sequences = {"clean": "", "kitty": "\x1b[>31u", "win32": "\x1b[?9001h",
             "modify": "\x1b[>4;2m"}
sys.stdout.write(sequences[mode] + "\x1b[?2004l\x1b[?25h")
sys.stdout.flush()
if "--reset" in sys.argv:
    sys.path.insert(0, "X:/projects/research-build/herdr-session-parking")
    import parking
    parking.console_line_mode()
Path(output + ".ready").write_text(mode)
line = input("> ")
Path(output).write_text(json.dumps({"mode": mode, "line": line, "consoleMode": current.value}))
sys.stdout.write("\x1b[<u\x1b[?9001l\x1b[>4;0m")
sys.stdout.flush()
