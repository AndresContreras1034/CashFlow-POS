/**
 * QOE-16: la rueda del mouse no debe cambiar un número (cantidad, stock, precio) por accidente.
 * Un `<input type="number">` con el foco cambia de valor al girar la rueda encima. Al girar la rueda sobre
 * el campo enfocado le quitamos el foco: el cambio no ocurre y la página sigue desplazándose normal.
 */
export function shouldBlurOnWheel(target: EventTarget | null, active: Element | null): boolean {
  return (
    target instanceof HTMLInputElement &&
    target.type === 'number' &&
    target === active
  );
}

/** Instala el guardián una sola vez. Devuelve la función para quitarlo (pruebas). */
export function installWheelGuard(doc: Document = document): () => void {
  const onWheel = (event: Event) => {
    if (shouldBlurOnWheel(event.target, doc.activeElement)) (event.target as HTMLInputElement).blur();
  };
  doc.addEventListener('wheel', onWheel, { capture: true, passive: true });
  return () => doc.removeEventListener('wheel', onWheel, { capture: true });
}
