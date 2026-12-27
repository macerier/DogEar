# Writes one sample at a time and records where the console says the cursor went. Waits for the
# test to look at the terminal before the next one.
param([Parameter(Mandatory)][string]$Dir)
[Console]::OutputEncoding = [Text.Encoding]::UTF8
function Get-Chars([int[]]$Points) { -join ($Points | ForEach-Object { [char]::ConvertFromUtf32($_) }) }
$samples = @(
  (Get-Chars 0x61, 0x103), (Get-Chars 0x61, 0x306, 0x61, 0x306, 0x61, 0x306, 0x61, 0x306), (Get-Chars 0x1F642),
  (Get-Chars 0x1F468, 0x200D, 0x1F469, 0x200D, 0x1F467), (Get-Chars 0x1F1F7, 0x1F1F4), (Get-Chars 0x2764, 0xFE0F), (Get-Chars 0x4E2D)
)
for ($i = 0; $i -lt $samples.Count; $i++) {
  [Console]::Write("`r`n" + $samples[$i])
  Start-Sleep -Milliseconds 100
  [IO.File]::WriteAllText("$Dir\at-$i", [string][Console]::CursorLeft)
  while (-not (Test-Path "$Dir\go-$i")) { Start-Sleep -Milliseconds 30 }
}
[Console]::Write("`r`nWIDTH-DONE`r`n")
