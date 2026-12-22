# Documentación de CashFlow POS

Guía de qué leer según lo que necesites hacer.

## Para instalar y operar en la tienda

| Documento | Para qué sirve |
|---|---|
| [INSTALACION-EN-TIENDA.md](INSTALACION-EN-TIENDA.md) | Instalar PostgreSQL y CashFlow POS, conectar la base con el asistente, activar la licencia y crear los usuarios |
| [USUARIOS_Y_PERMISOS.md](USUARIOS_Y_PERMISOS.md) | Roles (cajero, supervisor, administrador), PIN, bloqueo, autorización de supervisor y qué puede hacer cada uno |
| [BASE_INCLUIDA.md](BASE_INCLUIDA.md) | La base de datos que trae el instalador para tiendas de una sola caja: dónde guarda los datos, cuándo no usarla y problemas |
| [CONTINGENCIA.md](CONTINGENCIA.md) | Qué configurar el primer día (backups fuera del PC) y cómo montar la tienda en otro PC si el equipo falla |
| [../public/capacitacion/videos/LEEME.md](../public/capacitacion/videos/LEEME.md) | Cómo agregar los videos de la capacitación |

## Para publicar versiones

| Documento | Para qué sirve |
|---|---|
| [INFORMES-VENDEDOR.md](INFORMES-VENDEDOR.md) | Pestaña Informes del celular: hoy, mi semana, informes de devolución al administrador y visitas |
| [AGENDA-MOVIL.md](AGENDA-MOVIL.md) | Agenda semanal por trabajador, modo entregador y cómo la publica el PC |
| [SINCRONIZACION-DRIVE-CELULAR.md](SINCRONIZACION-DRIVE-CELULAR.md) | Cómo sincroniza el celular (Drive y relé) y cómo vincular un celular con un código |
| [MONITOREO.md](MONITOREO.md) | Informe técnico diario de cada tienda a tu hoja de Google, con aviso por correo si algo falla. Qué se envía y cómo instalarlo |
| [PUBLICAR_VERSION.md](PUBLICAR_VERSION.md) | Clave de firma del actualizador, secretos de GitHub, compilar el instalador y publicar una versión que las cajas reciben solas |

## Reglas del negocio y riesgos conocidos

| Documento | Para qué sirve |
|---|---|
| [DECISIONES_VENTAS.md](DECISIONES_VENTAS.md) | Reglas de ventas y caja tal como las aplica el código (turno, cortesías, vuelto, descuentos, costos, devoluciones) |
| [RIESGOS_VENTAS.md](RIESGOS_VENTAS.md) | Riesgos conocidos de ventas y caja, con su estado (abierto o resuelto) |
| [BACKLOG_VENTAS.md](BACKLOG_VENTAS.md) | Mejoras del punto de venta: hechas y pendientes |
| [REPORTES.md](REPORTES.md) | Pestañas de Reportes, comandos y cómo se calculan |

## Estado del proyecto

| Documento | Para qué sirve |
|---|---|
| [../AUDITORIA_PRODUCCION.md](../AUDITORIA_PRODUCCION.md) | Auditoría de preparación para producción: nota por dimensión, avance por etapa y lo que falta |
| [../NOTAS_FIXES.md](../NOTAS_FIXES.md) | Detalle técnico de las correcciones de backups y recuperación, con sus pruebas |
| [../README.md](../README.md) | Visión general técnica (en inglés): arquitectura, módulos, desarrollo y pruebas |

## Archivos de ejemplo

- [inventario-ejemplo.json](inventario-ejemplo.json): inventario de muestra con el formato que el administrador envía al celular; sirve para probar la app de rutas.
