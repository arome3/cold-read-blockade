import '@fontsource/space-grotesk/300.css';
import '@fontsource/space-grotesk/400.css';
import '@fontsource/space-grotesk/500.css';
import '@fontsource/inter/400.css';
import '@fontsource/inter/500.css';
import '@fontsource/inter/600.css';
import '@fontsource/chakra-petch/500.css';
import '@fontsource/chakra-petch/600.css';
import '@fontsource/chakra-petch/700.css';
import '@fontsource/jetbrains-mono/400.css';
import '@fontsource/jetbrains-mono/500.css';
import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { Probe } from './chain/Probe';
import './styles.css';

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    {location.search.includes('probe') ? <Probe /> : <App />}
  </React.StrictMode>,
);
