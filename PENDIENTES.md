# Pendientes — PC de la distribuidora de dulces

Estado al 2026-12-21 (revisado; la mayoría de los hechos son del 2026-12-14). El historial de git
se reescribió el 2026-12-14 (para quitar líneas de coautor): los identificadores de commit anteriores
ya no valen y aquí están los nuevos. La lista priorizada de las dos apps vive en
`..\BACKLOG-VIVO-2026-12-21.md`. Producto de la distribuidora:

| Parte | Rama | Quién la trabaja |
|---|---|---|
| **PC** (supervisa, no vende; sin cajas, turnos, arqueos, Informe Z ni toma de inventario; roles permitidos) | `desktop-dulceria` (antes `recuperacion-ayer-v1`) | Esta rama |
| **App del celular** (vende en ruta; sin «cerrar jornada», sincroniza cada 60 s por Drive directo) | `movil-dulceria` (antes `vmobile-rutas-comerciales-`) | Rama del celular |

`main` es la versión general de tienda: no se mezcla con ninguna de las dos.
Contrato entre las dos partes: el archivo de jornada (`WorkdayExport` v1),
protegido por la prueba `workday_phone_contract` en la CI de esta rama. Si una
parte necesita cambiarlo, avisa antes a la otra.

Lo del celular no se repite aquí: ver
`PENDIENTES.md` de la rama `movil-dulceria` (carpeta `CashFlow-POS-vmobile`).

Prioridad: 🔴 antes del piloto · 🟡 durante el piloto · ⚪ después.

Detalle técnico y notas por dimensión: `AUDITORIA-2026-12-13.md`.

---

## 1. Ahora mismo (antes de cambiar de PC)

- [x] Cambios del dueño subidos (auditoría, proveedores, `settings/handlers.rs`,
  `tauri.dev.conf.json`) — `b578b77`.
- [x] Clave pública de licencias: la de la clave privada de este PC (huella
  `1f60baa8…`). Reemplaza la `b248c3d5…` de `b578b77`; las licencias
  firmadas con aquella ya no sirven.
- [x] Dependencias de Rust al día según `cargo audit` — `ff1edc7`. Clippy limpio,
  303 pruebas sin base de datos y prueba nueva de Excel (escribir y leer) en
  verde en este equipo.
- [x] CI en verde en la rama del PC (frontend y backend con PostgreSQL),
  comprobada el 2026-12-14. (No reverificada el 2026-12-21.)

## 2. Claves y secretos

- [x] Secreto `TAURI_SIGNING_PRIVATE_KEY` creado en GitHub (2026-12-14). Lo
  comparte la rama del celular.
- [ ] 🔴 Respaldo de claves con contraseña nueva: el script ya existe (`node scripts/respaldar-claves.mjs respaldar <carpeta>`, ver `docs/RESPALDO-CLAVES.md`); falta **ejecutarlo** y guardar el archivo en dos sitios. Ver también §2 del pendiente del celular.
- [ ] ⚪ Certificado de firma de Windows (Authenticode). Sin él, la primera
  instalación muestra el aviso de SmartScreen; las actualizaciones no.

## 3. Versión y actualizaciones

- [x] Versión 0.1.4 anotada en `CHANGELOG.md` y en los archivos de versión, **sin
  etiqueta ni publicar**.
- [ ] 🔴 **Publicar 0.1.4**: crear la etiqueta `rutas-pc-v0.1.4` (ver
  `docs/PUBLICAR_VERSION.md`). Los borradores `rutas-pc-v0.1.2` y `0.1.3` no traen
  lo nuevo. **No promover `rutas-pc-v0.1.2`** (clave de licencias anterior).
- [ ] 🔴 Verificar el borrador del release (instalador `.exe`, `.sig`, `latest.json`).
- [ ] 🔴 **Ensayo de actualización y vuelta atrás en un equipo de prueba** (no en el
  de trabajo): instalar 0.1.0 → actualizar → volver con el backup previo.
  Procedimiento en `docs/PUBLICAR_VERSION.md` → *Volver a la versión anterior*.
- [ ] 🔴 Promover la versión al canal `rutas-pc-estable` (Run workflow,
  `promover: <versión>`). Las instalaciones del PC solo miran ese canal; la rama
  del celular usa `releases/latest` y etiquetas `v*`: no chocan.

## 4. Jornadas del celular

- [x] Los 4 arreglos acordados (IVA informativo, tiendas de ruta `TDA:` sin
  cliente, rechazos con `retryable`, anuladas en `skipped`) — `b2f773e`.
- [x] Compatibilidad con jornadas reales del celular: 28 ventas, 0 rechazos, con
  IVA 19 % (`tests/workday_phone_contract.rs`, en la CI).
- [x] El celular ya firma las jornadas (`7eabb55`, rama del celular). La CI del PC
  importa un archivo armado con su código y firmado como él
  (`tests/workday_phone_signed.rs`): vincular, importar, stock y ventas por vendedor.
- [x] Un celular revocado se puede volver a vincular.
- [x] Al activar Drive se exige firma (migración 056); el celular de un vendedor activo del equipo se vincula solo y un celular con otra clave pide «Aceptar este celular».
- [x] Las jornadas de Drive se guardan solas cada 30 s con la app abierta (`AutoImport`); «Traer de Drive» / «Agregar» queda para lo que no se guardó solo y para archivos cargados a mano.
- [ ] 🔴 Importar en el PC una jornada generada por un celular real (ver §3.1 del
  pendiente del celular).

### Pantalla Trabajadores todavía es demo 🔴

Bloquea el piloto (visto en el código; aprobado arreglarlo).

- [x] Trabajadores, tiendas (los Clientes), asignaciones, ausencias y jornadas en
  PostgreSQL (migración 046) — `aa9fd83`.
- [x] Fecha real, sin datos ficticios en Trabajadores, mapa de Clientes y Reportes
  — `23f992c`.
- [ ] 🔴 Probarlo en la app real: importar una jornada de un celular, asignar
  tiendas, marcar ausencias y revisar el reporte por vendedor.
- [x] Las altas y asignaciones de trabajadores quedan en la auditoría (`962b46b`).
  Las ausencias no se registran.

### El PC no lleva caja ni vende 🔴

Decisión del usuario: sin cajas, turnos, arqueos ni informes X/Z; el PC no vende.

- [x] Pantallas de caja y ayuda de caja fuera — `f3979df`.
- [x] Pantalla Ventas fuera y arqueo de las jornadas sin mostrar — `f1e1ff5`.
  El historial conserva anular, reimprimir y factura.
- [x] Backend: fuera el enlace venta–turno, el módulo `cash`, sus comandos y
  pruebas. Quedan tablas, migraciones, columnas y etiquetas de auditoría.

## 5. Rendimiento con el volumen de la distribuidora

Medido el 2026-12-13 con datos inventados (tabla en `CONTINUAR.md`).
Volumen esperado: 1–2 jornadas al día por vendedor durante meses (p. ej. 5
vendedores × 60 ventas × 5 productos ≈ 1.500 líneas al día, ≈ 135.000 en 3 meses).

- [x] Base de prueba de hasta 12 meses (114.000 ventas): reportes, historial, foto
  de inventario, copia y restauración medidos y verificados.
- [x] Importación de jornadas grandes: migración 047 y sin candado por venta
  (rama `rendimiento-pc`, fusionada).
- [~] 🟡 Reportes por categoría y por producto con 12 meses: −28 % y −4 % (migración 061, `docs/RENDIMIENTO.md`); siguen en varios segundos con 114.000 ventas.

## 6. Funciones que se pueden agregar

- [x] Nombre de la impresora de tickets en Ajustes → Ticket (sin probar
  imprimiendo).
- (Histórico) Si algún día vuelve la toma de inventario: con ventas de jornadas importadas entre el conteo
  y el aplicar, `stocktake/service.rs` calcula un stock negativo y el trigger de existencias
  (migración 048) rechaza el conteo completo con un error genérico.
- La **toma de inventario** se retiró a propósito (`git log --grep "retirar la toma"`):
  no hay que restaurarla. Las diferencias se corrigen con Ajuste.
- [ ] ⚪ **Roles en el PC** (el dueño los permite; no bloquean el piloto). Hoy hay
  usuarios con contraseña, todos con el mismo acceso.
- [ ] ⚪ Traer de la rama del celular lo que sirva al PC: **base incluida**
  (PostgreSQL dentro del instalador), **monitoreo** diario y scripts de **respaldo
  de claves**. Sin caja ni informes Z: no aplican.

## 7. Seguridad residual

- [x] `quick-xml` corregido al actualizar `plist` (2026-12-14). Quedan cuatro
  avisos que no afectan a la app (`rsa`, `curve25519-dalek`, `libsqlite3-sys`,
  `rkyv`).
- [x] `cargo audit` en la CI; las excepciones y su motivo están en
  `src-tauri/.cargo/audit.toml`.

## 8. Piloto 🔴

- [ ] Instalar el PC en la distribuidora (`docs/INSTALACION-EN-TIENDA.md`).
- [ ] Ajustes → Backups: activar "Backup con la app cerrada" y "Copia fuera del
  equipo" (OneDrive, Google Drive, USB o red). Hacer un backup de prueba y ver que
  aparezca en las dos carpetas.
- [ ] Probar una restauración real con una copia (`docs/RESTAURACION.md`).
- [ ] 1–2 vendedores con el celular durante una semana; cada día revisar que
  las ventas lleguen solas, los rechazos en «Ventas por resolver» y el cuadre de inventario.
- [ ] Revisar en pantalla táctil si el equipo de la distribuidora la tiene.
- [ ] Criterio de salida: un mes sin descuadres atribuibles al sistema.

## No pendiente

- Factura electrónica DIAN: estas tiendas no la usan.
- Caja, turnos e informes Z: el PC solo supervisa; las ventas vienen del celular.
