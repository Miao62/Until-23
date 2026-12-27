$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot
$csc = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
$out = Join-Path $root 'tools'
New-Item -ItemType Directory -Force -Path $out | Out-Null
& $csc /nologo /optimize /target:exe "/out:$out\sys-telemetry.exe" /r:System.Management.dll /r:System.Web.Extensions.dll (Join-Path $root 'native\SysTelemetry.cs') (Join-Path $root 'native\ProcessSnapshot.cs') (Join-Path $root 'native\CounterQuery.cs') (Join-Path $root 'native\NvidiaMetrics.cs')
if ($LASTEXITCODE) { exit $LASTEXITCODE }
& $csc /nologo /optimize /target:exe "/out:$out\everything-ipc.exe" /r:System.Windows.Forms.dll /r:System.Web.Extensions.dll (Join-Path $root 'native\EverythingIpc.cs')
if ($LASTEXITCODE) { exit $LASTEXITCODE }
& $csc /nologo /optimize /target:exe "/out:$out\process-manager.exe" /r:System.Web.Extensions.dll (Join-Path $root 'native\ProcessManager.cs') (Join-Path $root 'native\ProcessSnapshot.cs')
if ($LASTEXITCODE) { exit $LASTEXITCODE }
& (Join-Path $PSScriptRoot 'prepare-drive.ps1')

# Optional acceleration. The portable fallback uses Electron's async clipboard.
$compiler = Get-Command gcc.exe -CommandType Application -ErrorAction SilentlyContinue
if ($compiler -and ((& $compiler.Source -dumpmachine) -like 'x86_64-w64-mingw32*')) {
  & $compiler.Source -std=c11 -Wall -Wextra -Os -s -shared -static-libgcc '-Wl,--no-insert-timestamp' (Join-Path $root 'native\ClipboardEvents.c') -o (Join-Path $out 'clipboard-events.node') -luser32
  if ($LASTEXITCODE) { throw 'Could not compile clipboard notification bridge' }
} else {
  Write-Warning 'No x64 MinGW-w64 GCC. Clipboard notifications will use the packaged bridge if present or the polling fallback.'
}
