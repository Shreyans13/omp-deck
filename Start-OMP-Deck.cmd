@echo off
rem Convenience launcher for the omp-deck dev stack on Windows — sibling of
rem Start-OMP-Deck.sh (macOS/Linux). Same behavior: start the dev stack
rem (docker), open the deck in the browser, or manage the stack.
rem
rem The dev service runs ONLY in the docker stack — this never starts
rem anything on the host. There is no host-side dev mode.
setlocal enabledelayedexpansion

cd /d "%~dp0"

set "DECK_URL=http://127.0.0.1:5174"
set "COMPOSE=docker compose -f docker-compose.yml -f docker-compose.dev.yml"

set "RESEED=0"
set "CMD=start"
set "SEEN=0"
:parse_args
if "%~1"=="" goto parse_done
if /I "%~1"=="--reseed" set "RESEED=1"
if /I "%~1"=="--seed" set "RESEED=1"
if "%SEEN%"=="0" (
  if /I "%~1"=="stop" ( set "CMD=stop" & set "SEEN=1" )
  if /I "%~1"=="status" ( set "CMD=status" & set "SEEN=1" )
  if /I "%~1"=="logs" ( set "CMD=logs" & set "SEEN=1" )
  if /I "%~1"=="foreground" ( set "CMD=foreground" & set "SEEN=1" )
  if /I "%~1"=="start" ( set "CMD=start" & set "SEEN=1" )
)
shift
goto parse_args
:parse_done

if /I "%CMD%"=="stop" goto stop
if /I "%CMD%"=="status" goto status
if /I "%CMD%"=="logs" goto logs
if /I "%CMD%"=="foreground" goto foreground
if /I "%CMD%"=="start" goto start
goto usage

:start
rem Seed ./.deck-dev copies from prod subtrees (once — never overwrite).
if not defined OMP_DECK_KB_HOST set "KB=.\kb" else set "KB=%OMP_DECK_KB_HOST%"
if not defined OMP_DECK_DATA set "DATA=.\data" else set "DATA=%OMP_DECK_DATA%"
if not defined OMP_DECK_AGENT_HOST set "AGENT=.\agent" else set "AGENT=%OMP_DECK_AGENT_HOST%"

if not exist ".\.deck-dev" mkdir ".\.deck-dev"

echo.
echo Seeding ./.deck-dev copies from prod subtrees (once)...
call :seed_sub "%KB%" ".\.deck-dev\kb" "kb"
if errorlevel 1 exit /b 1
call :seed_sub "%DATA%" ".\.deck-dev\data" "data"
if errorlevel 1 exit /b 1
call :seed_sub "%AGENT%" ".\.deck-dev\agent" "agent"
if errorlevel 1 exit /b 1

rem A stale .env from an older seed still means prod secrets ride along —
rem warn rather than silently pass. Fresh seeds exclude .env at copy time.
if exist ".\.deck-dev\data\.env" (
  echo   warning: .\.deck-dev\data\.env contains prod-side values - blank sensitive keys or delete it.
)

rem If dev certs exist, Vite switches to HTTPS — the plain http URL breaks.
if exist "apps\web\ssl\server.pem" (
  echo   note: apps\web\ssl\ exists - Vite is serving HTTPS; open https://127.0.0.1:5174 instead.
)

%COMPOSE% up -d --build
if errorlevel 1 (
  echo.
  echo omp-deck failed to start. Check the output above.
  pause
  exit /b 1
)

echo.
echo omp-deck dev stack started.
echo   Web:  %DECK_URL% (dev server on 127.0.0.1:8789)
echo   Logs: %COMPOSE% logs -f omp-deck

timeout /t 4 /nobreak >NUL
start "" "%DECK_URL%"
pause
exit /b 0

:stop
%COMPOSE% down
if errorlevel 1 (
  echo.
  echo omp-deck failed to stop. Check the output above.
  pause
  exit /b 1
)
echo omp-deck dev stack stopped
pause
exit /b 0

:status
%COMPOSE% ps
pause
exit /b 0

:logs
%COMPOSE% logs -f omp-deck
exit /b 0

:foreground
rem Foreground dev loop: Ctrl+C stops the stack.
%COMPOSE% up --build
exit /b 0

:usage
echo.
echo Usage: Start-OMP-Deck.cmd [start^|stop^|status^|logs^|foreground] [--reseed]
echo.
echo   start      seed ./.deck-dev copies (once) + start the dev stack, detached (default)
echo   stop       stop and remove the stack (compose down)
echo   status     show stack status (compose ps)
echo   logs       stream the dev container logs
echo   foreground run the dev stack in the foreground (Ctrl+C stops)
echo.
echo Flags:
echo   --reseed   force re-seeding of ./.deck-dev/kb, data, agent from prod subtrees
echo.
echo Prod defaults (env-overridable):
echo   OMP_DECK_KB_HOST    default .\kb
echo   OMP_DECK_DATA      default .\data
echo   OMP_DECK_AGENT_HOST default .\agent
echo.
echo The dev service runs only in the docker stack; the launcher starts nothing on
echo the host. Web: http://127.0.0.1:5174 (dev server on 127.0.0.1:8789).
pause
exit /b 1

rem Args: %1 = source prod subtree, %2 = destination, %3 = name.
:seed_sub
if "%RESEED%"=="1" goto seed_reseeding
if exist "%~2" goto seed_skip
goto seed_check_src
:seed_reseeding
if not exist "%~2" goto seed_check_src
echo   %~3: removing existing copy (--reseed)...
rmdir /s /q "%~2"
goto seed_check_src
:seed_skip
echo   %~3 already seeded in .deck-dev - skipping (use --reseed to replace)
goto seed_done
:seed_check_src
if not exist "%~1" goto seed_missing
echo   %~3: seeding %~2 from "%~1" ...
robocopy "%~1" "%~2" /E /COPY:DAT /DCOPY:T /R:0 /W:0 /XF .env >NUL
if %errorlevel% geq 8 goto seed_fail
echo   %~3: done
goto seed_done
:seed_missing
echo   %~3: no prod source at "%~1" - skipping
mkdir "%~2" >NUL 2>&1
goto seed_done
:seed_fail
echo ERROR: failed to copy %~3 from "%~1"
exit /b 1
:seed_done
goto :eof
