import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import { applyTheme, loadSavedTheme } from './utils/theme';
import { applySavedTypography } from './utils/typography';
import { installWheelGuard } from './utils/wheelGuard';

installWheelGuard();
applyTheme(loadSavedTheme());
applySavedTypography();

ReactDOM.createRoot(document.getElementById('root') as HTMLElement).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);