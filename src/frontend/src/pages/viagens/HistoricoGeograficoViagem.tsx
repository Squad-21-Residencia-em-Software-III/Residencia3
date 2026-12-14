import { useEffect, useRef, useState } from 'react';
import { Download, History } from 'lucide-react';
import { VisualizadorRotaMapa } from '../../components/mapas/VisualizadorRotaMapa';
import { Alert, Badge, Button } from '../../components/ui';
import { recursoAtivo } from '../../config/recursosBackend';
import { useAuth } from '../../contexts/AuthContext';
import { ApiError, CODIGO_CANCELADO, tokenStorage } from '../../services/api/http';
import {
  historicoGeograficoApi,
  salvarExportacaoHistorico,
  type EvidenciaGeografica,
  type HistoricoGeografico,
  type SegmentoHistorico,
} from '../../services/api/historicoGeograficoApi';
import type { AutorizacaoEfetiva } from '../../types/classesAcesso';
import type { PontoRotaMapa } from '../../types/mapa';
import { PERFIS, type Perfil } from '../../types/usuario';
import { autorizacaoPodeNaFrota, usePermissao } from '../../utils/permissoes';
import type { Viagem } from '../../types/viagem';
import {
  camadasDoHistorico,
  juntarEvidencias,
  juntarReconstrucoesRodoviarias,
  juntarSegmentos,
  linhasDeExecucao,
  planejamentoExibido,
  pontosDoPlanejamento,
  registrosSemPosicao,
  retencaoMudou,
  ROTULO_METODO,
  rotaDoHistorico,
  versoesDoRoteiro,
} from '../../utils/historicoGeografico';
import { formatarDistanciaKm } from '../../utils/geometriaRota';

// Histórico geográfico depois da viagem (SCRUM-294). Carregado só quando a pessoa pede (nunca em listas),
// sem acompanhamento ao vivo (D08). Quem vê: Administrador, gestor da operação e o motorista da própria
// viagem (Q55); o servidor confere vínculo e retenção. Exportar: só Administrador e gestor (Q56).

const PERFIS_QUE_VEEM: Record<Viagem['tipo_operacao'], Perfil[]> = {
  ADMINISTRATIVA: [PERFIS.ADMINISTRADOR, PERFIS.GESTOR_FROTA, PERFIS.MOTORISTA_FROTA],
  SVO: [PERFIS.ADMINISTRADOR, PERFIS.GESTOR_SVO, PERFIS.MOTORISTA_SVO],
};

const PERFIS_QUE_EXPORTAM: Record<Viagem['tipo_operacao'], Perfil[]> = {
  ADMINISTRATIVA: [PERFIS.ADMINISTRADOR, PERFIS.GESTOR_FROTA],
  SVO: [PERFIS.ADMINISTRADOR, PERFIS.GESTOR_SVO],
};

/** Viagem encerrada: concluída, ou cancelada depois de sair (Q59). */
export function viagemTemHistorico(viagem: Pick<Viagem, 'status' | 'data_hora_efetiva_saida'>): boolean {
  return viagem.status === 'CONCLUIDA' || (viagem.status === 'CANCELADA' && Boolean(viagem.data_hora_efetiva_saida));
}

export function podeVerHistorico(
  perfil: Perfil | undefined,
  viagem: Pick<Viagem, 'tipo_operacao'>,
  autorizacao?: AutorizacaoEfetiva | null,
): boolean {
  const ligado = viagem.tipo_operacao === 'SVO' ? recursoAtivo('mapasSvo') : recursoAtivo('mapasInternos');
  if (!ligado) return false;
  if (autorizacao !== undefined) {
    return autorizacaoPodeNaFrota(autorizacao, 'historicoGps.consultar', viagem.tipo_operacao);
  }
  return perfil !== undefined && PERFIS_QUE_VEEM[viagem.tipo_operacao].includes(perfil);
}

const MENSAGEM_ESTADO: Record<Exclude<HistoricoGeografico['estadoEvidencias'], 'DISPONIVEL'>, string> = {
  SEM_DADOS: 'Não há evidências de localização desta viagem. Viagens anteriores à captura de GPS aparecem só com o planejamento.',
  INDISPONIVEL: 'As evidências de localização estão temporariamente indisponíveis. Tente novamente mais tarde.',
  DESCARTADO: 'As evidências de localização foram removidas ao fim do prazo de retenção. O planejamento e a quilometragem continuam registrados.',
};

type Pronto = {
  fase: 'pronto';
  historico: HistoricoGeografico;
  evidencias: EvidenciaGeografica[];
  segmentos: SegmentoHistorico[];
  cursor: string | null;
};

type Estado =
  | { fase: 'inicial' }
  | { fase: 'carregando' }
  | { fase: 'erro'; mensagem: string; podeTentar: boolean }
  | Pronto;

/**
 * Junta uma página nova ao que já está na tela. Página fora de DISPONIVEL substitui tudo (nada antigo
 * fica guardado). Retenção diferente da página anterior devolve null: o acumulado não vale mais e a
 * consulta recomeça do início.
 */
export function aplicarPagina(anterior: Pronto | null, pagina: HistoricoGeografico, continuacao: boolean): Pronto | null {
  const nova: Pronto = {
    fase: 'pronto',
    historico: pagina,
    evidencias: juntarEvidencias([], pagina.evidencias),
    segmentos: juntarSegmentos([], pagina.segmentos),
    cursor: pagina.proximoCursor,
  };
  if (!continuacao || !anterior) return nova;
  if (retencaoMudou(anterior.historico, pagina)) return null;
  if (pagina.estadoEvidencias !== 'DISPONIVEL') return nova;
  const reconstrucaoRodoviaria = juntarReconstrucoesRodoviarias(
    anterior.historico.reconstrucaoRodoviaria,
    pagina.reconstrucaoRodoviaria,
  );
  return {
    ...nova,
    historico: { ...pagina, reconstrucaoRodoviaria },
    evidencias: juntarEvidencias(anterior.evidencias, pagina.evidencias),
    segmentos: juntarSegmentos(anterior.segmentos, pagina.segmentos),
  };
}

const formatarHorario = (iso: string | null) => {
  if (!iso) return '';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'short' }).format(d);
};

function mensagemDoErro(erro: unknown): { mensagem: string; podeTentar: boolean } {
  if (erro instanceof ApiError && erro.status === 403) {
    return { mensagem: 'Você não tem acesso ao histórico geográfico desta viagem.', podeTentar: false };
  }
  if (erro instanceof ApiError && erro.status === 401) {
    return { mensagem: 'Sua sessão terminou. Entre de novo para ver o histórico.', podeTentar: false };
  }
  if (erro instanceof ApiError && erro.status === 404) {
    return { mensagem: 'Histórico geográfico não encontrado para esta viagem.', podeTentar: false };
  }
  if (erro instanceof ApiError && erro.codigo === 'HISTORICO_OPERACAO_NAO_ENCERRADA') {
    return {
      mensagem: 'O histórico só fica disponível depois que o deslocamento termina. Ele ainda não foi encerrado.',
      podeTentar: true,
    };
  }
  return { mensagem: erro instanceof Error ? erro.message : 'Não foi possível carregar o histórico.', podeTentar: true };
}

function pontosDaViagem(viagem: Viagem): PontoRotaMapa[] {
  // Endereço em texto: as coordenadas de origem e destino ainda não estão na viagem (SCRUM-274)
  const pontos: PontoRotaMapa[] = [];
  if (viagem.origem) pontos.push({ tipo: 'ORIGEM', rotulo: 'Origem', endereco: viagem.origem, coordenadas: null });
  if (viagem.destino) {
    pontos.push({
      tipo: 'DESTINO',
      rotulo: viagem.tipo_operacao === 'SVO' ? 'Local da coleta' : 'Destino',
      endereco: viagem.destino,
      coordenadas: null,
    });
  }
  return pontos;
}

export function HistoricoGeograficoViagem({ viagem }: { viagem: Viagem }) {
  const { usuario, autorizacao, versaoSessao } = useAuth();
  const { podeNaFrota } = usePermissao();
  const referencia = { operacao: viagem.tipo_operacao, id: viagem.id };
  const contexto = JSON.stringify([usuario?.id ?? null, usuario?.perfil ?? null, versaoSessao, referencia.operacao, referencia.id]);
  const [estado, setEstado] = useState<Estado>({ fase: 'inicial' });
  const [contextoRenderizado, setContextoRenderizado] = useState(contexto);
  const [ocupado, setOcupado] = useState<'pagina' | 'exportacao' | null>(null);
  const [aviso, setAviso] = useState('');
  const podeConsultar = podeVerHistorico(usuario?.perfil, viagem, autorizacao);
  const podeExportar =
    usuario !== null &&
    (autorizacao !== undefined
      ? podeNaFrota('historicoGps.exportar', viagem.tipo_operacao)
      : PERFIS_QUE_EXPORTAM[viagem.tipo_operacao].includes(usuario.perfil));

  // Cada consulta, página ou exportação pertence a uma geração. Fechar o painel, recomeçar a consulta,
  // perder o acesso ou trocar de conta abre outra geração: resposta da geração antiga é descartada.
  const geracao = useRef(0);
  const controles = useRef(new Set<AbortController>());
  const trava = useRef(false);
  const estadoAtual = useRef<Estado>(estado);
  const contextoAtual = useRef(contexto);
  contextoAtual.current = contexto;
  const estadoVisivel = contextoRenderizado === contexto ? estado : { fase: 'inicial' as const };
  estadoAtual.current = estadoVisivel;

  const invalidar = () => {
    geracao.current += 1;
    for (const c of controles.current) c.abort();
    controles.current.clear();
    trava.current = false;
  };
  useEffect(() => {
    // Fechar o painel ou trocar de viagem: nada em andamento sobrevive
    return () => invalidar();
  }, []);
  useEffect(() => {
    // Conta, perfil, sessão ou viagem mudou: dados e ações anteriores deixam de valer
    invalidar();
    setContextoRenderizado(contexto);
    setOcupado(null);
    setEstado({ fase: 'inicial' });
    setAviso('');
  }, [contexto]);

  const novoControle = () => {
    const c = new AbortController();
    controles.current.add(c);
    return c;
  };
  const cancelado = (erro: unknown, c: AbortController) =>
    c.signal.aborted || (erro instanceof ApiError && erro.codigo === CODIGO_CANCELADO);

  /** Sem acesso ou sessão encerrada: nada do que estava na tela permanece. */
  const perderAcesso = (erro: unknown) => {
    invalidar();
    setOcupado(null);
    setEstado({ fase: 'erro', ...mensagemDoErro(erro) });
  };

  const carregar = async (motivo?: string) => {
    if (!podeConsultar) return;
    invalidar();
    const minha = geracao.current;
    const meuContexto = contexto;
    const c = novoControle();
    trava.current = true;
    setOcupado('pagina');
    setEstado({ fase: 'carregando' });
    setAviso('');
    try {
      const pagina = await historicoGeograficoApi.consultar(referencia, { cursor: undefined, signal: c.signal });
      if (minha !== geracao.current || meuContexto !== contextoAtual.current) return;
      setEstado(aplicarPagina(null, pagina, false)!);
      setAviso(motivo ?? 'Histórico geográfico carregado.');
    } catch (erro) {
      if (cancelado(erro, c) || minha !== geracao.current || meuContexto !== contextoAtual.current) return;
      perderAcesso(erro);
    } finally {
      controles.current.delete(c);
      if (minha === geracao.current) {
        trava.current = false;
        setOcupado(null);
      }
    }
  };

  const carregarMais = async () => {
    if (!podeConsultar) return;
    const atual = estadoAtual.current;
    if (trava.current || atual.fase !== 'pronto' || !atual.cursor) return;
    trava.current = true;
    const minha = geracao.current;
    const meuContexto = contexto;
    const c = novoControle();
    setOcupado('pagina');
    try {
      const pagina = await historicoGeograficoApi.consultar(referencia, { cursor: atual.cursor, signal: c.signal });
      if (minha !== geracao.current || meuContexto !== contextoAtual.current) return;
      const proximo = aplicarPagina(atual, pagina, true);
      if (!proximo) {
        // A retenção mudou entre as páginas: o que estava acumulado pode ter sido removido
        controles.current.delete(c);
        await carregar('A retenção das evidências mudou durante a consulta. O histórico foi recarregado do início.');
        return;
      }
      setEstado(proximo);
      setAviso(pagina.estadoEvidencias === 'DISPONIVEL' ? 'Mais pontos carregados.' : MENSAGEM_ESTADO[pagina.estadoEvidencias]);
    } catch (erro) {
      if (cancelado(erro, c) || minha !== geracao.current || meuContexto !== contextoAtual.current) return;
      if (erro instanceof ApiError && [401, 403, 404].includes(erro.status)) perderAcesso(erro);
      else setAviso(`Não foi possível carregar mais pontos: ${mensagemDoErro(erro).mensagem}`);
    } finally {
      controles.current.delete(c);
      if (minha === geracao.current) {
        trava.current = false;
        setOcupado(null);
      }
    }
  };

  const exportar = async () => {
    if (!podeExportar || trava.current || estadoAtual.current.fase !== 'pronto') return;
    trava.current = true;
    const minha = geracao.current;
    const meuContexto = contexto;
    const sessao = tokenStorage.revisao();
    const c = novoControle();
    setOcupado('exportacao');
    setAviso('Gerando a exportação...');
    try {
      const arquivo = await historicoGeograficoApi.exportar(referencia, { signal: c.signal });
      // Só salva se a tela e todo o contexto de autorização ainda forem os do pedido
      if (minha !== geracao.current || c.signal.aborted || meuContexto !== contextoAtual.current) return;
      if (sessao !== tokenStorage.revisao()) {
        setAviso('A sessão mudou durante a exportação, e o arquivo foi descartado. Exporte de novo.');
        return;
      }
      salvarExportacaoHistorico(arquivo);
      setAviso(`Exportação ${arquivo.nome} gerada.`);
    } catch (erro) {
      if (cancelado(erro, c) || minha !== geracao.current || meuContexto !== contextoAtual.current) return;
      if (erro instanceof ApiError && [401, 403, 404].includes(erro.status)) {
        perderAcesso(erro);
      } else if (erro instanceof ApiError && erro.codigo === 'HISTORICO_SEM_EVIDENCIAS') {
        controles.current.delete(c);
        trava.current = false;
        await carregar('Não há mais evidências para exportar: elas podem ter sido removidas pela retenção. O histórico foi recarregado.');
        return;
      } else {
        setAviso(`Não foi possível exportar: ${mensagemDoErro(erro).mensagem}`);
      }
    } finally {
      controles.current.delete(c);
      if (minha === geracao.current) {
        trava.current = false;
        setOcupado(null);
      }
    }
  };

  if (!podeConsultar) return null;

  return (
    <section aria-labelledby={`historico-${viagem.tipo_operacao}-${viagem.id}`} className="space-y-3">
      <h3
        id={`historico-${viagem.tipo_operacao}-${viagem.id}`}
        className="font-display text-xs font-bold tracking-wider text-text-secondary uppercase"
      >
        Histórico geográfico
      </h3>

      {estadoVisivel.fase === 'inicial' && (
        <div className="space-y-2">
          <p className="m-0 text-xs text-neutral">
            Rota planejada, pontos registrados e períodos sem sinal, depois da viagem. Não há acompanhamento ao vivo.
          </p>
          <Button type="button" variant="outline" size="sm" onClick={() => void carregar()}>
            <History size={14} aria-hidden="true" /> Ver histórico geográfico
          </Button>
        </div>
      )}

      {estadoVisivel.fase === 'carregando' && <p className="m-0 text-xs text-neutral">Carregando histórico geográfico...</p>}

      {estadoVisivel.fase === 'erro' && (
        <Alert tone={estadoVisivel.podeTentar ? 'danger' : 'warning'}>
          <span>{estadoVisivel.mensagem}</span>
          {estadoVisivel.podeTentar && (
            <Button type="button" variant="outline" size="sm" className="mt-2" onClick={() => void carregar()}>
              Tentar novamente
            </Button>
          )}
        </Alert>
      )}

      {estadoVisivel.fase === 'pronto' && (
        <ConteudoHistorico
          viagem={viagem}
          historico={estadoVisivel.historico}
          evidencias={estadoVisivel.evidencias}
          segmentos={estadoVisivel.segmentos}
          temMais={Boolean(estadoVisivel.cursor)}
          ocupado={ocupado}
          onCarregarMais={() => void carregarMais()}
          onExportar={podeExportar ? () => void exportar() : undefined}
        />
      )}

      <p role="status" className="m-0 text-xs text-neutral">
        {aviso}
      </p>
    </section>
  );
}

function ConteudoHistorico({
  viagem,
  historico,
  evidencias,
  segmentos,
  temMais,
  ocupado,
  onCarregarMais,
  onExportar,
}: {
  viagem: Viagem;
  historico: HistoricoGeografico;
  evidencias: EvidenciaGeografica[];
  segmentos: SegmentoHistorico[];
  temMais: boolean;
  ocupado: 'pagina' | 'exportacao' | null;
  onCarregarMais: () => void;
  onExportar?: () => void;
}) {
  const versoes = versoesDoRoteiro(historico);
  const disponivel = historico.estadoEvidencias === 'DISPONIVEL';
  const planejados = pontosDoPlanejamento(historico);
  const exibido = planejamentoExibido(historico);
  const execucao = linhasDeExecucao(historico);
  const semPosicao = disponivel ? registrosSemPosicao(evidencias) : [];
  const retencao = historico.estadoRetencao;
  const pontosRemovidos = disponivel && retencao?.pontosIntermediarios === 'DESCARTADO_RETENCAO';
  const checkpointsRemovidos = disponivel && retencao?.checkpoints === 'DESCARTADO_RETENCAO';
  return (
    <div className="space-y-3">
      {historico.estadoEvidencias !== 'DISPONIVEL' && (
        <Alert tone="info">{MENSAGEM_ESTADO[historico.estadoEvidencias]}</Alert>
      )}
      {pontosRemovidos && (
        <Alert tone="info">
          Os pontos intermediários foram removidos ao fim do prazo de retenção. Aparece só o que o servidor ainda guarda.
        </Alert>
      )}
      {checkpointsRemovidos && (
        <Alert tone="info">
          Os marcos (saída, paradas, chegada) foram removidos ao fim do prazo de retenção. Aparece só o que o servidor ainda guarda.
        </Alert>
      )}
      {exibido && !exibido.executada && (
        <p className="m-0 text-xs text-text-secondary">
          A versão do roteiro usada na execução não foi identificada. O mapa mostra o último planejamento disponível,
          não o que foi executado.
        </p>
      )}

      <VisualizadorRotaMapa
        identidadeContexto={`${viagem.tipo_operacao}:${viagem.id}`}
        titulo={exibido && !exibido.executada ? 'Planejamento disponível e registrado' : 'Planejado e registrado'}
        pontos={planejados.length > 0 ? planejados : pontosDaViagem(viagem)}
        rotaPlanejada={rotaDoHistorico(historico)}
        historico={disponivel ? camadasDoHistorico(evidencias, segmentos, historico.reconstrucaoRodoviaria) : null}
        // No SVO, a quilometragem é do deslocamento físico, compartilhado por várias ordens: não vai em cada coleta
        odometro={viagem.tipo_operacao === 'ADMINISTRATIVA' ? { kmInicial: viagem.km_inicial, kmFinal: viagem.km_final ?? null } : null}
        exibicaoMapa="aberto"
        alturaMapa="240px"
      />

      {temMais && (
        <Button type="button" variant="outline" size="sm" disabled={ocupado !== null} onClick={onCarregarMais}>
          {ocupado === 'pagina' ? 'Carregando...' : 'Carregar mais pontos'}
        </Button>
      )}

      {execucao.length > 0 && (
        <div>
          <h4 className="m-0 mb-1.5 font-display text-xs font-semibold text-text">Execução das etapas</h4>
          <ul className="m-0 list-none space-y-1 p-0">
            {execucao.map((l) => (
              <li key={l.chave} className="text-xs text-text-secondary">
                <span className="font-semibold text-text">{l.titulo}</span>
                {` · ${l.estado}`}
                {l.realizadaEm ? ` em ${formatarHorario(l.realizadaEm)}` : ''}
                {` · ${l.versao}`}
              </li>
            ))}
          </ul>
        </div>
      )}

      {semPosicao.length > 0 && (
        <div>
          <h4 className="m-0 mb-1.5 font-display text-xs font-semibold text-text">Registros sem localização</h4>
          <ul className="m-0 list-none space-y-1 p-0">
            {semPosicao.map((r) => (
              <li key={r.id} className="text-xs text-text-secondary">
                {r.rotulo}
                {r.horario ? ` · ${formatarHorario(r.horario)}` : ''}
              </li>
            ))}
          </ul>
        </div>
      )}

      {versoes.length > 0 && (
        <div>
          <h4 className="m-0 mb-1.5 font-display text-xs font-semibold text-text">Versões do roteiro</h4>
          <ul className="m-0 list-none space-y-1.5 p-0">
            {versoes.map((v) => (
              <li key={v.versao} className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-text-secondary">
                <span className="font-semibold text-text">{v.rotulo}</span>
                <span>{ROTULO_METODO[v.metodo]}</span>
                <span>{formatarDistanciaKm(v.distanciaMetros)}</span>
                {v.utilizada && <Badge tone="info">Usada na execução</Badge>}
              </li>
            ))}
          </ul>
        </div>
      )}

      {onExportar && disponivel && (
        <Button type="button" variant="outline" size="sm" disabled={ocupado !== null} aria-busy={ocupado === 'exportacao'} onClick={onExportar}>
          <Download size={14} aria-hidden="true" /> {ocupado === 'exportacao' ? 'Exportando...' : 'Exportar evidências (CSV)'}
        </Button>
      )}
    </div>
  );
}
