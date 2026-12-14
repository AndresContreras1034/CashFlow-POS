/** Qué hacer con una venta que no se pudo importar, según su motivo. */
export function pendingAdvice(reason: string, retryable: boolean): string {
  if (!retryable) {
    return 'El dato del archivo no es válido: se corrige en el celular. Si la venta no se debe contar, descártala.';
  }
  if (reason.startsWith('Producto inexistente')) {
    return 'Crea el producto con ese código de barras en Inventario y pulsa Reintentar.';
  }
  if (reason.includes('identifica más de una variante')) {
    return 'Deja ese código de barras en una sola variante y pulsa Reintentar.';
  }
  return 'Corrige lo que indica el motivo y pulsa Reintentar.';
}
