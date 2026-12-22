import './styles/theme.css';
import './styles/base.css';
import './styles/ui.css';
import './styles/pill-nav.css';
import { AppRouter } from './routes/AppRouter';
import { ErrorBoundary } from './components/ui/ErrorBoundary';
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
    // Último recurso: si falla algo fuera de las páginas (puertas, layout), no queda la ventana en blanco.
    <ErrorBoundary scope="app">
      <AppRouter />
    </ErrorBoundary>
  );
}

export default App;

