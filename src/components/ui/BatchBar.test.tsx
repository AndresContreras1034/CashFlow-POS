import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { BatchBarView, type BatchPhase } from './BatchBar';

const words = {
  one: 'edición', many: 'ediciones', approvedOne: 'edición aplicada', approvedMany: 'ediciones aplicadas',
  rejectedOne: 'edición rechazada', rejectedMany: 'ediciones rechazadas',
};
const noop = () => undefined;
const view = (phase: BatchPhase, over: Partial<Parameters<typeof BatchBarView>[0]> = {}) => renderToString(
  <BatchBarView
    words={words} approveLabel="Aprobar seleccionadas" rejectLabel="Rechazar seleccionadas" rejectNeedsReason
    selected={3} visible={10} workers={[{ id: 'w1', name: 'Ana' }]} workerId="" phase={phase} reason=""
    onWorker={noop} onSelectAll={noop} onClear={noop} onReason={noop} onAsk={noop} onCancel={noop}
    onConfirm={noop} onDismissSummary={noop} {...over}
  />,
).replace(/<!-- -->/g, '');

describe('barra de acciones en lote', () => {
  it('en reposo ofrece filtro por vendedor, seleccionar todo y los dos botones con el conteo', () => {
    const html = view({ kind: 'idle' });
    expect(html).toContain('Ana');
    expect(html).toContain('Seleccionar las 10 de la lista');
    expect(html).toContain('Aprobar seleccionadas (3)');
    expect(html).toContain('Rechazar seleccionadas (3)');
    expect(html).toContain('3 ediciones seleccionadas');
  });
  it('sin selección los botones están desactivados', () => {
    const html = view({ kind: 'idle' }, { selected: 0 });
    expect(html).toContain('Ninguna edición seleccionada');
    expect(html.match(/disabled=""/g)?.length).toBeGreaterThanOrEqual(3);
  });
  it('pide confirmación explícita con el conteo y, al rechazar, un motivo obligatorio', () => {
    const html = view({ kind: 'confirm', decision: 'reject' });
    expect(html).toContain('Vas a rechazar 3 ediciones');
    expect(html).toContain('Motivo para todas (obligatorio)');
    expect(html).toContain('Sí, rechazar 3 ediciones');
    expect(html).toMatch(/Sí, rechazar 3 ediciones<\/button>/);
    // sin motivo, el botón de confirmar está desactivado
    expect(html).toMatch(/disabled=""[^>]*>Sí, rechazar/);
  });
  it('aprobar no pide motivo', () => {
    const html = view({ kind: 'confirm', decision: 'approve' }, { confirmNote: '2 son de un período liquidado' });
    expect(html).toContain('Vas a aprobar 3 ediciones');
    expect(html).not.toContain('Motivo para todas');
    expect(html).toContain('2 son de un período liquidado');
  });
  it('muestra el progreso mientras trabaja', () => {
    const html = view({ kind: 'running', decision: 'approve', progress: { finished: 4, total: 10, current: null } });
    expect(html).toContain('Procesando 5 de 10');
    expect(html).toContain('action-spinner');
  });
  it('al terminar resume éxitos y fallos y nombra cada fallo', () => {
    const html = view({
      kind: 'summary', decision: 'approve', labelOf: item => String(item),
      result: { done: ['a', 'b'], failed: [{ item: 'c', error: 'Período liquidado' }] },
    });
    expect(html).toContain('2 ediciones aplicadas y 1 falló');
    expect(html).toContain('<strong>c</strong>: Período liquidado');
    expect(html).toContain('Entendido');
  });
});
