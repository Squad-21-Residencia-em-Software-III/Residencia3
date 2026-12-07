import {
  aplicarTemaNoDocumento,
  carregarTemaDaRota,
  contaTemaInicial,
  ehRotaLogin,
  temaSempreAnonimo,
} from './utils/preferenciasTema';

const pathname = window.location.pathname;
const conta = temaSempreAnonimo(pathname) ? null : contaTemaInicial();
const resolvido = aplicarTemaNoDocumento(carregarTemaDaRota(conta, pathname));
document.documentElement.style.backgroundColor =
  resolvido === 'escuro' ? (ehRotaLogin(pathname) ? '#0b1228' : '#161c26') : '#f4f6f8';
