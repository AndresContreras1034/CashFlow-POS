import './styles/theme.css';
import './styles/base.css';
import { AppProvider } from './context/AppContext';
import { AppRouter } from './routes/AppRouter';
import { useEffect } from 'react';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { syncDeveloperMode } from './utils/developerMode';
import { isMobileApp } from './utils/mobileMode';
import { WorkerSetupGate } from './components/workers/WorkerSetupGate';
import { LoginGate } from './components/workers/LoginGate';
import { DatabaseSetupGate } from './components/connection/DatabaseSetupGate';

function App() {
  useEffect(() => {
    if (isMobileApp()) {
      // Deja lista la base y los productos para que Inventario y Ventas abran al instante.
      void import('./services/mobileApp.service')
        .then(mobile => mobile.warmUp())
        .catch((error: unknown) => console.error('No se pudo precargar la base del celular:', error));
      return;
    }
    // El celular no tiene backend de escritorio.
    if (!isTauri()) return;

    void invoke('show_main_window').catch((error: unknown) => {
      console.error('No se pudo mostrar la ventana principal:', error);
    });
    void syncDeveloperMode();
  }, []);

  return (
    <WorkerSetupGate>
      <LoginGate>
        <DatabaseSetupGate>
          <AppProvider>
            <AppRouter />
          </AppProvider>
        </DatabaseSetupGate>
      </LoginGate>
    </WorkerSetupGate>
  );
}

export default App;

