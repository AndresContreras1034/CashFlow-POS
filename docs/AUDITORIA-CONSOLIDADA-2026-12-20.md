# Auditoría consolidada — CashFlow POS (ayer) · 2026-12-20

Contiene el backlog unificado y, a continuación, las 6 auditorías por área, completas.

---

## PARTE 0 — Backlog consolidado de auditoría — CashFlow POS (ayer) · 2026-12-20

Fuente: 6 auditorías de solo lectura (ventas, inventario, seguridad, sincronización, datos/operación, frontend/calidad). No se ejecutaron tests ni la app; los números de línea son aproximados y parte del código se revisó por muestreo.

## Valoración global

| Área | Nota |
|---|---|
| Ventas, facturación, reportes | 7.5 |
| Inventario, proveedores, deudas, clientes | 7.5 |
| Sincronización (Drive, campo, calendario) | 7.5 |
| Datos y operación | 7.5 |
| Frontend y calidad | 7.0 |
| Seguridad y control de acceso | 6.0 |
| **Global (promedio)** | **~7.2 / 10** |

Base técnica sólida: transacciones con `FOR UPDATE`, errores tipados, migraciones ordenadas, backups cifrados, licencia firmada, auditoría append-only, CI con PostgreSQL. El punto débil transversal es la **autorización**: hay login, pero no roles, y el actor de auditoría lo declara el cliente en varios módulos.

## Temas transversales (aparecen en 3+ auditorías)

1. **Actor declarado por el cliente**: `sales/dto.rs`, `audit/actor.rs`, `debts`, `commercial_calendar`. La trazabilidad no es atribuible a una persona.
2. **Sin roles ni autorización de supervisor**: cualquier usuario anula ventas, da descuentos, restaura backup y resetea contraseñas.
3. **Falta de idempotencia** fuera de pagos de deuda y jornadas (recepción de compras, ajustes).
4. **Archivos monolíticos** (>700 líneas) en Rust y React.
5. **Tests de integración/UI escasos** en los flujos más críticos.
6. **Documentación desfasada** (AUDITORIA-2026-12-13.md, docs de ventas tras retirar caja, CHANGELOG).

## Backlog priorizado

### P0 — antes del piloto

| ID | Ítem | Esf. | Área |
|---|---|---|---|
| B-01 | Roles (admin/cajero) y `Access::Admin` en `gate.rs` para backup/restore, usuarios, anulaciones, ajustes, licencia | L | Seguridad/Ventas |
| B-02 | Tomar el actor de auditoría de la sesión en el backend y eliminar el declarado (`audit/actor.rs`, `sales/dto.rs`, `debts`, `commercial_calendar/handlers.rs`) | M | Todas |
| B-03 | Autorización de supervisor para anular/devolver, descuentos y cortesías | M | Ventas |
| B-04 | Idempotency key en recepción de compras y ajustes de stock | M | Inventario |
| B-05 | Exigir firma de jornadas por defecto cuando Drive esté activo | S | Sync |
| B-06 | `move_verified` atómico (`.tmp` + rename) y rechazo de symlinks en `resolve()` | M | Sync |
| B-07 | Backup automático previo a migraciones y mensaje claro si falla (`db/connection.rs:46`) | M | Datos |
| B-08 | Respaldar claves de licencia/firma con contraseña nueva y documentar custodia (PENDIENTES §2) | S | Datos |
| B-09 | Ensayo completo de release 0.1.4 (instalar, actualizar, restaurar) según PUBLICAR_VERSION.md | M | Datos |
| B-10 | Actualizar dependencias vulnerables (`react-router`, `dompurify`) y confirmar con `npm audit`/`cargo audit` | S | Seguridad |
| B-11 | ErrorBoundary global y por ruta con reintento | S | Frontend |
| B-12 | Renombrar `Debtdetail.css` → `DebtDetail.css` (rompe en Linux; importado en `DebtDetail.tsx:29`) | S | Frontend |
| B-13 | Reescribir AUDITORIA-2026-12-13.md (login, CSP y CI ya existen) | S | Seguridad |

### P1

| ID | Ítem | Esf. | Área |
|---|---|---|---|
| B-14 | Autolock por inactividad, expiración de sesión y reautenticación en acciones sensibles | M | Seguridad |
| B-15 | Throttle de login persistente en BD | M | Seguridad |
| B-16 | Test que garantice política explícita por cada comando Tauri | S | Seguridad |
| B-17 | Política de `allow_negative` (default `true` hoy) y alerta de stock negativo en Reports | S | Inventario/Ventas |
| B-18 | Política de inventario para cortesías (tipo de movimiento y costo) | M | Ventas |
| B-19 | Límite de tamaño y validación temprana del payload de jornada (`sales/handlers.rs:18`) | S | Ventas |
| B-20 | Panel de reconciliación de importaciones de celular | M | Ventas |
| B-21 | Test de integración del ciclo drive_sync (scan → fetch → ack → move → cleanup) | L | Sync |
| B-22 | E/S de archivos de drive_sync fuera del hilo async (`spawn_blocking`) | M | Sync |
| B-23 | Purga del `drive-inbox` y manejo de errores de `record_check` | S | Sync |
| B-24 | Tests de concurrencia (venta/conteo/recepción) con `sqlx::test` | M | Inventario |
| B-25 | Tests de customers y stocktake; integración Postgres para `void_sale` y reportes | M | Inventario/Ventas |
| B-26 | Verificar auditoría en `DELETE` de supplier_variants y purchase_list_items | S | Inventario |
| B-27 | Contraseña de BD en `keyring` en vez de `.env` | M | Datos |
| B-28 | `setup.bat`: detectar versión y puerto de PostgreSQL (hoy fija 18/5433) | S | Datos |
| B-29 | Auditar `unwrap/expect` en código de producción (p. ej. `inventory/barcode.rs:11`) | M | Datos |
| B-30 | Test de upgrade de migraciones con datos en CI | M | Datos |
| B-31 | Restauración de prueba programada y alerta si el último backup falla | S | Datos |
| B-32 | Actualizar BACKLOG/DECISIONES/RIESGOS_VENTAS.md tras retirar caja | S | Ventas |
| B-33 | Modal accesible (`role=dialog`, foco, `aria-label` en cierre, pila de Escape) | S | Frontend |
| B-34 | Memoizar `AppContext` y evitar el remount completo al cambiar moneda | S | Frontend |
| B-35 | Configurar vitest (jsdom, coverage, umbral) + RTL; tests de gates, Settings, Inventory, Debts | M | Frontend |
| B-36 | `:focus-visible` y `prefers-reduced-motion` | S | Frontend |

### P2

| ID | Ítem | Esf. | Área |
|---|---|---|---|
| B-37 | Dividir `Settings.tsx`, `PurchasePanel`, `Suppliers`, `SalesHistory`, `BackupSettingsForm` | L | Frontend |
| B-38 | Dividir `reports/repository.rs`, `purchase_lists.rs`, `restock.rs`, `inventory/repository.rs` | L | Backend |
| B-39 | Endurecer CSP (sin `unsafe-inline`, `img-src` acotado, consentimiento para geocodificación) | M | Seguridad |
| B-40 | Reducir capabilities (`updater`, `opener`, `process`) | S | Seguridad |
| B-41 | `--recover-access`: contraseña por stdin y no listar usuarios | S | Seguridad |
| B-42 | Política de contraseñas más fuerte; revocación/verificación en línea de licencia | M | Seguridad |
| B-43 | Errores tipados (no `String`) en handlers de field_team y calendario | M | Sync |
| B-44 | Persistir estado del escáner; aviso de dedupe por SHA tras restore de BD | S | Sync |
| B-45 | Segundo transporte (API Drive) con tests de contrato | L | Sync |
| B-46 | Rotación con inventario promedio y comparativo de periodo | M | Ventas |
| B-47 | Normalizar acreedores por ID; restringir directorios de `save_report_csv`; revisar datos enviados a IA | M | Ventas |
| B-48 | Pool y `work_mem` configurables, métricas de timeouts; revisar índices de tablas 046–051 | M | Datos |
| B-49 | Separar `logging.rs` (dev vs archivo) y limitar tamaño de logs | M | Datos |
| B-50 | Firma Authenticode para evitar SmartScreen | L | Datos |
| B-51 | Limpiar metadatos de `Cargo.toml`, subir `thiserror` a 2 | S | Datos |
| B-52 | `manualChunks` para recharts/jspdf/leaflet; capa `storage.ts` tipada | M | Frontend |
| B-53 | Eliminar rutas y páginas muertas (Stocktake) y helpers duplicados (`plural`) | S | Frontend |
| B-54 | Alinear CHANGELOG/README con la versión 0.1.4 | S | Frontend |
| B-55 | e2e (Playwright/tauri-driver) de importar jornada, anular venta y backup | L | Frontend |

## Notas de consolidación

- **Contradicción resuelta**: la auditoría de seguridad dice que no existe `.github/`, pero hay `ci.yml` y `release-rutas-pc.yml`. Lo verifiqué. B-10 queda como actualización de dependencias; el CI ya existe y corre clippy, `cargo audit` y `npm audit`, según la auditoría de datos.
- **Duplicados fusionados**: "actor declarado" venía en 4 reportes (B-02) y "roles/autorización" en 2 (B-01, B-03).
- **No verificado**: si las 2 vulnerabilidades de dependencias siguen abiertas. Lo indica AUDITORIA-2026-12-13.md, que está desactualizada.

---

<!-- auditoría: ventas -->
## PARTE — Auditoría Ventas / Facturación / Reportes — CashFlow-POS-ayer

Ruta base: `src-tauri/src/modules/{sales,billing,reports}` + `src/pages/{SalesHistory,Reports}` + `src/services/{sales,billing,reports}.service.ts`.

## Resumen
- Sales (~1.9k líneas Rust + workday_import/devices/signature): crea ventas transaccionales con `FOR UPDATE` de variantes, anulación/devolución con reposición de stock, importación de jornadas firmadas desde el celular (la PC ya no vende, caja retirada 2026-12-13).
- Billing (~1.2k): ticket ESC/POS (`ticket.rs`, 683 líneas con tests), impresión Windows vía `spawn_blocking` (`printer.rs:114`), contador.
- Reports (~3.1k): KPIs, series, heatmap, top productos, inventario, deudas, insights con IA (`reports/insights`), export CSV validado (ruta absoluta, .csv, ≤20 MB). Fechas con zona horaria de `app_settings`.
- Código de producción sin `unwrap()`/`expect()` (solo en tests). Validaciones de servicio muy completas y con errores tipados.
- Hay deuda documental: los docs aún hablan de turnos/caja, ya eliminados (`BACKLOG_VENTAS.md`, `DECISIONES_VENTAS.md` M3 "turno obligatorio").

## Riesgos
- **Alta** — Actor no autenticado: `created_by`/`performed_by` los declara el cliente (`sales/dto.rs:30,40,47`; `sales/handlers.rs:139,162,178`; `sales/repository.rs:144,581,664`). Auditoría de anulaciones/descuentos no atribuible a una persona.
- **Alta** — Anular/devolver y descuentos/cortesías sin autorización de supervisor (`sales/service.rs` `void_sale`, `sales/repository.rs:537`). Solo se exige motivo ≤200 caracteres.
- **Media** — Cortesía descuenta stock sin tipo/motivo en el movimiento (`sales/repository.rs:366-401`; riesgo A5-03 documentado, sin resolver).
- **Media** — Comandos de importación de jornada (`sales/handlers.rs:18-60`) aceptan `serde_json::Value` crudo y devuelven `String` como error; sin límite de tamaño visible del payload en el handler → posible memoria/UX pobre ante archivos grandes o corruptos.
- **Media** — Stock puede quedar negativo (`allow_negative`, `sales/repository.rs:387-393`) e importaciones reportan `NegativeStock`; no hay alerta proactiva en Reports.
- **Media** — Rotación de inventario usa inventario actual, no promedio (`docs/REPORTES.md`): no comparable entre rangos; puede inducir decisiones erróneas.
- **Media** — Insights de IA (`reports/insights/*`, `ai_secret.rs`): envía datos de negocio a un proveedor externo; revisar qué se envía y cómo se almacena la clave.
- **Baja** — `save_report_csv` (`reports/handlers.rs:400-416`) acepta cualquier ruta absoluta .csv escrita por el frontend; sin lista de directorios permitidos (mitigado: el diálogo lo elige el usuario).
- **Baja** — Acreedores agrupados por nombre exacto (REPORTES.md) → duplicados por tipografía.
- **Baja** — Páginas grandes monolíticas: `SalesHistory.tsx` 709 líneas, `reports/repository.rs` 1323 líneas; difícil mantener y testear.
- **Baja** — Docs obsoletos/contradictorios con la retirada de caja (ver Resumen).

## Oportunidades
- Introducir identidad de sesión (login/rol) y derivar actor en backend; desbloquea A5-01/02/04 de una vez.
- Política explícita de inventario para cortesías (merma/promoción) y reporte de "costo de cortesías".
- Reconciliación de importaciones de celular en Reports (pendientes, rechazadas, descartadas, stock negativo).
- Dividir `reports/repository.rs` por pestaña (resumen/productos/inventario/obligaciones) y `SalesHistory.tsx` en componentes + hook.
- Rotación con inventario promedio y comparativo contra periodo anterior en KPIs.
- Normalización de acreedores (tabla/ID) en vez de nombre libre.
- Tests de integración para `void_sale` y export CSV contra Postgres real en CI.

## Valoración
**Nota: 7,5/10.** Backend robusto: transacciones con bloqueo de filas, validación exhaustiva, errores tipados, zona horaria correcta, impresión no bloqueante, importación idempotente/firmada y buena cobertura de tests unitarios. Resta puntos por ausencia de autenticación/autorización (riesgos A5 diferidos), documentación desfasada tras retirar caja, y archivos grandes. No se ejecutaron tests ni la app (auditoría solo lectura, muestreo de código; no se leyó cada línea de `insights` ni de las pantallas).

## Backlog propuesto
| Prio | Esfuerzo | Ítem |
|---|---|---|
| P0 | L | Autenticación y roles; actor derivado en backend (A5-01) |
| P0 | M | Autorización de supervisor para anular/devolver, descuentos y cortesías (A5-02/04) |
| P1 | S | Actualizar BACKLOG/DECISIONES/RIESGOS_VENTAS.md tras retirada de caja (marcar M3 obsoleto) |
| P1 | M | Política de inventario para cortesías + tipo de movimiento (A5-03) |
| P1 | S | Límite de tamaño y validación temprana del payload de jornada (`sales/handlers.rs:18`) |
| P1 | M | Panel de reconciliación de importaciones y alerta de stock negativo en Reports |
| P1 | M | Tests de integración Postgres para void/refund y reportes |
| P2 | M | Rotación con inventario promedio y comparativo de periodo |
| P2 | L | Dividir `reports/repository.rs` y `SalesHistory.tsx` |
| P2 | S | Restringir directorios de `save_report_csv` y revisar datos enviados a IA |
| P2 | M | Normalizar acreedores por ID |

---

<!-- auditoría: inventario -->
## PARTE — Auditoría: Inventario, Stocktake, Proveedores, Deudas, Clientes

## Resumen
Módulos Rust (~14.2k líneas) bien estructurados (router/handlers/service/repository/dto). Se usan transacciones y `FOR UPDATE` de forma consistente en stock (inventory/repository.rs:395,703,788,933), conteos (stocktake/repository.rs:74,94), links de proveedores y listas de compra. Deudas tiene idempotencia de pagos y chequeo de sobrepago (debts/repository.rs:454-520). Frontend: 6 pantallas (~3.2k líneas) sin `any`/`console.log` en estos módulos. Auditoría por lectura parcial (grep + muestreo), no revisión línea a línea.

## Riesgos
- **Media** – Actor declarado por el cliente: `created_by` sale de `declared_actor` (audit/actor.rs:11; usado en debts/repository.rs:457). La trazabilidad depende de lo que envía el frontend, no de la sesión.
- **Media** – `allow_negative` por defecto `true` al crear variantes (inventory/repository.rs:581): permite vender sin stock y deriva en stock negativo (ya hay contador `negative_stock_variants`, repository.rs:93).
- **Media** – Archivos grandes con mucha lógica: suppliers/purchase_lists.rs (1175), restock.rs (983), inventory/repository.rs (1289), Suppliers.tsx (812). Difícil de mantener y revisar.
- **Media** – Cobertura de tests desigual: customers solo 3 tests (service.rs), stocktake/ inventory service sin tests de transacción; en el front solo 42 tests en todo `src` y ninguno visible para páginas Inventory/Stocktake/Customers.
- **Baja** – Idempotencia solo en pagos de deuda; recepción de compras (suppliers/receive.rs) y ajustes de inventario no la muestran (grep sin resultados): riesgo de doble recepción por reintento/doble clic.
- **Baja** – `DELETE` físico en supplier_variants (links.rs:476) y purchase_list_items (purchase_lists.rs:973): verificar que quede auditoría.
- **Baja** – `unwrap()` en código no-test: inventory/barcode.rs:11 (`to_digit(10).unwrap()`), puede entrar en pánico con entrada no numérica si no se valida antes.
- **Baja** – Pantallas de 400-800 líneas (Stocktake.tsx 638, Inventory.tsx 549) mezclan estado y UI.

## Oportunidades
- Extraer actor desde la sesión autenticada en el backend y descartar el declarado.
- Generalizar el patrón de idempotency_key de deudas a recepción de compras, ajustes y conteos.
- Dividir purchase_lists.rs / restock.rs / inventory/repository.rs por casos de uso.
- Tests `sqlx::test` de concurrencia (venta vs. conteo vs. recepción sobre la misma variante).
- Tests de componentes para flujos críticos (conteo, recepción, pago de deuda).
- Configuración por tienda para `allow_negative` y alertas de stock negativo en el dashboard.
- Reutilizar `restockOrder.ts` / `purchases.service.ts` (pequeños y con test) como base para lógica de sugerencias de compra.

## Valoración
**Nota: 7.5/10.** Integridad de datos sólida (transacciones, bloqueos, idempotencia en deudas, import con lock global import.rs:463), separación por capas clara y servicios front tipados. Resta: dependencia del actor declarado, tamaño de archivos, cobertura de tests irregular y falta de idempotencia fuera de deudas.

## Backlog propuesto
| Prio | Ítem | Esfuerzo |
|---|---|---|
| P0 | Actor de auditoría tomado de la sesión en backend (no del DTO) | M |
| P0 | Idempotency key en recepción de compras y ajustes de stock | M |
| P1 | Decidir/ajustar default de `allow_negative` + alerta de negativos | S |
| P1 | Tests de concurrencia (venta/conteo/recepción) con sqlx::test | M |
| P1 | Tests de customers y stocktake (cierre/aplicación de conteo) | M |
| P1 | Verificar auditoría en DELETE de links/ítems de lista | S |
| P2 | Dividir purchase_lists.rs, restock.rs, inventory/repository.rs | L |
| P2 | Dividir Suppliers.tsx y Stocktake.tsx en componentes/hooks | M |
| P2 | Validar entrada en barcode.rs (quitar unwrap) | S |
| P2 | Tests de UI para Inventory/Stocktake/Debts | L |

---

<!-- auditoría: seguridad -->
## PARTE — Auditoría de seguridad y control de acceso — CashFlow POS (ayer)

## Resumen
La AUDITORIA-2026-12-13.md (seguridad 1/5: "sin login, CSP null") está **desactualizada**: el código ya tiene login (Argon2id), sesión en Rust, puerta por comando "deny by default", throttle, CSP definida, licencia firmada con anti-rollback de reloj y auditoría append-only (trigger en `migrations/012_audit.sql:91`). Lo que falta es **autorización (roles)**, endurecer la sesión/licencia y cerrar el resto de la auditoría previa (deps, CI). No se hallaron secretos reales en el repo (`.env.example` solo trae plantilla; la clave de IA va en keyring).

## Riesgos
- **Alta** — Sin roles: `auth/mod.rs:8` "todos los usuarios tienen el mismo acceso". Cualquier cajero anula ventas, da descuentos, restaura backup, resetea contraseñas (`auth/handlers.rs:409`, `gate.rs:27` solo distingue sesión sí/no).
- **Alta** — Dependencias con 2 vulnerabilidades altas (`react-router`, `dompurify`) según AUDITORIA §1; sin CI ni `cargo audit` (no existe `.github/`). Verificar si siguen abiertas.
- **Media** — Bloqueo anti-fuerza-bruta solo en memoria (`auth/throttle.rs:1-5`): reiniciar la app lo resetea (5 intentos/5 min, `throttle.rs:10-11`).
- **Media** — Sesión global al proceso sin expiración ni bloqueo por inactividad (`auth/session.rs:1-17`): terminal desatendida queda abierta.
- **Media** — `--recover-access` (`lib.rs:198`, `auth/handlers.rs:444-470`) resetea cualquier usuario sin sesión; solo exige acceso al equipo+BD. Aceptable pero la contraseña pasa por CLI (historial/lista de procesos) y el error lista los usuarios existentes (`handlers.rs:462-466`).
- **Media** — `SetupOnly` permite `restore_backup` sin sesión mientras no haya usuarios (`gate.rs:25-30`); `SETUP_DONE` es un flag en memoria refrescado desde BD (`session.rs:20`): si la BD está vacía/alcanzable por otro, ventana de toma de control.
- **Media** — CSP: `style-src 'unsafe-inline'` y `dangerousDisableAssetCspModification` (`tauri.conf.json:20,40`); `img-src https:` abierto (exfiltración por imagen); `connect-src` a nominatim (fuga de direcciones de clientes a tercero).
- **Media** — Licencia: validez por reloj local (`licensing/service.rs:154-171`); anti-rollback ayuda, pero sin revocación ni verificación en línea; clave pública embebida (`public_key.pem`, correcto) sin rotación prevista.
- **Baja** — Capability `default.json`: `updater:default` + `process:allow-restart` amplios para la ventana principal; `opener:default` permite abrir URLs/rutas. Revisar mínimo necesario.
- **Baja** — Updater: pubkey y endpoint GitHub ok, pero depende de proteger la clave privada de firma (fuera del repo, no verificable).
- **Baja** — Política de contraseña solo longitud 8-128 (`password.rs:9-10`); sin historial/caducidad.
- **Baja** — Developer Mode captura WARN/ERROR en memoria (`developer/layer.rs`); solo `message`/`error`, bien acotado, pero los mensajes de error podrían incluir datos de clientes/SQL.
- **Baja** — Actor declarado por el cliente se acepta como respaldo si no hay sesión (`audit/actor.rs:20-26`); hoy casi inalcanzable por la puerta, pero conviene eliminar.

## Oportunidades
- Aprovechar `gate.rs` (lista por comando) para añadir un `Access::Admin` y mapear comandos críticos (backup/restore, anulaciones, usuarios, licencia, ajustes).
- Persistir intentos fallidos en BD (ya se auditan) para throttle robusto y alertas.
- Autolock por inactividad + reautenticación (PIN/contraseña) para acciones sensibles (anular, descuento > X, cierre de caja).
- Ya hay pruebas unitarias del gate y licencia: extenderlas a una prueba que verifique que *todo* comando registrado tiene política explícita.
- CI mínimo (`cargo clippy/test/audit`, `npm audit`, vitest) y `cargo deny`.
- Endurecer CSP (sin inline, `img-src` acotado, proxy/consentimiento para geocodificación).
- Firmar/cifrar el export de jornadas móviles (mencionado en AUDITORIA §3).

## Valoración
**Nota: 6/10** (la auditoría previa daba 1/5 → ~2/10). Justificación: autenticación, hash, deny-by-default, auditoría inmutable, licencia firmada y CSP son sólidos y bien testeados. Penalizan la ausencia de roles/permisos, sesión sin expiración, throttle volátil, deps vulnerables sin CI y no poder verificar las pruebas de integración con BD.

## Backlog propuesto
| Pri | Ítem | Esf. |
|---|---|---|
| P0 | Roles (admin/cajero) + `Access::Admin` en gate para backup/restore, usuarios, anulaciones, ajustes, licencia | L |
| P0 | Actualizar deps vulnerables (react-router, dompurify) y confirmar con `npm audit`/`cargo audit` | S |
| P0 | Actualizar AUDITORIA-2026-12-13.md (login/CSP ya existen) para no inducir a error | S |
| P1 | Autolock por inactividad + expiración de sesión | M |
| P1 | Throttle persistente en BD (por usuario) | M |
| P1 | CI (GitHub Actions): tests, clippy, audit, tsc | M |
| P1 | Reautenticación para acciones sensibles (anular, descuentos, restaurar) | M |
| P1 | Prueba que garantice política explícita por cada comando Tauri | S |
| P2 | Endurecer CSP (quitar unsafe-inline, acotar img-src) | M |
| P2 | `--recover-access`: leer contraseña por stdin/prompt y no listar usuarios | S |
| P2 | Reducir capabilities (`updater`, `opener`, `process`) al mínimo | S |
| P2 | Quitar actor declarado por cliente en `audit/actor.rs` | S |
| P2 | Política de contraseñas más fuerte; revocación/online-check de licencia | M |

---

<!-- auditoría: sync -->
## PARTE — Auditoría: drive_sync, field_team, commercial_calendar

## Resumen
- `drive_sync` (≈1.900 líneas): transporte por carpeta local sincronizada por Drive para escritorio (trait `SyncTransport` + `LocalFolderTransport`), escáner con quietud, publicación de inventario/configuración con hash, limpieza diaria y vista previa con confirmación manual.
- `field_team` (452 líneas servicio) y `commercial_calendar` (512 líneas servicio) son CRUD con validación; se acoplan a drive_sync (`save_field_worker` publica la configuración) y a ventas/reportes.
- Tests: `field_team_integration` (322), `commercial_calendar_integration` (175), `workday_*` (import, firma, contrato móvil); drive_sync solo tiene tests unitarios internos (local, publish, cleanup). Docs claros y alineados con el código.
- Revisión por lectura de código; no se ejecutaron tests ni la app.

## Riesgos
| Sev. | Riesgo | Ubicación |
|---|---|---|
| Alta | Sin firma obligatoria, cualquiera con acceso a la carpeta Drive puede inyectar jornadas (ventas) falsas; "Exigir firma" es solo una recomendación del panel | docs/SINCRONIZACION-DRIVE.md (Recomendación de seguridad) |
| Media | `move_verified` escribe el destino con `std::fs::write` directo (no atómico, sin `.tmp`) y borra el origen; un corte entre copia y borrado deja duplicados, y Drive puede subir el destino a medias | drive_sync/local.rs:~122-139 |
| Media | `resolve()` bloquea `..`, `\` y `:` pero no symlinks/junctions dentro de la raíz; el borrado automático (`remove`) podría salir de la raíz | drive_sync/local.rs:~35-46, 117 |
| Media | E/S síncrona (`std::fs`, SHA y `walk` recursivo) llamada desde funciones async: bloquea el runtime tokio con carpetas grandes o Drive "solo en línea" | drive_sync/service.rs:~290-350, local.rs |
| Media | `delete_commercial_event` toma `actor` del frontend (`declared_actor`): la auditoría de borrado es falsificable, a diferencia de field_team que usa `session::current_actor()` | commercial_calendar/handlers.rs:~42, field_team/service.rs:93 |
| Media | Errores del escáner se acumulan como texto en `last_error`; `record_check` ignora fallos de BD (`let _ =`) y el inbox `%LOCALAPPDATA%/CashFlow/drive-inbox` nunca se purga (crece indefinidamente) | drive_sync/service.rs:~380-385, 109 |
| Media | Dedupe por SHA-256 `processed`: si una jornada legítima se reenvía idéntica tras borrado de BD/restore, se ignora silenciosamente | drive_sync/service.rs:~333-345 |
| Baja | `broken_counts`/tracker en memoria global (`Mutex`): se pierden al reiniciar y `lock()` envenenado devuelve error interno recurrente | drive_sync/service.rs:~296, 359 |
| Baja | Handlers devuelven `String` (`e.to_string()`), pierde el código de error tipado para el frontend | field_team/handlers.rs, commercial_calendar/handlers.rs |
| Baja | `unwrap()` solo en tests (OK); sin tests de integración con PostgreSQL para scan/ack/publish | src-tauri/tests (ausente) |

## Oportunidades
- Test de integración de `drive_sync` (scan → fetch_new → ack → move a procesadas/rechazadas) con carpeta temporal y BD de test; es el flujo más crítico y hoy solo se prueba por piezas.
- Hacer `move_verified` atómico (escribir `.tmp`, rename, verificar, borrar origen) y canonicalizar rutas rechazando symlinks.
- Pasar E/S a `tokio::task::spawn_blocking` o `tokio::fs`.
- Purga del `drive-inbox` (borrar `<sha>.json` ya procesados) dentro de `cleanup.rs`.
- Firma obligatoria por defecto cuando Drive está activo (o aviso persistente en UI).
- Unificar actor en auditoría vía sesión y devolver errores tipados (`AppError` serializable).
- Otro transporte (API Drive/S3) ya es posible gracias al trait `SyncTransport`; falta un segundo implementador y tests de contrato del trait.
- Calendario comercial: enlazar eventos con pronóstico de reposición (`get_current_sales_pace` ya existe).

## Valoración
**Nota: 7,5/10.** Diseño sólido y bien documentado: idempotencia por `(device_id, export_id)`, escritura con `.tmp`, quietud, retención, hash de contenido para no republicar, verificación SHA al mover, auditoría de operaciones y buena cobertura de firma/jornadas en tests. Resta puntos por la falta de test end-to-end del sync, E/S bloqueante en async, movimiento no atómico, actor falsificable en el calendario y seguridad dependiente de configuración opcional.

## Backlog propuesto
| Pri. | Ítem | Esf. |
|---|---|---|
| P0 | Exigir firma por defecto (o bloquear import sin firma) cuando Drive esté activo | S |
| P0 | `move_verified` atómico + rechazo de symlinks en `resolve()` | M |
| P1 | Test de integración del ciclo scan/fetch/ack/publish/cleanup | L |
| P1 | E/S de archivos fuera del hilo async (spawn_blocking) | M |
| P1 | Actor de auditoría desde sesión en `delete_commercial_event` | S |
| P1 | Purga del drive-inbox y manejo de errores de `record_check` | S |
| P2 | Errores tipados en handlers (no `String`) | M |
| P2 | Persistir contador de archivos rotos / estado del escáner | S |
| P2 | Segundo transporte (API Drive) con tests de contrato | L |
| P2 | Dedupe por SHA tras restore de BD: aviso al usuario | S |

---

<!-- auditoría: datos -->
## PARTE — Auditoría: datos y operación (CashFlow-POS-ayer)

## Resumen
Capa de datos sólida: 54 migraciones sqlx ordenadas (001–054), FK `ON DELETE RESTRICT` en ventas, ~65 transacciones (`begin()`), ~60 índices, pool configurado, backup con pg_dump + cifrado AES-GCM/Argon2, restauración con copia `pre_restore`, CI con clippy `-D warnings`, `cargo audit` y `npm audit`. Documentación operativa abundante y con mediciones (RENDIMIENTO.md: 27k ventas/270k líneas sin operaciones lentas). Los riesgos son sobre todo operativos: dependencia dura de PostgreSQL 18 local, claves/firma, y migraciones sin reversa.

## Riesgos
- **Alta** – Migraciones solo hacia adelante: `sqlx::migrate!(...).run` corre en cada arranque (src-tauri/src/db/connection.rs:46). Una migración fallida en tienda deja la app sin arrancar; no hay `down` ni backup automático previo a migrar. Existe `scripts/sql/m2_*_rollback.sql` solo para una migración.
- **Alta** – Claves de firma/licencias: PENDIENTES.md §2 deja abierto "respaldo de claves con contraseña nueva" (🔴 antes del piloto). Perder la clave privada = no se pueden firmar licencias ni actualizaciones; pubkey del updater embebida en src-tauri/tauri.conf.json:65.
- **Media** – `DATABASE_URL` con contraseña en texto plano en `.env` (src-tauri/src/db/setup.rs:321-352, escritura atómica correcta pero sin cifrado; `keyring` ya es dependencia y no se usa aquí).
- **Media** – setup.bat fija PostgreSQL 18, ruta `C:\Program Files\PostgreSQL\18` y puerto 5433 (setup.bat:12-22); frágil ante otras versiones/puertos. pg_tools exige pg_dump >= servidor (backup/pg_tools.rs:143-146).
- **Media** – Pool `max_connections(10)`, `acquire_timeout(5s)` (db/connection.rs:19-22): con importaciones/reportes largos + scheduler de backup puede dar errores de timeout; `work_mem=32MB` ×10 conexiones es aceptable pero no parametrizable.
- **Media** – SQL dinámico con `format!` (auth/repository.rs:33, backup/restore/mod.rs:137, customers/suppliers repository). Hoy usan constantes/nombres fijos (sin inyección aparente) pero conviene blindarlo.
- **Media** – 256 `unwrap()/expect()` en `src` (incluye tests); revisar los de código de producción: un pánico en Tauri cierra la app en caja.
- **Baja** – CSP con `style-src 'unsafe-inline'` e `img-src https:` (tauri.conf.json:26-27).
- **Baja** – `logging.rs` de 1294 líneas orientado a "desarrollo" (panel dev); mezcla formato de dev y log de archivo; difícil de mantener.
- **Baja** – Autor "you" y descripción "A Tauri App" en Cargo.toml; `thiserror = "1"` (v2 disponible); versión de toolchain fijada (1.97.0) sin proceso de actualización documentado.
- **Baja** – Sin firma Authenticode: SmartScreen en primera instalación (PENDIENTES.md §2).
- **Baja** – Versión 0.1.4 anotada "sin etiqueta ni publicar" (PENDIENTES.md §3): release aún no probado de punta a punta.

## Oportunidades
- Backup automático (pg_dump) antes de aplicar migraciones pendientes y verificación de checksum/versión mínima.
- Comprobar integridad del backup tras crearlo (restauración de prueba programada en base temporal; ya existe `tests/backup_restore.rs`).
- Mover contraseña de BD a `keyring` (Credential Manager) y dejar solo host/puerto/BD en `.env`.
- Sustituir setup.bat por detección de versión/puerto de PostgreSQL (reutilizar `db/setup.rs`, que ya tiene asistente).
- Parametrizar tamaño de pool y `work_mem` desde `app_settings`; añadir métricas de acquire-timeouts.
- Revisión de índices con `pg_stat_user_indexes` en una base real; solo 18 migraciones crean índices, tablas recientes (046–051) tienen pocos.
- Rotación/retención de logs en %LOCALAPPDATA%\CashFlow\logs documentada y con límite de tamaño.
- Añadir `cargo deny`/`cargo outdated` y Dependabot; unificar versiones (`package.json` y `Cargo.toml` = 0.1.4, ya hay `bump-version.mjs`).
- Tests de migración sobre una base "vieja" (upgrade 001→054 con datos) en CI.

## Valoración
**Nota: 7.5/10.** Muy buen nivel para un POS local: integridad referencial, transacciones, backups cifrados con restauración segura, pruebas de rendimiento y CI con auditoría de dependencias. Resta por falta de reversa/backup pre-migración, secretos en `.env`, acoplamiento a PostgreSQL 18/puerto 5433 y pendientes de claves antes del piloto.

## Backlog propuesto
| Prio | Esfuerzo | Ítem |
|---|---|---|
| P0 | S | Respaldar claves de licencia/firma con contraseña nueva y documentar custodia (PENDIENTES §2) |
| P0 | M | Backup automático pre-migración + mensaje claro si una migración falla (connection.rs:46) |
| P0 | M | Ensayo completo de release 0.1.4 (instalar, actualizar vía updater, restaurar) siguiendo PUBLICAR_VERSION.md |
| P1 | M | Guardar contraseña de BD en keyring, no en `.env` |
| P1 | S | setup.bat: detectar versión/puerto de PostgreSQL en lugar de fijar 18/5433 |
| P1 | M | Auditar `unwrap/expect` fuera de tests y convertirlos a errores |
| P1 | M | Test de upgrade de migraciones con datos en CI |
| P1 | S | Restauración de prueba programada y alerta si el último backup falla |
| P2 | S | Pool y `work_mem` configurables + métricas de timeouts |
| P2 | M | Revisar índices en tablas 046–051 con datos de perf |
| P2 | S | Endurecer CSP, limpiar metadatos Cargo.toml, subir `thiserror` a 2 |
| P2 | M | Separar logging.rs (formato dev vs. archivo) y límite de tamaño de logs |
| P2 | L | Firma Authenticode para evitar SmartScreen |

---

<!-- auditoría: frontend -->
## PARTE — Auditoría frontend transversal y calidad — CashFlow POS (0.1.4)

## Resumen
React 19 + Vite 7 + Tauri 2, ~25k líneas TSX. Router con `React.lazy` por página, puertas en cascada (DbSetup→License→Auth→AppProvider→Layout). TS `strict` con `noUnused*`. CI (`.github/workflows/ci.yml`) corre tsc, vitest, build y clippy + cargo test con PostgreSQL. Hay ~40 ficheros vitest (casi todos utils/services/training) y 26 tests de integración Rust (~319 `#[test]`). Falta: tests de componentes/páginas, ErrorBoundary, accesibilidad de diálogos, partición de ficheros grandes.

## Riesgos
- **Alta** — Sin `ErrorBoundary` en toda la app (`src/routes/AppRouter.tsx`, `src/App.tsx`): un throw en render de cualquier página deja la ventana en blanco en un POS en tienda.
- **Media** — `Modal` sin `role="dialog"`, `aria-modal`, `aria-label`, trap/restauración de foco ni autofocus (`src/components/ui/Modal.tsx:17-28`); botón cierre "×" sin `aria-label` (l.24). Escape cierra incluso modales apilados.
- **Media** — `AppContext.tsx:68`: `key={currency-decimals}` remonta TODO el árbol al cambiar moneda (pierde estado de formularios); `value` del Provider se recrea cada render (l.67) → re-renders innecesarios.
- **Media** — Error de ajustes en `AppContext.tsx:46-54` usa estilos inline y sin `role="alert"`; no hay tema/estilo coherente y un fallo transitorio de BD bloquea toda la UI.
- **Media** — Ficheros monolíticos: `pages/Settings/Settings.tsx` (1106 líneas), `PurchasePanel.tsx` (851), `Suppliers.tsx` (812), `SalesHistory.tsx` (709), `BackupSettingsForm.tsx` (677). Difíciles de testear y revisar.
- **Media** — Cero tests de componentes/páginas: solo `training/render.test.tsx` renderiza React. Auth gates, Settings, Inventory, Debts sin cobertura de UI; CI no ejecuta e2e.
- **Media** — `vite.config.ts` sin sección `test` (entorno jsdom/coverage), sin `manualChunks`; recharts, jspdf, html2canvas, leaflet pesan mucho (solo lazy por ruta). Sin umbral de cobertura en CI.
- **Baja** — `styles/*.css`: sin `:focus-visible` ni `prefers-reduced-motion`/`prefers-color-scheme` (grep vacío); foco poco visible para uso con teclado.
- **Baja** — Rutas duplicadas/huérfanas en `AppRouter.tsx:48-58` (comentarios "Ventas" vacíos, `/stocktake` redirige pero la página `Stocktake` (638 líneas) sigue en el repo).
- **Baja** — `plural` duplicado (`DebtSummaryCards.tsx:16`, `utils/callPanel.ts:99`); CSS por componente con un `Debtdetail.css` vs `DebtDetail.tsx` (mayúsculas: rompe en Linux/CI).
- **Baja** — CHANGELOG: `[Sin publicar]` vacío y `0.1.4` "sin publicar todavía" con `package.json` ya en 0.1.4; README 364 líneas mezcla producto y desarrollo.
- **Baja** — `localStorage` disperso (tour, training, preferences, shortcuts, theme, developerMode) sin capa común ni versionado/validación del JSON.

## Oportunidades
- ErrorBoundary global + por ruta con botón "Reintentar" y registro a auditoría/log Tauri.
- Mejorar `Modal` (dialog semantics, focus trap, `aria-labelledby`) → mejora todos los formularios de golpe.
- Añadir `@testing-library/react` + jsdom y probar gates (Auth/License/DbSetup), Settings y formularios críticos; coverage con umbral.
- Separar Settings y PurchasePanel en subcomponentes/hook por sección.
- Capa `storage.ts` tipada para localStorage; `useMemo` del contexto; evitar remount por moneda.
- Estilos: focus-visible, reduced-motion, contraste revisado en `theme.css`.
- Ya fuerte: lazy routes, `strict`, Suspense accesible (`role="status"`), CI sólido, tour/training con tests, 520 usos aria/role.

## Valoración
**7/10.** Base técnica sana (tipado estricto, code-splitting, CI con BD real, buena batería de tests de lógica y backend, onboarding con tour/training). Resta por falta de red de seguridad en UI (sin ErrorBoundary ni tests de componentes), accesibilidad del Modal compartido y ficheros demasiado grandes.

## Backlog propuesto
| Pri | Esf | Ítem |
|---|---|---|
| P0 | S | ErrorBoundary global y por ruta en `AppRouter.tsx` con reintento |
| P0 | S | Renombrar `Debtdetail.css`→`DebtDetail.css` (case-sensitive en Linux) y comprobar en CI |
| P1 | S | Modal accesible: role=dialog, aria-modal, aria-label cierre, foco, pila de Escape |
| P1 | S | Memoizar `value` de AppContext y evitar remount completo por moneda |
| P1 | M | Configurar vitest (jsdom, coverage, umbral) + RTL; tests de AuthGate/LicenseGate/DbSetupGate |
| P1 | M | Tests de UI para Settings, Inventory y Debts (flujos de guardado/error) |
| P1 | S | `:focus-visible`, `prefers-reduced-motion` en styles |
| P2 | L | Dividir Settings.tsx, PurchasePanel, Suppliers, SalesHistory, BackupSettingsForm |
| P2 | S | `manualChunks` para recharts/jspdf/leaflet y medir bundle |
| P2 | M | Capa `storage.ts` tipada/versionada para localStorage |
| P2 | S | Eliminar rutas/páginas muertas (Stocktake) y helpers duplicados (`plural`) |
| P2 | S | Alinear CHANGELOG/README (versión 0.1.4, separar guía de desarrollo) |
| P2 | L | e2e (Playwright/tauri-driver) de flujos clave: importar jornada, anular venta, backup |
