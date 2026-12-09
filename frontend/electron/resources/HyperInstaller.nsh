; HyperTask Windows setup additions (electron-builder nsis.include), developed by NaveDanan.
;
; Setups up to 0.12.1 included the Whisper voice model in resources\models. Later setups leave it out, and an upgrade
; removes the old install folder, so before that happens this moves every voice model the installed version included
; into the profile's model folder (<userData>\hyper-voice\models). HyperTask keeps downloaded models there too and
; verifies a file before its first use. A model the profile already has is left as it is. The setup installs per user,
; so $APPDATA is the roaming folder Electron's userData lives in.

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
    ${IfNot} ${FileExists} "$3\$1"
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
