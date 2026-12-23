# Estado (actualizado 22-12 ~20:10)
Modo: UN SOLO CAMION A LA VEZ (semáforo `turno.mjs`: pesado=1). Sin agentes en paralelo; trabajo secuencial del coordinador.
Disco libre: 54 GB. Cola pesado/ligero: ver `node turno.mjs --estado`.

## Orden (BACKLOG-PROXIMA-SESION-2026-12-22.md)
1. Todo viaja (inventario completo, aviso de cuántos recibió el celular, publicación automática)
2. Devoluciones atribuidas a venta / ventas editables / validación dos partes
3. Celular (quitar «sin cliente», PDF por WhatsApp, navegación, informes)
4. PC interfaz (tamaño de letra, notificaciones)
5. Inventario por proveedor
6. Presentaciones como atributo (stock siempre en unidades)
7. Cobro simplificado Pagado/Fiado/mixto
APK: UNA sola vez, al final.

## En marcha
- Camión 1: `workday_import_integration` en CashFlow-POS-ayer (cambio snapshot.rs: SKU/id si no hay código de barras). Salida: `fin_snapshot_pruebas.txt`. CARGO_TARGET_DIR=`target-snapshot` (borrar al terminar).

## Sin verificar / no tocar
- `feat/pc-fiados` (wt-pc-fiados, 40870c7): no se sabe si compila. NO fusionar hasta probar.
- `src-tauri/Cargo.toml` y `public_key.pem` aparecen modificados en CashFlow-POS-ayer: NO tocar, NO commitear.
- Código `OFFICE_BOOTSTRAP_CODE` sigue en el Worker del relé (acción del usuario tras alta del PC).

## Siguiente de la cola
Commit de snapshot.rs si pasa → clippy (pesado) → tsc/vitest (ligero) → punto 1 (aviso en celular) → probar feat/pc-fiados.

## Agentes activos (histórico 20:25; ver DIARIO.md para el estado actual)
- celular-ui — feat/movil-ui — wt-movil-ui — sin migración — conteo de inventario recibido, quitar «sin cliente», cerrar notificaciones fuera
- pc-ui — feat/pc-ui — wt-pc-ui — sin migración — tamaño de letra, notificaciones, barrido de pantallas (solo TS/CSS)
- verificar-fiados — feat/pc-fiados — wt-pc-fiados — migr. 072/073 — tsc/vitest/clippy/pruebas BD; NO fusiona ni empuja
Migraciones: usadas hasta 073; siguiente libre: 074 (reservar al lanzar).
Camiones: snapshot-fix en marcha; fiados queda en cola detrás.

## Actualización 21:35
- Camión 1 OK (21/21), commit 2d0f148 en desktop-dulceria (local). Camión en marcha: clippy de fiados.
- Diseño 2+7 entregado (DISENO-DEVOLUCIONES-EDICION-COBRO): PC P0-P5 esperan fiados verificado+fusionado; celular M1-M5 en cadena.
- Agentes: verificar-fiados, diseño 5+6, M1 celular (feat/movil-m1).
- Nota: wt-pc-integracion se creó desde 1c0e268; hay que fusionar desktop-dulceria (2d0f148) en feat/pc-integracion.

## 22:30 — hallazgos de la auditoría de viaje (AUDITORIA-VIAJE-INTEGRIDAD-IDEMPOTENCIA-2026-12-22.md)
- Lado PC pendiente tras P0 (para no chocar con el refactor de import_one_sale): H-03 (no confirmar mensajes ilegibles del relé), H-05 (rechazos de entrega), H-06 (UNIQUE visitas), H-07 (republicar inventario tras ventas/devoluciones/conteos/compras), H-08 (retroceso modo ambos; applied_shift_ids sin tope) → agente `pc-viaje`, migración 078+.
- El PC debe emitir `capabilities` (contrato en docs/CONTRATO-CAPACIDADES.md del agente movil-compat).

## MANDATO (22:20) — coordinar BACKLOG-GRANDE-2026-12-22.md hasta agotarlo
- Reglas de carga: nuevo agente solo con CPU<70 %, RAM libre>3 GB, disco>=20 GB. Rust: un camión (turno.mjs pesado). Latido cron :11/:41.
- Cola del camión ahora: paso 3 (corriendo) → P0 → paso 2. Agentes ligeros activos: relé P3/P6 (sin desplegar), celular P2 (V9), documentación.
- Siguiente al liberarse recursos: P1-P5 PC y pc-viaje (tras P0), paso 5 UI proveedor (tras paso 2), M5 prueba cruzada, R-03/R-04/R-14, segunda pasada feedback PC.

## 2026-12-23 ~10:00 · NUEVO MANDATO: desarrollar el backlog estimado con varios agentes
- Integración verde y subida (PC fbce3e6, celular 62dd18f); desktop-dulceria del usuario avanzada a fbce3e6; APK en APK-2026-12-23.
- Orden del usuario: «comienza con el desarrollo del backlog, múltiples agentes, tú administras agentes y el rendimiento». U-05 decidido: medio producto con casilla «Caja» en la variante; el vendedor escribe 0,5/0,125 y el precio es proporcional.
- Ola 1 (5 agentes) lanzada; reglas comunes en PREAMBULO-AGENTES-2026-12-23.md; cola completa en el cron del latido.
- AUTORIZACIÓN PERMANENTE (23-12): tras cada tanda integrada y verde, avanzar por fast-forward `desktop-dulceria` (CashFlow-POS-ayer) y `movil-dulceria` (CashFlow-POS-vmobile). Sin push, sin APK, sin descartar sus cambios locales. Hoy: desktop-dulceria fbce3e6, movil-dulceria 62dd18f.
