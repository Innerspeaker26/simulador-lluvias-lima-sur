@echo off
REM Abre el simulador local de Lima Sur (VMT, VES y SJM) con un servidor de Python.
cd /d "%~dp0docs"
start "" http://localhost:8771/?ciudad=lima-sur
python -m http.server 8771
