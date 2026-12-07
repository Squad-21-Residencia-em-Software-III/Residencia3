import { aplicarTemaNoDocumento, carregarTema, contaTemaInicial, temaSempreAnonimo } from './utils/preferenciasTema';

const conta = temaSempreAnonimo(window.location.pathname) ? null : contaTemaInicial();
const resolvido = aplicarTemaNoDocumento(carregarTema(conta));
document.documentElement.style.backgroundColor = resolvido === 'escuro' ? '#161c26' : '#f4f6f8';
