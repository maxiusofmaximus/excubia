; Ganchos del instalador de Excubia (NSIS de Tauri).
;
; WebView2: el instalador de Tauri solo lo instala si no hay versión en el registro. En un Windows limpio (Windows
; Sandbox, equipos nuevos) la clave existe con «0.0.0.0»: no hay WebView2, el instalador lo da por instalado y
; Excubia abre con «Could not find the WebView2 Runtime». Aquí, ya instalado todo, se vuelve a mirar y, si no hay
; una versión de verdad ni para el equipo ni para el usuario, se instala con el instalador de Microsoft que lleva
; dentro (embedBootstrapper).
!macro NSIS_HOOK_POSTINSTALL
  ReadRegStr $R5 HKLM "SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\${WEBVIEW2APPGUID}" "pv"
  ReadRegStr $R6 HKCU "SOFTWARE\Microsoft\EdgeUpdate\Clients\${WEBVIEW2APPGUID}" "pv"
  StrCpy $R7 "falta"
  ${If} $R5 != ""
  ${AndIf} $R5 != "0.0.0.0"
    StrCpy $R7 "hay"
  ${EndIf}
  ${If} $R6 != ""
  ${AndIf} $R6 != "0.0.0.0"
    StrCpy $R7 "hay"
  ${EndIf}
  ${If} $R7 == "falta"
    Delete "$TEMP\MicrosoftEdgeWebview2Setup.exe"
    File "/oname=$TEMP\MicrosoftEdgeWebview2Setup.exe" "${WEBVIEW2BOOTSTRAPPERPATH}"
    DetailPrint "$(installingWebview2)"
    ExecWait '"$TEMP\MicrosoftEdgeWebview2Setup.exe" ${WEBVIEW2INSTALLERARGS} /install' $1
    ${If} $1 = 0
      DetailPrint "$(webview2InstallSuccess)"
    ${Else}
      DetailPrint "$(webview2InstallError)"
      MessageBox MB_ICONEXCLAMATION "Excubia necesita WebView2 de Microsoft y no se pudo instalar (código $1). Comprueba la conexión a internet y vuelve a ejecutar el instalador."
    ${EndIf}
  ${EndIf}
!macroend
