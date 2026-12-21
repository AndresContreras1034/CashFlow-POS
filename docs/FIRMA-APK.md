# Firma de entrega del APK (preparada, sin activar)

Hoy se entrega el APK de depuración. Cambiar de firma obliga a **desinstalar** en cada celular: se pierden los datos no enviados y hay que volver a vincular en el PC. Antes de cambiar: sincronizar todo y guardar respaldo.

## Activarla (una sola vez)

1. Crear la llave **fuera del repositorio** (pide las contraseñas):
   `keytool -genkeypair -v -keystore C:/ruta/segura/cashflow-entrega.jks -alias cashflow -keyalg RSA -keysize 4096 -validity 10000`
2. Crear `src-tauri/gen/android/keystore.properties` (está ignorado por Git):

   ```
   storeFile=C:/ruta/segura/cashflow-entrega.jks
   storePassword=...
   keyAlias=cashflow
   keyPassword=...
   ```
3. Compilar: `npx tauri android build --apk --target aarch64` (sin `--debug`).
4. Guardar la llave y las contraseñas en dos lugares. **Si se pierden, no se puede actualizar la app sin reinstalar.**

La versión de entrega usa reducción de código (R8): probarla completa en un celular antes de repartirla.
