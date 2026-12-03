import { useEffect, useRef } from 'react';
import { recursoAtivo } from '../config/recursosBackend';
import { useAuth } from '../contexts/AuthContext';
import { useFilaOfflineOpcional } from '../contexts/FilaOfflineContext';
import { ApiError, tokenStorage } from '../services/api/http';
import { percursoGpsApi } from '../services/api/percursoGpsApi';
import { criarControladorCapturaPeriodicaPwa } from '../services/capturaPeriodicaGpsPwa';
import { listarItensDaConta } from '../services/offline/filaOfflineDb';
import { grupoCausalDaViagem } from '../services/offline/filaOfflineTipos';
import { criarEntregaPercursoGps } from '../services/entregaPercursoGps';
import {
  EVENTO_LOTE_PERCURSO_SINCRONIZADO,
  type DetalheLotePercursoSincronizado,
} from '../services/offline/motorFilaOffline';

export function useCapturaPercursoMotorista(aoFalhar: (mensagem: string) => void) {
  const { usuario, versaoSessao, geracaoSessao, sessaoFilaVigente } = useAuth();
  const filaOffline = useFilaOfflineOpcional();
  const sincronizarFilaRef = useRef<(() => Promise<void>) | undefined>(undefined);
  sincronizarFilaRef.current = filaOffline?.sincronizarAgora;
  const captura = useRef<ReturnType<typeof criarControladorCapturaPeriodicaPwa> | null>(null);
  const motoristaId =
    usuario && ['MOTORISTA_FROTA', 'MOTORISTA_SVO'].includes(usuario.perfil) ? usuario.id : null;
  const perfilMotorista = motoristaId ? usuario!.perfil : null;
  const filaOfflineAtiva = recursoAtivo('filaOffline');
  const capturaPronta =
    !filaOfflineAtiva ||
    (filaOffline?.sessaoPronta?.() === true && filaOffline.modoArmazenamento === 'INDEXEDDB');

  useEffect(() => {
    if (!motoristaId || !perfilMotorista || !capturaPronta || !recursoAtivo('capturaPeriodica'))
      return;
    const revisao = tokenStorage.revisao();
    const sessaoValida = () =>
      tokenStorage.revisao() === revisao &&
      tokenStorage.get() !== null &&
      (!filaOfflineAtiva || sessaoFilaVigente?.() !== false);

    const entrega = criarEntregaPercursoGps(
      filaOfflineAtiva
        ? {
            sessaoValida: () =>
              tokenStorage.get() !== null &&
              (sessaoFilaVigente?.() ?? tokenStorage.revisao() === revisao),
            aoFalhar,
            aoPerderAcesso: () => {
              void captura.current?.revalidar();
            },
            persistencia: {
              contaId: motoristaId,
              perfil: perfilMotorista,
              geracaoSessao: geracaoSessao ?? null,
              aoPersistirLote: () => {
                void sincronizarFilaRef.current?.();
              },
            },
          }
        : {
            sessaoValida,
            aoFalhar,
            aoPerderAcesso: () => {
              void captura.current?.revalidar();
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
          },
    );

    const controlador = criarControladorCapturaPeriodicaPwa({
      obterContexto: percursoGpsApi.consultarCaptura,
      aoEmitirAmostra: entrega.adicionar,
      ehFalhaDeConexao: (erro) => erro instanceof ApiError && erro.status === 0,
      sessaoValida,
    });
    captura.current = controlador;

    // Quando a fila offline está ativa, somente o motor único emite este evento após recibo válido
    // E confirmação de que o grupo causal inteiro está drenado (sem lacunas/falhas/expirados).
    const aoReconciliarPeloMotor = (evento: Event) => {
      const detalhe = (evento as CustomEvent<DetalheLotePercursoSincronizado>).detail;
      if (!detalhe || detalhe.contaId !== motoristaId || detalhe.perfil !== perfilMotorista) {
        return;
      }
      if (!sessaoValida()) return;
      const { lote } = detalhe;
      const confirmadoLocal = () =>
        sessaoValida() &&
        entrega.drenado() &&
        controlador.confirmouPonto(lote, lote.geracao, lote.amostras.at(-1));
      const reconciliado = async () => {
        if (!confirmadoLocal()) return false;
        const itens = await listarItensDaConta(motoristaId, perfilMotorista);
        const grupo = grupoCausalDaViagem('ADMINISTRATIVA', lote.viagemId);
        return confirmadoLocal() && !itens.some((item) => item.grupoCausal === grupo);
      };
      if (
        lote.operacao === 'ADMINISTRATIVA' &&
        recursoAtivo('confirmacaoAutomatica') &&
        confirmadoLocal()
      ) {
        window.dispatchEvent(
          new CustomEvent('fsph:gps-percurso-reconciliado', {
            detail: { viagemId: lote.viagemId, reconciliado },
          }),
        );
      }
    };

    const sincronizar = () => {
      void entrega.sincronizar().catch((erro: unknown) => {
        if (sessaoValida())
          aoFalhar(erro instanceof Error ? erro.message : 'Falha ao guardar o percurso.');
      });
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
    if (filaOfflineAtiva) {
      window.addEventListener(EVENTO_LOTE_PERCURSO_SINCRONIZADO, aoReconciliarPeloMotor);
    }
    controlador.iniciar();
    return () => {
      encerrar();
      pararAoMudarSessao();
      clearInterval(revalidarAcesso);
      window.removeEventListener('online', sincronizar);
      document.removeEventListener('visibilitychange', sincronizar);
      if (filaOfflineAtiva) {
        window.removeEventListener(EVENTO_LOTE_PERCURSO_SINCRONIZADO, aoReconciliarPeloMotor);
      }
      captura.current = null;
    };
  }, [
    motoristaId,
    perfilMotorista,
    versaoSessao,
    geracaoSessao,
    filaOfflineAtiva,
    capturaPronta,
    aoFalhar,
    sessaoFilaVigente,
  ]);

  return captura;
}
