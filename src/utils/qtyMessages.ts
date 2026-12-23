// Mensajes en español de los códigos estables de `quantity.ts` (los mismos de `vectores.json`).
import { formatQty, QTY_MAX_MILLI, type QtyErrorCode } from './quantity';

export const QTY_MAX_LABEL = 'Máximo 100.000 por línea.';
export const PC_NO_FRACTIONS = 'El PC aún no admite fracciones: actualiza el PC.';

/** Texto para el vendedor. `quedanMilli` solo con `supera_lo_vendido`. */
export function qtyErrorMessage(code: QtyErrorCode, info: { quedanMilli?: number } = {}): string {
  switch (code) {
    case 'vacio': return 'Escribe una cantidad, por ejemplo 0,5 o 0.125.';
    case 'caracter_invalido': return 'Escribe solo números, con coma o punto para los decimales: 0,5 o 0.125.';
    case 'dos_separadores': return 'Escribe solo un separador decimal: 0,5 o 0.5';
    case 'mas_de_3_decimales': return 'Máximo 3 decimales: la cantidad mínima es 0,001.';
    case 'cantidad_cero': return 'Escribe una cantidad mayor que cero.';
    case 'fuera_de_rango': return QTY_MAX_LABEL;
    case 'solo_enteros': return 'Este producto se vende por unidades enteras.';
    case 'importe_cero': return 'Esa cantidad cuesta menos de $1: sube la cantidad.';
    case 'descuento_excede': return 'El descuento no puede ser mayor que el valor de la línea.';
    case 'supera_lo_vendido':
      return info.quedanMilli === undefined
        ? 'Supera lo vendido de esa venta.'
        : `Supera lo vendido de esa venta (quedan ${formatQty(info.quedanMilli)}).`;
    case 'desbordamiento': return QTY_MAX_LABEL;
  }
}

export const QTY_MAX_UNITS = QTY_MAX_MILLI / 1000;
