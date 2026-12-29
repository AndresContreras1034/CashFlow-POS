# Qué queda — CashFlow POS (PC de escritorio + celular)

Fecha: 2026-12-29. Escrito por el coordinador de la sesión larga del 22 al 24-12, a partir de ESTADO-SESION, PENDIENTES-USUARIO, BACKLOG-GRANDE y el DIARIO. Lo marcado «sin verificar» no se ha visto en una pantalla ni en un celular real.

Ramas: `feat/pc-integracion` (= `desktop-dulceria`) y `feat/movil-integracion` (= `movil-dulceria`). Documentos más detallados: `docs/diseno/` (PC) y `docs/` (celular).

## 1. Ya hecho (no hay que rehacerlo)

**PC**
- Reportes de valor R1–R10 (pestaña «Decisiones del negocio») y rendimiento: tablas diarias 094/095/096 (3 años de ventas en ~17 ms, 12 meses en ~12 ms; medido por otro equipo, no por el coordinador).
- Respaldos: verificación, retención, prueba fuera de horario, tiempos, aviso en «Por hacer», copia previa a migrar (097, 098).
- Fiados: abiertos por venta, anular venta con fiado (ya no deja el fiado vivo), listas de Cuentas más cómodas.
- Capacidades: `rolePerDay` encendida (el PC publica el rol de cada día de cada trabajador). Apagadas por decisión: `deliveryDetail`, `appliedThrough`, `openCredit`, `fractionalSales`.
- Auditorías de escala, seguridad, dinero y errores silenciosos, con arreglos de lo claro (H1, H3, F1, O1).
- Guía de mantenimiento, README al día, lista de verificación para activar capacidades.
- Datos de prueba: 30 tiendas «Demo ·» para el trabajador Andres (script `seed_tiendas_andres`, rama `feat/pc-seed-tiendas-andres`; `--borrar` las quita).

**Celular**
- Rol por día (la interfaz se arma según el rol de hoy), entrega parcial, envío agrupado, inventario por producto con tarjetas, barrido visual px→rem, PDF por WhatsApp (el adjunto es manual).
- APK firmado `b81fe7c` (misma firma que el anterior, se instala encima) — **no probado en un celular**.

## 2. Decisiones que solo puede tomar el dueño

| # | Tema | Por defecto actual |
|---|------|--------------------|
| 1 | **Roles en el PC**: hoy cualquier usuario con sesión puede anular, ajustar, restaurar y crear usuarios. Importa si hay cajeros. | «Déjalo así» (sale del plan) |
| 2 | Comisión de nómina cuando se anula una venta ya liquidada (H5) y base con piso 0 sin arrastre (H6) | sin cambios |
| 3 | ¿Comisión sobre lo vendido o sobre lo cobrado (fiado sin cobrar)? ¿Anticipos y descuentos? | sin cambios |
| 4 | Los reportes de ventas ¿restan devoluciones? | NO (columna aparte) |
| 5 | Regla de «stock bajo»: celular `<` mínimo, PC `<=` | sin unificar |
| 6 | Inventario inactivo: ¿apagar producto apaga variantes?, ¿aceptar venta de un producto desactivado que llega de un celular viejo?, ¿reutilizar códigos de barras? | sí / sí / por decidir |
| 7 | Cuadre de caja con «Pagado sin método»: ¿entra al efectivo esperado? | NO, línea aparte |
| 8 | Retención de mensajes sin confirmar en el relé: 60 días vs 14 | 60 |
| 9 | Producción en el PC del cliente: ¿actualización automática o a mano con respaldo?, firma del APK de entrega (obliga a desinstalar), quién guarda las claves | a mano |
| 10 | Venta fraccionada: encender (F-13) solo tras alinear el estimado de devolución del celular (0,25 sin descuento global: 77.800 vs 76.000 real) | apagada |

## 3. Lo que solo el dueño puede hacer

1. **GitHub Actions en rojo no es código**: facturación («recent account payments have failed or your spending limit needs to be increased»). Revisar Settings → Billing.
2. **Copia de la clave de cifrado de los respaldos**: vive solo en el Administrador de credenciales de Windows. Si se pierde el PC, los `.enc` no se recuperan. Riesgo alto.
3. Borrar el secreto `OFFICE_BOOTSTRAP_CODE` del relé tras dar de alta el PC.
4. Probar el APK en un celular real: instalar encima, rol por día (asignar a alguien de entregador hoy y ver su pantalla), entrega parcial, envío agrupado, inventario con 2000+ productos, vincular y sincronizar con el relé (Origin del WebView en `ALLOWED_ORIGINS`).
5. Ensayo en un PC limpio: instalar, migrar 001→099 sobre datos reales, respaldar y restaurar, volver atrás.
6. Antes de producción: borrar o desactivar los datos «Demo ·» (`seed_tiendas_andres --borrar`).
7. Probar en pantalla real: los 4 tamaños de letra, ventana 1024×700, Cuentas/Fiados, Reportes, Proveedores.
8. Revisar cuándo encender `deliveryDetail`, `appliedThrough`, `openCredit` (orden recomendado: rolePerDay → deliveryDetail → appliedThrough → openCredit), cada una tras sus pruebas.

## 4. Trabajo pendiente de código

**PC**
- Pantalla de nómina para NOM-6..9 (el motor existe, falta elegir ciclo, ver el aviso de 5 días y la reserva para anticipos).
- Proveedor → pestaña «Productos»: el dueño reportó que se ve rota; **no se pudo reproducir** con datos de prueba. Falta saber qué ve exactamente.
- Límite de intentos de login solo en memoria (un reinicio lo borra); sesión sin cierre por inactividad; aviso de espacio libre antes de respaldar.
- Semáforo de sincronización: faltan en el backend capacidades del PC, almacenamiento del relé y `snapshot_seq` en vivo (hoy muestra «no disponible»).
- Importar una jornada cuesta ~7 ms por venta (no se tocó: es ruta de dinero).
- Reconciliar con lo que otro equipo subió el 25-12 a GitHub: abonos sin duplicar (099), reposición de comisión por devolución anulada (H2), avisos de error de lectura, plazo de 30 días de informes de devolución. Falta verificarlos y fusionarlos con `rolePerDay`, Cuentas y los datos Demo.

**Celular**
- Barrido visual con letra Grande/Muy grande en Ventas, Caja, Compras y Reportes.
- Estimado de devolución fraccionada alineado con el PC.
- Compartir PDF por WhatsApp adjunto de un toque (requiere cambio nativo en Rust/Kotlin y APK nuevo).
- Probar el disparador SQL del inventario aplanado (V7) en un Android real.

**Relé** (no se despliega sin orden)
- La versión 1.3 ya está desplegada; falta probarla con el APK real y mirar CPU con una jornada grande. `NONCE_ON_GET=0` queda apagado hasta revisión de seguridad.

## 5. Orden sugerido

1. Instalar el APK `b81fe7c` y probar rol por día + entrega parcial (§3.4).
2. Facturación de GitHub (§3.1) y copia de la clave de respaldos (§3.2).
3. Decidir §2.1–2.4 (dinero) para cerrar H5/H6/nómina.
4. Fusionar el trabajo del 25-12 con esta rama y correr la suite completa.
5. Ensayo en PC limpio con datos reales (§3.5) antes de entregar al cliente.
