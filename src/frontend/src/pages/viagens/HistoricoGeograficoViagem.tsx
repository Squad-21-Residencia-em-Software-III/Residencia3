import { useEffect, useRef, useState } from 'react';
import { Download, History } from 'lucide-react';
import { VisualizadorRotaMapa } from '../../components/mapas/VisualizadorRotaMapa';
import { Alert, Badge, Button } from '../../components/ui';
import { recursoAtivo } from '../../config/recursosBackend';
import { useAuth } from '../../contexts/AuthContext';
import { ApiError, CODIGO_CANCELADO } from '../../services/api/http';
import {
  historicoGeograficoApi,
  type EvidenciaGeografica,
  type HistoricoGeografico,
  type SegmentoHistorico,
} from '../../services/api/historicoGeograficoApi';
import type { PontoRotaMapa } from '../../types/mapa';
import { PERFIS, type Perfil } from '../../types/usuario';
import type { Viagem } from '../../types/viagem';
import {
  camadasDoHistorico,
  juntarEvidencias,
  pontosDoPlanejamento,
  registrosSemPosicao,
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

export function podeVerHistorico(perfil: Perfil | undefined, viagem: Pick<Viagem, 'tipo_operacao'>): boolean {
  const ligado = viagem.tipo_operacao === 'SVO' ? recursoAtivo('mapasSvo') : recursoAtivo('mapasInternos');
  return ligado && perfil !== undefined && PERFIS_QUE_VEEM[viagem.tipo_operacao].includes(perfil);
}

const MENSAGEM_ESTADO: Record<Exclude<HistoricoGeografico['estadoEvidencias'], 'DISPONIVEL'>, string> = {
  SEM_DADOS: 'Não há evidências de localização desta viagem. Viagens anteriores à captura de GPS aparecem só com o planejamento.',
  INDISPONIVEL: 'As evidências de localização estão temporariamente indisponíveis. Tente novamente mais tarde.',
  DESCARTADO: 'As evidências de localização foram removidas ao fim do prazo de retenção. O planejamento e a quilometragem continuam registrados.',
};

type Estado =
  | { fase: 'inicial' }
  | { fase: 'carregando' }
  | { fase: 'erro'; mensagem: string; podeTentar: boolean }
  | {
      fase: 'pronto';
      historico: HistoricoGeografico;
      evidencias: EvidenciaGeografica[];
      segmentos: SegmentoHistorico[];
      cursor: string | null;
    };

/** Segmentos de várias páginas, sem repetir. */
function juntarSegmentos(atuais: SegmentoHistorico[], novos: SegmentoHistorico[]): SegmentoHistorico[] {
  const chave = (s: SegmentoHistorico) => `${s.classificacao}|${s.inicioEm}|${s.fimEm}`;
  const vistos = new Set(atuais.map(chave));
  return [...atuais, ...novos.filter((s) => !vistos.has(chave(s)))];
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
  if (erro instanceof ApiError && erro.status === 404) {
    return { mensagem: 'Histórico geográfico não encontrado para esta viagem.', podeTentar: false };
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
  const { usuario } = useAuth();
  const [estado, setEstado] = useState<Estado>({ fase: 'inicial' });
  const [carregandoMais, setCarregandoMais] = useState(false);
  const [aviso, setAviso] = useState('');
  const controle = useRef<AbortController | null>(null);
  const referencia = { operacao: viagem.tipo_operacao, id: viagem.id };
  const podeExportar = usuario !== null && PERFIS_QUE_EXPORTAM[viagem.tipo_operacao].includes(usuario.perfil);

  // Fechar o painel, trocar de viagem ou de conta: descarta o que estava em andamento
  useEffect(() => () => controle.current?.abort(), []);

  const buscar = async (cursor?: string) => {
    controle.current?.abort();
    const atual = new AbortController();
    controle.current = atual;
    try {
      const pagina = await historicoGeograficoApi.consultar(referencia, { cursor, signal: atual.signal });
      if (atual.signal.aborted) return;
      setEstado((anterior) => {
        const continuacao = Boolean(cursor) && anterior.fase === 'pronto';
        return {
          fase: 'pronto',
          historico: pagina,
          evidencias: continuacao && anterior.fase === 'pronto' ? juntarEvidencias(anterior.evidencias, pagina.evidencias) : pagina.evidencias,
          segmentos: continuacao && anterior.fase === 'pronto' ? juntarSegmentos(anterior.segmentos, pagina.segmentos) : pagina.segmentos,
          cursor: pagina.proximoCursor,
        };
      });
      setAviso(cursor ? 'Mais pontos carregados.' : 'Histórico geográfico carregado.');
    } catch (erro) {
      if (atual.signal.aborted || (erro instanceof ApiError && erro.codigo === CODIGO_CANCELADO)) return;
      // Sem acesso (ex.: vínculo revogado): nada do que estava na tela permanece
      setEstado({ fase: 'erro', ...mensagemDoErro(erro) });
    }
  };

  const carregar = async () => {
    setEstado({ fase: 'carregando' });
    setAviso('');
    await buscar();
  };

  const carregarMais = async () => {
    if (estado.fase !== 'pronto' || !estado.cursor) return;
    setCarregandoMais(true);
    await buscar(estado.cursor);
    setCarregandoMais(false);
  };

  const exportar = async () => {
    setAviso('Gerando a exportação...');
    try {
      const nome = await historicoGeograficoApi.exportar(referencia);
      setAviso(`Exportação ${nome} gerada.`);
    } catch (erro) {
      setAviso(mensagemDoErro(erro).mensagem);
    }
  };

  return (
    <section aria-labelledby={`historico-${viagem.tipo_operacao}-${viagem.id}`} className="space-y-3">
      <h3
        id={`historico-${viagem.tipo_operacao}-${viagem.id}`}
        className="font-display text-xs font-bold tracking-wider text-text-secondary uppercase"
      >
        Histórico geográfico
      </h3>

      {estado.fase === 'inicial' && (
        <div className="space-y-2">
          <p className="m-0 text-xs text-neutral">
            Rota planejada, pontos registrados e períodos sem sinal, depois da viagem. Não há acompanhamento ao vivo.
          </p>
          <Button type="button" variant="outline" size="sm" onClick={() => void carregar()}>
            <History size={14} aria-hidden="true" /> Ver histórico geográfico
          </Button>
        </div>
      )}

      {estado.fase === 'carregando' && <p className="m-0 text-xs text-neutral">Carregando histórico geográfico...</p>}

      {estado.fase === 'erro' && (
        <Alert tone={estado.podeTentar ? 'danger' : 'warning'}>
          <span>{estado.mensagem}</span>
          {estado.podeTentar && (
            <Button type="button" variant="outline" size="sm" className="mt-2" onClick={() => void carregar()}>
              Tentar novamente
            </Button>
          )}
        </Alert>
      )}

      {estado.fase === 'pronto' && (
        <ConteudoHistorico
          viagem={viagem}
          historico={estado.historico}
          evidencias={estado.evidencias}
          segmentos={estado.segmentos}
          temMais={Boolean(estado.cursor)}
          carregandoMais={carregandoMais}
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
  carregandoMais,
  onCarregarMais,
  onExportar,
}: {
  viagem: Viagem;
  historico: HistoricoGeografico;
  evidencias: EvidenciaGeografica[];
  segmentos: SegmentoHistorico[];
  temMais: boolean;
  carregandoMais: boolean;
  onCarregarMais: () => void;
  onExportar?: () => void;
}) {
  const versoes = versoesDoRoteiro(historico);
  const disponivel = historico.estadoEvidencias === 'DISPONIVEL';
  const planejados = pontosDoPlanejamento(historico);
  const semPosicao = disponivel ? registrosSemPosicao(evidencias) : [];
  const pontosRemovidos = disponivel && historico.estadoRetencao?.pontosIntermediarios === 'DESCARTADO_RETENCAO';
  return (
    <div className="space-y-3">
      {historico.estadoEvidencias !== 'DISPONIVEL' && (
        <Alert tone="info">{MENSAGEM_ESTADO[historico.estadoEvidencias]}</Alert>
      )}
      {pontosRemovidos && (
        <Alert tone="info">
          Os pontos intermediários foram removidos ao fim do prazo de retenção. Os marcos registrados continuam aparecendo.
        </Alert>
      )}

      <VisualizadorRotaMapa
        titulo="Planejado e registrado"
        pontos={planejados.length > 0 ? planejados : pontosDaViagem(viagem)}
        rotaPlanejada={rotaDoHistorico(historico)}
        historico={disponivel ? camadasDoHistorico(evidencias, segmentos) : null}
        // No SVO, a quilometragem é do deslocamento físico, compartilhado por várias ordens: não vai em cada coleta
        odometro={viagem.tipo_operacao === 'ADMINISTRATIVA' ? { kmInicial: viagem.km_inicial, kmFinal: viagem.km_final ?? null } : null}
        exibicaoMapa="aberto"
        alturaMapa="240px"
      />

      {temMais && (
        <Button type="button" variant="outline" size="sm" disabled={carregandoMais} onClick={onCarregarMais}>
          {carregandoMais ? 'Carregando...' : 'Carregar mais pontos'}
        </Button>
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
        <Button type="button" variant="outline" size="sm" onClick={onExportar}>
          <Download size={14} aria-hidden="true" /> Exportar evidências (CSV)
        </Button>
      )}
    </div>
  );
}
