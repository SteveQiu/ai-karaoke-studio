!macro customHeader
  !ifndef COMPANY_NAME
    !error "Karaoke Studio requires an explicit author.name for the uninstall Publisher."
  !endif
  !ifndef BUILD_UNINSTALLER
    ; The CRC dialog uses the compiled header flag before .onInit runs.
    SilentInstall silent
  !endif
!macroend

!macro preInit
  !ifndef BUILD_UNINSTALLER
    Push $R0
    Push $R1
    Push $R2
    Push $R3
    ; Restore assisted setup before initMultiUser, except for an exact unquoted /S.
    ${GetParameters} $R0
    SetSilent normal
    karaoke_silent_next:
      StrCpy $R1 $R0 1
      StrCmp $R1 "" karaoke_silent_done
      StrCmp $R1 " " karaoke_silent_advance
      StrCmpS $R0 "/S" karaoke_silent_found
      StrCpy $R1 $R0 3
      StrCmpS $R1 "/S " karaoke_silent_found
      ; /D= consumes the remaining command line, including spaces and /S in paths.
      StrCmp $R1 "/D=" karaoke_silent_done
      StrCpy $R2 0
      StrCpy $R3 0
    karaoke_silent_scan:
      StrCpy $R1 $R0 1
      StrCmp $R1 "" karaoke_silent_done
      StrCmp $R1 "\" karaoke_silent_backslash
      StrCmp $R1 '"' karaoke_silent_quote
      StrCmp $R1 " " 0 karaoke_silent_reset
      StrCmp $R2 0 karaoke_silent_advance karaoke_silent_reset
    karaoke_silent_backslash:
      IntOp $R3 $R3 ^ 1
      Goto karaoke_silent_consume
    karaoke_silent_quote:
      ; An odd backslash run escapes a quote instead of changing quote state.
      StrCmp $R3 0 0 karaoke_silent_reset
      IntOp $R2 $R2 ^ 1
    karaoke_silent_reset:
      StrCpy $R3 0
    karaoke_silent_consume:
      StrCpy $R0 $R0 "" 1
      Goto karaoke_silent_scan
    karaoke_silent_advance:
      StrCpy $R0 $R0 "" 1
      Goto karaoke_silent_next
    karaoke_silent_found:
      SetSilent silent
    karaoke_silent_done:
    Pop $R3
    Pop $R2
    Pop $R1
    Pop $R0
  !endif
!macroend

!macro customInit
  ; Silent setup defaults to the current user even when an HKLM install exists.
  ; Explicit /allusers and interactive upgrades retain electron-builder's behavior.
  ${If} ${Silent}
  ${AndIfNot} ${isForAllUsers}
    StrCpy $hasPerMachineInstallation "0"
    StrCpy $hasPerUserInstallation "1"
    !insertmacro setInstallModePerUser
  ${EndIf}
!macroend
