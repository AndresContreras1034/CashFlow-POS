import './styles/theme.css';
import './styles/base.css';
import { AppRouter } from './routes/AppRouter';
import { useEffect } from 'react';
import { invoke, isTauri } from '@tauri-apps/api/core';

function App() {
  useEffect(() => {
    if (!isTauri()) return;

    void invoke('show_main_window').catch((error: unknown) => {
      console.error('No se pudo mostrar la ventana principal:', error);
    });
  }, []);

  return (
    <AppRouter />
  );
}

export default App;

