import { useEffect, useRef } from 'react';
import { recursoAtivo } from '../config/recursosBackend';
import { useAuth } from '../contexts/AuthContext';
import { ApiError, tokenStorage } from '../services/api/http';
import { percursoGpsApi } from '../services/api/percursoGpsApi';
import { criarControladorCapturaPeriodicaPwa } from '../services/capturaPeriodicaGpsPwa';
import { criarEntregaPercursoGps } from '../services/entregaPercursoGps';

export function useCapturaPercursoMotorista(aoFalhar: (mensagem: string) => void) {
  const { usuario, versaoSessao } = useAuth();
  const captura = useRef<ReturnType<typeof criarControladorCapturaPeriodicaPwa> | null>(null);
  const motoristaId =
    usuario && ['MOTORISTA_FROTA', 'MOTORISTA_SVO'].includes(usuario.perfil) ? usuario.id : null;
  const perfilMotorista = motoristaId ? usuario!.perfil : null;

  useEffect(() => {
    if (!motoristaId || !perfilMotorista || !recursoAtivo('capturaPeriodica')) return;
    const revisao = tokenStorage.revisao();
    const sessaoValida = () => tokenStorage.revisao() === revisao && tokenStorage.get() !== null;
    const entrega = criarEntregaPercursoGps({
      sessaoValida,
      aoFalhar,
      aoPerderAcesso: () => {
        void captura.current?.revalidar();
      },
      persistencia: {
        contaId: motoristaId,
        perfil: perfilMotorista,
      },
      aoReceber: (lote, filaVazia) => {
        const reconciliado = () =>
          filaVazia() && controlador.confirmouPonto(lote, lote.geracao, lote.amostras.at(-1));
        if (
          lote.operacao === 'ADMINISTRATIVA' &&
          recursoAtivo('confirmacaoAutomatica') &&
          reconciliado()
        ) {
          window.dispatchEvent(
            new CustomEvent('fsph:gps-percurso-reconciliado', {
              detail: { viagemId: lote.viagemId, reconciliado },
            }),
          );
        }
      },
    });
    const controlador = criarControladorCapturaPeriodicaPwa({
      obterContexto: percursoGpsApi.consultarCaptura,
      aoEmitirAmostra: entrega.adicionar,
      ehFalhaDeConexao: (erro) => erro instanceof ApiError && erro.status === 0,
      sessaoValida,
    });
    captura.current = controlador;
    const sincronizar = () => {
      void entrega.sincronizar();
    };
    const encerrar = () => {
      controlador.parar();
      entrega.encerrar();
    };
    const pararAoMudarSessao = tokenStorage.aoMudar(encerrar);
    const revalidarAcesso = setInterval(() => {
      void controlador.revalidar();
    }, 60_000);
    window.addEventListener('online', sincronizar);
    document.addEventListener('visibilitychange', sincronizar);
    controlador.iniciar();
    return () => {
      encerrar();
      pararAoMudarSessao();
      clearInterval(revalidarAcesso);
      window.removeEventListener('online', sincronizar);
      document.removeEventListener('visibilitychange', sincronizar);
      captura.current = null;
    };
  }, [motoristaId, perfilMotorista, versaoSessao, aoFalhar]);

  return captura;
}
