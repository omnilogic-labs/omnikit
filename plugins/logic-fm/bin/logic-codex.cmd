@echo off
rem logic-codex on Windows: cmd.exe and PowerShell cannot run the bash script next
rem to this file. Hand it to Git Bash (not System32\bash.exe, which is WSL).
setlocal
set "LOGIC_BASH=%ProgramFiles%\Git\bin\bash.exe"
if not exist "%LOGIC_BASH%" set "LOGIC_BASH=%ProgramFiles%\Git\usr\bin\bash.exe"
if not exist "%LOGIC_BASH%" (
  echo logic-codex: Git Bash not found under %ProgramFiles%\Git 1>&2
  exit /b 1
)
"%LOGIC_BASH%" "%~dp0logic-codex" %*
exit /b %ERRORLEVEL%
