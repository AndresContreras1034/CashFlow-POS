# Pendientes — distribuidora de dulces

Estado al 2026-12-13. Producto de la distribuidora:

| Parte | Rama | Quién la trabaja |
|---|---|---|
| **PC** (supervisa; sin cajas; roles permitidos) | `recuperacion-ayer-v1` | Sesión "Estado de actualización de la rama" |
| **App del celular** (vende en ruta) | `vmobile-rutas-comerciales-` | Esta sesión |

`main` es la versión general de tienda: no se mezcla con ninguna de las dos.
Contrato entre las dos partes: el archivo de jornada (`WorkdayExport` v1),
protegido por la prueba `workday_phone_contract` en la CI de la rama del PC.

Prioridad: 🔴 antes del piloto · 🟡 durante el piloto · ⚪ después.

---

## 1. Ahora mismo (antes de cambiar de PC)

- [x] Cambios de la carpeta `CashFlow-POS-ayer` subidos (auditoría, proveedores,
  `settings/handlers.rs`, `public_key.pem`, `tauri.dev.conf.json`): `ba325ca` en
  `recuperacion-ayer-v1`.
- [x] Clave pública de licencias correcta en la rama del celular (`9a164af`).
- [x] La misma clave pública en `recuperacion-ayer-v1` (comprobado el 2026-12-13:
  los dos `public_key.pem` son iguales).

## 2. Claves y secretos

- [x] Respaldo cifrado de las claves en la USB (`D:\cashflow-pos-claves-20261213-1522.cfkeys`).
- [ ] 🔴 **Repetir el respaldo con una contraseña nueva**: la actual quedó escrita
  en un chat. Luego borrar el `.cfkeys` de las 15:22.
- [x] Secreto `TAURI_SIGNING_PRIVATE_KEY` en GitHub (clave nueva, sin
  contraseña). Sirve para las dos ramas: comparten la clave del actualizador.
- [ ] 🔴 **Respaldar la clave nueva del actualizador**: el `.cfkeys` de las 15:22
  guarda la anterior.
- [ ] 🟡 Secreto `CASHFLOW_MONITOR_URL` (solo si se activa el monitoreo; ver §5).
- [ ] ⚪ Certificado de firma de Windows (Authenticode). Sin él, la primera
  instalación muestra el aviso de SmartScreen; las actualizaciones no.

## 3. App del celular (`vmobile-rutas-comerciales-`)

### 3.1 Primera prueba en un celular real 🔴
Nunca se ha corrido en un teléfono.

```powershell
npm run tauri android build -- --debug --apk --target aarch64
```

APK debug arm64 ≈ 80–150 MB; se instala sin firmar. Comprobar:
- [ ] Abre, carga el catálogo y vende sin internet (en emulador: bien).
- [ ] Venta en tienda de ruta (en emulador: bien). El celular no ofrece
  descuento ni anulación: decidir si hacen falta.
- [ ] Cerrar la jornada y guardar el archivo con el selector del sistema.
- [ ] Ese archivo se importa en el PC (`recuperacion-ayer-v1`) con 0 rechazos.
- [ ] Respaldo del celular y restauración (incluido cortar la app a la mitad).

### 3.2 Rendimiento del SQLite del celular 🔴
El rendimiento del PC **no aplica**: en el celular la lógica es TypeScript
(`src/db/mobileDb.ts`) sobre SQLite, no el backend Rust/PostgreSQL. Riesgos vistos
en el código:
- Las ventas se guardan como JSON y se filtran con `json_extract`
  (fecha, estado, vendedor, medio de pago) **sin ningún índice**: cada listado y
  reporte recorre todas las ventas guardadas.
- El stock se calcula sumando los ítems de **todas** las ventas completadas
  (`mobileDb.ts:183-186`): se vuelve más lento cada día que pasa.

Plan:
- [x] Prueba de carga con `node:sqlite` en el PC (2026-12-13, hasta 50.000
  ventas, sin errores ni duplicados). Con 5.400: catálogo 0,1–0,25 s y página de
  ventas < 0,1 s; las consultas de ventas recorren toda la tabla. El cierre con
  15.000 ventas atrasadas bajó de 25,7 s a 0,5 s (`297a34c`, `5937f0c`). El
  tiempo de registrar una venta salió muy variable en este PC: medirlo en el
  celular.
- [ ] Confirmar esas 4 operaciones en un celular de gama baja con datos cargados
  (contar 3–10× más lento que el PC, más el viaje JS↔Rust de cada consulta).
- [ ] Si algo pasa de ~300 ms: columnas indexadas (fecha, estado, vendedor),
  stock guardado en vez de recalculado, y limpieza de ventas ya enviadas al PC.

### 3.3 Firma de jornadas 🟡
- [x] El celular firma cada jornada (ed25519), según `docs/FIRMA-JORNADAS.md` de
  la rama del PC (`e6a4afd`, `3cfe101`). Diferencias en `CONTINUAR.md`.
- [ ] Avisar al agente del PC para activar `require_signature`. **Hasta entonces,
  apagado.**

### 3.4 Distribución a los vendedores 🟡
- [ ] Clave de firma de Android (keystore) + respaldo, como las otras claves.
- [ ] APK release arm64 (≈ 15–25 MB). Opcional: `strip` y `lto` en `Cargo.toml`
  para bajarlo más.
- [ ] Cómo llega la actualización al celular (hoy no hay actualizador en Android).

## 4. PC de la distribuidora (`recuperacion-ayer-v1`)

- [x] Los 4 arreglos de jornadas (`f97670b`) y prueba de compatibilidad con el
  celular (28 ventas, 0 rechazos) en la CI.
- [ ] 🔴 Ensayar actualización y vuelta atrás en un equipo de prueba (canal
  `rutas-pc-estable`). La etiqueta `rutas-pc-v0.1.1` es anterior a los arreglos
  de jornadas: publicar una nueva antes del piloto.
- [ ] 🟡 Actualización de dependencias de Rust (`cargo audit`): pendiente de
  pruebas.
- [ ] ⚪ Roles en el PC (el dueño los permite; no bloquean el piloto).
- [ ] ⚪ Llevar desde la rama del celular lo que sirva al PC: **base incluida**
  (PostgreSQL dentro del instalador), **monitoreo** y scripts de **respaldo de
  claves**. Sin caja ni anulaciones/informes Z (no aplican).

## 5. Monitoreo (opcional) 🟡
Hoy solo existe en `vmobile-rutas-comerciales-`; para la distribuidora habría que
llevarlo al PC (§4).
- [ ] Publicar `scripts/monitoreo/Codigo.gs` como app web (ver `docs/MONITOREO.md`).
- [ ] Guardar su URL como secreto `CASHFLOW_MONITOR_URL`.

## 6. Piloto 🔴
- [ ] Instalar el PC en la distribuidora (base incluida o PostgreSQL aparte).
- [ ] 1–2 vendedores con el celular durante una semana.
- [ ] Cada día: importar las jornadas, revisar rechazos y cuadre de inventario.
- [ ] Probar un backup y una restauración reales.
- [ ] Pruebas manuales de la sección 12 de `AUDITORIA_PRODUCCION.md` que apliquen
  al PC sin caja.

## 7. Orden y ramas ⚪
- [ ] La parte de escritorio de `vmobile-rutas-comerciales-` (caja, PIN con
  roles) no se entrega a este cliente; decidir si se elimina de esa rama o se deja.
- [ ] Llevar a `main` (versión general) las mejoras útiles para cualquier tienda,
  sin rutas ni celular, si se quiere.
- [ ] Si la versión general usa actualizador: su propio canal, distinto de los dos
  de la distribuidora.
- [ ] Ramas viejas: `v1-rutas-comerciales` (decidir si se archiva).
- [ ] Un solo agente por rama.

## No pendiente
- Factura electrónica DIAN: estas tiendas no la usan.
