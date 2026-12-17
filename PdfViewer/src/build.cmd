@echo off
rem Rebuilds PdfViewer.exe from PdfViewer.cs using the C# compiler that ships with Windows (.NET Framework 4.x).
setlocal
cd /d "%~dp0"
set CSC=%WINDIR%\Microsoft.NET\Framework64\v4.0.30319\csc.exe
if not exist app.ico powershell -NoProfile -ExecutionPolicy Bypass -File make-icon.ps1
"%CSC%" /nologo /target:winexe /platform:x64 /optimize+ /out:..\PdfViewer.exe /win32icon:app.ico ^
  /r:..\Microsoft.Web.WebView2.Core.dll /r:..\Microsoft.Web.WebView2.WinForms.dll ^
  /r:System.Web.Extensions.dll /r:System.Windows.Forms.dll /r:System.Drawing.dll /r:System.Core.dll ^
  PdfViewer.cs
if errorlevel 1 (echo Build failed. & exit /b 1)
echo Built ..\PdfViewer.exe
