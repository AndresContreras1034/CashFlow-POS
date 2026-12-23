/** Qué hacer con un resultado de entrega que no se guardó, según su motivo. */
export function rejectionAdvice(reason: string): string {
  if (reason.includes('no existe o está anulada')) {
    return 'La venta ya no existe o se anuló en el PC. Confirma con el entregador qué pasó con ese pedido y pulsa «Dar por resuelto».';
  }
  if (reason.includes('futuro')) {
    return 'El reloj del celular estaba adelantado. Corrígelo y, si la entrega ocurrió, anótala en el PC; luego pulsa «Dar por resuelto».';
  }
  if (reason.includes('admite hasta')) {
    return 'Llegaron demasiados resultados en una jornada; los de más no se guardaron. Revisa esas entregas y pulsa «Dar por resuelto».';
  }
  return 'El dato llegó mal formado y no se pudo guardar. Revisa la entrega con el entregador y pulsa «Dar por resuelto».';
}

export const resultStatusLabel = (status: string | null): string => {
  if (status === 'delivered') return 'Entregado';
  if (status === 'not_delivered') return 'No entregado';
  return 'Sin estado válido';
};
