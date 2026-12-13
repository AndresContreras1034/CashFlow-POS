<#
.SYNOPSIS
  Guarda una copia cifrada de las claves privadas de CashFlow POS.

.DESCRIPTION
  Empaqueta la clave del actualizador y la del emisor de licencias en un
  solo archivo cifrado con AES-256 (clave derivada de tu contraseña con
  PBKDF2-SHA256, 600.000 iteraciones; integridad con HMAC-SHA256).
  Después de escribirlo, lo vuelve a leer y comprueba que se descifra igual.

  Sin estas claves:
    - las cajas instaladas no aceptan más actualizaciones;
    - no se pueden emitir licencias nuevas.

  Guarda el archivo FUERA de este PC (USB guardada aparte, gestor de
  contraseñas, otra nube) y la contraseña en otro lugar distinto.

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File scripts\respaldar-claves.ps1 -Destino E:\
#>
param(
    [Parameter(Mandatory = $true)]
    [string]$Destino,
    [string[]]$Claves = @(
        "$env:USERPROFILE\.tauri\cashflow-pos-updater.key",
        "$env:USERPROFILE\.tauri\cashflow-pos-updater.key.pub",
        "$env:APPDATA\CashFlowPOS\license-issuer\license-private.pem"
    ),
    # Solo para pruebas automáticas; normalmente se pide por teclado.
    [System.Security.SecureString]$Contrasena
)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'claves-cifrado.ps1')

foreach ($clave in $Claves) {
    if (-not (Test-Path -LiteralPath $clave)) { throw "No existe: $clave" }
}
if (-not (Test-Path -LiteralPath $Destino -PathType Container)) {
    throw "La carpeta de destino no existe: $Destino"
}

if (-not $Contrasena) {
    $Contrasena = Read-Host 'Contraseña para el respaldo (mínimo 12 caracteres)' -AsSecureString
    $repetida = Read-Host 'Repite la contraseña' -AsSecureString
    if ((ConvertTo-PlainText $Contrasena) -ne (ConvertTo-PlainText $repetida)) {
        throw 'Las contraseñas no coinciden.'
    }
}
if ((ConvertTo-PlainText $Contrasena).Length -lt 12) {
    throw 'La contraseña debe tener al menos 12 caracteres.'
}

# Contenido: JSON con nombre, ruta original y bytes (base64) de cada clave.
$entradas = foreach ($clave in $Claves) {
    [ordered]@{
        nombre = Split-Path -Leaf $clave
        ruta   = $clave
        datos  = [Convert]::ToBase64String([IO.File]::ReadAllBytes($clave))
    }
}
$json = ([ordered]@{
    tipo   = 'cashflow-pos-claves'
    creado = (Get-Date).ToString('o')
    claves = @($entradas)
} | ConvertTo-Json -Depth 4)
$plano = [Text.Encoding]::UTF8.GetBytes($json)

$archivo = Join-Path $Destino ("cashflow-pos-claves-{0}.cfkeys" -f (Get-Date -Format 'yyyyMMdd-HHmm'))
[IO.File]::WriteAllBytes($archivo, (Protect-Bytes $plano $Contrasena))

# Comprobación: se vuelve a leer del disco y se compara byte a byte.
$leido = Unprotect-Bytes ([IO.File]::ReadAllBytes($archivo)) $Contrasena
if ([Convert]::ToBase64String($leido) -ne [Convert]::ToBase64String($plano)) {
    Remove-Item -LiteralPath $archivo
    throw 'La copia no se pudo verificar y se borró. Prueba con otro destino.'
}

Write-Host ''
Write-Host "Respaldo verificado: $archivo" -ForegroundColor Green
Write-Host "Contiene $(@($entradas).Count) archivo(s): $((@($entradas) | ForEach-Object { $_.nombre }) -join ', ')"
Write-Host 'Guarda la contraseña en un lugar distinto al del archivo.'
Write-Host 'Para recuperarlas: scripts\recuperar-claves.ps1 -Archivo <ruta del .cfkeys>'
