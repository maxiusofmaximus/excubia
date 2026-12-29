# Solo lee: qué se ejecuta, qué arranca solo y qué hay instalado. Sin comillas dobles: también viaja en la orden de administrador.
$env:PSModulePath = $PSHOME + '\Modules'
$ErrorActionPreference = 'SilentlyContinue'
$auto = New-Object Collections.ArrayList
function Sumar($t, $n, $c, $d) { if ($c) { [void]$auto.Add(@{ t = $t; n = [string]$n; c = [Environment]::ExpandEnvironmentVariables([string]$c); d = [string]$d }) } }
$proc = @(Get-CimInstance Win32_Process -Property ProcessId, ParentProcessId, Name, ExecutablePath | ForEach-Object { @{ i = [int]$_.ProcessId; p = [int]$_.ParentProcessId; n = $_.Name; r = [string]$_.ExecutablePath } })
$red = @(netstat -ano -p TCP; netstat -ano -p TCPv6) | ForEach-Object {
  $c = -split $_
  if ($c.Count -eq 5 -and $c[2] -notmatch ':0$' -and $c[2] -notmatch '^(127\.|\[::1\])') { @{ i = [int]$c[4]; a = $c[2] } }
}
$lm = [Microsoft.Win32.RegistryKey]::OpenBaseKey('LocalMachine', 'Registry64')
$cu = [Microsoft.Win32.Registry]::CurrentUser
$sv = $lm.OpenSubKey('SYSTEM\CurrentControlSet\Services')
foreach ($n in $sv.GetSubKeyNames()) {
  $k = $sv.OpenSubKey($n); if (-not $k) { continue }
  $tipo = [int]$k.GetValue('Type', 0); $inicio = [int]$k.GetValue('Start', 4); $orden = [string]$k.GetValue('ImagePath')
  if ($inicio -le 2 -and $orden) {
    if ($tipo -band 11) { Sumar 'controlador' $n $orden '' }
    elseif ($tipo -band 48) {
      if ($orden -match 'svchost\.exe') { $pa = $k.OpenSubKey('Parameters'); if ($pa) { $dll = [string]$pa.GetValue('ServiceDll'); if ($dll) { $orden = $dll } } }
      $dn = [string]$k.GetValue('DisplayName'); if ($dn.StartsWith('@')) { $dn = '' }
      Sumar 'servicio' $n $orden $dn
    }
  }
}
foreach ($b in $lm, $cu) {
  foreach ($r in 'SOFTWARE\Microsoft\Windows\CurrentVersion\Run', 'SOFTWARE\Microsoft\Windows\CurrentVersion\RunOnce', 'SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Run', 'SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\RunOnce') {
    $k = $b.OpenSubKey($r); if ($k) { foreach ($n in $k.GetValueNames()) { Sumar 'inicio' $n $k.GetValue($n) '' } }
  }
}
$sh = New-Object -ComObject WScript.Shell
foreach ($c in 'Startup', 'CommonStartup') {
  foreach ($f in Get-ChildItem -LiteralPath ([Environment]::GetFolderPath($c)) -File -Force) {
    if ($f.Name -eq 'desktop.ini') { continue }
    $orden = $f.FullName
    if ($f.Extension -eq '.lnk') { $l = $sh.CreateShortcut($f.FullName); if ($l.TargetPath) { $orden = $l.TargetPath + ' ' + $l.Arguments } }
    Sumar 'inicio' $f.BaseName $orden ''
  }
}
$ts = New-Object -ComObject Schedule.Service; $ts.Connect()
function Tareas($f) {
  foreach ($t in $f.GetTasks(1)) { if ($t.Enabled) { foreach ($a in $t.Definition.Actions) { if ($a.Type -eq 0) { Sumar 'tarea' $t.Path ($a.Path + ' ' + $a.Arguments) '' } } } }
  foreach ($g in $f.GetFolders(0)) { Tareas $g }
}
Tareas $ts.GetFolder('\')
foreach ($w in Get-CimInstance -Namespace root/subscription -ClassName CommandLineEventConsumer) { Sumar 'wmi' $w.Name ([string]$w.ExecutablePath + ' ' + $w.CommandLineTemplate) '' }
foreach ($w in Get-CimInstance -Namespace root/subscription -ClassName ActiveScriptEventConsumer) { Sumar 'wmi' $w.Name ('script ' + $w.ScriptFileName) '' }
$inst = New-Object Collections.ArrayList
foreach ($b in $lm, $cu) {
  foreach ($r in 'SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall', 'SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall') {
    $k = $b.OpenSubKey($r); if (-not $k) { continue }
    foreach ($s in $k.GetSubKeyNames()) {
      $u = $k.OpenSubKey($s); $n = [string]$u.GetValue('DisplayName')
      if ($n -and [int]$u.GetValue('SystemComponent', 0) -ne 1) { [void]$inst.Add(@{ n = $n; e = [string]$u.GetValue('Publisher'); v = [string]$u.GetValue('DisplayVersion') }) }
    }
  }
}
$todo = @{ procesos = $proc; red = @($red); arranque = $auto; instalados = $inst } | ConvertTo-Json -Depth 4 -Compress
