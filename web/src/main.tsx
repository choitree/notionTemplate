import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { AppProvider, createRepo } from './app/state';
import './styles.css';

const repo = createRepo();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <AppProvider repo={repo}>
      <App />
    </AppProvider>
  </StrictMode>,
);
