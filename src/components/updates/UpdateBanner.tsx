import React, { useEffect, useState } from 'react';
import { isTauri } from '@tauri-apps/api/core';
import { Modal } from '../ui/Modal';
import { useAuth } from '../../context/AuthContext';
import { hasRole } from '../../types/auth';
import { isMobileApp } from '../../utils/mobileMode';
import { checkForUpdate, type AvailableUpdate } from '../../services/updates.service';
import { UpdatePanel } from './UpdatePanel';
import './Updates.css';

/** Una consulta por arranque, solo para administradores; sin internet no molesta. */
let checkedThisSession = false;

export const UpdateBanner: React.FC = () => {
  const { user } = useAuth();
  const isAdmin = hasRole(user?.role, 'admin');
  const [update, setUpdate] = useState<AvailableUpdate | null>(null);
  const [dismissed, setDismissed] = useState(false);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!isAdmin || checkedThisSession || !isTauri() || isMobileApp()) return;
    checkedThisSession = true;
    checkForUpdate()
      .then(setUpdate)
      .catch((cause: unknown) => console.info('Sin consulta de actualizaciones:', cause));
  }, [isAdmin]);

  if (!isAdmin || !update || dismissed) return null;

  return (
    <div className="updates-banner" role="status">
      <span>
        Hay una versión nueva de CashFlow POS: <strong>{update.version}</strong>.
      </span>
      <span className="updates-banner-actions">
        <button type="button" className="btn btn-primary" onClick={() => setOpen(true)}>
          Ver e instalar
        </button>
        <button type="button" className="btn btn-ghost" onClick={() => setDismissed(true)}>
          Más tarde
        </button>
      </span>
      {open && (
        <Modal title="Actualizar CashFlow POS" onClose={() => setOpen(false)} width={520}>
          <UpdatePanel initial={update} />
        </Modal>
      )}
    </div>
  );
};
