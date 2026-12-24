import './styles/mobile-base.css';
import './styles/mobile-ui.css';
import './styles/mobile-access.css';
import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import { applyTheme, loadSavedTheme } from './utils/theme';
import { isMobileApp } from './utils/mobileMode';
import { applyAccessibility } from './utils/accessibility';
import { installWheelGuard } from './utils/wheelGuard';

// Marca el celular para que mobile-base.css solo afecte a Android.
if (isMobileApp()) document.documentElement.classList.add('is-mobile-app');

installWheelGuard();
applyTheme(loadSavedTheme());
// Tamaño de letra, modo sol y ahorro de batería guardados en este celular.
if (isMobileApp()) applyAccessibility();

ReactDOM.createRoot(document.getElementById('root') as HTMLElement).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);