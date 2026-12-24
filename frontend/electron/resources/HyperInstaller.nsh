; HyperTask Windows setup additions (electron-builder nsis.include), developed by NaveDanan.
;
; Preserve models from an earlier setup when the new installer no longer includes them.
; Skip files supplied by this installer to avoid a second copy in the roaming profile.
; HyperInstallerMinimal.nsh defines HYPER_MINIMAL for the Minimal setup, which does not supply the Whisper model.

!macro customInit
  Push $0
  Push $1
  Push $2
  Push $3
  StrCpy $2 "$INSTDIR\resources\models"
  StrCpy $3 "$APPDATA\${PRODUCT_FILENAME}\hyper-voice\models"
  ClearErrors
  FindFirst $0 $1 "$2\*.gguf"
  ${DoWhile} $1 != ""
!ifdef HYPER_MINIMAL
    ; The Minimal setup has no Whisper model: keep the one an earlier Full setup installed.
    ${If} $1 != "silero-vad-v6.2-F32.gguf"
!else
    ${If} $1 != "whisper-large-v3-turbo-Q8_0.gguf"
    ${AndIf} $1 != "silero-vad-v6.2-F32.gguf"
!endif
    ${AndIfNot} ${FileExists} "$3\$1"
      CreateDirectory "$3"
      ClearErrors
      Rename "$2\$1" "$3\$1"
      ${If} ${Errors}
        ; A running HyperTask still holds the file, or the profile is on another volume: copy it, under a temporary
        ; name so a failed copy never looks like an installed model.
        ClearErrors
        CopyFiles /SILENT "$2\$1" "$3\$1.upgrade"
        ${If} ${Errors}
          Delete "$3\$1.upgrade"
        ${Else}
          Rename "$3\$1.upgrade" "$3\$1"
        ${EndIf}
      ${EndIf}
    ${EndIf}
    ClearErrors
    FindNext $0 $1
  ${Loop}
  FindClose $0
  Pop $3
  Pop $2
  Pop $1
  Pop $0
!macroend
