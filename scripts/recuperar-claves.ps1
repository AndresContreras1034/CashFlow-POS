<#
.SYNOPSIS
  Recupera las claves de CashFlow POS desde un respaldo .cfkeys.

.DESCRIPTION
  Descifra el archivo y deja cada clave en su ruta original (o en -Carpeta
  si se indica). Nunca sobrescribe una clave que ya existe: si la ruta está
  ocupada, avisa y la salta.

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File scripts\recuperar-claves.ps1 -Archivo E:\cashflow-pos-claves-20261213-1530.cfkeys
#>
param(
    [Parameter(Mandatory = $true)]
    [string]$Archivo,
    # Deja todas las claves en esta carpeta en vez de en sus rutas originales.
    [string]$Carpeta,
    # Solo para pruebas automáticas; normalmente se pide por teclado.
    [System.Security.SecureString]$Contrasena
)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'claves-cifrado.ps1')

if (-not $Contrasena) {
    $Contrasena = Read-Host 'Contraseña del respaldo' -AsSecureString
}
$plano = Unprotect-Bytes ([IO.File]::ReadAllBytes($Archivo)) $Contrasena
$contenido = [Text.Encoding]::UTF8.GetString($plano) | ConvertFrom-Json
if ($contenido.tipo -ne 'cashflow-pos-claves') { throw 'El contenido no es un respaldo de claves.' }

foreach ($clave in $contenido.claves) {
    $ruta = if ($Carpeta) { Join-Path $Carpeta $clave.nombre } else { $clave.ruta }
    if (Test-Path -LiteralPath $ruta) {
        Write-Host "Ya existe, no se toca: $ruta" -ForegroundColor Yellow
        continue
    }
    New-Item -ItemType Directory -Force -Path (Split-Path -Parent $ruta) | Out-Null
    [IO.File]::WriteAllBytes($ruta, [Convert]::FromBase64String($clave.datos))
    Write-Host "Recuperada: $ruta" -ForegroundColor Green
}
Write-Host "Respaldo creado el $($contenido.creado)."
