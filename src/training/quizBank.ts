import type { QuizQuestion } from './content';

/**
 * Preguntas adicionales de cada evaluación. Se agregan DESPUÉS de las que ya tiene el módulo
 * para que el avance guardado (preguntas falladas) siga apuntando a la misma pregunta.
 */
export const EXTRA_QUESTIONS: Record<string, QuizQuestion[]> = {
  'pc-inicio': [
    {
      question: 'Cambias los decimales de la moneda con ventas ya hechas. ¿Qué pasa con los importes guardados?',
      options: ['Se recalculan todos', 'No cambian: solo cambia cómo se muestran', 'Se borran'],
      answer: 1,
      why: 'Cambiar la moneda o los decimales no modifica los importes ya guardados.',
    },
    {
      question: '¿Para qué sirve crear un usuario por cada persona de la caja?',
      options: ['Para que cada uno entre con su rol y su PIN', 'Para ahorrar licencias', 'Para imprimir más tickets'],
      answer: 0,
      why: 'Cada usuario tiene su rol y su PIN, y eso permite saber quién hizo cada cosa.',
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
  ],
  'pc-ventas': [
    {
      question: '¿Qué tecla confirma la venta?',
      options: ['F2', 'F4', 'F9'],
      answer: 2,
      why: 'F9 confirma la venta; F2 va al escáner y F4 al efectivo recibido.',
    },
    {
      question: 'En una venta de cortesía, ¿qué es obligatorio?',
      options: ['Escribir el motivo', 'Elegir un cliente', 'Cobrar al menos $1'],
      answer: 0,
      why: 'El total queda en $0 y el motivo es obligatorio: así se sabe por qué se regaló.',
    },
    {
      question: '¿Cuándo se puede confirmar una venta?',
      options: ['Cuando hay un producto en el carrito', 'Cuando los pagos cubren exactamente el total', 'Cuando el turno está cerrado'],
      answer: 1,
      why: 'Los pagos deben cubrir el total para poder confirmar.',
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
  'pc-caja': [
    {
      question: '¿Qué se compara en el arqueo?',
      options: ['El efectivo contado y el esperado', 'Las ventas de hoy y las de ayer', 'El inventario y las deudas'],
      answer: 0,
      why: 'El sistema compara el efectivo que contaste con el que esperaba y genera el Informe Z con la diferencia.',
    },
    {
      question: '¿Cuándo conviene contar el efectivo?',
      options: ['Después de ver lo que espera el sistema', 'Antes de ver lo que espera el sistema', 'No hace falta contarlo'],
      answer: 1,
      why: 'Contar primero hace que el arqueo sea honesto.',
    },
  ],
  'pc-clientes': [
    {
      question: '¿Qué pasa si asignas un cliente a una venta?',
      options: ['Quedan guardadas sus compras', 'Se le cobra un recargo', 'La venta se anula'],
      answer: 0,
      why: 'Al asociar un cliente a una venta, queda guardada su historia de compras.',
    },
    {
      question: '¿Qué filtran las tarjetas «Vencido» y «Próximo a vencer»?',
      options: ['Los clientes', 'Las deudas', 'Los productos'],
      answer: 1,
      why: 'Filtran la lista de deudas con un clic.',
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
  ],
  'pc-trabajadores': [
    {
      question: '¿Qué le asignas a cada vendedor para su ruta?',
      options: ['Sus tiendas', 'Su turno de caja', 'Su licencia'],
      answer: 0,
      why: 'Asignas las tiendas de su recorrido en su perfil.',
    },
    {
      question: '¿Qué entrega el vendedor al cerrar su jornada?',
      options: ['Un archivo', 'Una llamada', 'El celular'],
      answer: 0,
      why: 'Entrega un archivo con sus ventas, visitas y facturas del día, que tú importas.',
    },
  ],
  'movil-inicio': [
    {
      question: '¿Cuántas pestañas tiene la app del vendedor?',
      options: ['Tres', 'Seis', 'Diez'],
      answer: 1,
      why: 'Inicio, Vender, Inventario, Historial, Visitas y Jornada.',
    },
    {
      question: '¿Qué escribes la primera vez que abres la app?',
      options: ['Tu nombre completo, como lo tiene tu administrador', 'Un apodo', 'El nombre de una tienda'],
      answer: 0,
      why: 'Con tu nombre se reconocen tus ventas, informes y tiendas.',
    },
  ],
  'movil-vender': [
    {
      question: 'Si la venta es de paso, ¿qué tocas?',
      options: ['Vender sin cliente', 'Crear tienda', 'Cerrar jornada'],
      answer: 0,
      why: '«Vender sin cliente» registra la venta sin ligarla a una tienda de tu ruta.',
    },
    {
      question: '¿Qué pasa con un producto agotado?',
      options: ['Se vende con stock negativo', 'Aparece bloqueado', 'Se oculta para siempre'],
      answer: 1,
      why: 'Los productos agotados aparecen bloqueados: no se pueden vender.',
    },
  ],
  'movil-inventario': [
    {
      question: '¿Con cuántas unidades un producto aparece como stock bajo?',
      options: ['5 o menos', '20 o menos', 'Solo con 0'],
      answer: 0,
      why: 'Con 5 unidades o menos es stock bajo; con 0 es agotado.',
    },
    {
      question: '¿Ves el costo de los productos en el celular?',
      options: ['Sí, todos', 'No, solo el valor de venta', 'Solo los agotados'],
      answer: 1,
      why: 'El celular no tiene costos: solo ves el valor de venta.',
    },
  ],
  'movil-visitas': [
    {
      question: 'Si no hubo venta, ¿qué debes dejar?',
      options: ['Nada', 'Constancia de la visita con su resultado', 'Una nueva tienda'],
      answer: 1,
      why: 'Registrar el resultado y el motivo le sirve al administrador para entender la ruta.',
    },
    {
      question: '¿Cómo creas una tienda nueva?',
      options: ['Desde Visitas con «+ Crear tienda»', 'Desde Inventario', 'No se puede en el celular'],
      answer: 0,
      why: 'Se crea desde Visitas con nombre, dirección, municipio y ubicación.',
    },
  ],
  'movil-cierre': [
    {
      question: '¿Cuándo cierras la jornada?',
      options: ['Al abrir la app', 'Cuando ya no vas a vender más', 'Después de cada venta'],
      answer: 1,
      why: 'Cierra el día cuando termines de vender y visitar.',
    },
    {
      question: '¿Qué te dice la pestaña Jornada antes de cerrar?',
      options: ['Cuántas ventas, cuánto dinero e informes tienes pendientes', 'El costo de tus productos', 'El horario de las tiendas'],
      answer: 0,
      why: 'Es el resumen de lo que vas a entregar.',
    },
  ],
  'movil-historial': [
    {
      question: '¿Qué muestra la cifra junto al botón Filtros?',
      options: ['Cuántas ventas hay', 'Cuántos filtros tienes activos', 'El total vendido'],
      answer: 1,
      why: 'Te dice cuántos filtros están activos.',
    },
    {
      question: '¿Cómo ves los productos y pagos de una venta?',
      options: ['Tocando la venta', 'Cerrando la jornada', 'Con el botón Todo'],
      answer: 0,
      why: 'Al tocar una venta se abre su detalle.',
    },
  ],
};
