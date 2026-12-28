; Running the installer over an installed DogEar replaces it, without the "Already Installed"
; page of Tauri's template and without uninstalling. After the welcome page the two flags of the
; template say "passive update", which skips that page and the folder page. With /P there is no
; welcome page, so the update flag is set when the window opens. Before the first section runs
; the flags get back what the command line said. This relies on how the generated script is laid
; out, which scripts/release.mjs checks.

!define MUI_WELCOMEPAGE_TEXT "$(dogearWelcome)"
!define MUI_PAGE_CUSTOMFUNCTION_LEAVE DogEarWelcomeLeave
!define MUI_CUSTOMFUNCTION_GUIINIT DogEarGuiInit

; 1 while the flags hold our values and not those of the command line
Var DogEarFlagsSet
Var DogEarPassiveMode
Var DogEarUpdateMode

!macro DOGEAR_SAVE_FLAGS
  StrCpy $DogEarPassiveMode $PassiveMode
  StrCpy $DogEarUpdateMode $UpdateMode
  StrCpy $DogEarFlagsSet 1
!macroend

!macro DOGEAR_RESTORE_FLAGS
  ${If} $DogEarFlagsSet = 1
    StrCpy $PassiveMode $DogEarPassiveMode
    StrCpy $UpdateMode $DogEarUpdateMode
    StrCpy $DogEarFlagsSet 0
  ${EndIf}
!macroend

; The flags are declared after this file is included, so what uses them is written here, where
; the template inserts it later on: after the declarations and before its first section.
!macro NSIS_HOOK_PREFINISHPAGE
  ; The template installs WebView2 in a section of its own, which does nothing in update mode.
  Section "-DogEarRestoreFlags"
    !insertmacro DOGEAR_RESTORE_FLAGS
  SectionEnd

  ; The template's page over an installed copy has no choice to read with /P, and takes that
  ; for "uninstall first" when the version is the same.
  Function DogEarGuiInit
    ${If} $PassiveMode = 1
    ${AndIf} $UpdateMode <> 1
      !insertmacro DOGEAR_SAVE_FLAGS
      StrCpy $UpdateMode 1
    ${EndIf}
  FunctionEnd

  Function DogEarWelcomeLeave
    !insertmacro DOGEAR_RESTORE_FLAGS
    ReadRegStr $R0 SHCTX "${UNINSTKEY}" ""
    ReadRegStr $R1 SHCTX "${UNINSTKEY}" "UninstallString"
    ${IfThen} "$R0$R1" == "" ${|} Return ${|}

    ReadRegStr $R0 SHCTX "${UNINSTKEY}" "DisplayVersion"
    ${If} $R0 != ""
      nsis_tauri_utils::SemverCompare "${VERSION}" $R0
      Pop $R1
      ${If} $R1 = -1
        ; A key left behind by a deleted folder has nothing to protect and nothing to uninstall.
        Call GetPreviousInstallLocation
        ${If} ${FileExists} "$PreviousInstallDir\${MAINBINARYNAME}.exe"
          MessageBox MB_ICONSTOP "$(silentDowngrades)"
          SetErrorLevel 2
          Quit
        ${EndIf}
      ${EndIf}
    ${EndIf}

    !insertmacro DOGEAR_SAVE_FLAGS
    StrCpy $PassiveMode 1
    StrCpy $UpdateMode 1
  FunctionEnd
!macroend
