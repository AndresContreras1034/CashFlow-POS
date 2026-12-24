import React, { useEffect, useState } from 'react';
import { listSilentWorkers, type SilentWorker } from '../../services/fieldTeam.service';
import { silentText } from '../../utils/silentWorkers';

/** ADM-22: aviso para llamar a quien lleva días sin mandar nada. No bloquea nada. */
export const SilentWorkersNotice: React.FC<{ hours?: number }> = ({ hours = 48 }) => {
  const [workers, setWorkers] = useState<SilentWorker[]>([]);
  useEffect(() => {
    let alive = true;
    listSilentWorkers(hours).then(list => { if (alive) setWorkers(list); }).catch(() => undefined);
    return () => { alive = false; };
  }, [hours]);
  if (workers.length === 0) return null;
  return (
    <div className="workers-silent" role="status">
      <strong>{`Celular sin señal (${workers.length})`}</strong>
      <ul>{workers.map(worker => <li key={worker.worker_id}>{silentText(worker)}</li>)}</ul>
      <small>Es un aviso: puede estar trabajando y aún no cerrar la jornada. Llámalo si es raro.</small>
    </div>
  );
};
