# Packs the Amumu kernel that TFTBot ships inside its package (resources/amumu).
# Run on the Windows machine where Amumu works, then upload the zip to private storage
# and point the AMUMU_BUNDLE_URL secret at it (see .github/workflows/windows-package.yml).
param(
  [string]$Resources = 'E:\amumu\resources',
  [string]$Output = 'amumu-kernel.zip'
)
$ErrorActionPreference = 'Stop'
$Resources = (Resolve-Path -LiteralPath $Resources).Path
foreach ($relative in @('win64\node-native.node', 'win64\amumu.exe', 'win64\overlay_x64.dll', 'win64\overlay-helper_x64.exe', 'apps\amumu.bin')) {
  if (-not (Test-Path -LiteralPath (Join-Path $Resources $relative) -PathType Leaf)) { throw "Amumu 组件缺失 $relative（$Resources）" }
}

# Same rule as src/desktop/original-assets.ts: a newer extension cached under AppData beats the bundled one.
$kernel = Join-Path $Resources 'apps\amumu.bin'
$bundledVersion = [version]'0.0.0'
try {
  $entry = @(Get-Content -Raw -LiteralPath (Join-Path $Resources 'apps\manifest.json') | ConvertFrom-Json) | Where-Object { $_.uid -eq 'amumu' } | Select-Object -First 1
  if ($entry) { $bundledVersion = [version]($entry.version -replace '^(\d+\.\d+\.\d+).*', '$1') }
} catch {}
$kernelVersion = "$bundledVersion (安装目录自带)"
$cacheRoot = Join-Path $env:APPDATA 'Amumu\CacheExtensions\amumu'
if (Test-Path -LiteralPath $cacheRoot) {
  $newest = Get-ChildItem -LiteralPath $cacheRoot -Directory |
    Where-Object { $_.Name -match '^\d+\.\d+\.\d+' -and (Test-Path -LiteralPath (Join-Path $_.FullName 'amumu.bin')) } |
    Sort-Object { [version]($_.Name -replace '^(\d+\.\d+\.\d+).*', '$1') } -Descending | Select-Object -First 1
  if ($newest -and [version]($newest.Name -replace '^(\d+\.\d+\.\d+).*', '$1') -gt $bundledVersion) {
    $kernel = Join-Path $newest.FullName 'amumu.bin'; $kernelVersion = "$($newest.Name) (AppData 缓存)"
  }
}

$stage = Join-Path ([IO.Path]::GetTempPath()) ("amumu-bundle-" + [guid]::NewGuid().ToString('N'))
try {
  New-Item -ItemType Directory -Path (Join-Path $stage 'apps') -Force | Out-Null
  Copy-Item -LiteralPath (Join-Path $Resources 'win64') -Destination (Join-Path $stage 'win64') -Recurse
  Copy-Item -LiteralPath $kernel -Destination (Join-Path $stage 'apps\amumu.bin')
  $manifest = Join-Path $Resources 'apps\manifest.json'
  if (Test-Path -LiteralPath $manifest) { Copy-Item -LiteralPath $manifest -Destination (Join-Path $stage 'apps\manifest.json') }
  if (Test-Path -LiteralPath $Output) { Remove-Item -LiteralPath $Output }
  Compress-Archive -Path (Join-Path $stage '*') -DestinationPath $Output
} finally { Remove-Item -LiteralPath $stage -Recurse -Force -ErrorAction SilentlyContinue }

$hash = (Get-FileHash -Algorithm SHA256 -LiteralPath $Output).Hash.ToLower()
Write-Host "Amumu 内核：$kernelVersion"
Write-Host "已生成 $((Resolve-Path -LiteralPath $Output).Path)"
Write-Host "SHA-256（填到 AMUMU_BUNDLE_SHA256）：$hash"
