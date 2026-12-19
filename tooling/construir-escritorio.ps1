# Construye el instalador de escritorio. Si existen .env.google / .env.microsoft (fuera de git), Excubia lleva sus
# clientes y la persona solo pulsa «Entrar con Google» o «Entrar con Microsoft».
# Formato: líneas EXCUBIA_GOOGLE_CLIENT_ID=…, EXCUBIA_GOOGLE_CLIENT_SECRET=… y EXCUBIA_MICROSOFT_CLIENT_ID=…
# Cada paso se comprueba: si uno falla, se muestran sus líneas de error y el script sale con código 1 (no sigue ni
# deja un instalador viejo pareciendo nuevo).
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

$installer = Join-Path $root 'app\src-tauri\target\release\bundle\nsis\Excubia_3.2.0-alpha.1_x64-setup.exe'
$before = if (Test-Path $installer) { (Get-Item $installer).LastWriteTime } else { [datetime]::MinValue }

# Ejecuta un paso, guarda su salida y, si falla, enseña lo que importa del error.
function Invoke-Step([string]$Name, [string]$Dir, [scriptblock]$Run, [int]$Tries = 1) {
    for ($t = 1; $t -le $Tries; $t++) {
        $log = Join-Path $env:TEMP "excubia-build-$Name.log"
        Push-Location $Dir
        try { & $Run *>&1 | Tee-Object -FilePath $log | Out-Host; $code = $LASTEXITCODE } finally { Pop-Location }
        if ($code -eq 0) { return }
        Write-Host "`n=== FALLÓ: $Name (código $code, intento $t de $Tries) ===" -ForegroundColor Red
        Select-String -Path $log -Pattern '(^error|error\[|error:|Error:|failed|FAILED|panicked|makensis|cannot|denied|being used by another process)' -CaseSensitive:$false |
            Select-Object -Last 25 | ForEach-Object { Write-Host "  $($_.Line)" -ForegroundColor Red }
        Write-Host "  Registro completo: $log"
    }
    throw "Falló el paso «$Name»."
}

Invoke-Step 'agente' (Join-Path $root 'agent') { pnpm build:app }
# El empaquetado (makensis) a veces falla una vez sin motivo claro después de compilar bien: un segundo intento
# reutiliza la compilación y suele salir; si vuelve a fallar, el error se muestra arriba.
Invoke-Step 'escritorio' (Join-Path $root 'app') { pnpm tauri build } -Tries 2

if (-not (Test-Path $installer) -or (Get-Item $installer).LastWriteTime -le $before) {
    throw "El build dijo que terminó pero el instalador no es nuevo: $installer"
}
Write-Host "Instalador listo: $installer ($([math]::Round((Get-Item $installer).Length / 1MB, 1)) MB)" -ForegroundColor Green
