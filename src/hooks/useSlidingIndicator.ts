import { useEffect, useLayoutEffect, useRef } from 'react';

/** Elemento activo dentro del contenedor: pestañas, enlaces de ruta o botones alternables. */
const ACTIVE_SELECTOR = '[aria-selected="true"], [aria-current="page"], [aria-pressed="true"]';

/** Subconjunto de HTMLElement que usa la medición (facilita probarla sin DOM). */
export interface IndicatorHost {
  querySelector(selector: string): {
    offsetLeft: number; offsetTop: number; offsetWidth: number; offsetHeight: number;
  } | null;
  style: { setProperty(name: string, value: string): void };
  setAttribute(name: string, value: string): void;
  removeAttribute(name: string): void;
}

/** Mide el ítem activo y publica `--pill-x/-y/-w/-h`. Devuelve si hay indicador visible. */
export function measureIndicator(container: IndicatorHost, selector: string = ACTIVE_SELECTOR): boolean {
  const active = container.querySelector(selector);
  if (!active || active.offsetWidth === 0 || active.offsetHeight === 0) {
    container.removeAttribute('data-pill-visible');
    return false;
  }
  container.style.setProperty('--pill-x', `${active.offsetLeft}px`);
  container.style.setProperty('--pill-y', `${active.offsetTop}px`);
  container.style.setProperty('--pill-w', `${active.offsetWidth}px`);
  container.style.setProperty('--pill-h', `${active.offsetHeight}px`);
  container.setAttribute('data-pill-visible', 'true');
  return true;
}

/**
 * Indicador «píldora líquida». Mide el ítem activo del contenedor y publica su
 * posición como variables CSS (`--pill-x/-y/-w/-h`); el CSS dibuja la píldora con
 * `::before` y la desliza con `transform`. No añade nodos al DOM.
 *
 * - `activeKey`: cualquier valor que cambie cuando cambia el ítem activo.
 * - Remide con ResizeObserver (contenedor e hijos) y al cargar las fuentes.
 * - El primer posicionamiento no se anima (`data-pill-ready` se activa después).
 */
export function useSlidingIndicator<T extends HTMLElement = HTMLDivElement>(
  activeKey: unknown,
  selector: string = ACTIVE_SELECTOR,
) {
  const ref = useRef<T | null>(null);

  const measure = useRef(() => {});
  measure.current = () => {
    if (ref.current) measureIndicator(ref.current, selector);
  };

  useLayoutEffect(() => {
    measure.current();
  }, [activeKey]);

  useEffect(() => {
    const container = ref.current;
    if (!container) return undefined;
    // Habilita la transición solo después del primer posicionamiento.
    const frame = window.requestAnimationFrame(() => container.setAttribute('data-pill-ready', 'true'));
    const remeasure = () => measure.current();

    let observer: ResizeObserver | undefined;
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(remeasure);
      observer.observe(container);
      Array.from(container.children).forEach(child => observer?.observe(child));
    }
    window.addEventListener('resize', remeasure);
    void document.fonts?.ready?.then(remeasure);
    return () => {
      window.cancelAnimationFrame(frame);
      observer?.disconnect();
      window.removeEventListener('resize', remeasure);
    };
  }, []);

  return ref;
}
