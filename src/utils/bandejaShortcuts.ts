/** Atajos comunes de las bandejas (ADM-18): J siguiente, K anterior, A aplicar, R rechazar. */

export type BandejaShortcut = 'next' | 'prev' | 'apply' | 'reject';

export const BANDEJA_SHORTCUT_HELP = 'Atajos: J siguiente · K anterior · A aplicar/aprobar · R rechazar';

/** Qué atajo es (sin Ctrl/Alt/Meta/Shift); `null` si la tecla no es de la bandeja. */
export function bandejaShortcutFor(event: Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'altKey' | 'metaKey' | 'shiftKey'>): BandejaShortcut | null {
  if (event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return null;
  switch (event.key.toLowerCase()) {
    case 'j': return 'next';
    case 'k': return 'prev';
    case 'a': return 'apply';
    case 'r': return 'reject';
    default: return null;
  }
}

/** Mueve la posición activa sin salirse de la lista; sin posición, J va a la primera y K a la última. */
export function moveActive(current: number | null, direction: 'next' | 'prev', length: number): number | null {
  if (length <= 0) return null;
  if (current === null || current < 0 || current >= length) return direction === 'next' ? 0 : length - 1;
  return direction === 'next' ? Math.min(current + 1, length - 1) : Math.max(current - 1, 0);
}

/** Escribiendo en un campo o con un diálogo abierto: los atajos no se activan. */
export function isTypingTarget(target: EventTarget | null): boolean {
  if (!target || typeof (target as HTMLElement).tagName !== 'string') return false;
  const element = target as HTMLElement;
  return element.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(element.tagName);
}

export const BANDEJA_ACTIVE_CLASS = 'bandeja-item--active';

/** Lo mínimo que se usa de una tarjeta (un HTMLElement lo cumple; las pruebas usan un doble). */
export interface BandejaItemLike {
  classList: { toggle(name: string, force?: boolean): unknown };
  scrollIntoView?: (options?: ScrollIntoViewOptions) => void;
  querySelector(selector: string): { disabled?: boolean; click(): void; focus?(): void } | null;
}

export interface BandejaKeyEvent {
  key: string; ctrlKey: boolean; altKey: boolean; metaKey: boolean; shiftKey: boolean;
  defaultPrevented?: boolean; target: EventTarget | null;
  preventDefault(): void; stopPropagation(): void;
}

/**
 * Controlador de teclado de una bandeja. Devuelve el manejador de `keydown` (`true` = lo atendió).
 * J/K mueven la tarjeta activa; A y R pulsan su botón `data-bandeja-action`. Sin tarjeta activa
 * (nadie eligió con J/K) A y R no hacen nada: una tecla suelta no decide dinero.
 */
export function createBandejaKeyHandler(deps: {
  items: () => BandejaItemLike[];
  /** Un diálogo, el tour o similar está abierto: no intervenir. */
  blocked: () => boolean;
}): (event: BandejaKeyEvent) => boolean {
  let active: number | null = null;
  return event => {
    if (event.defaultPrevented || deps.blocked() || isTypingTarget(event.target)) return false;
    const shortcut = bandejaShortcutFor(event);
    if (!shortcut) return false;
    const list = deps.items();
    if (list.length === 0) return false;
    event.preventDefault();
    event.stopPropagation();
    if (shortcut === 'next' || shortcut === 'prev') {
      active = moveActive(active, shortcut, list.length);
      list.forEach((item, index) => item.classList.toggle(BANDEJA_ACTIVE_CLASS, index === active));
      if (active !== null) list[active]?.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' });
      return true;
    }
    if (active === null || !list[active]) return true;
    const current = list[active];
    const button = current.querySelector(`[data-bandeja-action="${shortcut}"]`);
    if (button && !button.disabled) button.click();
    else if (shortcut === 'reject') current.querySelector('textarea, input[type="text"], input:not([type])')?.focus?.();
    return true;
  };
}
