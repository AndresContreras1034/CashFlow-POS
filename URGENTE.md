# URGENTE: PC (para mañana)

Se actualiza mientras dure la sesión. Marcado = hecho. Sin tocar datos ni equipos reales salvo donde se indique.

## Prioridad 1: solo puede hacerlo el administrador
- [ ] Abrir la app una vez con PostgreSQL encendido: aplica las migraciones 055–058 y hace la primera copia previa a migrar (queda en la carpeta de respaldos).
- [ ] Ejecutar `node scripts/respaldar-claves.mjs respaldar <carpeta>` y guardar el archivo `.cfkeys` en 2 lugares distintos (ver `docs/RESPALDO-CLAVES.md`).
- [ ] Probar el ingreso con `admin` / `admin` y cambiar esa contraseña.
- [ ] Decidir qué hacer con los cambios sin commitear de ubicación de clientes (migraciones 052–054, `LocationPicker`, módulo `customers`) y los otros ajustes locales.

## Prioridad 2: cosas por verificar
- [ ] Pestaña **Faltantes** (stock negativo + «Pedido hecho»): probarla con datos reales.
- [x] Pruebas de base de datos en local: `node scripts/probar-bd.mjs` (base temporal; la contraseña de `.env` sigue sin servir para `cargo test` directo).
- [ ] Ensayo del release 0.1.4: instalación limpia y actualización desde 0.1.3.
- [ ] Probar con la app abierta lo que describe el manual (nunca se ha hecho).

## Prioridad 3: trabajo de código sin datos reales
- [x] Backlog de la auditoría: B-04, B-05, B-06, B-07, B-08, B-10, B-11, B-12, B-13, B-17, B-22, B-29, B-31.
- [x] Publicación a Drive para todos los trabajadores, con pendiente y reintento.
- [x] Nombres e IDs repetidos de trabajadores.
- [x] SAD del PC (`docs/SAD-PC.md`).
- [x] Pestaña Faltantes: backend, interfaz, pruebas y manual (falta probarla con datos reales).
- [x] B-21: prueba del ciclo completo de sincronización.
- [x] B-30: prueba de actualización de migraciones con datos.
- [x] Deuda del SAD: ciclos entre módulos (`audit`↔`auth`, `sales`↔`inventory`).
