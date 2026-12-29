# Reads the console as a VT application does and appends what arrives, as UTF-8 hex, to a file.
# Ends on Ctrl+D. With -Bracketed 1 it asks the terminal for bracketed paste, with -Mouse 1 for
# every mouse event, as a full screen program does. -Show prints each of its `|`-separated parts on a
# line of its own first, to be pointed at.
param([Parameter(Mandatory)][string]$Out, [int]$Bracketed = 0, [int]$Mouse = 0, [string]$Show = "")
Add-Type -TypeDefinition @'
using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
public static class Hex {
  [DllImport("kernel32.dll")] static extern IntPtr GetStdHandle(int n);
  [DllImport("kernel32.dll")] static extern bool GetConsoleMode(IntPtr h, out uint mode);
  [DllImport("kernel32.dll")] static extern bool SetConsoleMode(IntPtr h, uint mode);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
  static extern bool ReadConsoleW(IntPtr h, [Out] char[] buffer, uint count, out uint read, IntPtr control);
  public static void Run(string path, bool bracketed, bool mouse, string show) {
    IntPtr input = GetStdHandle(-10), output = GetStdHandle(-11);
    uint inMode, outMode;
    GetConsoleMode(input, out inMode);
    GetConsoleMode(output, out outMode);
    SetConsoleMode(output, outMode | 4);
    SetConsoleMode(input, 0x200); // VT input; no line editing, echo or Ctrl+C handling
    if (mouse) Console.Write("\x1b[?1000h\x1b[?1002h\x1b[?1003h\x1b[?1006hpoint-at-these words\r\n");
    if (show.Length > 0) Console.Write(show.Replace("|", "\r\n") + "\r\n");
    Console.Write((bracketed ? "\x1b[?2004h" : "") + "HEX-READY\r\n");
    var buffer = new char[4096];
    var encoder = Encoding.UTF8.GetEncoder();
    var bytes = new byte[16384];
    uint read;
    while (ReadConsoleW(input, buffer, (uint)buffer.Length, out read, IntPtr.Zero)) {
      if (read == 1 && buffer[0] == '\x04') break;
      int n = encoder.GetBytes(buffer, 0, (int)read, bytes, 0, false);
      File.AppendAllText(path, BitConverter.ToString(bytes, 0, n).Replace("-", "").ToLowerInvariant());
    }
    SetConsoleMode(input, inMode);
    Console.Write("\x1b[?1006l\x1b[?1003l\x1b[?1002l\x1b[?1000l\x1b[?2004lHEX-END\r\n");
  }
}
'@
[Hex]::Run($Out, [bool]$Bracketed, [bool]$Mouse, $Show)
