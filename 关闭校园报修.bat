@echo off
title 关闭校园报修网站
color 0C

echo.
echo   正在关闭 8787 端口上的网站服务……
echo.
set "FOUND="
for /f "tokens=5" %%P in ('netstat -ano ^| findstr /r /c:":8787 .*LISTENING"') do call :kill %%P

if not defined FOUND goto nothing
echo.
echo   网站已关闭。浏览器刷新后会显示「后端断开」，这是正常的。
goto end

:nothing
echo   当前没有在运行，不用关闭。

:end
echo.
pause
exit /b 0

:kill
taskkill /PID %1 /F >nul 2>nul
if %errorlevel%==0 echo   已结束进程 PID %1
set "FOUND=1"
exit /b 0
