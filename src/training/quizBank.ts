import type { QuizQuestion } from './content';

/**
 * Preguntas adicionales de cada evaluación. Se agregan DESPUÉS de las que ya tiene el módulo
 * para que el avance guardado (preguntas falladas) siga apuntando a la misma pregunta.
 */
export const EXTRA_QUESTIONS: Record<string, QuizQuestion[]> = {
  'pc-inicio': [
    {
      question: 'Cambias los decimales de la moneda con ventas ya recibidas. ¿Qué pasa con los importes guardados?',
      options: ['Se recalculan todos', 'No cambian: solo cambia cómo se muestran', 'Se borran'],
      answer: 1,
      why: 'Cambiar la moneda o los decimales no modifica los importes ya guardados.',
    },
    {
      question: '¿Para qué sirve crear un usuario por cada persona que entra al programa?',
      options: ['Para saber quién hizo cada cosa en la auditoría', 'Para ahorrar licencias', 'Para imprimir más tickets'],
      answer: 0,
      why: 'Cada persona con su propia cuenta deja rastro en la auditoría; compartir una cuenta lo pierde.',
    },
  ],
  'pc-inventario': [
    {
      question: 'Tu producto no tiene tallas ni colores. ¿Cuántas variantes necesita?',
      options: ['Ninguna', 'Una', 'Una por cada cliente'],
      answer: 1,
      why: 'Lo que se vende es la variante: si no hay opciones, crea una sola.',
    },
    {
      question: '¿La búsqueda del inventario mira solo la página que se ve?',
      options: ['Sí, solo la visible', 'No, mira todo el inventario', 'Solo mira el código de barras'],
      answer: 1,
      why: 'La búsqueda recorre todo el inventario, por nombre, marca, SKU o código.',
    },
    {
      question: '¿Cómo llegan tus cambios de precio y productos a los celulares?',
      options: ['Se publican por Drive a los pocos segundos', 'Hay que llevarlos en una USB', 'No llegan nunca'],
      answer: 0,
      why: 'Los productos, precios y existencias se publican a los celulares por la conexión con Drive.',
    },
  ],
  'pc-stock': [
    {
      question: 'Si el stock de un producto no cuadra, ¿dónde buscas la explicación?',
      options: ['En el kardex', 'En el glosario', 'En la pantalla de clientes'],
      answer: 0,
      why: 'El kardex guarda cada entrada, salida, venta y ajuste, con fecha, motivo y quién lo hizo.',
    },
    {
      question: '¿Cuál acción deja el stock en un valor exacto?',
      options: ['Entrada', 'Salida', 'Ajuste'],
      answer: 2,
      why: 'Ajuste deja el stock en el valor que escribes; entrada suma y salida resta.',
    },
    {
      question: 'En Faltantes pulsas «Registrar pedido». ¿Qué pasa con el stock?',
      options: ['Sube las unidades pedidas', 'No cambia: solo anota lo pedido', 'Se pone en cero'],
      answer: 1,
      why: '«Registrar pedido» solo registra el pedido; el stock sube cuando recibes la mercancía.',
    },
    {
      question: '¿Por qué un producto puede tener stock negativo?',
      options: ['Porque se borró por error', 'Porque llegó una venta del celular sin existencias en el sistema', 'Porque está inactivo'],
      answer: 1,
      why: 'Las ventas de jornadas entran aunque no haya existencias: quedan en negativo y se avisa.',
    },
  ],
  'pc-devoluciones': [
    {
      question: '¿Qué pasa con la venta original cuando registras una devolución?',
      options: ['Se modifica el total', 'No cambia: la devolución solo se enlaza a ella', 'Se borra'],
      answer: 1,
      why: 'La venta nunca se modifica; la devolución es un registro aparte que la enlaza.',
    },
  ],
  'pc-historial': [
    {
      question: '¿Cómo sale una reimpresión del ticket?',
      options: ['Marcada como COPIA', 'Igual al original', 'Sin total'],
      answer: 0,
      why: 'La reimpresión se marca como COPIA para no confundirla con el ticket original.',
    },
    {
      question: '¿Se puede deshacer una anulación?',
      options: ['Sí, en el mismo día', 'No', 'Solo con permiso de un cliente'],
      answer: 1,
      why: 'Anular o devolver no se puede deshacer: por eso conviene revisar el número y el total antes.',
    },
  ],
  'pc-clientes': [
    {
      question: '¿De dónde salen las tiendas que visitan tus vendedores?',
      options: ['Del directorio de clientes', 'De Reportes', 'De la auditoría'],
      answer: 0,
      why: 'Las tiendas de ruta salen de los clientes y se publican a los celulares.',
    },
    {
      question: '¿Qué filtran las tarjetas «Vencido» y «Próximo a vencer»?',
      options: ['Los clientes', 'Las deudas', 'Los productos'],
      answer: 1,
      why: 'Filtran la lista de deudas (pestaña «Por pagar · Deudas» de Cuentas) con un clic.',
    },
    {
      question: 'En «Cuentas», ¿qué significa el total «Me deben»?',
      options: ['Lo que el negocio debe pagar', 'Lo que los clientes le deben al negocio (fiados)', 'Las ventas del día'],
      answer: 1,
      why: '«Me deben» son los fiados por cobrar; «Debo» son las deudas del negocio. Nunca se mezclan.',
    },
  ],
  'pc-proveedores': [
    {
      question: 'Un proveedor puede tener prioridad…',
      options: ['Normal, preferido o urgente', 'Solo alta o baja', 'No tiene prioridad'],
      answer: 0,
      why: 'La prioridad puede ser normal, preferido o urgente.',
    },
    {
      question: '¿Qué puedes hacer desde cada tarjeta de «Para llamar»?',
      options: ['Llamar, escribir y copiar el pedido armado', 'Solo imprimir', 'Solo ver el saldo'],
      answer: 0,
      why: 'Puedes llamar, escribir por WhatsApp o correo y copiar el pedido ya armado.',
    },
    {
      question: 'Registras una compra a un proveedor. ¿Qué pasa con el stock al confirmarla?',
      options: ['Sube con las cantidades de la factura', 'No cambia hasta el cierre del día', 'Baja'],
      answer: 0,
      why: 'Al confirmar la compra el stock de cada producto sube y queda un movimiento de inventario.',
    },
  ],
  'pc-reportes': [
    {
      question: '¿Qué pestaña muestra a quién le debes y qué vence pronto?',
      options: ['Resumen', 'Inventario', 'Obligaciones'],
      answer: 2,
      why: 'Obligaciones muestra a quién le debes y qué vence pronto.',
    },
    {
      question: '¿Para qué sirve el botón «Solo errores» de la auditoría?',
      options: ['Para borrar errores', 'Para detectar problemas', 'Para corregir ventas'],
      answer: 1,
      why: 'Filtra los eventos que fallaron para que encuentres problemas más rápido.',
    },
    {
      question: '¿Qué pestaña de Reportes compara lo vendido por cada vendedor?',
      options: ['Trabajadores', 'Obligaciones', 'Inventario'],
      answer: 0,
      why: 'La pestaña Trabajadores reúne las ventas recibidas por vendedor en el periodo elegido.',
    },
  ],
  'pc-trabajadores': [
    {
      question: '¿Qué le asignas a cada vendedor para su ruta?',
      options: ['Sus tiendas', 'Su licencia', 'Su contraseña del programa'],
      answer: 0,
      why: 'Eliges el «Vendedor encargado» de cada tienda en Tiendas y rutas.',
    },
    {
      question: 'Una tienda ya era de Luis y la asignas a Ana. ¿Qué pasa?',
      options: ['Se reasigna a Ana', 'Queda duplicada', 'Da error'],
      answer: 0,
      why: 'Cada tienda tiene un solo vendedor encargado: al elegir otro, se reasigna.',
    },
  ],
  'pc-drive': [
    {
      question: '¿Qué pasa con la jornada de un celular que todavía no has vinculado?',
      options: ['Se guarda sola igual', 'Queda detenida hasta que lo vincules o lo aceptes', 'Se borra de Drive'],
      answer: 1,
      why: 'El computador guarda solo lo de celulares que ya reconoce. Un celular nuevo o con otra clave espera a que lo vincules («Vincular este celular») o lo aceptes.',
    },
    {
      question: '¿Para qué sirve «Sincronizar ahora»?',
      options: ['Publica el inventario a los celulares y revisa jornadas nuevas', 'Borra las jornadas viejas', 'Cierra la sesión'],
      answer: 0,
      why: 'Publica lo último a los celulares y revisa también las jornadas nuevas de Drive.',
    },
    {
      question: 'Una venta de una jornada no se pudo guardar. ¿Dónde la encuentras?',
      options: ['En Ventas por resolver', 'En Cuentas', 'En Proveedores'],
      answer: 0,
      why: 'Ahí aparece con su motivo, y puedes reintentarla o descartarla con un motivo.',
    },
  ],
  'pc-respaldos': [
    {
      question: '¿Qué ocurre justo antes de restaurar un backup?',
      options: ['Se guarda una copia de la base actual', 'Se borra todo sin copia', 'Nada'],
      answer: 0,
      why: 'Antes de restaurar se conserva una copia de los datos actuales, y luego la aplicación se reinicia.',
    },
    {
      question: '¿Para qué se pide la contraseña al restaurar?',
      options: ['Si el backup está cifrado', 'Siempre, es la de Windows', 'Nunca se pide'],
      answer: 0,
      why: 'Solo los backups cifrados (.dump.enc) piden la contraseña con la que se cifraron.',
    },
  ],
};
