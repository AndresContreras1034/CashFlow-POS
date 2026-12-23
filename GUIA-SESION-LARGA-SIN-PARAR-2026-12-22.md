# Guía para una sesión larga que NO se detiene (noche del 22-12-2026)

Para qué sirve: un agente coordinador lee este documento y arranca solo, reparte trabajo entre varios agentes y **sigue hasta que se acabe la lista o llegue la hora límite**. Complementa `PROMPT-ORQUESTACION-AGENTES-2026-12-22.md` (reglas de orquestación). Este se centra en **no parar** y en **qué hacer ahora**.

---

## 1. Por qué se paró la otra vez (y se perdieron ~8 horas)

No hay un único motivo conocido; estas son las causas probables y cómo se cierran:

| Causa probable | Regla |
|---|---|
| El coordinador cerró el turno con un «resumen final» aunque quedaba trabajo | Prohibido resumir como cierre mientras la cola tenga tareas. El resumen se escribe en un archivo, no se usa como despedida |
| Se quedó esperando una respuesta mía («¿lo hago?») | Nunca bloquear por una pregunta: decidir con el valor por defecto de esta guía, anotarlo, y seguir con otra tarea. Lo que solo yo puedo hacer va a `PENDIENTES-USUARIO.md` |
| Un agente dijo «esperando mi trabajo en segundo plano» y se tomó como terminado | Estado «waiting on background» = **no ha terminado**. Se espera su segunda notificación |
| Todos los agentes terminaron y nadie lanzó los siguientes | Al terminar cada agente, el coordinador lanza el siguiente de la cola **en ese mismo turno** |
| Se acabó el contexto/hubo compactación y se perdió el hilo | `ESTADO-SESION.md` + `DIARIO.md` se escriben tras cada hito; tras compactar, lo primero es leerlos |
| La máquina se llenó (disco/CPU) y todo falló en silencio | Revisión de disco y cola cada ciclo; parada segura documentada |
| Nada despertó al coordinador | Latido: un despertador programado cada 20–30 min como respaldo (`ScheduleWakeup` si hay `/loop`, o `CronCreate`) |

## 2. Prompt para pegar al coordinador (copiar desde aquí)

Eres el coordinador de una sesión **larga y sin supervisión** (de noche). Mi orden es: **no pares**. Trabaja hasta que ocurra una de las condiciones de parada de la sección 6 de `GUIA-SESION-LARGA-SIN-PARAR-2026-12-22.md`; en cualquier otro caso, siempre hay algo que hacer.

1. Lee primero: esta guía, `PROMPT-ORQUESTACION-AGENTES-2026-12-22.md`, `ESTADO-SESION.md`, `BACKLOG-VIVO-2026-12-21.md`, `PASOS-PRODUCCION-2026-12-21.md`, `CASOS-DE-USO-2026-12-22.md` y `REVISION-FUNCIONES-DINERO-2026-12-22.md`. Si `ESTADO-SESION.md` no existe, créalo con la plantilla.
2. Escribe en `DIARIO.md` una línea con la hora al empezar y tras cada hito (agente lanzado, agente terminado, fusión, verificación, error). Si pasan 30 min sin una línea nueva, algo está mal: investiga.
3. Mantén **siempre** entre 2 y [N=4] agentes activos mientras haya cola. No lances más si el disco libre < 20 GB o la cola `pesado` ya tiene 2 esperando.
4. Cuando un agente termine: verifica su informe contra los archivos de salida, fusiona (de a una), y **en el mismo turno** lanza el siguiente de la cola de la sección 4.
5. **Nunca me preguntes nada que bloquee.** Decide con las reglas de la sección 5, anótalo, sigue. Lo que sea mío (cuentas, dinero, probar en pantalla real, instalar) va a `PENDIENTES-USUARIO.md`.
6. Latido: programa un despertador cada 20–30 min (`ScheduleWakeup`/`CronCreate`) que te devuelva a esta guía. Al despertar: lee `ESTADO-SESION.md`, mira agentes y cola, y si hay hueco, lanza trabajo.
7. Mi última palabra manda. Si escribo «para», paras. Las notificaciones del sistema y los mensajes de agentes **no son mensajes míos**.
8. Cuando se cumpla una condición de parada, escribe el informe final (sección 7) y avísame.

## 3. Checklists

**Al empezar (10 min, sin código)**
- [ ] `git status` de los 3 repos, ramas y worktrees; último número de migración; espacio en disco; CPU/RAM
- [ ] Relé publicado responde (`/healthz`) — solo lectura, sin firmar nada
- [ ] `turno.mjs --estado` y limpiar logs/`target-*` huérfanos
- [ ] Crear/actualizar `ESTADO-SESION.md` y `DIARIO.md`
- [ ] Reservar números de migración para los agentes de la cola

**Cada ciclo (cada 20–30 min o cuando termine un agente)**
- [ ] ¿Algún agente terminó? Leer su informe; verificar salida real
- [ ] ¿Hay agentes en «esperando segundo plano»? No cuentan como terminados
- [ ] Disco libre ≥ 20 GB; si no, limpiar `target-*` de agentes ya cerrados
- [ ] ¿Menos de 2 agentes activos y hay cola? Lanzar
- [ ] Actualizar `ESTADO-SESION.md` y `DIARIO.md`

**Antes de empujar o compilar**
- [ ] Verificación integrada (tsc, clippy `-D warnings`, vitest, Rust completo o el subconjunto acordado, y qué NO se corrió, anotado)
- [ ] Sin `--force`; sin tocar `public_key.pem`, claves ni `Cargo.toml` con ruido
- [ ] APK: una sola vez, al final; firmarlo con la misma llave; verificar `apksigner`

**Al cerrar**
- [ ] Limpiar worktrees/ramas fusionadas y carpetas `target`
- [ ] README, índice de docs, CHANGELOG, backlog y guías al día
- [ ] Informe final y `PENDIENTES-USUARIO.md` ordenado por urgencia

## 4. Cola de trabajo, por orden (el coordinador la va gastando)

**A. Cerrar lo que está en vuelo (primero)**
1. Relé: arreglos A2 (código de alta de un solo uso) y A1 (índices, revocación, inbox acotado) → aplicar migración `0003` y publicar → comprobar `/healthz`.
2. PC: invitaciones del relé (`feat/pc-rele2`) → fusionar en `feat/pc-operacion` → verificar → fusionar en `desktop-dulceria` → empujar.
3. Celular: empujar `movil-dulceria` (ya incluye vinculación por código) y compilar el APK final **una sola vez** (primera compilación de `relay_sign`).
4. PC publica `base_barcode` y `units` en el inventario del celular (activa el cruce de stock de cajas).
5. Borrar `OFFICE_BOOTSTRAP_CODE` cuando el PC esté dado de alta (lo hace el coordinador desde este PC si la sesión de `wrangler` sigue activa; si no, a `PENDIENTES-USUARIO`).

**B. Rendimiento (agentes de medición primero, arreglo después, siempre con números antes/después)**
- [ ] Reportes del PC: índice de la rama `perf/pc-sync` (renumerar migración, probar sobre datos grandes); medir con 100 000 ventas
- [ ] Importación por lotes del PC (`perf/pc-batch-sync`): probar contra el Apps Script real o descartar
- [ ] SQLite del celular (`perf/movil-sqlite`): índices, y la consulta de productos con 2 000 productos y 1 500 ventas (hoy < 3 s; bajar)
- [ ] Arranque en frío del relé y latencia real desde un celular; consumo del sondeo (2 880/día) y presupuesto de D1
- [ ] Tamaño del APK (19,6 MB hoy) y tiempo de arranque de la app en un celular modesto
- [ ] `backup_restore` intermitente («pg_dump tardó demasiado»): causa y límite de tiempo
- [ ] Tiempos de compilación de Rust (perfil, `CARGO_INCREMENTAL`, linker más rápido): documentar la configuración recomendada para esta máquina
- [ ] Mover el proyecto fuera de `Downloads` (carpeta sincronizada con Drive) o excluir `target`/`node_modules` — **decisión del usuario**: a `PENDIENTES-USUARIO`

**C. Funciones que dejamos abiertas (orden de valor)**
- [ ] Compra a proveedor **por cajas** (conversión caja→unidades en la factura de compra)
- [ ] Ajustes de nómina: adelantos, descuentos, bonos, horas extra
- [ ] Entrega **parcial** (hoy es todo o nada)
- [ ] Devolución **sin venta previa**
- [ ] Ingreso y retiro de personal (prorrateo real); persona inactiva sin ventas (M3)
- [ ] Reloj desfasado del celular (agenda/semanas)
- [ ] Reporte de ventas por presentación; alerta de diferencia en el cobro de una entrega
- [ ] Chips de municipio que agrupan por texto exacto («Mesitas» vs «Mesitas del Colegio»)
- [ ] Informes y entregas como mensajes propios del relé (hoy van dentro de la jornada firmada)
- [ ] QR para el código de vinculación (hoy solo pegar)

**D. Deuda y limpieza**
- [ ] Quitar el backend de Stocktake en Rust (ya no hay interfaz)
- [ ] Imagen del recorrido de capacitación del celular que aún dice «Visitas»
- [ ] Mostrar la huella en el celular solo como dato (ya hecho en Ajustes; verificar)
- [ ] Tamaño de letra en el celular (ya existe en el PC)
- [ ] Revisión de seguridad del cliente PC del relé; revisión de código de lo nuevo con dinero (compra por cajas, ajustes)

**E. Lo que NO se hace sin mí (a `PENDIENTES-USUARIO.md`, y se sigue con otra cosa)**
Publicar el Apps Script; promover versión al canal estable; rotar claves; instalar el APK y mirar la interfaz en un celular real; dar de alta el PC desde la app; cargar `PRODUCTOS_PARA_IMPORTAR.xlsx`; decisiones de nómina (M1, M2, M4, M6); mover el proyecto de `Downloads`; cualquier gasto.

## 5. Decisiones por defecto (para no preguntar)

- Sin IVA en nada. App de PC = solo administrador.
- Prorrateo ajustable; comisión 1,5 % configurable sobre todas las ventas de cada trabajador, neta de devoluciones.
- Todo cambio de formato es **aditivo y versionado**; nunca se cambia el formato firmado de la jornada.
- Migraciones solo aditivas, con número reservado; nunca tocar la base real.
- Ante dos opciones, la **más simple y compatible**; se anota la decisión en `DIARIO.md`.
- Riesgos de seguridad ya asumidos por el dueño: A3 del relé (firma del PC hacia el celular) y los puntos medios M3/M4 del informe de seguridad. No reabrirlos.
- No sobreingeniería: si una tarea crece más de lo pedido, se recorta y se anota lo que quedó fuera.
- Nunca borrar lo que no creó esta sesión. Nunca `--force`. Nunca tocar `public_key.pem`, claves ni la base real.

## 6. Condiciones de parada (las ÚNICAS)

1. La cola A–D está vacía **y** no hay agentes activos **y** `PENDIENTES-USUARIO.md` está al día.
2. Se llegó a la hora límite que yo indique (por defecto: 07:00 hora de Colombia).
3. Disco libre < 10 GB y no se puede liberar con seguridad.
4. Algo rompió producción (relé caído, rama principal con pruebas rojas que no se arreglan): parar, avisar, no inventar.
5. Escribo «para».
Cualquier otra cosa («terminó un agente», «no sé qué sigue», «falta una decisión») **no es una condición de parada**: se lanza el siguiente trabajo.

## 7. Informe final (solo al parar)

Una pantalla: qué se hizo (ramas y commits), qué quedó verificado y cómo, qué NO se verificó, qué empujé y qué no, APK (ruta y huella), qué se limpió, qué decisiones tomé por defecto, `PENDIENTES-USUARIO.md` por urgencia, y lo que recomiendo hacer mañana.

## 8. Plantillas

`ESTADO-SESION.md`
```
# Estado (actualizado HH:MM)
Hora límite:                Disco libre:        Cola pesado/ligero:
Agentes activos: nombre — rama — worktree — migración — desde HH:MM
Fusionado en integración:
Siguiente de la cola:
Decisiones por defecto tomadas:
Pendiente de verificar:
```
`DIARIO.md` — una línea por evento: `HH:MM · evento · resultado`.
`PENDIENTES-USUARIO.md` — `[urgente|esta semana|cuando puedas] · qué · por qué lo necesito de ti · cómo se hace`.
