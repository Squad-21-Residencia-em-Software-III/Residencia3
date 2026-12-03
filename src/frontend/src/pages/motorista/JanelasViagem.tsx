import type { Viagem } from '../../types/viagem';
import { DrawerDetalhesViagem } from '../viagens/DrawerDetalhesViagem';
import { ModalChegadaLocalSvo } from '../viagens/ModalChegadaLocalSvo';
import { ModalFinalizarViagem } from '../viagens/ModalFinalizarViagem';
import { ModalIniciarViagem } from '../viagens/ModalIniciarViagem';
import { AvisoFlutuante } from './comuns';
import type { ViagensMotorista } from './useViagensMotorista';

/** Detalhes, saída, chegada e avisos, compartilhados por Início e Viagens. */
export function JanelasViagem({ painel }: { painel: ViagensMotorista }) {
  const { iniciando, finalizando, chegando, detalhes, podeExecutar } = painel;
  const reconciliar = (viagem: Viagem, fechar: () => void) => async (contexto: Parameters<ViagensMotorista['reconciliarOperacao']>[1], signal: AbortSignal) => {
    const resultado = await painel.reconciliarOperacao(viagem, contexto, signal);
    if (signal.aborted) return resultado;
    if (resultado.status === 'CONCLUIDO' || resultado.status === 'OBSOLETO') fechar();
    return resultado;
  };
  /** Fecha os detalhes antes da ação, que abre a própria janela ou mostra um aviso. */
  const aposFechar = (acao: (v: Viagem) => void) => (v: Viagem) => {
    painel.fecharDetalhes();
    acao(v);
  };
  return (
    <>
      <DrawerDetalhesViagem
        compacto
        viagem={detalhes}
        acessoRoteiroSvo={
          painel.isSvo
            ? {
                perfil: 'motorista',
                podeEncerrar: podeExecutar,
                onEncerrado: painel.recarregar,
              }
            : undefined
        }
        onClose={painel.fecharDetalhes}
        onIniciar={
          podeExecutar && !painel.saidaBloqueada ? aposFechar(painel.setIniciando) : undefined
        }
        onFinalizar={podeExecutar ? aposFechar(painel.setFinalizando) : undefined}
        onRegistrarChegada={
          podeExecutar && painel.isSvo
            ? async (v) => {
                painel.fecharDetalhes();
                await painel.registrarChegada(v);
              }
            : undefined
        }
        registrandoChegada={detalhes !== null && painel.chegadasPendentes.has(detalhes.id)}
      />
      {iniciando && (
        <ModalIniciarViagem
          compacto
          kmReferencia={painel.kmDoVeiculo(iniciando.veiculo_id)}
          viagem={iniciando}
          onClose={() => painel.setIniciando(null)}
          onSalvar={painel.salvarInicio}
          onReconciliarOperacao={reconciliar(iniciando, () => painel.setIniciando(null))}
        />
      )}
      {finalizando && (
        <ModalFinalizarViagem
          compacto
          viagem={finalizando}
          onClose={() => painel.setFinalizando(null)}
          onSalvar={painel.salvarFim}
          onEntregue={() => painel.abrirDetalhes(finalizando)}
          onReconciliarOperacao={reconciliar(finalizando, () => painel.setFinalizando(null))}
        />
      )}
      {chegando && (
        <ModalChegadaLocalSvo
          compacto
          viagem={chegando}
          onClose={() => painel.setChegando(null)}
          onConfirmar={painel.confirmarChegadaComGps}
          onReconciliarOperacao={reconciliar(chegando, () => painel.setChegando(null))}
        />
      )}
      <AvisoFlutuante aviso={painel.aviso} onFechar={painel.fecharAviso} />
    </>
  );
}
