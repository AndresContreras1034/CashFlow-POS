import { describe, expect, it } from 'vitest';
import { bandejaShortcutFor, isTypingTarget, moveActive } from './bandejaShortcuts';

const key = (k: string, mods: Partial<KeyboardEvent> = {}) =>
  ({ key: k, ctrlKey: false, altKey: false, metaKey: false, shiftKey: false, ...mods });

describe('atajos de las bandejas', () => {
  it('J/K/A/R, en mayúscula o minúscula', () => {
    expect(bandejaShortcutFor(key('j'))).toBe('next');
    expect(bandejaShortcutFor(key('K'))).toBe('prev');
    expect(bandejaShortcutFor(key('a'))).toBe('apply');
    expect(bandejaShortcutFor(key('R'))).toBe('reject');
  });
  it('otras teclas y combinaciones con Ctrl/Alt/Meta no cuentan', () => {
    expect(bandejaShortcutFor(key('x'))).toBeNull();
    expect(bandejaShortcutFor(key('Enter'))).toBeNull();
    expect(bandejaShortcutFor(key('a', { ctrlKey: true }))).toBeNull();
    expect(bandejaShortcutFor(key('r', { altKey: true }))).toBeNull();
    expect(bandejaShortcutFor(key('j', { metaKey: true }))).toBeNull();
  });
  it('moverse no se sale de la lista; sin posición J va a la primera y K a la última', () => {
    expect(moveActive(null, 'next', 5)).toBe(0);
    expect(moveActive(null, 'prev', 5)).toBe(4);
    expect(moveActive(0, 'prev', 5)).toBe(0);
    expect(moveActive(4, 'next', 5)).toBe(4);
    expect(moveActive(2, 'next', 5)).toBe(3);
    expect(moveActive(2, 'prev', 5)).toBe(1);
    expect(moveActive(7, 'next', 3)).toBe(0); // la lista se acortó
    expect(moveActive(0, 'next', 0)).toBeNull();
  });
  it('escribiendo en un campo no se activan', () => {
    expect(isTypingTarget({ tagName: 'INPUT', isContentEditable: false } as unknown as EventTarget)).toBe(true);
    expect(isTypingTarget({ tagName: 'TEXTAREA', isContentEditable: false } as unknown as EventTarget)).toBe(true);
    expect(isTypingTarget({ tagName: 'BUTTON', isContentEditable: false } as unknown as EventTarget)).toBe(false);
    expect(isTypingTarget(null)).toBe(false);
  });
});

import { createBandejaKeyHandler, type BandejaItemLike, type BandejaKeyEvent } from './bandejaShortcuts';

const fakeItem = () => {
  const log: string[] = [];
  const button = (name: string, disabled = false) => ({ disabled, click: () => log.push(name) });
  const buttons: Record<string, ReturnType<typeof button> | null> = { apply: button('apply'), reject: button('reject') };
  const field = { click: () => undefined, focus: () => { log.push('focus-note'); } };
  const item: BandejaItemLike & { log: string[]; active: boolean; buttons: typeof buttons } = {
    log, buttons, active: false,
    classList: { toggle: (_name: string, force?: boolean) => { item.active = force === true; } },
    querySelector: (selector: string) => {
      const m = /data-bandeja-action="(\w+)"/.exec(selector);
      return m ? buttons[m[1]] : field;
    },
  };
  return item;
};
const press = (k: string, over: Partial<BandejaKeyEvent> = {}): BandejaKeyEvent => ({
  key: k, ctrlKey: false, altKey: false, metaKey: false, shiftKey: false, target: { tagName: 'BODY', isContentEditable: false } as unknown as EventTarget,
  preventDefault: () => undefined, stopPropagation: () => undefined, ...over,
});

describe('controlador de teclado de la bandeja', () => {
  it('J elige la primera, A pulsa «aplicar» de la elegida y K vuelve atrás', () => {
    const [a, b] = [fakeItem(), fakeItem()];
    const handle = createBandejaKeyHandler({ items: () => [a, b], blocked: () => false });
    expect(handle(press('j'))).toBe(true);
    expect(a.active).toBe(true);
    handle(press('j'));
    expect([a.active, b.active]).toEqual([false, true]);
    handle(press('a'));
    expect(b.log).toEqual(['apply']);
    expect(a.log).toEqual([]);
    handle(press('k'));
    expect(a.active).toBe(true);
  });
  it('sin elegir una tarjeta con J/K, A y R no deciden nada', () => {
    const a = fakeItem();
    const handle = createBandejaKeyHandler({ items: () => [a], blocked: () => false });
    handle(press('a'));
    handle(press('r'));
    expect(a.log).toEqual([]);
  });
  it('R sin poder rechazar (botón desactivado por falta de motivo) lleva el cursor al motivo', () => {
    const a = fakeItem();
    a.buttons.reject = { disabled: true, click: () => a.log.push('reject') };
    const handle = createBandejaKeyHandler({ items: () => [a], blocked: () => false });
    handle(press('j'));
    handle(press('r'));
    expect(a.log).toEqual(['focus-note']);
  });
  it('no interviene escribiendo en un campo, con un diálogo abierto o sin tarjetas', () => {
    const a = fakeItem();
    const typing = press('j', { target: { tagName: 'TEXTAREA', isContentEditable: false } as unknown as EventTarget });
    expect(createBandejaKeyHandler({ items: () => [a], blocked: () => false })(typing)).toBe(false);
    expect(createBandejaKeyHandler({ items: () => [a], blocked: () => true })(press('j'))).toBe(false);
    expect(createBandejaKeyHandler({ items: () => [], blocked: () => false })(press('j'))).toBe(false);
    expect(createBandejaKeyHandler({ items: () => [a], blocked: () => false })(press('x'))).toBe(false);
    expect(a.active).toBe(false);
  });
});
