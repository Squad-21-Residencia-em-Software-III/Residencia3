import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './styles/global.css';
import './styles/tema.css';
import './styles/paletas.css';
import './styles/acessibilidade.css';
import App from './App';
import { aplicarNoDocumento, carregarPreferencias } from './utils/preferenciasAcessibilidade';
// O tema já foi aplicado pelo script clássico no head.
aplicarNoDocumento(carregarPreferencias(null));

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
