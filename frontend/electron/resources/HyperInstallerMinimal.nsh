; HyperTask Minimal setup additions (nsis.include of scripts/HyperBuildMinimal.mjs), developed by NaveDanan.
;
; The Minimal setup leaves out the Whisper model, so it must keep the copy a Full setup installed.

!define HYPER_MINIMAL
!include "${PROJECT_DIR}\resources\HyperInstaller.nsh"
