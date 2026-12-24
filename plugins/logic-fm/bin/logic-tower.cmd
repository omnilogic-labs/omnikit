@echo off
rem logic-tower on Windows: cmd.exe and PowerShell cannot execute extensionless bash scripts.
setlocal
set "LOGIC_BASH=%ProgramFiles%\Git\bin\bash.exe"
if not exist "%LOGIC_BASH%" set "LOGIC_BASH=%ProgramFiles%\Git\usr\bin\bash.exe"
if not exist "%LOGIC_BASH%" (
  echo logic-tower: Git Bash not found under %ProgramFiles%\Git 1>&2
  exit /b 1
)
"%LOGIC_BASH%" "%~dp0logic-tower" %*
exit /b %ERRORLEVEL%
