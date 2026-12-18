$ErrorActionPreference = 'Stop'
function Get-ArchiveHash([string]$path) {
  $stream = [IO.File]::OpenRead($path)
  $sha = [Security.Cryptography.SHA256]::Create()
  try { return [BitConverter]::ToString($sha.ComputeHash($stream)).Replace('-', '') }
  finally { $sha.Dispose(); $stream.Dispose() }
}
$tools = Join-Path (Split-Path $PSScriptRoot) 'tools'
$exe = Join-Path $tools 'rclone.exe'
$name = 'rclone-v1.76.1-windows-amd64'
$zipHash = 'DD427474E0CDB8BF1461C742340C893F153EC7BEDE92E5C1C80659248EC1DFA8'
$exeHash = 'A85E45EA173C71FBA29698C784A2AF6173A3BAAFC522E67B409C3DE6C4AD80C7'
if ((Test-Path -LiteralPath $exe) -and (Get-ArchiveHash $exe) -eq $exeHash) { return }
New-Item -ItemType Directory -Path $tools -Force | Out-Null
$id = [Guid]::NewGuid().ToString('N')
$tmp = Join-Path $tools "$id.tmp"
$download = Join-Path ([IO.Path]::GetTempPath()) "$id.zip"
try {
  $zip = $env:UNTIL23_RCLONE_ARCHIVE
  if (!$zip) {
    $zip = $download
    [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
    $web = New-Object System.Net.WebClient
    try { $web.DownloadFile("https://downloads.rclone.org/v1.76.1/$name.zip", $zip) }
    finally { $web.Dispose() }
  }
  if ((Get-ArchiveHash $zip) -ne $zipHash) { throw 'Unexpected rclone ZIP checksum' }
  [void][Reflection.Assembly]::Load('System.IO.Compression.FileSystem, Version=4.0.0.0, Culture=neutral, PublicKeyToken=b77a5c561934e089')
  $archive = [IO.Compression.ZipFile]::OpenRead($zip)
  try {
    $entry = $archive.GetEntry("$name/rclone.exe")
    if (!$entry) { throw 'rclone.exe not found in archive' }
    [IO.Compression.ZipFileExtensions]::ExtractToFile($entry, $tmp)
  } finally { $archive.Dispose() }
  if ((Get-ArchiveHash $tmp) -ne $exeHash) { throw 'Unexpected rclone executable checksum' }
  Copy-Item -LiteralPath $tmp -Destination $exe -Force
} finally {
  foreach ($file in @($download, $tmp)) {
    if (Test-Path -LiteralPath $file -PathType Leaf) { Remove-Item -LiteralPath $file -Force }
  }
}
