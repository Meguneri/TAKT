; Takt is a per-user application. Always reset the output directory before
; extracting files so a stale registry value cannot send a non-elevated update
; back to Program Files.
!macro NSIS_HOOK_PREINSTALL
  StrCpy $INSTDIR "$LOCALAPPDATA\${PRODUCTNAME}"
  SetOutPath "$INSTDIR"
  ; A reinstall must replace the executable even when timestamps are misleading.
  SetOverwrite on
  ; The process can exit before WebView2/antivirus releases its EXE handle.
  ; Silent NSIS extraction can otherwise skip that file and leave the old build.
  !insertmacro CheckIfAppIsRunning "${MAINBINARYNAME}.exe" "${PRODUCTNAME}"
  ${If} ${FileExists} "$INSTDIR\${MAINBINARYNAME}.exe"
    StrCpy $R8 40
    takt_wait_executable:
      System::Call 'kernel32::CreateFileW(w "$INSTDIR\${MAINBINARYNAME}.exe", i 0x40000000, i 0, p 0, i 3, i 0, p 0) p.r0'
      ${If} $0 P<> -1
        System::Call 'kernel32::CloseHandle(p r0)'
        Goto takt_executable_ready
      ${EndIf}
      IntOp $R8 $R8 - 1
      ${If} $R8 > 0
        Sleep 250
        Goto takt_wait_executable
      ${EndIf}
      MessageBox MB_OK|MB_ICONSTOP "Файл Такта ещё занят. Закройте приложение и повторите обновление." /SD IDOK
      SetErrorLevel 2
      Abort
    takt_executable_ready:
  ${EndIf}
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
  ; Tauri deliberately skips shortcut creation in update mode. Repair a
  ; missing or stale per-user shortcut here so old installations regain the
  ; AppUserModelID required by Windows toast notifications.
  Delete "$SMPROGRAMS\${PRODUCTNAME}.lnk"
  CreateShortcut "$SMPROGRAMS\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
  !insertmacro SetLnkAppUserModelId "$SMPROGRAMS\${PRODUCTNAME}.lnk"
  ; Refresh shell icon associations after the EXE and shortcuts have been replaced.
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
!macroend
