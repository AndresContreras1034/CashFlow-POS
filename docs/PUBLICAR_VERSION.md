# Publicar una versión nueva

Las cajas instaladas buscan actualizaciones en
`https://github.com/AndresContreras1034/CashFlow-POS/releases/latest/download/latest.json`.
Cuando un administrador entra y hay una versión nueva, ve un aviso con el botón
**Ver e instalar**. También puede buscarla en **Ajustes → Conexión y soporte**.

La actualización hace un backup (si el administrador lo deja marcado), descarga
el instalador, **comprueba su firma** y reinicia la app. La versión nueva aplica
sus migraciones de base de datos al abrir.

## La clave de firma del actualizador (una sola vez)

La app solo instala actualizaciones firmadas con la clave privada cuya clave
pública está en `src-tauri/tauri.conf.json` (`plugins.updater.pubkey`).

- Clave privada: `%USERPROFILE%\.tauri\cashflow-pos-updater.key` (en el equipo
  donde se generó, **fuera del repositorio**). Se creó sin contraseña.
- **Haz una copia de seguridad de ese archivo** en un lugar seguro (gestor de
  contraseñas o USB cifrada). Si se pierde, las cajas ya instaladas no pueden
  recibir más actualizaciones automáticas: habría que reinstalarlas a mano con
  una clave nueva.
- Si prefieres una clave con contraseña, genérala de nuevo **antes de la
  primera publicación** y reemplaza `pubkey` en `tauri.conf.json`:

  ```powershell
  npx tauri signer generate -w "$env:USERPROFILE\.tauri\cashflow-pos-updater.key"
  ```

### Secretos en GitHub

En el repositorio: *Settings → Secrets and variables → Actions → New repository secret*.

| Secreto | Valor |
|---|---|
| `TAURI_SIGNING_PRIVATE_KEY` | El contenido completo del archivo `cashflow-pos-updater.key` |
| `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` | La contraseña de la clave (vacío si no tiene) |

### Compilar el instalador en tu equipo

Como el proyecto genera los archivos del actualizador, `npm run tauri build`
pide la clave privada. En PowerShell, antes de compilar:

```powershell
$env:TAURI_SIGNING_PRIVATE_KEY = Get-Content -Raw "$env:USERPROFILE\.tauri\cashflow-pos-updater.key"
$env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD = ""
npm run tauri build
```

Las variables solo duran mientras esa ventana de PowerShell esté abierta.

## Publicar

1. Cambia la versión en los tres archivos que la declaran:

   ```powershell
   node scripts/bump-version.mjs 0.2.0
   ```

2. Haz commit, súbelo a `main` y crea la etiqueta:

   ```powershell
   git commit -am "versión 0.2.0"
   git tag v0.2.0
   git push origin main v0.2.0
   ```

3. El flujo **Publicar versión** (`.github/workflows/release.yml`) compila en
   Windows y crea un release **en borrador** con el instalador y `latest.json`.
   Si la etiqueta no coincide con la versión de los archivos, falla al inicio.
4. En GitHub → *Releases*, edita el borrador: escribe los cambios (es el texto
   que verá el administrador en la caja) y pulsa **Publish release**. Solo
   entonces lo ven las cajas.

Para probar antes de publicar a todos: instala el `.exe` del borrador en un
equipo de prueba y revisa una venta, la caja y un backup.

## Firma de código de Windows (pendiente)

La firma del actualizador protege las actualizaciones, pero el instalador
**no está firmado con un certificado de Windows (Authenticode)**. Por eso, la
primera instalación muestra el aviso azul de SmartScreen («Windows protegió su
PC» → *Más información* → *Ejecutar de todas formas*).

Para quitarlo hace falta comprar un certificado de firma de código (OV o EV) o
usar Azure Trusted Signing, y configurarlo en `bundle.windows` de
`tauri.conf.json` (`certificateThumbprint` o `signCommand`). Las
actualizaciones automáticas no muestran este aviso.
