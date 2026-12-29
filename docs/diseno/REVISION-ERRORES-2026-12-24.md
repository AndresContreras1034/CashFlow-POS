# Revisión de errores silenciosos y mensajes técnicos — 2026-12-24

Base: `origin/feat/pc-integracion` c043975. Solo lectura de código; un arreglo mínimo (F1).

## Resultado corto
El Rust está limpio: casi no hay `unwrap/expect/panic` fuera de pruebas, y los errores que llegan a la pantalla pasan
por `AppError`, cuyo texto para base de datos es fijo («Error interno de base de datos», con prueba). El único tema
real está en la pantalla: varios `.catch(() => undefined)` que callan un fallo.

## Rust
- `unwrap/expect/unreachable!` fuera de pruebas: 17 sitios. Todos son invariantes ya validadas arriba
  (`delivery_date.expect("validado arriba")`, `unreachable!` tras validar el estado, HKDF de 32 bytes) o
  `Mutex::lock().unwrap()` (solo falla si otro hilo ya entró en pánico). `lib.rs:913 .expect` al arrancar Tauri es el
  patrón estándar. **Sin acción.** (`payroll/calc.rs` y `fake_relay.rs` son pruebas/simulador.)
- `let _ = …` que descarta un error: son limpiezas de archivos temporales (`remove_file`), cierres de conexión,
  `rollback` tras un error ya reportado y escritura de la caché del buzón (`drive_sync/service.rs:338`: si falla, la
  lectura vuelve a bajar el archivo del transporte y comprueba el hash). `publish_all` descartado en
  `request_publish` / `publish_after_import` es «mejor esfuerzo»: la publicación guarda su propio estado de error.
  **Sin acción.**
- `map_err(|e| e.to_string())` (252 sitios en handlers): el error es `AppError` → texto seguro. Verificados los
  `reports/*`, `field_team/silent`, `payments_calendar`, `backup/*`.
- `AppError::internal(&format!("…{error}"))` (≈20): añaden el error del sistema (`schtasks`, Excel, licencia). Es
  texto técnico pero con prefijo en español que dice qué se intentaba; es aceptable. Lo mejorable (no hecho, bajo
  riesgo pero toca muchos textos): traducir «Falló la exportación: …» para ocultar la parte técnica.

## Pantalla (TypeScript): `.catch(() => undefined)` y similares (≈25)
| Sitio | Qué pasa si falla | Veredicto |
|---|---|---|
| `PurchaseReceiveDialog.tsx:65` | no se sabe qué ya se recibió; el diálogo ofrece recibir todo otra vez | **F1 arreglado**: ahora avisa |
| `SupplierPurchases.tsx:59` | el filtro por proveedor queda vacío (comentado) | aceptable |
| `UnresolvedDeliveryResults.tsx:63`, `WorkdaySync.tsx:113`, `StocktakePanel.tsx:55`, `SilentWorkersNotice`, `Workers.tsx` (estado Drive/ediciones/teléfonos), `SyncStatusBadge`, `DriveSyncPanel`, `AgendaTab:87`, `WorkdayRouteSummary:69` | datos de apoyo (contadores, avisos): si fallan la pantalla queda sin ese aviso, sin mensaje | **Observación O1** (abajo) |
| `Payroll.tsx:175`, `invoiceCustomers.ts:10`, `SyncHealthCard.tsx:122` | caen a `null` y la pantalla lo trata como «sin dato» | aceptable |
| `sound.ts:64` | audio no disponible | aceptable |

### F1 (arreglado) — Recibir una compra sin saber lo ya recibido
`PurchaseReceiveDialog` pide al arrancar lo ya recibido por entregas parciales (ADM-12). Si esa consulta fallaba, se
tragaba el error y el diálogo quedaba como en una primera entrega: cantidades completas, riesgo de recibir dos
veces. Ahora muestra en el aviso rojo: «No se pudo comprobar lo que ya recibiste de esta lista. Cierra y vuelve a
abrir antes de recibir.» No cambia ninguna cuenta ni el flujo normal.
**25-12:** el aviso se borraba al escribir una cantidad. Ahora queda fijo, con «Reintentar», y «Revisar» está
bloqueado hasta saber qué ya llegó. (El backend ya rechazaba recibir de más: era solo la pantalla.)

### O1 (sin arreglar) — avisos de apoyo que fallan en silencio
Los contadores y alertas de Equipo/Sincronización (ediciones abiertas, estado de Drive, teléfonos vinculados,
trabajadores callados) fallan sin decir nada: quien mira ve «0» o nada y puede creer que todo está bien, justo en las
pantallas cuyo fin es avisar. Propuesta: un helper `quietly(promise, setLoadError)` que muestre una línea discreta
«No se pudo actualizar este aviso» y conserve el último valor. Se deja para decidir porque toca 10 archivos.

**25-12, hecho:** «Estado de sincronización» ya no dice «Al día» si no pudo leer ventas por resolver, entregas o
ediciones; Fiados e Informes de devolución avisan si no leyeron los rechazados; el contador «Devoluciones por validar»
muestra «?». También la insignia de la barra (se congelaba en «hace un momento»), los celulares y códigos
de Ajustes, y las tiendas de Agenda. Siguen en silencio, sin riesgo: `DriveSyncPanel` (aviso de firma) y `WorkdayRouteSummary` (mapa).

### Mensajes técnicos al usuario
`error.message` / `String(error)` se muestran en 10 sitios (backup, actualizaciones, IA, licencia, sincronización,
`ErrorBoundary`). Los de Rust ya vienen en español por `AppError`; solo el `ErrorBoundary` (`<pre>`) muestra la traza
de un fallo de programación, que es intencional.
