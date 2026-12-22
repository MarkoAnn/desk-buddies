; Обновление без вопросов: если Desk Buddies запущена, установщик сам её закроет, а потом запустит новую.
; Обычный шаблон electron-builder в этом месте показывает окно «Приложение запущено, нажмите ОК».
!include "getProcessInfo.nsh"
Var pid

!macro customCheckAppRunning
  !insertmacro IS_POWERSHELL_AVAILABLE
  ${GetProcessInfo} 0 $pid $1 $2 $3 $4
  ${if} $3 != "${APP_EXECUTABLE_FILENAME}"
    !insertmacro FIND_PROCESS "${APP_EXECUTABLE_FILENAME}" $R0
    ${if} $R0 == 0
      DetailPrint "$(appClosing)"
      ; С версии 1.4 программа умеет закрываться по просьбе: успеет попрощаться с другом.
      GetDLLVersion "$INSTDIR\${APP_EXECUTABLE_FILENAME}" $R2 $R3
      ${if} $R2 >= 65540
        nsExec::Exec `"$INSTDIR\${APP_EXECUTABLE_FILENAME}" --quit`
        Pop $0
        Sleep 1500
      ${endIf}
      StrCpy $R1 0
      ${do}
        !insertmacro FIND_PROCESS "${APP_EXECUTABLE_FILENAME}" $R0
        ${if} $R0 != 0
          ${break}
        ${endIf}
        IntOp $R1 $R1 + 1
        ${if} $R1 > 5
          MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "$(appCannotBeClosed)" /SD IDCANCEL IDRETRY +2
          Quit
          StrCpy $R1 0
        ${endIf}
        !insertmacro KILL_PROCESS "${APP_EXECUTABLE_FILENAME}" 1
        Sleep 700
      ${loop}
    ${endIf}
  ${endIf}
!macroend
