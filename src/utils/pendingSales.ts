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

/** Ventas que no se guardaron porque ya se conocían: se avisa, no se omiten en silencio. */
export function knownSalesNotice(skipped: { reason: string }[]): string {
  const received = skipped.filter(item => item.reason.startsWith('Ya recibida'));
  const invoices = received
    .map(item => /\(factura (.+?)\)/.exec(item.reason)?.[1])
    .filter(Boolean);
  const dismissed = skipped.filter(item => item.reason.startsWith('Descartada en el computador')).length;
  return [
    received.length > 0 ? `${received.length} ya recibida(s) (factura ${invoices.join(', ')}): no se guardaron otra vez.` : '',
    dismissed > 0 ? `${dismissed} descartada(s) antes: no se guardaron.` : '',
  ].filter(Boolean).join(' ');
}
