/** Clase que marca el bloque a imprimir; el CSS de impresión oculta todo lo demás. */
export const PRINT_TARGET_CLASS = 'print-report-target';
export const PRINTING_BODY_CLASS = 'printing-report';

/** El bloque a imprimir desde un botón: su sección del reporte, o el contenedor de la pestaña si no hay. */
export function printTargetOf(button: Element | null): Element | null {
  return button?.closest('section, .reports-tab, main') ?? null;
}

/**
 * Abre el diálogo de impresión con SOLO ese bloque (en él se elige «Guardar como PDF»). Sin dependencias:
 * usa la impresión del propio navegador/webview. Devuelve el mensaje para el botón.
 */
export function printReport(target: Element | null, printFn: () => void = () => window.print()): string {
  if (!target) return 'No se encontró el reporte para imprimir';
  target.classList.add(PRINT_TARGET_CLASS);
  document.body.classList.add(PRINTING_BODY_CLASS);
  const clean = () => {
    target.classList.remove(PRINT_TARGET_CLASS);
    document.body.classList.remove(PRINTING_BODY_CLASS);
    window.removeEventListener('afterprint', clean);
  };
  window.addEventListener('afterprint', clean);
  try {
    printFn();
  } finally {
    // Algunos webviews no disparan `afterprint`: si ya volvió el control, se limpia igual.
    window.setTimeout(clean, 1000);
  }
  return 'Elige «Guardar como PDF» o tu impresora';
}
