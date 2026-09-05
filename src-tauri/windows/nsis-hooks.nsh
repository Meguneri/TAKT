; Takt is a per-user application. Always reset the output directory before
; extracting files so a stale registry value cannot send a non-elevated update
; back to Program Files.
!macro NSIS_HOOK_PREINSTALL
  StrCpy $INSTDIR "$LOCALAPPDATA\${PRODUCTNAME}"
  SetOutPath "$INSTDIR"
  ; A reinstall must replace the executable even when timestamps are misleading.
  SetOverwrite on
!macroend

!macro NSIS_HOOK_POSTINSTALL
  ClearErrors
  ${GetFileVersion} "$INSTDIR\${MAINBINARYNAME}.exe" $R8
  ${If} ${Errors}
    DeleteRegValue SHCTX "${UNINSTKEY}" "DisplayVersion"
    MessageBox MB_OK|MB_ICONSTOP "Не удалось проверить установленный Такт. Установка не завершена." /SD IDOK
    SetErrorLevel 2
    Abort
  ${EndIf}
  ${VersionCompare} "$R8" "${VERSIONWITHBUILD}" $R9
  ${If} $R9 != 0
    ; Never leave the registry claiming a version that was not actually written.
    WriteRegStr SHCTX "${UNINSTKEY}" "DisplayVersion" "$R8"
    MessageBox MB_OK|MB_ICONSTOP "Файл Такта не обновился: установлен $R8, ожидался ${VERSIONWITHBUILD}. Закройте Такт и повторите установку." /SD IDOK
    SetErrorLevel 2
    Abort
  ${EndIf}
  ; Refresh shell icon associations after the EXE and shortcuts have been replaced.
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
!macroend
