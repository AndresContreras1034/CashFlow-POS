import type { QuizQuestion } from './content';

/**
 * Preguntas adicionales de cada evaluación. Se agregan DESPUÉS de las que ya tiene el módulo
 * para que el avance guardado (preguntas falladas) siga apuntando a la misma pregunta.
 */
export const EXTRA_QUESTIONS: Record<string, QuizQuestion[]> = {
  'movil-inicio': [
    {
      question: '¿Cuántas pestañas tiene la app del vendedor?',
      options: ['Tres', 'Seis', 'Diez'],
      answer: 1,
      why: 'Inicio, Vender, Inventario, Historial, Visitas y Hoy.',
    },
    {
      question: '¿Qué escribes la primera vez que abres la app?',
      options: ['Tu nombre completo, como lo tiene tu administrador', 'Un apodo', 'El nombre de una tienda'],
      answer: 0,
      why: 'Con tu nombre se reconocen tus ventas, informes y tiendas; el ID se asigna solo.',
    },
    {
      question: '¿De cuántos números es tu PIN?',
      options: ['Cuatro', 'Seis', 'Ocho'],
      answer: 0,
      why: 'El PIN son cuatro números que solo tú sabes.',
    },
    {
      question: 'Olvidaste tu PIN. ¿Qué haces?',
      options: [
        'Desinstalas la app',
        'Le pides al administrador que lo autorice y tocas «Olvidé mi PIN: ya lo autorizó el administrador»',
        'Pruebas números hasta acertar',
      ],
      answer: 1,
      why: 'Con tu celular conectado a Drive, el administrador autoriza el cambio y tú creas un PIN nuevo. También puedes cargar tu archivo de configuración.',
    },
    {
      question: 'Fallaste el PIN cinco veces seguidas. ¿Qué pasa?',
      options: ['Se borran tus ventas', 'Debes esperar 30 segundos', 'La app se desinstala'],
      answer: 1,
      why: 'Después de cinco errores la app te hace esperar 30 segundos antes de dejarte intentar de nuevo. No se borra nada.',
    },
  ],
  'movil-vender': [
    {
      question: 'Si el cliente no está en tu ruta, ¿qué haces antes de vender?',
      options: ['Crear la tienda', 'Vender a nombre de otra tienda', 'Guardar respaldo'],
      answer: 0,
      why: 'Toda venta lleva cliente: se crea la tienda desde Visitas y luego se le vende.',
    },
    {
      question: '¿Qué pasa si intentas vender más de lo que dice el sistema?',
      options: ['Se vende sin avisar', 'La app te avisa y te pregunta antes de confirmar', 'Es imposible venderlo'],
      answer: 1,
      why: 'El stock del celular puede estar desactualizado, así que la app te advierte y tú decides si vendes así.',
    },
    {
      question: '¿Cómo marcas que ya saliste de una tienda?',
      options: ['Tocando «Ya salí» en la lista de tiendas', 'No hace falta marcarlo', 'Cerrando la app'],
      answer: 0,
      why: 'Al escoger la tienda queda tu llegada; con «Ya salí» queda tu salida y el resultado de la visita.',
    },
    {
      question: 'Total $18.500 y la tienda te da $20.000 en efectivo. ¿Quién calcula el vuelto?',
      options: ['Tú, de cabeza', 'La app, cuando escribes lo recibido', 'El administrador después'],
      answer: 1,
      why: 'Al escribir el efectivo recibido (o tocar un billete), la app muestra el vuelto: $1.500.',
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
    {
      question: 'El administrador publicó un inventario nuevo. ¿Cómo te llega?',
      options: ['Solo si tú pides un archivo', 'La app lo baja sola al sincronizar', 'Tienes que reinstalar la app'],
      answer: 1,
      why: 'Con el celular conectado, la sincronización baja el inventario nuevo sin que hagas nada.',
    },
  ],
  'movil-informes': [
    {
      question: 'Con el motivo «Otro motivo», ¿qué es obligatorio?',
      options: ['Nada más', 'Escribir una nota', 'Elegir otra tienda'],
      answer: 1,
      why: 'Sin una nota la oficina no sabría por qué regresó el producto.',
    },
    {
      question: '¿Hasta cuándo puedes editar o eliminar un informe de devolución?',
      options: ['Siempre', 'Mientras diga «Guardado en el celular»', 'Solo el mismo día'],
      answer: 1,
      why: 'Cuando se envía a la oficina («Enviado a la oficina») queda como constancia y ya no se cambia.',
    },
  ],
  'movil-agenda': [
    {
      question: '¿Un pendiente de texto marcado como hecho se envía a la oficina?',
      options: ['Sí, con la jornada', 'No, solo queda en tu celular', 'Sí, pero al día siguiente'],
      answer: 1,
      why: 'Los pendientes de texto son recordatorios personales: la marca es local.',
    },
    {
      question: '¿Qué aparece en «Atrasado»?',
      options: ['Todo lo de la semana pasada', 'Visitas y entregas de días anteriores de esta semana que no se cumplieron', 'Las ventas sin enviar'],
      answer: 1,
      why: 'Así sabes qué te quedó pendiente y puedes hacerlo hoy.',
    },
  ],
  'movil-entregas': [
    {
      question: 'Cuando eres entregador, ¿puedes vender desde la vista de entregas?',
      options: ['Sí', 'No: solo anotas entregado o no entregado', 'Solo si cobraste'],
      answer: 1,
      why: 'La vista de entregas no crea ventas ni mueve inventario: avisa a la oficina el resultado.',
    },
    {
      question: 'El monto cobrado al marcar «Entregado» es…',
      options: ['Obligatorio', 'Opcional', 'Siempre igual al pedido'],
      answer: 1,
      why: 'Solo escribes lo que de verdad cobraste; si no cobraste, lo dejas vacío.',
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
      why: 'Se crea desde Visitas con nombre, dirección, municipio y ubicación en el mapa.',
    },
  ],
  'movil-cierre': [
    {
      question: '¿Qué significa «Se envía solo» en la pestaña Hoy?',
      options: [
        'Que cada venta y visita le llega al administrador sin que tengas que cerrar nada',
        'Que debes enviar el archivo por WhatsApp cada noche',
        'Que la app se apaga sola',
      ],
      answer: 0,
      why: 'Con conexión directa, la sincronización envía tus ventas y visitas por sí sola.',
    },
    {
      question: '¿Cada cuánto sincroniza la app mientras está abierta?',
      options: ['Cada minuto', 'Una vez al día', 'Solo si tocas un botón'],
      answer: 0,
      why: 'Sincroniza cada minuto, y también al volver la señal o al volver a la app. El punto de estado te deja hacerlo a mano.',
    },
    {
      question: 'Tu celular se dañó. ¿Qué te salva las ventas que no se habían enviado?',
      options: ['El respaldo del celular', 'Nada, se pierden', 'El historial de Google Maps'],
      answer: 0,
      why: 'El respaldo es lo único que recupera lo que no se envió. Se restaura en un celular nuevo con «Restaurar en un celular nuevo».',
    },
    {
      question: 'No tienes conexión con Drive. ¿Cómo entregas tus ventas?',
      options: [
        'Con «Compartir mis ventas por WhatsApp o correo», dentro de «Sin conexión con Drive»',
        'No se pueden entregar',
        'Borrando la app',
      ],
      answer: 0,
      why: 'Esa opción prepara el archivo de tu jornada para enviarlo por la app que elijas.',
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
      options: ['Tocando la venta', 'Cerrando la app', 'Con el botón Todo'],
      answer: 0,
      why: 'Al tocar una venta se abre su detalle.',
    },
  ],
};
