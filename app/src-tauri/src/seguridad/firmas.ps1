# Recibe rutas (una por línea) y dice quién firma cada archivo. No los ejecuta ni los envía a ningún sitio.
$env:PSModulePath = $PSHOME + '\Modules'
$ErrorActionPreference = 'SilentlyContinue'
$in = New-Object IO.StreamReader([Console]::OpenStandardInput(), [Text.Encoding]::UTF8)
$out = New-Object Collections.ArrayList
foreach ($r in $in.ReadToEnd() -split '\n') {
  $r = $r.Trim(); if (-not $r) { continue }
  $s = Get-AuthenticodeSignature -LiteralPath $r
  $f = ''; if ($s.SignerCertificate) { $f = $s.SignerCertificate.GetNameInfo('SimpleName', $false) }
  $v = [Diagnostics.FileVersionInfo]::GetVersionInfo($r)
  [void]$out.Add(@{ r = $r; s = [string]$s.Status; f = $f; e = [string]$v.CompanyName; d = [string]$v.FileDescription })
}
$todo = ConvertTo-Json -InputObject $out -Depth 3 -Compress
