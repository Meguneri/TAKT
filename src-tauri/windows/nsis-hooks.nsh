; Takt is a per-user application. Always reset the output directory before
; extracting files so a stale registry value cannot send a non-elevated update
; back to Program Files.
!macro NSIS_HOOK_PREINSTALL
  StrCpy $INSTDIR "$LOCALAPPDATA\${PRODUCTNAME}"
  SetOutPath "$INSTDIR"
!macroend
