# Preserve legacy ive-* filenames with the corresponding I / heart / ME artwork.
$ErrorActionPreference = 'Stop'
$toolDirectory = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../public/embedded/heart-star'))
$html = Get-Content -Raw -LiteralPath (Join-Path $toolDirectory 'index.html')
$original = [regex]::Match($html, 'const customAssets=(\{[^\r\n]+\});').Groups[1].Value | ConvertFrom-Json -AsHashtable
$supplement = ((Get-Content -Raw -LiteralPath (Join-Path $toolDirectory 'motif-catalog.js')) -replace '(?s)^.*?globalThis.HeartStarMotifCatalog = ', '' -replace ';\s*$', '') | ConvertFrom-Json -AsHashtable
$entries = @($original.GetEnumerator()) + @($supplement.assets.GetEnumerator())
foreach ($entry in $entries) {
  if ($entry.Value.group -ne 'I ♥ ME 组合') { continue }
  $id = $entry.Key -replace '^ime-', 'ive-'
  $source = Join-Path $toolDirectory ($entry.Value.src -replace '\?.*$', '')
  Copy-Item -LiteralPath $source -Destination (Join-Path $toolDirectory "assets/$id.png")
  Write-Output "Copied ME artwork to $id.png"
}
