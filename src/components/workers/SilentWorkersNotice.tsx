import React from 'react';
import { useRead } from '../../hooks/useRead';
import { ReadError } from '../ui/ReadError';
import { listSilentWorkers, type SilentWorker } from '../../services/fieldTeam.service';
import { silentText } from '../../utils/silentWorkers';

/** ADM-22: aviso para llamar a quien lleva días sin mandar nada. No bloquea nada. */
export const SilentWorkersNotice: React.FC<{ hours?: number }> = ({ hours = 48 }) => {
  const { state, retry } = useRead<SilentWorker[]>(() => listSilentWorkers(hours), [hours]);
  // Sin lectura no se puede decir «nadie está callado»: se avisa en vez de callar.
  if (state.status === 'error') return <ReadError state={state} label="los celulares sin señal" onRetry={retry} />;
  const workers = state.status === 'ok' ? state.value : (state.last ?? []);
  if (workers.length === 0) return null;
  return (
    <div className="workers-silent" role="status">
      <strong>{`Celular sin señal (${workers.length})`}</strong>
      <ul>{workers.map(worker => <li key={worker.worker_id}>{silentText(worker)}</li>)}</ul>
      <small>Es un aviso: puede estar trabajando y aún no cerrar la jornada. Llámalo si es raro.</small>
    </div>
  );
};
