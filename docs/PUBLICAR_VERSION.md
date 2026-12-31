# Publicar una versión (Rutas comerciales, PC)

**Desde 2026-12-31 se publica desde el PC del desarrollador** (llave nueva, sin GitHub Actions):
subir la versión y ejecutar `node scripts/publicar-local.mjs --publicar`. El celular: `node scripts/publicar-movil.mjs --publicar`
en la rama `movil-dulceria`. Lo que sigue describe el proceso anterior.

Esta línea del producto tiene **su propio canal de actualizaciones**. Las instalaciones leen

```
https://github.com/AndresContreras1034/CashFlow-POS/releases/download/rutas-pc-estable/latest.json
```

y no `releases/latest`, que usa otra línea del producto en el mismo repositorio. Por eso:

- las versiones se etiquetan `rutas-pc-vX.Y.Z` (nunca `vX.Y.Z`);
- se publican siempre como *prerelease*, para no convertirse en el "latest" del repositorio;
- una versión solo llega a las tiendas cuando se **promueve** al release fijo `rutas-pc-estable`.

Con la sesión iniciada, la app avisa de la versión nueva ("Ver e instalar") y también se
busca en **Ajustes → Actualizaciones**. Antes de instalar hace un backup, descarga el
instalador, **comprueba su firma** y se reinicia. La versión nueva aplica sus migraciones al abrir.

## La clave de firma del actualizador (una sola vez)

La app solo instala actualizaciones firmadas con la clave privada cuya clave pública está en
`src-tauri/tauri.conf.json` (`plugins.updater.pubkey`). Es la misma clave para todo el
repositorio, porque los secretos de GitHub son del repositorio.

- Clave privada: `%USERPROFILE%\.tauri\cashflow-pos-updater.key`, **fuera del repositorio**.
- **Haz una copia de seguridad de ese archivo** (gestor de contraseñas o USB cifrada). Si se
  pierde, las instalaciones no pueden recibir más actualizaciones automáticas: habría que
  reinstalarlas a mano con una clave nueva.

Secretos del repositorio (*Settings → Secrets and variables → Actions*):

| Secreto | Valor |
|---|---|
| `TAURI_SIGNING_PRIVATE_KEY` | Contenido completo de `cashflow-pos-updater.key` |
| `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` | La contraseña de la clave (vacío si no tiene) |

## Publicar

1. Anota los cambios en `CHANGELOG.md` y cambia la versión en los tres archivos que la declaran:

   ```powershell
   node scripts/bump-version.mjs 0.2.0
   ```

   El CI falla si las tres versiones no coinciden.

2. Commit, push y etiqueta:

   ```powershell
   git commit -am "versión 0.2.0"
   git tag rutas-pc-v0.2.0
   git push origin recuperacion-ayer-v1 rutas-pc-v0.2.0
   ```

3. El flujo **Publicar versión (Rutas comerciales, PC)** compila en Windows y crea un release
   **en borrador** con el instalador y su `latest.json`. Falla al inicio si la etiqueta no
   coincide con la versión de los archivos.
4. Prueba el `.exe` del borrador en un equipo de prueba: inicio de sesión, importar una jornada,
   un informe y un backup.
5. En GitHub → *Actions* → **Publicar versión (Rutas comerciales, PC)** → *Run workflow*, escribe
   la versión en **promover** (`0.2.0`). Esto publica el release (como prerelease) y copia su
   `latest.json` al canal `rutas-pc-estable`. Solo entonces lo ven las instalaciones.

## Volver a la versión anterior

**Antes de que llegue a todos** (problema visto en el equipo de prueba): no promuevas la
versión. Si ya la promoviste, promueve otra vez la anterior: las instalaciones que todavía no
actualizaron dejan de ver la mala.

**En una instalación que ya se actualizó.** El actualizador solo avanza de versión y la versión
nueva puede haber cambiado la base (migraciones), así que la versión anterior podría no arrancar
sobre esa base. Para volver:

1. Descarga el instalador de la versión anterior desde su release `rutas-pc-vX.Y.Z` e instálalo
   encima (el instalador permite bajar de versión).
2. Si la app anterior no arranca o avisa de migraciones desconocidas, restaura el backup que se
   hizo justo antes de actualizar (*Ajustes → Copias de seguridad → Restaurar*, o el
   procedimiento a mano de `docs/RESTAURACION.md`). Es el backup de tipo "Manual" con la hora de
   la actualización. Lo registrado después de actualizar se pierde: anótalo antes.
3. Mientras se corrige, promueve la versión anterior al canal para que nadie más actualice.

> Ensayo pendiente: este procedimiento se debe probar con la primera versión publicada
> (instalar 0.1.0 → actualizar a 0.1.1 → volver a 0.1.0 con el backup).

## Firma de código de Windows (pendiente)

La firma del actualizador protege las actualizaciones, pero el instalador **no está firmado con
un certificado de Windows (Authenticode)**. La primera instalación muestra el aviso de
SmartScreen ("Windows protegió su PC" → *Más información* → *Ejecutar de todas formas*). Para
quitarlo hace falta comprar un certificado de firma de código (OV o EV) o usar Azure Trusted
Signing y configurarlo en `bundle.windows` de `tauri.conf.json` (`certificateThumbprint` o
`signCommand`). Las actualizaciones automáticas no muestran este aviso.
