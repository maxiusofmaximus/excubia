# Construye el instalador de escritorio. Si existen .env.google / .env.microsoft (fuera de git), Excubia lleva sus
# clientes y la persona solo pulsa «Entrar con Google» o «Entrar con Microsoft».
# Formato: líneas EXCUBIA_GOOGLE_CLIENT_ID=…, EXCUBIA_GOOGLE_CLIENT_SECRET=… y EXCUBIA_MICROSOFT_CLIENT_ID=…
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
foreach ($p in @(@{ File = '.env.google'; Name = 'Google'; App = 'Gmail' }, @{ File = '.env.microsoft'; Name = 'Microsoft'; App = 'Outlook' })) {
    $envFile = Join-Path $root $p.File
    if (Test-Path $envFile) {
        foreach ($line in Get-Content $envFile) {
            if ($line -match '^\s*(EXCUBIA_(GOOGLE|MICROSOFT)_CLIENT_(ID|SECRET))\s*=\s*(.+?)\s*$') { Set-Item "env:$($Matches[1])" $Matches[4] }
        }
        Write-Host "Con el cliente de $($p.Name) de Excubia."
    } else {
        Write-Host "Sin $($p.File): $($p.App) pedirá el cliente de $($p.Name) de cada persona."
    }
}
Push-Location (Join-Path $root 'agent'); try { pnpm build:app } finally { Pop-Location }
Push-Location (Join-Path $root 'app'); try { pnpm tauri build } finally { Pop-Location }
