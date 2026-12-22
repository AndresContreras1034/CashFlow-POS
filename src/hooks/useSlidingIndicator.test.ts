import { describe, expect, it } from 'vitest';
import { indicatorStyle, measureActive } from './useSlidingIndicator';

function fakeTab(left: number, top: number, width: number, height: number) {
  return { offsetLeft: left, offsetTop: top, offsetWidth: width, offsetHeight: height };
}

function fakeContainer(active: ReturnType<typeof fakeTab> | null) {
  return { querySelector: () => active } as unknown as HTMLElement;
}

describe('indicador deslizante', () => {
  it('calcula posición y tamaño de la pestaña activa', () => {
    expect(measureActive(fakeContainer(fakeTab(112, 4, 56, 54)))).toEqual({ x: 112, y: 4, width: 56, height: 54 });
  });

  it('sin pestaña activa, sin contenedor o sin medidas devuelve null', () => {
    expect(measureActive(fakeContainer(null))).toBeNull();
    expect(measureActive(null)).toBeNull();
    expect(measureActive(fakeContainer(fakeTab(0, 0, 0, 0)))).toBeNull();
  });

  it('solo mueve con transform y oculta el indicador si no hay medida', () => {
    expect(indicatorStyle({ x: 56, y: 4, width: 56, height: 54 })).toEqual({
      width: 56, height: 54, transform: 'translate3d(56px, 4px, 0)', opacity: 1,
    });
    expect(indicatorStyle(null)).toEqual({ opacity: 0 });
  });
});
