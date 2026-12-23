# Cambios — CashFlow POS, Rutas comerciales (PC)

Formato: [Keep a Changelog](https://keepachangelog.com/es-ES/1.1.0/). Versiones con
[versionado semántico](https://semver.org/lang/es/): MAYOR cuando una tienda tenga que hacer algo
a mano al actualizar, MENOR para funciones nuevas, PARCHE para correcciones. Las etiquetas son
`rutas-pc-vX.Y.Z` (ver `docs/PUBLICAR_VERSION.md`).

## [Sin publicar]

### 2026-12-23 (por área)
Todo está en la rama de integración `feat/pc-integracion` (PC) y `feat/movil-integracion` (celular), sin `push` ni APK. «Probado» significa pruebas automáticas, no visto en pantalla real. Las migraciones nuevas (072 en adelante, hasta la 081) **no se han aplicado a la base real** según el backlog: respaldar la base antes de abrir esta versión.

#### PC (`feat/pc-integracion`)
- **Cuentas:** una sola entrada del menú con las pestañas «Por cobrar · Fiados» y «Por pagar · Deudas» y dos totales («Me deben» / «Debo»). `/debts` y `/fiados` redirigen. Solo interfaz (`4d78437`; `docs/CUENTAS-PAGINA-UNICA.md`).
- **Proveedor ↔ producto (migración 081):** la compra a proveedor rechaza productos no vinculados al proveedor (transacción, sin efectos parciales); «Vincular un producto a este proveedor» desde la compra; ✕ «Quitar» en cada fila con «Deshacer»; importar proveedores desde texto/CSV (`proveedor,telefono,producto_codigo`) con vista previa, todo o nada e idempotente (`c98e4c4`, `62bd32c`, `c9df370`; `docs/PROVEEDOR-PRODUCTOS.md`).
- **Inventario → «Entrada por proveedor»:** segundo punto de entrada del mismo formulario de compra (`4cfbf7e`).
- **Presentaciones:** el código para el celular es automático (`PR{id}`, o `PR{id}-2`, `-3`… si colisiona); la casilla «Se vende» es lo único que decide el usuario; un código ya publicado no cambia (`7f8e0fa`). Sin migración.
- **Bandeja «Por hacer»:** página con insignias en el menú, acciones en lote en ediciones, ventas por resolver e informes de devolución, y atajos J/K/A/R; «Pedido hecho» pasa a «Registrar pedido» en Faltantes (`aea7ac4`, `69654ec`, `032c9c4`). El buscador de facturas del día (`f782ef2`) existe como componente pero **no está conectado** a la pantalla.
- **Estado de sincronización:** tarjeta con semáforo en Recepción de jornadas (`ed21e7a`; `docs/ESTADO-SINCRONIZACION.md`).
- **Nómina:** ajuste por edición de ventas de períodos ya liquidados, migración 080 (`fdaad7c`; `docs/NOMINA-AJUSTE-POR-EDICION.md`); historial de ventas con etiquetas Editada / Devolución / Arrepentimiento (`6dee319`).
- **Ventas del celular:** cobro simplificado «Pagado (sin método)» y fiado en detalle y ticket (`4d1cdaa`); devoluciones atribuidas a una venta (`77e352f`); recepción y aplicación de ediciones del celular (`3809f47`); capacidades y campos nuevos de jornada, migraciones 076/077 (`13deb27`).
- **Viaje e integridad** (`docs/CONTRATO-VIAJE-INTEGRIDAD.md`): un mensaje del relé que el PC no puede abrir ya no se confirma (H-03); resultados de entrega rechazados dejan rastro (H-05, migración 078); visitas únicas (H-06, migración 079); el inventario se republica tras cada movimiento de stock (H-07) y `snapshot_seq` nunca baja, tampoco al restaurar un respaldo (H-08); `applied_shift_ids` con ventana de 120 días y marca `applied_before` (H-09); cliente inexistente se reintenta con tope (H-18).
- **Tolerancia a APK anteriores:** texto libre saneado en vez de rechazar la venta, vencimiento inválido tolerado, línea excedida rechazada sola, informe sobre venta editada (D-01/02/03/06; `de2c2aa`). Pruebas de contrato cruzado con jornadas firmadas reales y de lotes de 346 ventas, y abono que llega antes que su fiado queda pendiente y se reintenta (`121ec63`, `99fdacf`).
- **Relé 1.3 (cliente PC):** publicación coalescida por celular y tipo (3 min), solo celulares activos, lectura de `storage_used_ratio`/`open_by_kind` de `/v1/status` y alertas al 70 % y 90 % (`484f164`, `d511aa4`, `aca79e3`; `docs/RELE-PUBLICACION-COALESCIDA.md`).
- **Interfaz:** anchos y tablas en `rem`, textos de gráficos que siguen el tamaño de letra, guardia de pruebas contra `px` grandes (`dec6016`, `5b81c90`, `8c915ff`); feedback (spinner, resultado y sonido) en nómina, cierre semanal, fiados, deudas, clientes, entregas, exportaciones e inventario (`34266db`…`bbf468d`).
- **Cantidades fraccionarias (solo núcleo numérico):** vectores y `quantity.rs` (`af23c23`). Aún sin migración ni efecto visible: no se pueden vender fracciones.

#### Celular (`feat/movil-integracion`)
- Fiados con abonos, cobro «Pagado/Fiado», editar ventas enviadas, devoluciones con venta y arrepentimiento, todo condicionado a las capacidades que declara el PC (`0ff8cd6`, V10).
- **Viaje:** el inventario viejo no pisa al nuevo (`feb48bc`); resultados de entrega rechazados y agenda sin pérdidas silenciosas (`7811cda`); envío agrupado (2 min) y jornadas grandes en lotes de ≤150 ventas con sufijo `-pN` (`aa8fa97`); una jornada rechazada por Drive no se reenvía en cada arranque (`56c6b40`); toda jornada anterior a `applied_before` se da por aplicada (`d2d241f`).
- **Experiencia del vendedor:** deuda visible por negocio y «Cobrar abono» desde la venta (`b081835`), repetir el último pedido (`beeb987`), «Mi día» y marca de envío por venta (`e278d45`), orden de ruta y «Siguiente negocio» (`c4680a5`), motivo de «sin venta» en un toque (`afabd82`), «Seguir en esta tienda» (`7c20af5`) y fricciones triviales (`fcb8143`).
- **Inventario:** lista por producto y tarjetas «Stock bajo» / «Agotado» pulsables (`b5f3b7a`); tarjeta de estado de sincronización (`509ebff`).
- **Fraccionadas (preparación):** núcleo numérico, migración SQLite V11 con stock en milésimas y lectura de la capacidad `fractionalSales` (`0c14816`, `81d1f01`, `ace962f`).

#### Relé 1.3 (solo en la rama `perf/rele-coalescer`; **no desplegado**)
- `26adf7a`: reemplazo de mensajes `down`, `/v1/status` con almacenamiento, inbox acotado y presupuesto multivendedor. Su commit es del 22-12; requiere revisión de seguridad antes de desplegar. El cliente PC tiene pruebas con respuestas de `/v1/status` 1.2 y 1.3.

### Acumulado anterior (sin fecha)
#### Agregado
- Compras a proveedores: solo se pueden comprar productos **vinculados** al proveedor (el servidor rechaza, con un mensaje claro, una compra con un producto no vinculado; las compras ya hechas no cambian). «Entrada por proveedor»/«Nueva compra» ofrecen solo los productos de ese proveedor y un botón «Vincular un producto a este proveedor»; cada fila de la compra tiene ✕ «Quitar» (confirmación breve si ya tiene cantidad o costo, y «Deshacer»). Proveedores → «Importar proveedores» (texto pegado o CSV `proveedor,telefono,producto_codigo`, vista previa, todo o nada, idempotente) y «Asignar productos» en la ficha. Migración 081 aditiva (rellena los vínculos con lo ya facturado). Detalle en `docs/PROVEEDOR-PRODUCTOS.md`.
- Relé → vincular celulares con un código: en Ajustes → Sincronización, «Crear código de vinculación» por trabajador (`CFP1.…`, 7 días, 3 celulares) deja al celular vinculado y activo solo, aunque el PC esté apagado, sin «Aceptar este celular»; el PC reconoce al celular, lo audita, le publica su configuración y agenda, e importa sus jornadas firmadas al volver. Con el relé registrado el transporte pasa a «Ambos» (dirección del relé precargada), con alertas claras (relé caído desde cuándo, cuota al 70 %, base reiniciada, ventas sin importar, invitación por caducar, celular vinculado) y el cifrado usa el paquete estándar `chacha20poly1305`. Migración 071 aditiva.
- Ajustes → Sincronización: segundo transporte «Relé en internet» junto a Google Drive (Drive sigue siendo el predeterminado; se elige Drive, relé o ambos). El PC se registra una vez con el código de arranque (clave Ed25519 solo en el Administrador de credenciales), firma sus peticiones según el contrato, sondea cada 30 s con retroceso y tope diario de 2 880 sondeos, trae las jornadas por el mismo escáner/importador (sin duplicar si llegan por Drive y por el relé) y las confirma solo tras importarlas, publica agenda/configuración/inventario a cada celular (cifrado si el celular tiene clave), emite códigos de alta de un solo uso, revoca celulares, rota claves y avisa si el relé perdió datos, está en memoria, caduca, no responde o llega al 70 % de la cuota. Migración 070 aditiva.
- Clientes: el municipio de una tienda se elige de una lista (Bogotá, Girardot, Melgar, Tocaima, Apulo, La Mesa, Tena, Mesitas del Colegio, San Antonio del Tequendama y vecinos sugeridos) en lugar de escribirlo; por defecto el último usado o Bogotá, «Otro…» para añadir uno, y «Unificar municipios» con vista previa para las direcciones antiguas. Sin migración: el municipio sigue al final de la dirección (texto, compatible con el celular).
- Inventario → ficha del producto → Presentaciones (opcional): caja, media caja, un cuarto, paquete u otra, con las unidades que contiene y su precio calculado por regla (proporcional a la unidad, a la caja con ajuste en % y redondeo, o manual) con vista previa y «Recalcular precios». El stock sigue en unidades: una venta de la presentación descuenta cantidad × unidades, una sola vez. Las presentaciones con código se envían al celular como productos y sus ventas se importan sin cambiar el formato de jornadas v1; un producto sin presentaciones funciona igual que antes. Sin IVA. Migración 066 aditiva.
- Devoluciones → Informes de vendedores: los informes de devolución que el vendedor levanta desde el celular llegan dentro de su jornada firmada (campo opcional `returnReports`, cubierto por la firma; jornadas sin el campo se importan igual). Lista con filtros por estado, vendedor, tienda y fechas, contador de pendientes, detalle, «Marcar atendido», «Descartar» con nota y «Crear devolución desde este informe» (precarga como sugerencia; el administrador elige la venta y las cantidades). Un informe inválido no frena la jornada: queda como rechazado con su motivo. Reimportar no duplica. Migración 067 aditiva y lección de capacitación.
- Entregas → Agenda: agenda semanal por trabajador (lunes a domingo) con visitas a tiendas (una tienda puede ir en varios días), pendientes de texto, entregas derivadas de las rutas por día y de las ventas programadas, orden con ↑ ↓ o arrastrando y copia de un día a otro. Se publica al celular por Drive como `agenda.json` junto a la configuración del trabajador, y un entregador se vincula a un trabajador para recibirla. Los resultados de entrega que manda el celular (`deliveryResults`: entregada, no entregada con motivo, cobrado) se guardan sin tocar ventas ni inventario y se ven en «Entregas de la semana». Migración 068 aditiva. Detalle del formato en `docs/AGENDA-TRABAJADORES.md`.
- Entregas (nueva sección): entregadores (alta, edición, activar/desactivar), rutas de entrega por día de la semana con entregador y tiendas en orden, día y ruta de entrega en las ventas (sin cambiar sus cifras) y vista «Entregas de la semana» con totales por día, ruta y entregador. Migración 061 aditiva.
- Devoluciones: nueva pantalla para devolver productos de una venta (por ruta/entregador, motivo y destino «vuelve al stock» o «merma»), con valor calculado con el mismo descuento e IVA de la venta, lista con filtros y totales, exportación a CSV y PDF, anulación controlada y función `devoluciones_del_periodo` para que la nómina descuente devoluciones. Migración 063.
- Proveedores → Facturas de compra: registra una compra desde cero (proveedor, fecha, factura, productos con cantidad y costo). Sube el stock con su movimiento de inventario, actualiza el costo por promedio ponderado, crea la deuda con el proveedor si queda pendiente, tiene historial por proveedor y anulación que solo revierte el stock si no queda negativo. Incluye migración 062 y lección de capacitación.
- Trabajadores → Cierre semanal: tabla por día (lunes a domingo) por vendedor o de todo el equipo, con total, comparación con la semana anterior, avisos de jornadas por importar o pendientes, y exportación a PDF y CSV (Excel). Solo lectura.
- Trabajadores → Pago al personal: sueldo base más comisión (1,5 % por defecto, configurable por persona) sobre las ventas entregadas y no anuladas del período semanal, quincenal o mensual, con avisos de datos parciales, liquidación cerrada que no cambia si luego se modifica el porcentaje, historial de pagos y exportación a PDF y CSV. Nada viene precargado: el sueldo y la comisión se definen en pantalla.
- Pago al personal → Condiciones de pago: el prorrateo del sueldo es ajustable (días comerciales por semana, quincena y mes, 7/15/30 por defecto, o días reales del calendario) con vista previa en pantalla; cada liquidación cerrada guarda el método y los días que usó. Migración 065.
- Pago al personal: la comisión descuenta las devoluciones confirmadas de las ventas que hizo cada persona (devolución → venta → trabajador) y el cálculo avisa, con la cifra, de las ventas del período que no tienen trabajador asignado.
- Devoluciones: la ruta y el entregador se eligen de los registros reales de Entregas, con llaves foráneas en la base (migración 065); un id inexistente se rechaza.

#### Corregido
- Revisión de funciones con dinero: la nómina descuenta las devoluciones por el momento en que se registran (no por la fecha elegida, que podía caer en un período ya cerrado); las unidades y el tipo de una presentación ya vendida o enviada a los celulares no se pueden cambiar y la importación avisa si difieren de ventas anteriores; el código de una variante no puede coincidir con el de una presentación; el nombre de un entregador de hasta 120 caracteres ya no rompe la devolución. Migración 069 aditiva.

#### Cambiado
- Sin IVA en la app: se quitaron la opción «total sin IVA» de la comisión y las columnas e importes de IVA de Devoluciones (pantalla, CSV y PDF). Los datos ya guardados se conservan.
- Devoluciones: `route_id` y `deliverer_id` pasan de UUID a entero (los de Entregas, migración 061); no había valores reales porque las listas estaban vacías.

## [0.1.4] — sin publicar todavía (candidata: etiqueta rutas-pc-v0.1.4)
### Agregado
- Trabajadores, tiendas, asignaciones, ausencias y jornadas con datos reales guardados en PostgreSQL, sin datos de demostración.
- Ventas recibidas por vendedor en Reportes, y registro en Auditoría de altas, cambios y asignaciones de trabajadores.
- Ajustes → Ticket: nombre de la impresora de tickets.
- Trabajadores → Equipo: archivo de configuración para el celular de cada vendedor, y aviso de IDs casi iguales al recibir jornadas.
- Trabajadores → Ventas por resolver: reintentar sin volver a cargar el archivo, o descartar con motivo.
- Manual de usuario del PC, también en PDF.

### Cambiado
- El PC ya no vende ni lleva caja, turnos ni arqueos: las ventas llegan de las jornadas del celular. El historial conserva anular, reimprimir y factura.

### Corregido
- La factura PDF muestra la dirección de Ajustes → Negocio en lugar de «—».
- Las ventas de jornadas entran aunque no haya existencias (quedan en negativo, con aviso). Las demás salidas no cambian.
- Una venta que llega dos veces porque el celular restauró un respaldo y volvió a cerrar ya no se duplica.
- Las confirmaciones de Backups esperan la respuesta: antes, cancelar no detenía la acción.
- Un celular revocado se puede volver a vincular.
- La recepción de jornadas ya no marca «Con errores» una venta con descuento en una línea (usa la misma regla que al guardarla).
- Las jornadas importadas antes de esta versión aparecen en el panel con el nombre real del trabajador.

### Seguridad
- `plist` actualizado: corrige dos avisos graves de `quick-xml`.

### Rendimiento
- Importar jornadas grandes es más rápido y ya no agota la tabla de candados de PostgreSQL.

### Agregado
- Inventario → **Faltantes**: vista del stock negativo como deuda que crece (desde cuándo, tendencia semanal, lo ya pedido, cantidad recomendada) y botón **Pedido hecho**, que registra el pedido sin subir el stock.

### Agregado
- Antes de aplicar migraciones pendientes sobre una base existente, la app hace un backup (`cashflow_premigracion_v<última>_<fecha>.dump`, se conservan los 5 últimos). Si ese backup falla, no se migra. Emergencia: variable `CASHFLOW_SKIP_PREMIGRATION_BACKUP=1`.
- Restauración de prueba semanal: la app restaura el último backup en una base temporal, comprueba que se lee y la borra. Si falla, aparece un aviso (se reintenta al día siguiente) y queda en Auditoría.
- `scripts/respaldar-claves.mjs`: respalda en un solo archivo cifrado con contraseña las claves de licencias y del actualizador (ver `docs/RESPALDO-CLAVES.md`).
- Entradas y salidas manuales de stock con clave de operación: un doble clic o un reintento no se aplica dos veces.

### Cambiado
- Al activar la sincronización con Drive se exige firma en las jornadas. En equipos que ya usan Drive, la migración 056 lo activa (se puede desactivar en Trabajadores → Drive).
- Mover archivos en la carpeta de Drive es atómico (se copia a un temporal, se verifica y se renombra) y se rechazan enlaces simbólicos o junctions dentro de la carpeta.

### Sincronización con Drive: conexión directa
- El PC habla con Drive por internet a través del Apps Script (transporte HTTPS `remote.rs`, con validación de rutas, comprobación SHA-256 al mover archivos y dos reintentos ante cortes breves). Ya no necesita «Google Drive para escritorio» ni carpeta local.
- La clave del PC (`ADMIN_KEY`) se guarda solo en el Administrador de credenciales de Windows; la dirección del script, en la base. El panel muestra «Clave guardada» y tiene el botón **Sincronizar ahora**.
- El PC revisa Drive cada 30 s: el escáner detecta y deja en espera cada archivo (no importa nada por sí mismo) y la aplicación abierta guarda sola, en el siguiente chequeo, las jornadas de celulares reconocidos del equipo. Un celular desconocido, revocado o con otra clave no se guarda: pide «Aceptar este celular» o queda para «Traer de Drive», que abre «Revisa antes de agregar» y exige pulsar **Agregar**. Inventario, productos, tiendas y clientes se publican a los celulares a los pocos segundos de un cambio.
- Un celular que llega con otra clave que la ya vinculada no se acepta solo: pide «Aceptar este celular».
- Reportes, Inventario e Historial de ventas se actualizan solos cuando llegan ventas del celular.
- Una tienda creada en el celular queda en la ruta del vendedor que la creó (si el administrador ya la asignó a otro, no se mueve).
- El resumen del turno en Trabajadores une las visitas repetidas de una misma tienda y muestra tiendas visitadas, tiempo entre tiendas y ruta cumplida con las tiendas asignadas.
- **Al actualizar:** si la instalación anterior usaba carpeta local de Drive, hay que configurar la URL del script y la clave del PC en Trabajadores → Drive después de actualizar (la carpeta local se elimina).

### Migraciones nuevas
- 052: stock negativo permitido por defecto. 053: ubicación de clientes. 054: se quitan las categorías por defecto.
- 055: clave de idempotencia en movimientos de inventario. 056: firma obligatoria si ya hay Drive. 057: resultados de la restauración de prueba. 058: publicación a Drive pendiente con reintento.
- 059: dirección del script de Drive (`remote_url`). 060: se elimina `root_dir` (Drive solo por conexión directa).

## [0.1.3] — 2026-12-13

### Corregido
- Clave pública de licencias: la del emisor actual. Las licencias firmadas con la clave anterior (la de la 0.1.2) dejan de servir.

## [0.1.2] — 2026-12-13

### Cambiado
- Pantallas de auditoría y proveedores renovadas.
- Clave pública nueva para las actualizaciones: un equipo instalado con una versión anterior debe reinstalarse una vez con este instalador.

### Corregido
- Jornadas del celular: ya se aceptan las ventas con IVA y las de tiendas de ruta; las anuladas no cuentan como error y los rechazos que se pueden reintentar quedan señalados.
- Clave pública de licencias: corresponde al emisor vigente.

### Seguridad
- Dependencias de Rust sin vulnerabilidades corregibles.

## [0.1.1] — 2026-12-13

### Agregado
- Inicio de sesión y usuarios; el backend rechaza todo comando sin sesión.
- Firma de jornadas del celular, celulares vinculados y revisión de precios contra el catálogo.
- Logs en archivo con rotación diaria y registro de cierres inesperados.
- Backup con la app cerrada (tarea programada de Windows) y descifrado manual de backups.
- Pantalla de conexión a la base de datos: ya no hace falta editar el `.env`.
- Actualizaciones firmadas con canal propio (`rutas-pc-estable`) y backup previo.
- CI con PostgreSQL y pruebas críticas (inicio de sesión, restauración, jornadas).
- Recuperación de acceso desde el equipo (`--recover-access`) y cierre de sesión tras 30 minutos sin actividad.
- Política de seguridad de contenido (CSP) activada.
- Copia de cada backup en una segunda carpeta (OneDrive, Google Drive, USB o red), verificada y con las 10 más recientes.

### Cambiado
- Mensajes claros con código (`JOR-…`) al importar jornadas.
- El PDF de facturas carga mucho más rápido (594 kB → 60 kB) y cada PDF pesa menos.

### Seguridad
- Dependencias de Rust al día según `cargo audit`: correo SMTP (lettre), lectura de Excel (calamine) y su zip, entre otras.

## [0.1.0]
- Primera versión entregada.
