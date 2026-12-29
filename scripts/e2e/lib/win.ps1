# Win32 helpers of the end-to-end tests. Acts only on the process ids and window handles it is given.
param([Parameter(Mandatory)][string]$Action, [long]$Id = 0, [string]$Arg = "")
$ErrorActionPreference = "Stop"
# Compiling takes a second, so only the actions on windows pay for it.
if ($Action -in "windows", "close", "minimize", "maximize", "restore", "endsession", "sizes", "smallest", "minimize-quietly", "restore-quietly") { Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
public static class Win {
  delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc f, IntPtr l);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsZoomed(IntPtr h);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] public static extern IntPtr SendMessageTimeout(IntPtr h, uint m, IntPtr w, IntPtr l, uint f, uint t, out IntPtr r);
  [DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr h, int c);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int w, int height, uint flags);
  struct RECT { public int Left, Top, Right, Bottom; }
  // WM_GETMINMAXINFO: the fourth point of the structure is the smallest size a drag can reach.
  public static int[] Smallest(IntPtr h) {
    IntPtr info = Marshal.AllocHGlobal(40), result;
    for (int i = 0; i < 40; i += 4) Marshal.WriteInt32(info, i, 0);
    SendMessageTimeout(h, 0x24, IntPtr.Zero, info, 2, 5000, out result);
    var size = new[] { Marshal.ReadInt32(info, 24), Marshal.ReadInt32(info, 28) };
    Marshal.FreeHGlobal(info);
    return size;
  }
  public static List<object> Windows(uint wanted) {
    var list = new List<object>();
    EnumWindows((h, l) => {
      uint pid; GetWindowThreadProcessId(h, out pid);
      if (pid != wanted) return true;
      var c = new StringBuilder(256); var t = new StringBuilder(256); RECT r;
      GetClassName(h, c, 256); GetWindowText(h, t, 256); GetWindowRect(h, out r);
      list.Add(new { hwnd = h.ToInt64(), cls = c.ToString(), title = t.ToString(), visible = IsWindowVisible(h),
        iconic = IsIconic(h), zoomed = IsZoomed(h), x = r.Left, y = r.Top, width = r.Right - r.Left, height = r.Bottom - r.Top });
      return true;
    }, IntPtr.Zero);
    return list;
  }
}
'@ }

function Get-Tree([long]$Root) {
  $all = Get-CimInstance Win32_Process -Property ProcessId, ParentProcessId, Name, CreationDate, PrivatePageCount, CommandLine
  $found = @($all | Where-Object ProcessId -eq $Root)
  for ($i = 0; $i -lt $found.Count; $i++) {
    $parent = $found[$i]
    $found += @($all | Where-Object { $_.ParentProcessId -eq $parent.ProcessId -and $_.CreationDate -ge $parent.CreationDate -and $_.ProcessId -ne $parent.ProcessId })
  }
  $found | ForEach-Object {
    @{ pid = $_.ProcessId; name = $_.Name; created = $_.CreationDate.ToFileTimeUtc().ToString()
       memory = [long]$_.PrivatePageCount; renderer = [bool]($_.CommandLine -match "--type=renderer") }
  }
}

$result = switch ($Action) {
  "tree" { @(Get-Tree $Id) }
  # $Arg is a list of pid:created; only processes that are still the same ones are reported or stopped.
  "alive" {
    $now = @{}
    Get-CimInstance Win32_Process -Property ProcessId, Name, CreationDate | Where-Object CreationDate | ForEach-Object {
      $now["$($_.ProcessId):$($_.CreationDate.ToFileTimeUtc())"] = $_
    }
    @($Arg -split "," | Where-Object { $_ -and $now.ContainsKey($_) } | ForEach-Object {
      @{ pid = $now[$_].ProcessId; name = $now[$_].Name }
    })
  }
  # Stopped through a handle whose own creation time is the wanted one: a PID read from a list
  # can belong to another process by the time it is used.
  "kill" {
    @($Arg -split "," | Where-Object { $_ } | ForEach-Object {
      $target, $created = $_ -split ":"
      try {
        $process = [System.Diagnostics.Process]::GetProcessById([int]$target)
        $null = $process.Handle
        # CIM dates stop at the microsecond.
        if ([Math]::Abs($process.StartTime.ToFileTimeUtc() - [long]$created) -lt 10000) {
          $name = "$($process.ProcessName).exe"
          $process.Kill()
          @{ pid = [int]$target; name = $name }
        }
      } catch {
        # Gone, or not ours to open.
      }
    })
  }
  "windows" { @([Win]::Windows([uint32]$Id)) }
  "close" { [Win]::PostMessage([IntPtr]$Id, 0x10, [IntPtr]::Zero, [IntPtr]::Zero) }
  "minimize" { [Win]::ShowWindowAsync([IntPtr]$Id, 6) }
  "maximize" { [Win]::ShowWindowAsync([IntPtr]$Id, 3) }
  "restore" { [Win]::ShowWindowAsync([IntPtr]$Id, 9) }
  # The same without activating a window, this one or the next.
  "minimize-quietly" { [Win]::ShowWindowAsync([IntPtr]$Id, 7) }
  "restore-quietly" { [Win]::ShowWindowAsync([IntPtr]$Id, 4) }
  # $Arg is a list of WIDTHxHEIGHT, applied one after another; the window is not moved or activated.
  "sizes" {
    foreach ($size in $Arg -split ";") {
      $w, $h = $size -split "x"
      [void][Win]::SetWindowPos([IntPtr]$Id, [IntPtr]::Zero, 0, 0, [int]$w, [int]$h, 0x16)
      Start-Sleep -Milliseconds 450
    }
    $true
  }
  "smallest" { @([Win]::Smallest([IntPtr]$Id)) }
  "endsession" {
    $out = [IntPtr]::Zero
    [void][Win]::SendMessageTimeout([IntPtr]$Id, 0x16, [IntPtr]1, [IntPtr]::Zero, 2, 5000, [ref]$out)
    $true
  }
  "modules" { @((Get-Process -Id $Id).Modules | ForEach-Object FileName) }
  "freemem" { [long]((Get-CimInstance Win32_OperatingSystem).FreePhysicalMemory / 1024) }
  # Holds the lock of a state folder until stdin closes.
  "lock" {
    $file = [IO.File]::Open($Arg, "OpenOrCreate", "ReadWrite", "ReadWrite")
    $file.Lock(0, [long]::MaxValue)
    [Console]::Out.WriteLine("locked")
    [void][Console]::In.ReadToEnd()
    $true
  }
}
ConvertTo-Json -InputObject $result -Compress -Depth 4
