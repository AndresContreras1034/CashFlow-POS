# ⚠️ URGENTE: continuar donde se dejó

Traspaso del 2026-12-13 (noche). App del celular, rama `vmobile-rutas-comerciales-`.
Antes de hacer otra cosa, lee esto y `PENDIENTES.md`.

**Lo primero:** respaldar la clave nueva del actualizador (solo está en un PC) y
probar la app en un celular real (nunca se ha hecho).

## Qué se hizo

| Commit | Qué |
|---|---|
| `d8da5f0` | Clave pública de licencias vigente y clave pública nueva del actualizador |
| `297a34c` | El cierre de jornada ya no cruza todas las ventas con todas las jornadas |
| `5937f0c` | Ventas e informes se agrupan por día en una pasada; prueba que fija la salida `WorkdayExport` |
| `e86475c` | `PENDIENTES.md`: lo ya cerrado y el resultado de la prueba de carga |

En el PC (`recuperacion-ayer-v1`): versión 0.1.3 (`d5c1a87`) compilada como
**borrador** en GitHub, con `.exe`, `.sig` y `latest.json`. La clave anterior del
actualizador no se pudo recuperar; se generó otra y está en el secreto
`TAURI_SIGNING_PRIVATE_KEY` del repositorio.

## Qué está probado

- Pruebas de la interfaz: 351 de 351 en verde, y `tsc` sin errores.
- La salida del cierre de jornada es idéntica byte a byte a la anterior
  (15.000 ventas y 900 informes de visita).
- Carga de la base del celular con `node:sqlite` en un PC, hasta 50.000 ventas y
  3.000 productos: sin errores ni ventas duplicadas.

| Cierre con ventas sin enviar | Antes | Ahora |
|---|---|---|
| 5.400 | 4,3 s | 0,17 s |
| 15.000 | 25,7 s | 0,5 s |

- Firma del instalador 0.1.3 comprobada contra la clave pública de la app.

## Qué NO está probado

- **La app en un celular o en el emulador.** El APK no se llegó a generar.
- El instalador 0.1.3 no se ha instalado en ningún equipo.
- Actualizar y volver a la versión anterior.
- El tiempo de registrar una venta: en el PC de pruebas salió muy variable.
- Importar en el PC una jornada hecha en un celular real.
- La CI de `e86475c` estaba en curso al escribir esto: revisarla (`gh run list --limit 3`).

## Pendientes, en orden

### 1. Respaldar las claves (solo el usuario: pide una contraseña)

Desde la raíz de esta rama, en PowerShell, con la USB puesta (cambia `E:\`):

```powershell
powershell -ExecutionPolicy Bypass -File scripts\respaldar-claves.ps1 -Destino E:\
```

El script incluye la clave nueva del actualizador y la del emisor de licencias, y
falla si alguna no está en ese PC. Usar una contraseña nueva: la del respaldo
anterior quedó escrita en un chat. Guardar la contraseña en otro lugar.

### 2. Probar en un celular real (hace falta el usuario)

```powershell
$env:ANDROID_HOME = "$env:LOCALAPPDATA\Android\Sdk"
$env:NDK_HOME = "$env:ANDROID_HOME\ndk\28.2.13676358"
$env:JAVA_HOME = "<carpeta de un JDK 21>"   # no el JDK 25 de Android Studio
npm ci
npm run tauri -- android build --debug --apk --target aarch64
& "$env:ANDROID_HOME\platform-tools\adb.exe" install -r src-tauri\gen\android\app\build\outputs\apk\arm64\debug\app-arm64-debug.apk
```

Problemas ya vistos en este PC:

- **«Creation symbolic link is not allowed»:** activar el *Modo de desarrollador*
  de Windows (Ajustes → Sistema → Para programadores).
- **«Unsupported class file major version 69»:** Gradle está usando Java 25; usar
  el 21.
- **Disco:** quedaban unos 14 GB libres; las carpetas `src-tauri\target` suman
  unos 15 GB. No borrar nada sin que el usuario lo apruebe.

Luego, en el celular: vender sin internet, venta con descuento en tienda de ruta,
anulación, cerrar la jornada, respaldo y restauración. Importar el archivo en el
PC: debe entrar con 0 rechazos.

**Vincular el celular antes de la primera importación.** La app ya firma las
jornadas, y el PC rechaza un archivo firmado por un celular sin vincular, aunque
«Exigir firma» esté apagado. Al importar la primera, comparar la huella de la
vista previa con la que muestra el celular en «Cerrar jornada» y vincularlo.

**Al reinstalar la app** se crea otra clave, pero `source.device_id` sigue siendo
`movil-<id del vendedor>`: el PC dirá que la clave no coincide hasta revocar el
vínculo anterior y vincular de nuevo. Lo mismo pasa si el mismo vendedor usa otro
celular (no puede tener dos vinculados a la vez).

**Diferencias de la firma frente a `FIRMA-JORNADAS.md`** (anotadas, sin cambiar):

- `source.device_id` es `movil-<id del vendedor>`, no uno por instalación como
  pide el contrato. Cambiarlo afecta cómo el PC evita duplicados: hay que
  acordarlo antes con el lado del PC.
- La semilla de la clave queda sin cifrar en el almacenamiento privado de la app
  (`no_backup`); el contrato pide Android Keystore o almacenamiento cifrado.
- `catalog_snapshot_id` es el del inventario cargado **al cerrar** la jornada.
  Si se recibe un inventario nuevo después de vender y antes de cerrar, el PC
  compara contra precios distintos a los de la venta y muestra avisos (no
  bloquea la importación).

### 3. Publicar el PC (hace falta el usuario)

Probar el `.exe` del borrador 0.1.3 en un equipo de prueba, ensayar actualización y
vuelta atrás (`docs/PUBLICAR_VERSION.md`, en la rama del PC) y solo entonces:

```powershell
gh workflow run release-rutas-pc.yml --ref recuperacion-ayer-v1 -f promover=0.1.3
```

### 4. Rama `trabajadores-sin-demo` (panel del PC sin datos de demostración)

Revisada hasta `56c7e61` (hay al menos un commit posterior, de formato). No se vio
nada que rompa el contrato con el celular. Comprobar si ya se corrigió:

- Las jornadas recibidas antes de la migración 046 quedan sin `payload`: no salen
  en el panel, y volver a importarlas tampoco lo rellena.
- El relleno de la 046 deja el ID como nombre del vendedor y una jornada nueva no
  lo corrige.
- La rama no estaba subida: la CI no la había probado.

### 5. Código del celular (se puede hacer sin el usuario, después de medir)

Las consultas de ventas recorren toda la tabla. Hacer esto **solo si en el celular
real algo pasa de unos 300 ms**:

- Índices de expresión (no columnas generadas: romperían restaurar respaldos)
  sobre la fecha en hora de Colombia, el vendedor y el estado, con la misma
  expresión que usa `listSalesPage`.
- Stock: una columna `settled` en `sales`, que se recalcule al aplicar el
  inventario del PC, para sumar solo las ventas pendientes.

Faltan además: enviar `catalog_snapshot_id` en la jornada, firmar las jornadas
(`docs/FIRMA-JORNADAS.md`, rama del PC; hasta entonces «Exigir firma» apagado) y la
clave de firma de Android para el APK final.

## Qué NO hacer

- **No promover la 0.1.2.** Hay un borrador en GitHub; lleva la clave de licencias
  anterior.
- No promover la 0.1.3 sin probar el instalador.
- No activar «Exigir firma» hasta que el celular firme las jornadas.
- No cambiar el contrato `WorkdayExport` v1 sin avisar al lado del PC.
- No poner claves ni contraseñas en el repositorio ni en un chat.
- No borrar el respaldo antiguo de la USB hasta tener el nuevo comprobado.
- No mezclar `main` con esta rama ni con la del PC.
