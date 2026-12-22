import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { CSSProperties } from 'react';

/** Cómo se reconoce la pestaña activa dentro del contenedor. */
export const ACTIVE_TAB_SELECTOR =
  '[aria-current="page"], [aria-selected="true"], [aria-pressed="true"], .is-active';

export interface IndicatorBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Mide la pestaña activa respecto al contenedor (que debe ser `position: relative`). */
export function measureActive(container: HTMLElement | null, selector = ACTIVE_TAB_SELECTOR): IndicatorBox | null {
  if (!container) return null;
  const active = container.querySelector<HTMLElement>(selector);
  if (!active || active.offsetWidth === 0) return null;
  return { x: active.offsetLeft, y: active.offsetTop, width: active.offsetWidth, height: active.offsetHeight };
}

export function indicatorStyle(box: IndicatorBox | null): CSSProperties {
  if (!box) return { opacity: 0 };
  return {
    width: box.width,
    height: box.height,
    transform: `translate3d(${box.x}px, ${box.y}px, 0)`,
    opacity: 1,
  };
}

const useIsoLayoutEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect;

/**
 * Indicador líquido que se desliza hasta la pestaña activa.
 * Uso: `const pill = useSlidingIndicator<HTMLElement>(clave);`
 *      `<nav ref={pill.ref}><span className={pill.className} style={pill.style} aria-hidden="true" />…</nav>`
 * Solo mueve `transform`/`opacity`; la primera medida no se anima.
 */
export function useSlidingIndicator<T extends HTMLElement = HTMLElement>(activeKey: string | number | boolean, selector = ACTIVE_TAB_SELECTOR) {
  const ref = useRef<T | null>(null);
  const [box, setBox] = useState<IndicatorBox | null>(null);
  const [animated, setAnimated] = useState(false);

  const measure = useCallback(() => {
    const next = measureActive(ref.current, selector);
    setBox(prev => (prev && next && prev.x === next.x && prev.y === next.y && prev.width === next.width && prev.height === next.height ? prev : next));
  }, [selector]);

  useIsoLayoutEffect(() => {
    measure();
  }, [measure, activeKey]);

  useEffect(() => {
    const node = ref.current;
    if (!node) return undefined;
    let observer: ResizeObserver | undefined;
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(measure);
      observer.observe(node);
    }
    window.addEventListener('resize', measure);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [measure]);

  // Tras pintar la primera posición se activa la transición.
  useEffect(() => {
    if (!box || animated) return undefined;
    const frame = requestAnimationFrame(() => setAnimated(true));
    return () => cancelAnimationFrame(frame);
  }, [box, animated]);

  return {
    ref,
    style: indicatorStyle(box),
    className: `pill-indicator${animated ? ' is-animated' : ''}`,
  };
}
