# Lo que solo tú puedes hacer (ordenado por urgencia)

Reordenado el 22-12 (~23:05): solo se agruparon por urgencia y se unieron las entradas repetidas; no se quitó ninguna. Copia del original: `PENDIENTES-USUARIO.md.bak-2026-12-22`. Guía de qué probar y cómo: `GUIA-PRUEBAS-MANUALES-2026-12-22.md`.

## [urgente]

[urgente] · NO instalar el APK nuevo en el celular de un vendedor hasta avisarte · el PC actual rechaza toda jornada con venta fiada y descarta ediciones (auditoría H-01/H-02); el lado PC (P0-P3) y la detección de capacidades aún no están integrados · te aviso cuando esté verde (a las 23:05 P0 sigue sin commit; las ediciones del PC, P3, no existen)

[urgente] · Borrar el código secreto de alta del relé · sigue en el Worker; solo seguro tras dar de alta el PC · `npx wrangler secret delete OFFICE_BOOTSTRAP_CODE`

## [esta semana]

[esta semana] · Probar en un Android real el inventario nuevo del celular (stock con tabla aplanada V7) · el disparador SQL que rehace la tabla no se pudo probar dentro del plugin SQL de Tauri, solo con node:sqlite · carga un inventario grande (2000+ productos), vende, y verifica que el stock sea correcto y no tarde (GUIA-PRUEBAS, A8)

[esta semana] · Probar el celular (feat/movil-ui): «Productos recibidos: N», panel de notificaciones, venta exige cliente · no hay pruebas de pantalla · instala el APK cuando exista (GUIA-PRUEBAS, A2, C2, D1)

[esta semana] · Ver en pantalla real los 4 tamaños de letra del PC (rama feat/pc-ui / feat/pc-integracion) · nada de esto se ha visto con ojos; el cambio px→rem fue masivo (74 archivos) · abre la app y prueba Normal/Grande/Muy grande; mira docs/BARRIDO-UI-2026-12-22.md (GUIA-PRUEBAS, C1)

[esta semana] · Decisiones de dinero M1, M2, M3, M4, M6 (ver BACKLOG-VIVO) · no se pueden decidir por ti

## [cuando puedas]

[cuando puedas] · Compartir PDF por WhatsApp en un teléfono real · el celular guarda el PDF y abre wa.me; el PDF hay que adjuntarlo a mano con el clip (WhatsApp no permite adjuntar por enlace) · probar en un Android; para adjuntarlo de un toque haría falta extender share_file en Rust/Kotlin (cambio nativo, APK nuevo): queda como mejora en el backlog

[cuando puedas] · Mover el proyecto fuera de Downloads (Drive lo sincroniza y retuvo ~110 GB) · decisión tuya

[cuando puedas] · Carpeta de datos huérfana C:\Users\AndresContreras\AppData\Local\Temp\cashflow-pg-ZqKfEf (el Postgres ya se detuvo) · puedo borrarla si me lo dices

## Nota de agrupación
- Las entradas «Probar el celular», «Probar en un Android real el inventario» y «Compartir PDF por WhatsApp» no se fusionaron porque piden pruebas distintas, pero las tres se hacen en el mismo celular de prueba: conviene una sola tanda.
- Sin duplicados exactos: no hubo entradas idénticas que unir.

## Decisiones nuevas (22-12, noche)
- [decisión] Cuadre de caja con «Pagado (sin método)»: por defecto NO entra a «efectivo esperado» y se muestra en línea aparte (docs/COBRO-SIMPLIFICADO-PC.md en feat/pc-p1, ya integrada). ¿Lo dejamos así? Cómo revertir está en ese documento.
- [decisión] Anular una venta devuelve en efectivo también lo «sin método» (void_sale). Revisar si debe ser así.
- [probar] Pantalla nueva «Entrada por proveedor» (Inventario) y selector de cajas en la compra: nada visto en pantalla real. Falta el alternador «costo por caja / por unidad» del diseño; tras confirmar la compra se abre el detalle de la factura.
- [revisión] Relé 1.3 (rama perf/rele-coalescer en rele-render, sin desplegar): `NONCE_ON_GET=0` debilita la anti-repetición de los GET de solo lectura (ventana ±120 s); queda DESACTIVADO por defecto y requiere tu revisión de seguridad antes de activar. Para desplegar: aplicar migración D1 0004 y luego el código.
- [decisión] Retención de mensajes `down` sin confirmar: hoy 60 días; la auditoría propone 14 (borraría el último inventario de un celular apagado más de 14 días).
- [probar] Feedback 2ª pasada del PC (spinner, resultado y sonido en nómina, fiados, deudas, clientes, entregas, equipo, informes, backup…): oír los sonidos y ver los spinners. Efecto lateral conocido: los avisos de error de carga también suenan. Si molesta, se limita a acciones del usuario.
- [probar] Barrido de interfaz del PC (feat/pc-ui2): ver en pantalla real con Pequeño/Normal/Grande/Muy grande, en ventana 1024×700, 1280×800 y 1920×1080. Prioridad: ventas del día, informes, deudas y fiados, inventario, nómina, compras, bandejas de ediciones y de informes de vendedores, modales. Decidir si poner ventana mínima 1024×700 (o 1100×720) en tauri.conf.json: no lo toqué.
- [decisión] H-18 cambió el comportamiento: una venta de un cliente `TDA:<id>` que NO existe en la base del PC ya no entra «sin cliente» en silencio; queda en «Ventas por resolver» (5 reintentos). Si tu despliegue tiene celulares con clientes que no están en el PC, esas ventas dejarán de entrar solas.
- [decisión] H-09: el PC ahora publica solo los últimos 120 días de `applied_shift_ids` más una marca `applied_before`. El celular aún no entiende la marca: riesgo solo si cierra una jornada de más de 120 días que el PC ya recibió. Diseño sin aprobar (la auditoría lo pedía).
- [decisión, dinero] Nómina (P4b, docs/NOMINA-AJUSTE-POR-EDICION.md): cuando se edita una venta de un período YA liquidado, la diferencia de comisión se registra como «ajuste por edición» y entra al PRIMER período abierto siguiente del vendedor (la liquidación cerrada nunca se reescribe; redondeo único; si la base queda negativa se recorta a 0 sin arrastrar el sobrante). Confírmalo o dime otra política. Sigue igual: anular una venta de un período liquidado NO devuelve comisión.
- [probar] Historial de ventas con etiquetas «Editada / Devolución / Arrepentimiento» y tarjeta «Cambios»; liquidación con columna «Ajustes por edición» (pantalla, CSV y PDF): nada visto en pantalla real.
- [decisión] Umbrales del semáforo «Estado de sincronización»: ciclo >15 min ámbar/>60 min rojo; inventario sin publicar >36 h; >2 días laborables sin jornada. Ajústalos si no te sirven. Faltan en backend (muestra «no disponible»): capacidades del PC, storage del relé, snapshot_seq en vivo.
- [relé] Para que tengan efecto el reemplazo de mensajes viejos y el % de almacenamiento hace falta desplegar el relé 1.3 (aplicar antes la migración D1 0004_ack_reason.sql). El coalescer (3 min) y 'solo celulares activos 14 d' ya funcionan con el relé 1.2.
- [auditoría de mocks, ver AUDITORIA-MOCKS-2026-12-23.md] Sin mocks activos en producción (0 críticos). Medios a decidir: (1) relé: `TEST_CLOCK` deja fijar la hora con `x-test-now` si alguien lo define; comprobar que NO está en wrangler.toml de producción; (2) relé en Render: sin `DATABASE_URL` arranca en memoria y olvida todo; confirmar que está definida; (3) PC: `CASHFLOW_SKIP_PREMIGRATION_BACKUP=1` omite el respaldo previo a migrar; no definirla; (4) el celular usa ajustes fijos (nombre «Mundo de Sabores», COP, IVA 0, categoría «General»): el celular no calcula IVA; confírmalo si algún negocio lo necesita; (5) tarjetas de estado muestran 0 si falla la lectura (no distinguen «error» de «cero»).
- [APK] Generado: APK-2026-12-23/CashFlowPOS-movil-62dd18f-release.apk (SHA-256 d58ddb219e52e624e4ec5baa9d811c78c562f8fb6a92bde535d1da5cfbff4b11), de feat/movil-integracion 62dd18f, firmado con tu llave (mismo certificado que el APK anterior, se instala encima). NO probado en un celular: pruébalo con GUIA-PRUEBAS-MANUALES antes de repartirlo. Usa R8, así que pruébalo completo.
- [limpieza] Quedan 47 worktrees `wt-*` y los logs `logs-*` en la carpeta del proyecto como evidencia; bórralos cuando des por buena la integración (`git worktree remove`), sin tocar `CashFlow-POS-ayer` ni `main`.
- [decisión, inventario] Auditoría de «inactivo» (AUDITORIA-INVENTARIO-INACTIVO-2026-12-23.md): (1) ¿apagar un producto apaga siempre sus variantes? (por defecto sí); (2) venta de un producto ya desactivado que llega de un celular con inventario viejo: se acepta con aviso (por defecto sí); (3) ¿reutilizar códigos de barras/SKU de inactivos?; (4) ¿importan los vencimientos (alerta por fecha o lotes)?; (5) ¿el conteo de inventario se hace en PC, celular o ambos?
- [limpieza] LIMPIEZA-2026-12-23.md y LEEME-ESTRUCTURA.md: decide si borras _ARCHIVO-LIMPIEZA-2026-12-23\dudosos (aa, capturas-ui-*, temporales) y qué hacer con los worktrees con rama sin fusionar (wt-movil-perf, wt-pc-batch, wt-pc-perf = ramas de rendimiento ya subidas) o con snap CRLF (wt-movil-feedback, wt-movil-m4).
- [decisión] Nombre de la página «Cuentas» (una constante CUENTAS_PAGE_NAME en src/utils/cuentas.ts; ver docs/CUENTAS-PAGINA-UNICA.md). Probar en pantalla real: enlaces desde Proveedores, tour y scroll anidado.
- [decisión] Regla de «stock bajo»: el celular ahora usa stock < mínimo (antes <=); el PC sigue con <=. ¿Unificar en la misma regla? (por defecto lo dejo así y se unifica a <= si prefieres: una línea en classifyStock).
- [decisión, dinero] ¿Se paga comisión sobre un fiado todavía no cobrado? (QOE-ADMIN: 5 decisiones del dueño en QOE-ADMIN-2026-12-23.md). Y confirma el volumen real de ventas por visita (el informe supone ~1 por visita).
