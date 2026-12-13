$ErrorActionPreference = 'Stop'
$script:vm = Get-CimInstance -Namespace root\virtualization\v2 -ClassName Msvm_ComputerSystem -Filter "ElementName='excubia-limpio'"
$script:kb = Get-CimAssociatedInstance -InputObject $script:vm -ResultClassName Msvm_Keyboard | Select-Object -First 1
$script:mouse = Get-CimAssociatedInstance -InputObject $script:vm -ResultClassName Msvm_SyntheticMouse | Select-Object -First 1
function VM-Key([int]$Code) { $r=Invoke-CimMethod -InputObject $script:kb -MethodName TypeKey -Arguments @{keyCode=[uint32]$Code}; if($r.ReturnValue -ne 0){throw "Key: $($r.ReturnValue)"} }
function VM-Chord([int]$Modifier,[int]$Code) { $null=Invoke-CimMethod -InputObject $script:kb -MethodName PressKey -Arguments @{keyCode=[uint32]$Modifier}; try {Start-Sleep -Milliseconds 120; VM-Key $Code; Start-Sleep -Milliseconds 120} finally {$null=Invoke-CimMethod -InputObject $script:kb -MethodName ReleaseKey -Arguments @{keyCode=[uint32]$Modifier}} }
function VM-Text([string]$Text) { for($i=0;$i -lt $Text.Length;$i+=200) {$r=Invoke-CimMethod -InputObject $script:kb -MethodName TypeText -Arguments @{asciiText=$Text.Substring($i,[Math]::Min(200,$Text.Length-$i))}; if($r.ReturnValue -ne 0){throw "TypeText: $($r.ReturnValue)"}} }
function VM-Click([int]$X,[int]$Y) { $null=Invoke-CimMethod -InputObject $script:mouse -MethodName SetAbsolutePosition -Arguments @{horizontalPosition=$X;verticalPosition=$Y}; $null=Invoke-CimMethod -InputObject $script:mouse -MethodName SetButtonState -Arguments @{buttonIndex=[uint32]1;isDown=$true}; $null=Invoke-CimMethod -InputObject $script:mouse -MethodName SetButtonState -Arguments @{buttonIndex=[uint32]1;isDown=$false}; Start-Sleep -Milliseconds 180 }
function VM-Shot([string]$Name) { & 'D:\VMs\captura.ps1' -Ruta (Join-Path "C:\Users\maxli\AppData\Local\Temp\claude\2fc54ac6d776b783\5b3f4fd2-4784-4a9e-985b-412e17c82d6c\scratchpad\vm" "$Name.png") }
function VM-Guest([scriptblock]$Block) {
 $pw=(Get-Content -Raw -LiteralPath 'C:\Users\maxli\.herdr-leads\secretos\vm-limpia.txt').Trim()
 $credential=[pscredential]::new('Probador',(ConvertTo-SecureString $pw -AsPlainText -Force))
 $pw=$null
 Invoke-Command -VMName excubia-limpio -Credential $credential -ScriptBlock $Block
}


