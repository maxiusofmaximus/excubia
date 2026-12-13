# Compila el APK de Excubia firmado con su clave de siempre (keystores\excubia-release.jks, fuera de git).
# Pide la contrasena (esta en tu gestor de contrasenas, entrada «Excubia - clave de firma Android»), la
# comprueba con keytool antes de compilar (3 intentos) y la pasa a Gradle solo por una variable de
# entorno de este proceso: no se escribe en ningun archivo ni se muestra.
$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $PSScriptRoot
$tc = 'D:\Documentos\Projects\excubia-old-wt\mobile-toolchain'
$jks = Join-Path $repo 'keystores\excubia-release.jks'
$keytool = "$tc\jdk\jdk-17.0.21.1+2\bin\keytool.exe"

$plain = $null
for ($i = 1; $i -le 3; $i++) {
    $secure = Read-Host "Contrasena de la clave de firma de Excubia (intento $i de 3)" -AsSecureString
    $candidate = [Runtime.InteropServices.Marshal]::PtrToStringBSTR([Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure))
    $env:EXCUBIA_KEYSTORE_PASSWORD = $candidate
    & $keytool -list -keystore $jks -storetype PKCS12 -storepass:env EXCUBIA_KEYSTORE_PASSWORD -alias excubia *> $null
    if ($LASTEXITCODE -eq 0) { $plain = $candidate; break }
    $env:EXCUBIA_KEYSTORE_PASSWORD = $null
    Write-Host 'Esa contrasena no abre la clave.'
}
if (-not $plain) { throw 'No se pudo abrir la clave tras 3 intentos. No se compilo nada.' }

try {
    Push-Location (Join-Path $repo 'mobile')
    & bash -lc "source ../../excubia-old-wt/mobile-toolchain/env.sh && flutter build apk --release --target-platform android-arm64,android-x64"
    if ($LASTEXITCODE -ne 0) { throw "La compilacion fallo ($LASTEXITCODE)" }
} finally {
    Pop-Location -ErrorAction SilentlyContinue
    $env:EXCUBIA_KEYSTORE_PASSWORD = $null
    $plain = $null
}
$apk = Join-Path $repo 'mobile\build\app\outputs\flutter-apk\app-release.apk'
& "$tc\jdk\jdk-17.0.21.1+2\bin\java.exe" -jar "$tc\android-sdk\build-tools\36.0.0\lib\apksigner.jar" verify --print-certs $apk | Select-String 'SHA-256'
Write-Host "Listo: $apk (la huella debe empezar por ff5675ff)"
