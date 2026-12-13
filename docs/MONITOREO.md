# Monitoreo de las tiendas

Cada caja envía una vez al día un **informe técnico** a una hoja de cálculo en tu
cuenta de Google. Si una tienda tiene un problema, o deja de reportarse, te llega
un correo. Así te enteras antes de que el cliente llame.

## Qué se envía (y qué no)

| Se envía | No se envía nunca |
|---|---|
| Identificador de instalación y nombre del negocio | Ventas, montos, productos |
| Versión de CashFlow POS y de PostgreSQL | Clientes, cédulas, teléfonos |
| Si usa la base incluida | Usuarios, PIN, contraseñas |
| Backup automático y cifrado: encendidos o no | Texto de los errores (puede traer nombres) |
| Fecha del último backup correcto y del último fallido | Archivos de backup |
| **Cantidad** de errores de las últimas 24 h, por módulo | |

El administrador de la tienda ve el informe exacto en **Ajustes → Conexión y
soporte → Ver qué se envía**, y lo puede apagar ahí mismo. Viene encendido.

**Avísale al cliente** en el contrato o al instalar: el informe sale de su
equipo hacia ti.

## Instalarlo (una sola vez, 10 minutos)

1. En Google Drive, crea una hoja de cálculo nueva llamada *Monitoreo CashFlow POS*.
2. En la hoja: **Extensiones → Apps Script**. Borra lo que aparece y pega el
   contenido de [`scripts/monitoreo/Codigo.gs`](../scripts/monitoreo/Codigo.gs). Guarda.
3. Arriba, elige la función **`instalar`** y pulsa **Ejecutar**. Google pide
   permisos (hojas, correo y activadores): acéptalos. Crea las hojas *Informes* y
   *Tiendas* y la revisión diaria de las 8 a. m.
4. **Implementar → Nueva implementación → Tipo: Aplicación web.**
   - *Ejecutar como:* **yo**.
   - *Quién tiene acceso:* **Cualquier persona** (las cajas no inician sesión en Google).
   - Pulsa **Implementar** y copia la **URL de la aplicación web** (termina en `/exec`).
5. Guarda esa URL como secreto de GitHub **`CASHFLOW_MONITOR_URL`** (*Settings →
   Secrets and variables → Actions*). La publicación de versiones la mete en el
   instalador.

Para compilar en tu equipo con monitoreo, antes de `npm run tauri build`:

```powershell
$env:CASHFLOW_MONITOR_URL = "https://script.google.com/macros/s/.../exec"
```

Un instalador compilado sin esa variable no envía nada.

## Probarlo

En una caja con el instalador nuevo: **Ajustes → Conexión y soporte → Enviar
informe ahora**. En segundos aparece una fila en *Informes* y la tienda en
*Tiendas*.

## Cuándo te llega un correo

- Más de **48 horas** sin un backup correcto, o nunca hubo uno.
- Backup automático **apagado** o **sin cifrar**.
- **20 o más errores** en un día.
- Una tienda **3 días** sin reportarse (PC apagado, sin internet o monitoreo apagado).

Como máximo un correo al día por tienda. Los umbrales están al principio del script.

## Seguridad

- La URL no da acceso a tu correo ni a la hoja: solo permite **agregar** informes.
  Quien la obtenga (está dentro del instalador) podría mandar informes falsos; lo
  peor que pasa es basura en la hoja.
- Si eso ocurre: **Implementar → Gestionar implementaciones → Archivar**, crea una
  nueva implementación y publica una versión con la URL nueva.
- Tu cuenta y tu clave de Gmail nunca entran en la app.
