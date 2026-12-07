@echo off
title 校园报修网站 - 运行中（关掉本窗口就等于关闭网站）
color 0B

rem 1) 优先用本文件所在目录（仓库根目录，prototype 是子文件夹）
set "DIR=%~dp0prototype"
if exist "%DIR%\server.js" goto havedir
rem 2) 本文件被单独拷走时，退回按 WorkBuddy 目录搜
for /d %%D in ("%USERPROFILE%\WorkBuddy\*") do if exist "%%D\prototype\server.js" set "DIR=%%D\prototype"
:havedir

if not exist "%DIR%\server.js" goto nodir

set "NODE=node"
where node >nul 2>nul
if not errorlevel 1 goto havenode
rem 自动找 WorkBuddy 自带的最新 node，不写死版本号
for /d %%V in ("%USERPROFILE%\.workbuddy\binaries\node\versions\*") do (
  if exist "%%V\node.exe" set "NODE=%%V\node.exe"
)
if exist "%NODE%" goto havenode
echo.
echo   没找到 node.exe，请把这句告诉维护的人。
echo.
pause
exit /b 1
:havenode

cd /d "%DIR%"

netstat -ano | findstr /r /c:":8787 .*LISTENING" >nul
if not errorlevel 1 goto already

echo ============================================================
echo   校园报修网站
echo ============================================================
echo   网址：  http://127.0.0.1:8787
echo.
echo   看到下面出现「网站已启动」就是成功了，
echo   浏览器会在 2 秒后自动打开。
echo.
echo   [ ! ] 这个黑窗口不要关，关掉网站就停了。
echo   [ ! ] 演示结束：点这个窗口，按 Ctrl + C。
echo ============================================================
echo.

start "" cmd /c "timeout /t 2 >nul && start http://127.0.0.1:8787"
"%NODE%" server.js

echo.
echo   网站已停止。按任意键关闭窗口。
pause >nul
exit /b 0

:already
echo.
echo   网站已经在运行了（8787 端口被占用），不用重复启动。
echo   正在打开浏览器……
echo.
start "" http://127.0.0.1:8787
echo   如果页面打不开，先双击「关闭校园报修」，再双击这个文件。
echo.
pause
exit /b 0

:nodir
echo.
echo   没找到项目文件夹（server.js 所在目录）。
echo   本文件应该和 prototype 文件夹放在一起。
echo   当前查找的位置：
echo   %DIR%
echo.
pause
exit /b 1
