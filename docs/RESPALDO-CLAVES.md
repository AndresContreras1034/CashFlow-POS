# Respaldo de las claves privadas

Hay dos claves que **no están en el repositorio** y que no se pueden recuperar si se pierden:

| Clave | Dónde está | Si se pierde |
|---|---|---|
| Licencias (`license-private.pem`) | `%APPDATA%\CashFlowPOS\license-issuer` | No se pueden emitir licencias nuevas. Hay que generar otra y recompilar la app: las licencias ya emitidas dejan de servir. |
| Actualizador (`cashflow-pos-updater.key`) | `%USERPROFILE%\.tauri` | Las instalaciones no reciben más actualizaciones automáticas; hay que reinstalarlas a mano. |

## Hacer el respaldo (una vez, y cada vez que cambie una clave)

```powershell
node scripts/respaldar-claves.mjs respaldar D:\RespaldoClaves
```

- Pide una contraseña nueva (mínimo 12 caracteres) y la repite. No se guarda ni se pasa por argumentos.
- Crea `cashflow-claves-AAAA-MM-DD.cfkeys`, cifrado con AES-256-GCM (clave derivada con scrypt).
- Se **verifica solo**: descifra el archivo recién creado y compara cada clave con el original.

## Dónde guardarlo

1. El archivo `.cfkeys` en **dos sitios distintos** (por ejemplo una USB y una nube privada).
2. La contraseña **aparte**, en un gestor de contraseñas. Sin ella el archivo no se abre.

## Comprobar que sigue sirviendo

```powershell
node scripts/respaldar-claves.mjs verificar D:\RespaldoClaves\cashflow-claves-2026-12-21.cfkeys
```

Haz esta comprobación cada vez que cambies de PC y antes de cada publicación.

## Recuperar las claves

```powershell
node scripts/respaldar-claves.mjs restaurar D:\RespaldoClaves\cashflow-claves-2026-12-21.cfkeys C:\Temp\claves
```

No sobrescribe archivos existentes. Copia cada clave a su sitio (tabla de arriba) y **borra `C:\Temp\claves`**.

> Si tu clave del actualizador está en GitHub (`TAURI_SIGNING_PRIVATE_KEY`), esa copia **no** sirve de respaldo:
> GitHub no deja leer los secretos una vez guardados.
