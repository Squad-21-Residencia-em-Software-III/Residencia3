import { useEffect, useRef, useState } from 'react';
import { comTravaDeSincronizacao } from '../../services/offline/motorFilaOffline';
import { ApiError } from '../../services/api/http';
import { paradasAdministrativasApi } from '../../services/api/paradasAdministrativasApi';

type Estado = 'oculto' | 'apresentar' | 'pendente';

/** Solicita e avalia somente com a tela visível; tempo e evidência pertencem ao servidor. */
export function useConfirmacaoAutomaticaParada(opcoes: {
  ativa: boolean;
  filaAtiva: boolean;
  contexto: string;
  viagemId: number;
  paradaId: number | null;
  versao: number | null;
  aoPerderAcesso: (erro: unknown) => boolean;
  aoAtualizar: (confirmada: boolean) => void;
}) {
  const { ativa, filaAtiva, contexto, viagemId, paradaId, versao } = opcoes;
  const [estado, setEstado] = useState<Estado>('oculto');
  const [erro, setErro] = useState<string | null>(null);
  const callbacks = useRef(opcoes);
  callbacks.current = opcoes;
  const ciclo = useRef(0);
  const operacao = useRef<AbortController | null>(null);
  const ocupado = useRef(false);

  useEffect(() => {
    ++ciclo.current;
    setEstado('oculto');
    setErro(null);
    ocupado.current = false;
    if (!ativa || paradaId === null || versao === null) return;
    const meuCiclo = ciclo.current;
    const valido = (controle: AbortController) =>
      meuCiclo === ciclo.current &&
      !controle.signal.aborted &&
      callbacks.current.ativa &&
      callbacks.current.contexto === contexto &&
      callbacks.current.viagemId === viagemId &&
      callbacks.current.paradaId === paradaId &&
      callbacks.current.versao === versao &&
      document.visibilityState === 'visible';
    async function verificar(reconciliado?: () => boolean | Promise<boolean>) {
      if (ocupado.current || document.visibilityState !== 'visible' || !navigator.onLine) return;
      ocupado.current = true;
      const controle = new AbortController();
      operacao.current = controle;
      try {
        const estadoServidor = await paradasAdministrativasApi.consultarProximidade(
          viagemId,
          paradaId!,
          versao!,
          controle.signal,
        );
        if (!valido(controle)) return;
        setErro(null);
        if (!estadoServidor.vigente) {
          setEstado('oculto');
          callbacks.current.aoAtualizar(false);
          return;
        }
        if (estadoServidor.apresentado) {
          setEstado('pendente');
          const avaliar = async (sinalTrava?: AbortSignal) => {
            if (!(await reconciliado?.()) || !valido(controle) || sinalTrava?.aborted) return;
            sinalTrava?.addEventListener('abort', () => controle.abort(), { once: true });
            return paradasAdministrativasApi.avaliarPermanencia(
              viagemId,
              paradaId!,
              controle.signal,
            );
          };
          const execucao = filaAtiva
            ? await comTravaDeSincronizacao((_, signal) => avaliar(signal))
            : { executou: true as const, resultado: await avaliar() };
          if (!execucao.executou || !execucao.resultado) return;
          const resultado = execucao.resultado;
          if (!valido(controle)) return;
          if (resultado.confirmada) {
            setEstado('oculto');
            callbacks.current.aoAtualizar(true);
          } else if (
            [
              'VIAGEM_INATIVA',
              'PARADA_JA_DECIDIDA_OU_FORA_DA_ORDEM',
              'PEDIDO_DESATUALIZADO',
              'PEDIDO_AUSENTE_OU_RESPONDIDO',
              'PEDIDO_NAO_APRESENTADO',
              'SESSAO_APRESENTACAO_INVALIDA',
            ].includes(resultado.motivo)
          ) {
            setEstado('oculto');
            callbacks.current.aoAtualizar(false);
          }
        } else {
          setEstado(estadoServidor.proximidade ? 'apresentar' : 'oculto');
        }
      } catch (e) {
        if (!valido(controle)) return;
        if (callbacks.current.aoPerderAcesso(e)) return;
        setEstado('oculto');
        if (
          e instanceof ApiError &&
          (e.status === 409 || (e.status === 404 && e.codigo !== 'RECURSO_DESATIVADO'))
        )
          callbacks.current.aoAtualizar(false);
        else if (!(e instanceof ApiError && e.status === 404))
          setErro(
            'Não foi possível verificar a confirmação automática. Você pode registrar a parada manualmente.',
          );
      } finally {
        if (valido(controle)) {
          ocupado.current = false;
          operacao.current = null;
        }
      }
    }
    const aoReconciliar = (evento: Event) => {
      const detalhe = (
        evento as CustomEvent<{ viagemId: number; reconciliado: () => boolean | Promise<boolean> }>
      ).detail;
      if (detalhe?.viagemId === viagemId) {
        void Promise.resolve(detalhe.reconciliado())
          .then((pronto) => {
            if (pronto) void verificar(detalhe.reconciliado);
          })
          .catch(() => undefined);
      }
    };
    const visibilidade = () => {
      if (document.visibilityState === 'visible') void verificar();
      else {
        operacao.current?.abort();
        ocupado.current = false;
        setEstado('oculto');
      }
    };
    const online = () => {
      void verificar();
    };
    const offline = () => {
      operacao.current?.abort();
      ocupado.current = false;
    };
    window.addEventListener('fsph:gps-percurso-reconciliado', aoReconciliar);
    window.addEventListener('online', online);
    window.addEventListener('offline', offline);
    document.addEventListener('visibilitychange', visibilidade);
    void verificar();
    return () => {
      ++ciclo.current;
      operacao.current?.abort();
      ocupado.current = false;
      window.removeEventListener('fsph:gps-percurso-reconciliado', aoReconciliar);
      window.removeEventListener('online', online);
      window.removeEventListener('offline', offline);
      document.removeEventListener('visibilitychange', visibilidade);
    };
  }, [ativa, filaAtiva, contexto, viagemId, paradaId, versao]);

  useEffect(() => {
    if (
      !ativa ||
      estado !== 'apresentar' ||
      paradaId === null ||
      versao === null ||
      document.visibilityState !== 'visible' ||
      ocupado.current
    )
      return;
    const meuCiclo = ciclo.current;
    const controle = new AbortController();
    operacao.current = controle;
    ocupado.current = true;
    void paradasAdministrativasApi
      .solicitarConfirmacao(viagemId, paradaId, versao, controle.signal)
      .then(() => {
        if (
          meuCiclo === ciclo.current &&
          !controle.signal.aborted &&
          callbacks.current.ativa &&
          callbacks.current.contexto === contexto &&
          callbacks.current.paradaId === paradaId &&
          callbacks.current.versao === versao &&
          document.visibilityState === 'visible'
        )
          setEstado('pendente');
      })
      .catch((e: unknown) => {
        if (
          meuCiclo !== ciclo.current ||
          controle.signal.aborted ||
          !callbacks.current.ativa ||
          callbacks.current.contexto !== contexto ||
          callbacks.current.paradaId !== paradaId ||
          callbacks.current.versao !== versao
        )
          return;
        if (callbacks.current.aoPerderAcesso(e)) return;
        setEstado('oculto');
        if (
          e instanceof ApiError &&
          (e.status === 409 || (e.status === 404 && e.codigo !== 'RECURSO_DESATIVADO'))
        )
          callbacks.current.aoAtualizar(false);
        else setErro('Não foi possível registrar a solicitação. Você pode confirmar manualmente.');
      })
      .finally(() => {
        if (meuCiclo === ciclo.current && !controle.signal.aborted) {
          ocupado.current = false;
          operacao.current = null;
        }
      });
    return () => {
      controle.abort();
      ocupado.current = false;
    };
  }, [ativa, estado, contexto, viagemId, paradaId, versao]);

  return { estado, erro };
}
