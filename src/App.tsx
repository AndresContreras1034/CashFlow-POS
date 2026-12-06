import './styles/theme.css';
import { AppProvider } from './context/AppContext';
import { AppRouter } from './routes/AppRouter';
import { useEffect } from 'react';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { syncDeveloperMode } from './utils/developerMode';

function App() {
  useEffect(() => {
    if (!isTauri()) return;

    void invoke('show_main_window').catch((error: unknown) => {
      console.error('No se pudo mostrar la ventana principal:', error);
    });
    void syncDeveloperMode();
  }, []);

  return (
    <AppProvider>
      <AppRouter />
    </AppProvider>
  );
}

export default App;

