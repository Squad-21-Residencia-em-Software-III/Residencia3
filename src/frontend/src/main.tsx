import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './styles/global.css';
import './styles/tema.css';
import './styles/acessibilidade.css';
import './styles/paletas.css';
import App from './App';
import { aplicarNoDocumento, carregarPreferencias } from './utils/preferenciasAcessibilidade';
import { aplicarTemaNoDocumento, carregarTemaSessao, TEMA_PADRAO } from './utils/preferenciasTema';
import { ehRotaPublicaAnonima } from './utils/rotasPublicas';

// Antes do primeiro desenho, para a tela não piscar no tema, tamanho e cores padrão (SCRUM-303 e SCRUM-305).
// Portal externo e login iniciam sempre no modo claro; rotas internas restauram o tema da sessão ativa.
const rotaInicial = window.location.pathname;
const temaInicial =
  rotaInicial === '/login' || ehRotaPublicaAnonima(rotaInicial) ? TEMA_PADRAO : carregarTemaSessao();
aplicarTemaNoDocumento(temaInicial);
aplicarNoDocumento(carregarPreferencias(null));

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
