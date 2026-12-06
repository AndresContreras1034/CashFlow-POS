@echo off
title CashFlow POS - Setup

echo.
echo ==========================================
echo        CASHFLOW POS - SETUP
echo ==========================================
echo.

echo [1/4] Comprobando PostgreSQL 18...

if not exist "C:\Program Files\PostgreSQL\18\bin\pg_isready.exe" (
    echo ERROR: PostgreSQL 18 no fue encontrado.
    pause
    exit /b 1
)

echo PostgreSQL 18 encontrado.
echo.

echo [2/4] Comprobando el servicio PostgreSQL 18...

"C:\Program Files\PostgreSQL\18\bin\pg_isready.exe" -h localhost -p 5433 >nul 2>&1

if errorlevel 1 (
    echo ERROR: PostgreSQL 18 no responde en el puerto 5433.
    echo Comprueba que PostgreSQL este iniciado.
    pause
    exit /b 1
)

echo Servicio disponible; CashFlow POS validara la base y las credenciales al iniciar.
echo.

echo [3/4] Comprobando dependencias de Node...

if not exist "node_modules" (
    echo node_modules no existe. Instalando dependencias...
    call npm install

    if errorlevel 1 (
        echo ERROR: npm install fallo.
        pause
        exit /b 1
    )
) else (
    echo node_modules encontrado.
)

echo.

echo [4/4] Iniciando CashFlow POS...

call npm run tauri dev

pause