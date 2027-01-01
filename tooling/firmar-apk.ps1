# Compila el APK de Excubia firmado con su clave de siempre (keystores\excubia-release.jks, fuera de git).
# Pide la contrasena del ALMACEN de firma (storePassword de keystores\excubia-release.jks; en KeePassDX,
# entrada «Excubia - clave de firma Android»). En este almacen PKCS12 la de la clave (keyPassword) es la misma.
# La comprueba con keytool antes de compilar (3 intentos) y la pasa a Gradle solo por una variable de entorno.
$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $PSScriptRoot
$tc = 'D:\Herramientas\movil'
$jks = Join-Path $repo 'keystores\excubia-release.jks'
$keytool = "$tc\jdk\jdk-17.0.21.1+2\bin\keytool.exe"

# El mismo entorno que env.sh, sin bash: en Windows «bash» puede abrir WSL en vez de Git Bash.
$env:JAVA_HOME = "$tc\jdk\jdk-17.0.21.1+2"
$env:ANDROID_HOME = "$tc\android-sdk"
$env:ANDROID_SDK_ROOT = "$tc\android-sdk"
$env:PUB_CACHE = "$tc\pub-cache"
$env:GRADLE_USER_HOME = "$tc\gradle-home"
$env:FLUTTER_SUPPRESS_ANALYTICS = 'true'
$env:PATH = "$tc\flutter\bin;$env:JAVA_HOME\bin;$tc\android-sdk\cmdline-tools\latest\bin;$env:PATH"

# Los paquetes, siempre desde esta cache: si quedaron en otra unidad (un «pub add» sin este entorno), Kotlin no compila.
# Va antes de pedir la contrasena para no hacer esperar a nadie por un fallo que ya se ve aqui.
Push-Location (Join-Path $repo 'mobile')
# Primero sin internet: lo normal es tenerlos ya, y una conexion muerta dejo esto colgado 70 minutos (2026-12-31).
& "$tc\flutter\bin\flutter.bat" pub get --offline --enforce-lockfile
if ($LASTEXITCODE -ne 0) {
    Write-Host "Faltan paquetes: se descargan. Si pasa de 5 minutos, cierra la ventana y avisa."
    & "$tc\flutter\bin\flutter.bat" pub get --enforce-lockfile
}
$pub = $LASTEXITCODE
Pop-Location
if ($pub -ne 0) { throw "No se pudieron preparar los paquetes ($pub). No se compilo nada." }

$plain = $null
for ($i = 1; $i -le 3; $i++) {
    $secure = Read-Host "Contrasena del almacen de la firma (storePassword de keystores\excubia-release.jks), intento $i de 3" -AsSecureString
    $candidate = [Runtime.InteropServices.Marshal]::PtrToStringBSTR([Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure))
    $env:EXCUBIA_KEYSTORE_PASSWORD = $candidate
    & $keytool -list -keystore $jks -storetype PKCS12 -storepass:env EXCUBIA_KEYSTORE_PASSWORD -alias excubia *> $null
    if ($LASTEXITCODE -eq 0) { $plain = $candidate; break }
    $env:EXCUBIA_KEYSTORE_PASSWORD = $null
    Write-Host 'Esa contrasena no abre el almacen (storePassword).'
}
if (-not $plain) { throw 'No se pudo abrir el almacen tras 3 intentos. No se compilo nada.' }

try {
    Push-Location (Join-Path $repo 'mobile')
    & "$tc\flutter\bin\flutter.bat" build apk --release --no-pub --target-platform android-arm64,android-x64
    if ($LASTEXITCODE -ne 0) { throw "La compilacion fallo ($LASTEXITCODE)" }
} finally {
    Pop-Location -ErrorAction SilentlyContinue
    $env:EXCUBIA_KEYSTORE_PASSWORD = $null
    $plain = $null
}
$apk = Join-Path $repo 'mobile\build\app\outputs\flutter-apk\app-release.apk'
& "$tc\jdk\jdk-17.0.21.1+2\bin\java.exe" -jar "$tc\android-sdk\build-tools\36.0.0\lib\apksigner.jar" verify --print-certs $apk | Select-String 'SHA-256'
Write-Host "Listo: $apk (la huella debe empezar por ff5675ff)"
