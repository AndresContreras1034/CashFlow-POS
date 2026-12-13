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

### Respaldo de las claves (obligatorio)

Las claves privadas existen solo en tu PC. Sin la del actualizador, las cajas
instaladas **no aceptan más actualizaciones** y habría que reinstalar a mano en
cada tienda. Sin la de licencias, no se pueden emitir licencias nuevas. GitHub no
sirve de copia: un secreto guardado allí no se puede volver a leer.

Conecta una USB (por ejemplo `E:`) y ejecuta en PowerShell, desde la raíz del
proyecto:

```powershell
powershell -ExecutionPolicy Bypass -File scripts\respaldar-claves.ps1 -Destino E:\
```

Pide una contraseña de al menos 12 caracteres y crea
`cashflow-pos-claves-<fecha>.cfkeys`, cifrado con AES-256. El script comprueba
que la copia se descifra antes de terminar. Guarda la USB en un lugar distinto
al PC y la contraseña en un tercer lugar (gestor de contraseñas o papel en un
sitio seguro). Repite el respaldo si alguna vez cambias de clave.

Para recuperarlas en otro PC:

```powershell
powershell -ExecutionPolicy Bypass -File scripts\recuperar-claves.ps1 -Archivo E:\cashflow-pos-claves-<fecha>.cfkeys
```

Deja cada clave en su ruta original y nunca sobrescribe una que ya exista.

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

2. Haz commit en la rama de **esta versión** (la de la distribuidora es
   `vmobile-rutas-comerciales-`; `main` es la versión general), súbelo y crea
   la etiqueta:

   ```powershell
   git commit -am "versión 0.2.0"
   git tag v0.2.0
   git push origin vmobile-rutas-comerciales- v0.2.0
   ```

   > **Una sola versión por repositorio recibe actualizaciones.** Las cajas
   > instaladas buscan el `latest.json` del último release publicado del
   > repositorio, sin importar de qué rama salió. Si algún día la versión
   > general también usa el actualizador, cada versión necesita su propio
   > canal (otra URL en `plugins.updater.endpoints` de `tauri.conf.json`); si
   > no, una tienda general podría recibir el instalador de la distribuidora.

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
