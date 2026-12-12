/**
 * Motor de las simulaciones: una "pantalla de mentira" con un cursor que hace los pasos
 * (modo Mírame) o que espera a que la persona los haga (modo Hazlo tú).
 * Aquí solo hay lógica pura; el dibujo está en Simulation.tsx.
 */

export type SimKind = 'text' | 'button' | 'field' | 'tile' | 'row' | 'chip' | 'nav';

export interface SimElement {
  id: string;
  kind: SimKind;
  label: string;
  /** Texto de apoyo: la pista de un campo o el detalle de una fila. */
  sub?: string;
  /** Valor mostrado (campo escrito, cifra de un tile…). */
  value?: string;
  /** Empieza oculto y aparece cuando un paso lo pide con `show`. */
  hidden?: boolean;
  primary?: boolean;
}

export interface SimScreen {
  id: string;
  title: string;
  elements: SimElement[];
}

export interface SimStep {
  screen: string;
  /** Elemento sobre el que actúa el cursor. */
  target: string;
  /** Lo que se lee en voz alta y se muestra como subtítulo. */
  say: string;
  /** Texto que se escribe en el campo objetivo. */
  type?: string;
  /** Cambia el valor mostrado de otros elementos (id → valor). */
  set?: Record<string, string>;
  show?: string[];
  hide?: string[];
}

export interface Simulation {
  id: string;
  moduleId: string;
  title: string;
  /** Marco: ventana de computador o celular. */
  frame: 'pc' | 'movil';
  summary: string;
  screens: SimScreen[];
  steps: SimStep[];
}

export interface SimState {
  step: SimStep | null;
  screen: SimScreen;
  /** Valor de cada elemento que tiene uno propio. */
  values: Record<string, string>;
  visible: Set<string>;
  /** Elementos sobre los que ya se actuó. */
  done: Set<string>;
}

/** Estado de la pantalla justo ANTES de ejecutar el paso `index` (con `index === steps.length` es el final). */
export function stateAt(sim: Simulation, index: number): SimState {
  const values: Record<string, string> = {};
  const visible = new Set<string>();
  const done = new Set<string>();
  for (const screen of sim.screens) {
    for (const element of screen.elements) {
      if (!element.hidden) visible.add(element.id);
      if (element.value !== undefined) values[element.id] = element.value;
    }
  }
  const applied = Math.min(Math.max(index, 0), sim.steps.length);
  for (let i = 0; i < applied; i += 1) {
    const step = sim.steps[i];
    done.add(step.target);
    if (step.type !== undefined) values[step.target] = step.type;
    Object.assign(values, step.set);
    step.show?.forEach(id => visible.add(id));
    step.hide?.forEach(id => visible.delete(id));
  }
  const step = sim.steps[index] ?? null;
  const lastScreen = sim.steps[Math.max(applied - 1, 0)]?.screen ?? sim.screens[0].id;
  const screenId = step?.screen ?? lastScreen;
  const screen = sim.screens.find(item => item.id === screenId) ?? sim.screens[0];
  return { step, screen, values, visible, done };
}

/** Lo que muestra la pantalla mientras el paso `index` se está ejecutando (ya con sus cambios). */
export function stateDuring(sim: Simulation, index: number): SimState {
  const after = stateAt(sim, index + 1);
  const step = sim.steps[index] ?? null;
  return { ...after, step, screen: stateAt(sim, index).screen };
}

/** Tiempo razonable para leer un texto sin voz. */
export const readTimeMs = (text: string): number => Math.max(2200, text.length * 55);

/** Errores de una simulación mal armada; vacío si está bien. */
export function validateSimulation(sim: Simulation): string[] {
  const errors: string[] = [];
  const ids = new Map<string, string>();
  for (const screen of sim.screens) {
    for (const element of screen.elements) {
      if (ids.has(element.id)) errors.push(`id repetido: ${element.id}`);
      ids.set(element.id, screen.id);
    }
  }
  if (sim.steps.length === 0) errors.push('sin pasos');
  sim.steps.forEach((step, index) => {
    const where = `paso ${index + 1}`;
    if (!sim.screens.some(screen => screen.id === step.screen)) errors.push(`${where}: pantalla desconocida ${step.screen}`);
    if (ids.get(step.target) !== step.screen) errors.push(`${where}: ${step.target} no está en la pantalla ${step.screen}`);
    else if (!stateAt(sim, index).visible.has(step.target)) errors.push(`${where}: ${step.target} todavía no es visible`);
    const target = sim.screens.flatMap(screen => screen.elements).find(element => element.id === step.target);
    if (step.type !== undefined && target?.kind !== 'field') errors.push(`${where}: solo se escribe en campos`);
    for (const id of [...(step.show ?? []), ...(step.hide ?? []), ...Object.keys(step.set ?? {})]) {
      if (!ids.has(id)) errors.push(`${where}: elemento desconocido ${id}`);
    }
    if (step.say.trim().length < 10) errors.push(`${where}: falta explicación`);
  });
  return errors;
}
