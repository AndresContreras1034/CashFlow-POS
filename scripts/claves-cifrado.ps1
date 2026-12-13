# Cifrado compartido por respaldar-claves.ps1 y recuperar-claves.ps1.
# Funciona en Windows PowerShell 5.1 sin instalar nada.
#
# Formato del archivo:
#   "CFK1" | sal (16) | IV (16) | HMAC-SHA256 (32) | datos cifrados AES-256-CBC
# Claves: PBKDF2-SHA256 (600.000 iteraciones) sobre la contraseña produce 64
# bytes: 32 para AES y 32 para el HMAC. El HMAC cubre sal, IV y datos.

$script:Magia = [Text.Encoding]::ASCII.GetBytes('CFK1')
$script:Iteraciones = 600000

function ConvertTo-PlainText([System.Security.SecureString]$Secure) {
    $ptr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($Secure)
    try { [Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr) }
    finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr) }
}

function Get-DerivedKeys([System.Security.SecureString]$Contrasena, [byte[]]$Sal) {
    $kdf = New-Object Security.Cryptography.Rfc2898DeriveBytes(
        (ConvertTo-PlainText $Contrasena), $Sal, $script:Iteraciones,
        [Security.Cryptography.HashAlgorithmName]::SHA256)
    try {
        $material = $kdf.GetBytes(64)
        , @($material[0..31], $material[32..63])
    } finally { $kdf.Dispose() }
}

function Get-Mac([byte[]]$Clave, [byte[]]$Datos) {
    $hmac = New-Object Security.Cryptography.HMACSHA256(, $Clave)
    try { , $hmac.ComputeHash($Datos) } finally { $hmac.Dispose() }
}

function Protect-Bytes([byte[]]$Plano, [System.Security.SecureString]$Contrasena) {
    $rng = [Security.Cryptography.RandomNumberGenerator]::Create()
    $sal = New-Object byte[] 16; $rng.GetBytes($sal)
    $iv = New-Object byte[] 16; $rng.GetBytes($iv)
    $rng.Dispose()
    $claves = Get-DerivedKeys $Contrasena $sal
    $aes = [Security.Cryptography.Aes]::Create()
    try {
        $aes.Key = [byte[]]$claves[0]; $aes.IV = $iv
        $aes.Mode = 'CBC'; $aes.Padding = 'PKCS7'
        $cifrador = $aes.CreateEncryptor()
        $cifrado = $cifrador.TransformFinalBlock($Plano, 0, $Plano.Length)
    } finally { $aes.Dispose() }
    $mac = Get-Mac ([byte[]]$claves[1]) ([byte[]]($sal + $iv + $cifrado))
    , [byte[]]($script:Magia + $sal + $iv + $mac + $cifrado)
}

function Unprotect-Bytes([byte[]]$Archivo, [System.Security.SecureString]$Contrasena) {
    if ($Archivo.Length -lt 4 + 16 + 16 + 32 + 16 -or
        [Text.Encoding]::ASCII.GetString($Archivo, 0, 4) -ne 'CFK1') {
        throw 'El archivo no es un respaldo de claves de CashFlow POS.'
    }
    $sal = [byte[]]$Archivo[4..19]
    $iv = [byte[]]$Archivo[20..35]
    $mac = [byte[]]$Archivo[36..67]
    $cifrado = [byte[]]$Archivo[68..($Archivo.Length - 1)]
    $claves = Get-DerivedKeys $Contrasena $sal
    $esperado = Get-Mac ([byte[]]$claves[1]) ([byte[]]($sal + $iv + $cifrado))
    # Comparación en tiempo constante.
    $diferencia = 0
    for ($i = 0; $i -lt 32; $i++) { $diferencia = $diferencia -bor ($mac[$i] -bxor $esperado[$i]) }
    if ($diferencia -ne 0) { throw 'Contraseña incorrecta o archivo dañado.' }
    $aes = [Security.Cryptography.Aes]::Create()
    try {
        $aes.Key = [byte[]]$claves[0]; $aes.IV = $iv
        $aes.Mode = 'CBC'; $aes.Padding = 'PKCS7'
        $descifrador = $aes.CreateDecryptor()
        , $descifrador.TransformFinalBlock($cifrado, 0, $cifrado.Length)
    } finally { $aes.Dispose() }
}
