import './styles/mobile-base.css';
import './styles/mobile-ui.css';
import './styles/liquid-pill.css';
import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import { applyTheme, loadSavedTheme } from './utils/theme';
import { isMobileApp } from './utils/mobileMode';

// Marca el celular para que mobile-base.css solo afecte a Android.
if (isMobileApp()) document.documentElement.classList.add('is-mobile-app');

applyTheme(loadSavedTheme());

ReactDOM.createRoot(document.getElementById('root') as HTMLElement).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);