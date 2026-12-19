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
