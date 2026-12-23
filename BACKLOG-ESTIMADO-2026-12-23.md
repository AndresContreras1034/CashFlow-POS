# Backlog completo estimado — 2026-12-23

**Cómo leer las estimaciones.** Son horas de trabajo de agente (reloj), calibradas con lo de esta noche: un cambio mediano de interfaz tardó unos 15 a 50 minutos y uno con dinero y base de datos 45 a 60 minutos, y las pruebas Rust pesadas esperan turno porque solo corre una a la vez. **Son aproximadas**: la mayor incertidumbre está en lo marcado con ⚠. Tamaños: S ≤ 45 min · M 1–1,5 h · L 2–3 h · XL 4 h o más. «Tuyo» = solo tú puedes hacerlo. Nada de esto está empezado.

## A. Lo que pediste hoy (§12–§15)
| # | Ítem | Tam. | Horas | Notas |
|---|---|---|---|---|
| U-04 | Código de presentación para el celular automático e incremental | S | 0,75 | sin dinero; revisar el contrato del inventario |
| U-02 | Vínculo producto↔proveedor + «Nueva compra» solo con productos de ese proveedor (migración 081) | L | 2,5 | toca compras y costos: pruebas exhaustivas |
| U-03 | Importar proveedores y vincular productos por lotes (CSV, vista previa) | M | 1,5 | va con U-02 |
| U-01 | «Nueva compra» también desde Inventario (mismo flujo) | M | 1 | tras U-02 |
| F-02 | Botón ✕ para quitar un producto de la compra | S | 0,5 | mismo formulario que U-01 |
| U-05 | Celular siempre vende media unidad | S ⚠ XL | 0,75 si es media caja · 6 si es medio producto suelto | ⚠ necesita tu respuesta; con decimales cambia migraciones, JSON, nómina e IVA |
| F-01 | Fusionar Deudas + Fiados en la página «Cuentas» con pestañas | M | 1,25 | redirecciones, atajos, tour, capacitación |
| I-01 | Tarjetas «Stock bajo» y «Agotado» pulsables (celular) | S | 0,75 | |
| I-02 | Inventario del celular por producto, sin «Variante única/Mínimo» | M | 1,25 | |
| I-04 | Auditoría de «inactivo» (solo lectura) | S | 0,75 | |
| I-05 | Propuesta de funciones de inventario (solo lectura) y luego construirlas | S + XL | 0,75 + a priorizar | las 10 ideas semilla suman ~10 h si se hicieran todas |
| F-03 | Dos agentes de diseño/QoE con simulación JSON (admin; trabajador+entregador; 5 × 7 días × 50 negocios) | M | 2 (en paralelo, ~1 h reloj) | solo lectura; luego los hallazgos generan ítems |
| **Subtotal A** | | | **≈ 12 h** (≈ 17 h si «media unidad» es medio producto) | |

## B. Lo que quedaba del backlog anterior (§1–§11)
| Ítem | Tam. | Horas | Notas |
|---|---|---|---|
| Rendimiento del relé y envío (R-06, R-08…R-13, R-17, R-18: renumerar migración 061, lotes, etc.) | L | 4 | R-06 solo si hay más vendedores |
| H-12, H-14, H-15, H-17, H-19, H-20 (integridad del viaje restante) | M–L | 3 | H-12 necesita tu decisión |
| Seguimientos de M5/M6: fixtures de agenda desfasadas, jornada parcial por rechazo de fiado/abono, avisar abonos pendientes al celular | M | 1,5 | |
| Tarjetas de estado: distinguir «error» de «0» y backend que falta (capacidades, almacenamiento del relé, `snapshot_seq`) | M | 1,5 | toca Rust |
| Panel del recorredor | M ⚠ | 2 | falta tu alcance |
| Compartir por WhatsApp nativo (`share_file`) | M | 1,5 | Android; hay que probar en celular |
| M4: no bajar el fiado por debajo de lo abonado; contador de retenidos | S | 1 | |
| `strip/lto` en Cargo.toml (APK más chico) | S | 0,5 | toca el `Cargo.toml` que hoy tienes modificado |
| Tests de componentes (jsdom, testing-library, pruebas de clic/teclado) en PC y celular | L | 3,5 | deuda técnica |
| Seguridad B-xx (roles, autorización, bloqueo, CSP, auditoría de dependencias) | XL | 16 o más | por partes; B-01 roles exige decisiones tuyas |
| Documentos: README, CHANGELOG, índice, manuales PDF, `PRUEBA-PILOTO` | M | 2 | |
| Limpieza y archivado de ramas viejas y worktrees | S | 0,75 | después de que tú des por buena la integración |
| **Subtotal B** | | **≈ 37 h** | |

## C. Ideas nuevas (§6, de menor a mayor valor sin verificar)
| Idea | Tam. | Horas |
|---|---|---|
| Conciliación diaria automática (resumen del celular vs importado) | L | 2,5 |
| Registro de eventos de sincronización, legible y exportable | M | 1,5 |
| Modo «ensayo» de importación del PC | L | 3 |
| Prueba de contrato compartida en CI | M | 1,5 |
| Versión mínima compatible con mensaje claro | M | 1,5 |
| Telemetría local de rendimiento | M | 1,5 |
| Panel de salud del relé (lado PC ya parcial) | M | 1,25 |
| Asistente de primer día con un cliente real | L | 2,5 |
| QR de vinculación y huella visible | M | 1,25 |
| **Subtotal C** | | **≈ 17 h** |

## D. Lo que solo puedes hacer tú (👤), estimado en tu tiempo
| Qué | Tiempo aprox. |
|---|---|
| Probar el APK y el PC en pantalla real con `GUIA-PRUEBAS-MANUALES` (un día completo con Drive y relé) | 1 día |
| Respaldo de la base antes de abrir la versión nueva; respaldo de claves | 30 min |
| Decisiones de dinero M1/M2/M3/M4/M6, nómina por ediciones, H-12, R-04 | 1 h |
| Revisión de seguridad del relé 1.3, migración D1 `0004` y despliegue; borrar `OFFICE_BOOTSTRAP_CODE`; confirmar `DATABASE_URL` | 1 h |
| Release del PC (ensayo en equipo de prueba, etiqueta, `latest.json`), instalación en la distribuidora | 0,5–1 día |
| Restauración real de respaldo; Authenticode | 0,5 día |
| Responder las dudas de §12–§15 (media unidad, nombre de «Cuentas», varios proveedores por producto…) | 20 min |

## Totales y lectura honesta
- **A (lo de hoy): ≈ 12 h** de agente. Con paralelismo (los de interfaz sin camión van a la vez, los de Rust hacen cola) son **≈ 6 a 8 h de reloj**.
- **B: ≈ 37 h**, de las cuales ~16 son seguridad B-xx, que se hace por partes y no cabe «de una».
- **C: ≈ 17 h**, opcional.
- **Total de agente ≈ 66 h**, ~4 a 5 jornadas de reloj trabajando como esta noche. Mi recomendación: **A completo primero**, luego lo de B que baja riesgo (viaje, tarjetas de estado, tests de componentes) y dejar C para cuando haya usuarios reales.
- Los números no incluyen tu tiempo ni las repeticiones por fallos de prueba. Lo que más puede moverlos: **U-05 si es medio producto suelto**, la seguridad B-xx y cualquier hallazgo grave de las pruebas en pantalla real.
