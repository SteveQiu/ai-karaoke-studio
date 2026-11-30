!macro customHeader
  !ifndef COMPANY_NAME
    !error "Karaoke Studio requires an explicit author.name for the uninstall Publisher."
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
