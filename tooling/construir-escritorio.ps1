# Construye el instalador de escritorio. Si existe .env.google (fuera de git), Excubia lleva su cliente de Google
# y la persona solo pulsa «Entrar con Google». Formato: líneas EXCUBIA_GOOGLE_CLIENT_ID=… y EXCUBIA_GOOGLE_CLIENT_SECRET=…
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$envFile = Join-Path $root '.env.google'
if (Test-Path $envFile) {
    foreach ($line in Get-Content $envFile) {
        if ($line -match '^\s*(EXCUBIA_GOOGLE_CLIENT_(ID|SECRET))\s*=\s*(.+?)\s*$') { Set-Item "env:$($Matches[1])" $Matches[3] }
    }
    Write-Host 'Con el cliente de Google de Excubia.'
} else {
    Write-Host 'Sin .env.google: Gmail pedirá el cliente de Google de cada persona.'
}
Push-Location (Join-Path $root 'agent'); try { pnpm build:app } finally { Pop-Location }
Push-Location (Join-Path $root 'app'); try { pnpm tauri build } finally { Pop-Location }
