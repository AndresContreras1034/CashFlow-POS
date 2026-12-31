; El PostgreSQL incluido corre desde $INSTDIR: hay que apagarlo antes de tocar sus archivos.
!macro STOP_BUNDLED_POSTGRES
  ${If} ${FileExists} "$INSTDIR\pgsql\bin\pg_ctl.exe"
    nsExec::Exec '"$INSTDIR\pgsql\bin\pg_ctl.exe" stop -D "$LOCALAPPDATA\CashFlowPOS\base-incluida\pgdata" -m fast -w -t 30'
    Pop $0
  ${EndIf}
!macroend

!macro NSIS_HOOK_PREINSTALL
  !insertmacro STOP_BUNDLED_POSTGRES
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  !insertmacro STOP_BUNDLED_POSTGRES
!macroend
