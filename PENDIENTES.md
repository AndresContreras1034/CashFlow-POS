# Pendientes — PC de la distribuidora de dulces

Estado al 2026-12-13. Producto de la distribuidora:

| Parte | Rama | Quién la trabaja |
|---|---|---|
| **PC** (supervisa; sin cajas; roles permitidos) | `recuperacion-ayer-v1` | Esta sesión ("Estado de actualización de la rama") |
| **App del celular** (vende en ruta) | `vmobile-rutas-comerciales-` | Sesión "Criterios de calidad del software" |

`main` es la versión general de tienda: no se mezcla con ninguna de las dos.
Contrato entre las dos partes: el archivo de jornada (`WorkdayExport` v1),
protegido por la prueba `workday_phone_contract` en la CI de esta rama. Si una
parte necesita cambiarlo, avisa antes a la otra.

Lo del celular no se repite aquí: ver
[`PENDIENTES.md` de `vmobile-rutas-comerciales-`](https://github.com/AndresContreras1034/CashFlow-POS/blob/vmobile-rutas-comerciales-/PENDIENTES.md).

Prioridad: 🔴 antes del piloto · 🟡 durante el piloto · ⚪ después.

Detalle técnico y notas por dimensión: `AUDITORIA-2026-12-13.md`.

---

## 1. Ahora mismo (antes de cambiar de PC)

- [x] Cambios del dueño subidos (auditoría, proveedores, `settings/handlers.rs`,
  `tauri.dev.conf.json`) — `ba325ca`.
- [x] Clave pública de licencias: la de la clave privada de este PC (huella
  `1f60baa8…`). Reemplaza la `b248c3d5…` de `ba325ca`; las licencias
  firmadas con aquella ya no sirven.
- [x] Dependencias de Rust al día según `cargo audit` — `294e52d`. Clippy limpio,
  303 pruebas sin base de datos y prueba nueva de Excel (escribir y leer) en
  verde en este equipo.
- [ ] 🔴 **Confirmar que la CI de `294e52d` quedó en verde.** El repositorio ya no
  responde a consultas sin sesión (¿pasó a privado?): revisarlo en GitHub →
  Actions. Las pruebas con PostgreSQL solo corren allí.

## 2. Claves y secretos

- [ ] 🔴 Secreto `TAURI_SIGNING_PRIVATE_KEY` en GitHub (contenido de
  `%USERPROFILE%\.tauri\cashflow-pos-updater.key`; contraseña vacía). **Es el mismo
  de la rama del celular**: comparten la clave del actualizador. Sin él, el flujo
  "Publicar versión (Rutas comerciales, PC)" falla al primer paso.
- [ ] 🔴 Respaldo de claves con contraseña nueva: ver §2 del pendiente del celular.
- [ ] ⚪ Certificado de firma de Windows (Authenticode). Sin él, la primera
  instalación muestra el aviso de SmartScreen; las actualizaciones no.

## 3. Versión y actualizaciones

- [ ] 🔴 **Etiqueta nueva.** `rutas-pc-v0.1.1` apunta a `17a62dc`: no tiene los
  arreglos de jornadas (`f97670b`), ni la clave de licencias correcta
  (`ba325ca`), ni las dependencias (`294e52d`). Publicar `rutas-pc-v0.1.2` (o mover
  la 0.1.1, que nunca se publicó) desde el último commit. Pasos en
  `docs/PUBLICAR_VERSION.md`.
- [ ] 🔴 Verificar el borrador del release (instalador `.exe`, `.sig`, `latest.json`).
- [ ] 🔴 **Ensayo de actualización y vuelta atrás en un equipo de prueba** (no en el
  de trabajo): instalar 0.1.0 → actualizar → volver con el backup previo.
  Procedimiento en `docs/PUBLICAR_VERSION.md` → *Volver a la versión anterior*.
- [ ] 🔴 Promover la versión al canal `rutas-pc-estable` (Run workflow,
  `promover: <versión>`). Las instalaciones del PC solo miran ese canal; la rama
  del celular usa `releases/latest` y etiquetas `v*`: no chocan.

## 4. Jornadas del celular

- [x] Los 4 arreglos acordados (IVA informativo, tiendas de ruta `TDA:` sin
  cliente, rechazos con `retryable`, anuladas en `skipped`) — `f97670b`.
- [x] Compatibilidad con jornadas reales del celular: 28 ventas, 0 rechazos, con
  IVA 19 % (`tests/workday_phone_contract.rs`, en la CI).
- [ ] 🟡 `require_signature` **apagado** hasta que la sesión del celular avise que
  firma las jornadas (`docs/FIRMA-JORNADAS.md`). Entonces: vincular cada celular
  en Ajustes y activarlo.
- [ ] 🔴 Importar en el PC una jornada generada por un celular real (ver §3.1 del
  pendiente del celular).

### Pantalla Trabajadores todavía es demo 🔴

Bloquea el piloto (visto en el código; aprobado arreglarlo).

- [ ] 🔴 Trabajadores, tiendas de ruta y asignaciones en PostgreSQL. Hoy solo
  existen `w1` y `w2` (una jornada de otro `worker.id` se rechaza) y lo que se
  agregue se pierde al salir.
- [ ] 🔴 Jornadas recibidas en PostgreSQL. Las ventas sí se guardan, pero el panel
  guarda la jornada completa en `localStorage` (poco espacio y el error se ignora).
- [ ] 🔴 Fecha real en vez de `DEMO_TODAY` (fija en 2026-12-09).
- [ ] 🔴 Quitar `SEED_HISTORY` y los demás datos ficticios, incluidos el gráfico de
  desempeño de Reportes y el mapa de Clientes.

### El PC no lleva caja ni vende 🔴

Decisión del usuario: sin cajas, turnos, arqueos ni informes X/Z; el PC no vende.

- [x] Pantallas de caja y ayuda de caja fuera — `39d843a`.
- [x] Pantalla Ventas fuera y arqueo de las jornadas sin mostrar — `6d0d474`.
  El historial conserva anular, reimprimir y factura.
- [ ] 🔴 Backend: quitar el enlace venta–turno, el módulo `cash`, sus comandos y
  pruebas. Se conservan tablas, migraciones, columnas y etiquetas de auditoría.

## 5. Rendimiento con el volumen de la distribuidora

**No hay cifras medidas del PC.** Nunca se probó con volumen real ni sintético.
Volumen esperado: 1–2 jornadas al día por vendedor durante meses (p. ej. 5
vendedores × 60 ventas × 5 productos ≈ 1.500 líneas al día, ≈ 135.000 en 3 meses).

- [ ] 🟡 Sembrar una base de prueba con ~3 meses de ese volumen y medir:
  importar una jornada, el panel de jornadas, el historial y los reportes de
  ventas, la foto de inventario para el celular, y el backup/restauración.
- [ ] 🟡 Revisar con `EXPLAIN ANALYZE` las consultas que pasen de ~300 ms y agregar
  índices donde falten.
- [ ] 🟡 Medir el tamaño y la duración del backup con ese volumen (el adjunto por
  correo tiene límite; la copia fuera del equipo no).

## 6. Funciones que se pueden agregar

- [ ] ⚪ **Roles en el PC** (el dueño los permite; no bloquean el piloto). Hoy hay
  usuarios con contraseña, todos con el mismo acceso.
- [ ] ⚪ Traer de la rama del celular lo que sirva al PC: **base incluida**
  (PostgreSQL dentro del instalador), **monitoreo** diario y scripts de **respaldo
  de claves**. Sin caja ni informes Z: no aplican.

## 7. Seguridad residual

- [ ] ⚪ `cargo audit`: quedan 6 avisos sin corrección disponible o que no
  aplican a la app: `rsa` (sin versión corregida; solo se verifican firmas),
  `curve25519-dalek` (backend AVX-512, solo nightly). Falta confirmar que
  `quick-xml`, `rkyv` y `libsqlite3-sys` no se compilan en la app.
- [ ] ⚪ Agregar `cargo audit` a la CI.

## 8. Piloto 🔴

- [ ] Instalar el PC en la distribuidora (`docs/INSTALACION-EN-TIENDA.md`).
- [ ] Ajustes → Backups: activar "Backup con la app cerrada" y "Copia fuera del
  equipo" (OneDrive, Google Drive, USB o red). Hacer un backup de prueba y ver que
  aparezca en las dos carpetas.
- [ ] Probar una restauración real con una copia (`docs/RESTAURACION.md`).
- [ ] 1–2 vendedores con el celular durante una semana; cada día importar las
  jornadas, revisar rechazos y cuadre de inventario.
- [ ] Revisar en pantalla táctil si el equipo de la distribuidora la tiene.
- [ ] Criterio de salida: un mes sin descuadres atribuibles al sistema.

## No pendiente

- Factura electrónica DIAN: estas tiendas no la usan.
- Caja, turnos e informes Z: el PC solo supervisa; las ventas vienen del celular.
