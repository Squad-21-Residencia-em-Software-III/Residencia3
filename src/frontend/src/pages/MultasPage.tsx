import { useState, useMemo, useEffect, useCallback, useRef } from 'react';
import { Eye, Filter, Pencil, Trash2 } from 'lucide-react';
import {
  Alert,
  Badge,
  Button,
  Card,
  ConfirmDialog,
  FilterSelect,
  IdBadge,
  MetricCard,
  Pagination,
  SearchInput,
  SortableHeader,
  Table,
  TableFilterCollapse,
  TableToolbar,
  type SortDirection,
} from '../components/ui';
import {
  LABELS_ORIGEM_VERIFICACAO,
  LABELS_RESULTADO_CONFERENCIA,
  LABELS_SITUACAO_VENCIMENTO,
  LABELS_SITUACAO_VERIFICACAO,
  LABELS_STATUS_MULTA,
} from '../types/multa';
import type {
  ColunaOrdenacaoMultas,
  DecisaoVinculoInput,
  FiltrosMultas,
  Multa,
  NovaMultaInput,
  OrdenacaoMultas,
  OrigemVerificacao,
  ResumoMultas,
  SituacaoVencimento,
  SituacaoVerificacao,
  StatusPagamentoMulta,
} from '../types/multa';
import { multasApi } from '../services/api/multasApi';
import { veiculosApi } from '../services/api/veiculosApi';
import { motoristasApi } from '../services/api/motoristasApi';
import { documentosApi, type PaginaVencimentos } from '../services/api/documentosApi';
import { ApiError, mensagemDeErro, tokenStorage } from '../services/api/http';
import { ModalMulta } from './multas/ModalMulta';
import { DrawerDetalhesMulta } from './multas/DrawerDetalhesMulta';
import { MenuAcoesViagem } from './viagens/MenuAcoesViagem';
import { useMediaQuery } from '../hooks/useMediaQuery';
import { cn } from '../utils/cn';
import { BotaoExportarRelatorio } from '../components/relatorios/BotaoExportarRelatorio';
import {
  formatarDataCivilMulta as dataCivil,
  formatarDataHoraMulta as formatarDataHora,
} from '../utils/dataMulta';
import { usePermissao } from '../utils/permissoes';
import { useAuth } from '../contexts/AuthContext';


function brl(valor: number): string {
  return valor.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
}


const ORDENACOES: { value: OrdenacaoMultas; label: string }[] = [
  { value: 'infracao_desc', label: 'Infração mais recente' },
  { value: 'infracao_asc', label: 'Infração mais antiga' },
  { value: 'vencimento_asc', label: 'Vencimento mais próximo' },
  { value: 'valor_desc', label: 'Maior valor' },
];

const ROTULO_COLUNA: Record<ColunaOrdenacaoMultas, string> = {
  codigo: 'ID',
  infracao: 'Data/Hora',
  veiculo: 'Veículo',
  condutor: 'Condutor',
  descricao: 'Infração / Órgão',
  valor: 'Valor / Pontos',
  pontos: 'Pontos',
  status: 'Status',
  verificacao: 'Verificação',
};

const COLUNAS_TABELA: ColunaOrdenacaoMultas[] = [
  'codigo',
  'infracao',
  'veiculo',
  'condutor',
  'descricao',
  'valor',
  'status',
  'verificacao',
];

/** Coluna e direção de uma ordenação por coluna (`vencimento_asc` não corresponde a uma coluna). */
function colunaDaOrdenacao(ordenar: OrdenacaoMultas): { coluna: ColunaOrdenacaoMultas; direcao: SortDirection } | null {
  if (ordenar === 'vencimento_asc') return null;
  const separador = ordenar.lastIndexOf('_');
  return {
    coluna: ordenar.slice(0, separador) as ColunaOrdenacaoMultas,
    direcao: ordenar.slice(separador + 1) as SortDirection,
  };
}

/** Rótulo de filtro com a contagem do escopo calculada pela API (quando disponível). */
function comContagem(rotulo: string, contagem?: number): string {
  return contagem === undefined ? rotulo : `${rotulo} (${contagem})`;
}

export default function MultasPage() {
  const { usuario, geracaoSessao } = useAuth();
  const chaveSessao = `${geracaoSessao ?? 'anonima'}:${usuario?.id ?? ''}:${usuario?.perfil ?? ''}`;
  return <MultasPageInterna key={chaveSessao} />;
}

function carregarDependencias() {
  return Promise.allSettled([veiculosApi.listar(), motoristasApi.listar(), documentosApi.listarVencimentos({ situacao: 'ALERTAS', limite: 1 })] as const);
}

function MultasPageInterna() {
  const ehDesktop = useMediaQuery('(min-width: 48rem)', true);
  const [multas, setMultas] = useState<Multa[]>([]);
  const { pode, podeNaFrota } = usePermissao();
  const podeRegistrar = pode('multas.gerenciar');
  // Cada gestor só altera multas de veículos da própria frota (o Administrador, nas duas)
  const podeGerenciar = (m: Multa) => !m.somente_leitura && podeNaFrota('multas.gerenciar', m.veiculo_tipo_frota);
  // SCRUM-403: só o resumo importa aqui; ele cobre o escopo inteiro do perfil, não a página
  const [resumoDocumentos, setResumoDocumentos] = useState<PaginaVencimentos['resumo'] | null>(null);
  const [carregando, setCarregando] = useState(true);
  const [erroCarga, setErroCarga] = useState<string | null>(null);
  const [avisoDependencias, setAvisoDependencias] = useState<string | null>(null);

  const [modalAberto, setModalAberto] = useState(false);
  const [multaEditando, setMultaEditando] = useState<Multa | undefined>();
  const [multaExcluir, setMultaExcluir] = useState<Multa | null>(null);
  const [busca, setBusca] = useState('');
  const [buscaAplicada, setBuscaAplicada] = useState('');
  const [pagina, setPagina] = useState(1);
  useEffect(() => { const timer = setTimeout(() => { setPagina(1); setBuscaAplicada(busca.trim()); }, 300); return () => clearTimeout(timer); }, [busca]);
  const [filtroStatus, setFiltroStatus] = useState<'' | StatusPagamentoMulta>('');
  const [filtroVencimento, setFiltroVencimento] = useState<'' | SituacaoVencimento>('');
  const [filtroVerificacao, setFiltroVerificacao] = useState<'' | SituacaoVerificacao>('');
  const [filtroOrigem, setFiltroOrigem] = useState<'' | OrigemVerificacao>('');
  const [ordenar, setOrdenar] = useState<OrdenacaoMultas>('infracao_desc');
  // 1º clique numa coluna: crescente; cliques seguintes alternam. A paginação volta para a 1ª página.
  const ordenacaoColuna = colunaDaOrdenacao(ordenar);
  const alternarOrdenacao = (coluna: ColunaOrdenacaoMultas) => {
    const direcao = ordenacaoColuna?.coluna === coluna && ordenacaoColuna.direcao === 'asc' ? 'desc' : 'asc';
    setOrdenar(`${coluna}_${direcao}`);
  };
  const direcaoDe = (coluna: ColunaOrdenacaoMultas) =>
    ordenacaoColuna?.coluna === coluna ? ordenacaoColuna.direcao : undefined;
  // O select mostra também a ordenação escolhida pelos cabeçalhos, quando não é uma das predefinidas.
  const opcoesOrdenacao = ORDENACOES.some((o) => o.value === ordenar) || !ordenacaoColuna
    ? ORDENACOES
    : [
        ...ORDENACOES,
        {
          value: ordenar,
          label: `${ROTULO_COLUNA[ordenacaoColuna.coluna]} (${ordenacaoColuna.direcao === 'asc' ? 'crescente' : 'decrescente'})`,
        },
      ];
  // Painel de detalhes: guarda só o id e lê o registro da lista atual, para refletir recargas.
  const [detalhesId, setDetalhesId] = useState<number | null>(null);
  const [drawerEpoch, setDrawerEpoch] = useState(0);
  const [de, setDe] = useState('');
  const [ate, setAte] = useState('');
  useEffect(() => { setPagina(1); }, [filtroStatus, filtroVencimento, filtroVerificacao, filtroOrigem, ordenar, de, ate]);
  const [resumo, setResumo] = useState<ResumoMultas | null>(null);
  const requisicaoAtual = useRef(0);
  const cancelamento = useRef<AbortController | null>(null);
  const dependencias = useRef<ReturnType<typeof carregarDependencias> | null>(null);
  useEffect(() => () => { requisicaoAtual.current++; cancelamento.current?.abort(); }, []);
  const [filtrosAbertosMobile, setFiltrosAbertosMobile] = useState(false);
  const [avisoDuplicidade, setAvisoDuplicidade] = useState(false);
  const [feedback, setFeedback] = useState<{ msg: string; erro: boolean } | null>(null);

  const exibirFeedback = (msg: string, erro = false) => {
    setFeedback({ msg, erro });
    setTimeout(() => setFeedback(null), 4000);
  };

  // Situação, vencimento, origem, datas e ordenação são aplicados pela API, no escopo do perfil.
  const filtrosApi = useMemo<FiltrosMultas>(
    () => ({
      busca: buscaAplicada || undefined,
      pagina: String(pagina),
      status_pagamento: filtroStatus || undefined,
      situacao_vencimento: filtroVencimento || undefined,
      situacao_verificacao: filtroVerificacao || undefined,
      origem_verificacao: filtroOrigem || undefined,
      de: de || undefined,
      ate: ate || undefined,
      ordenar,
    }),
    [filtroStatus, filtroVencimento, filtroVerificacao, filtroOrigem, de, ate, ordenar, buscaAplicada, pagina],
  );

  const carregarDados = useCallback(async () => {
    const requisicao = ++requisicaoAtual.current;
    cancelamento.current?.abort();
    const controller = new AbortController();
    cancelamento.current = controller;
    const revisao = tokenStorage.revisao();
    try {
      setCarregando(true);
      setErroCarga(null);
      setAvisoDependencias(null);

      const aoRevogar = (erro: unknown): never => {
        if (erro instanceof ApiError && (erro.status === 401 || erro.status === 403) &&
            requisicao === requisicaoAtual.current && revisao === tokenStorage.revisao()) {
          requisicaoAtual.current++; controller.abort(); dependencias.current = null;
          setMultas([]); setResumo(null); setResumoDocumentos(null); setModalAberto(false); setMultaEditando(undefined);
          setDetalhesId(null); setMultaExcluir(null); setDrawerEpoch((n) => n + 1);
          setErroCarga('Acesso revogado. Revalide sua sessão para continuar.'); setCarregando(false);
        }
        throw erro;
      };
      dependencias.current ??= carregarDependencias();
      const [resultados, auxiliares] = await Promise.all([
        Promise.allSettled([
          multasApi.listar(filtrosApi, controller.signal).catch(aoRevogar),
          multasApi.resumo(filtrosApi, controller.signal).catch(aoRevogar),
        ]),
        dependencias.current,
      ]);
      const [resMultas, resResumo] = resultados;
      const [resVeiculos, resMotoristas, resDocs] = auxiliares;
      if (auxiliares.some((r) => r.status === 'rejected')) dependencias.current = null;
      // Uma troca rápida de filtros não deixa uma resposta antiga sobrescrever a atual.
      if (requisicao !== requisicaoAtual.current || revisao !== tokenStorage.revisao()) return;
      const revogada = [resMultas, resResumo].find(
        (r) => r.status === 'rejected' && r.reason instanceof ApiError && (r.reason.status === 401 || r.reason.status === 403),
      );
      if (revogada?.status === 'rejected') throw revogada.reason;

      if (resMultas.status === 'rejected') {
        throw resMultas.reason;
      }
      if (resVeiculos.status === 'rejected') {
        throw resVeiculos.reason;
      }

      const listaMultas = resMultas.value;
      const listaVeiculos = resVeiculos.value;
      const listaMotoristas = resMotoristas.status === 'fulfilled' ? resMotoristas.value : [];

      if (resMotoristas.status === 'rejected' || resDocs.status === 'rejected') {
        setAvisoDependencias(
          'Algumas informações complementares (condutores ou alertas de vencimento) não puderam ser carregadas do servidor.'
        );
      }

      const mapaVeiculos = new Map(listaVeiculos.map((v) => [v.id, v]));
      const mapaMotoristas = new Map(listaMotoristas.map((m) => [m.id, m]));

      const enriquecidas: Multa[] = listaMultas.map((m) => {
        const v = mapaVeiculos.get(m.veiculo_id);
        const mot = m.motorista_id ? mapaMotoristas.get(m.motorista_id) : undefined;
        return {
          ...m,
          placa_veiculo: m.placa_veiculo ?? null,
          placa_veiculo_origem: m.placa_veiculo_origem ?? null,
          veiculo_placa: v?.placa,
          veiculo_modelo: v?.modelo,
          veiculo_tipo_frota: v?.tipo_frota,
          motorista_nome: mot?.nome,
        };
      });

      setMultas(enriquecidas);
      setResumo(resResumo.status === 'fulfilled' ? resResumo.value : null);
      setResumoDocumentos(resDocs.status === 'fulfilled' ? resDocs.value.resumo : null);
    } catch (err) {
      if (requisicao !== requisicaoAtual.current || revisao !== tokenStorage.revisao()) return;
      const msg = mensagemDeErro(err);
      const acessoNegado = err instanceof ApiError && (err.status === 401 || err.status === 403);
      if (acessoNegado) {
        setMultas([]); setResumo(null); setResumoDocumentos(null); setModalAberto(false); setMultaEditando(undefined);
        setDetalhesId(null); setMultaExcluir(null); setDrawerEpoch((n) => n + 1);
      }
      setErroCarga(msg);
      if (!acessoNegado) exibirFeedback(msg, true);
    } finally {
      if (requisicao === requisicaoAtual.current && revisao === tokenStorage.revisao()) setCarregando(false);
    }
  }, [filtrosApi]);

  useEffect(() => {
    carregarDados();
  }, [carregarDados]);

  // SCRUM-309: o status vem do backend, calculado no dia civil de Brasília
  const alertaDocumentos = useMemo(
    () => ({
      vencidos: resumoDocumentos?.por_status.VENCIDO ?? 0,
      proximos: resumoDocumentos?.por_status.PROXIMO_VENCIMENTO ?? 0,
      cnhVencidas: resumoDocumentos?.cnh.VENCIDO ?? 0,
      cnhProximas: resumoDocumentos?.cnh.PROXIMO_VENCIMENTO ?? 0,
    }),
    [resumoDocumentos],
  );

  // Com o resumo da API, os indicadores cobrem todo o escopo (inclusive além do limite da listagem).
  const kpis = useMemo(() => {
    if (resumo) {
      return {
        total: resumo.total,
        qtdPendentes: resumo.pendentes,
        valorPendentes: brl(resumo.valor_pendente),
        semMotorista: resumo.sem_condutor,
        vencidas: resumo.por_situacao_vencimento.VENCIDA + resumo.por_situacao_vencimento.VENCE_HOJE,
      };
    }
    const pendentes = multas.filter((m) => m.status_pagamento === 'PENDENTE');
    return {
      total: multas.length,
      qtdPendentes: pendentes.length,
      valorPendentes: brl(pendentes.reduce((acc, m) => acc + Number(m.valor), 0)),
      semMotorista: multas.filter((m) => !m.motorista_id && !m.somente_leitura && m.status_pagamento !== 'CANCELADO')
        .length,
      vencidas: multas.filter((m) => m.situacao_vencimento === 'VENCIDA' || m.situacao_vencimento === 'VENCE_HOJE')
        .length,
    };
  }, [multas, resumo]);

  const listagemLimitada = Boolean(resumo && resumo.total_filtrado > multas.length);

  const filtradas = multas;
  const detalhes = detalhesId === null ? null : (multas.find((m) => m.id === detalhesId) ?? null);

  const temFiltro = Boolean(busca || filtroStatus || filtroVencimento || filtroVerificacao || filtroOrigem || de || ate);

  const limparFiltros = () => {
    setBusca('');
    setFiltroStatus('');
    setFiltroVencimento('');
    setFiltroVerificacao('');
    setFiltroOrigem('');
    setDe('');
    setAte('');
  };

  const abrirNova = () => {
    setMultaEditando(undefined);
    setModalAberto(true);
  };

  const abrirEdicao = (m: Multa) => {
    setMultaEditando(m);
    setModalAberto(true);
  };

  const invalidarEstadoProtegido = (erro: unknown): boolean => {
    if (!(erro instanceof ApiError) || (erro.status !== 401 && erro.status !== 403)) return false;
    requisicaoAtual.current++;
    cancelamento.current?.abort();
    dependencias.current = null;
    setMultas([]);
    setResumo(null);
    setResumoDocumentos(null);
    setDetalhesId(null);
    setMultaExcluir(null);
    setModalAberto(false);
    setMultaEditando(undefined);
    setDrawerEpoch((n) => n + 1);
    setFeedback(null);
    return true;
  };
  const handleSalvar = async (dados: NovaMultaInput): Promise<Multa> => {
    try {
      let salva: Multa;
      if (multaEditando) {
        const { data_infracao, ...demaisCampos } = dados;
        salva = await multasApi.atualizar(multaEditando.id, {
          ...demaisCampos,
          ...(data_infracao !== multaEditando.data_infracao ? { data_infracao } : {}),
        });
        setAvisoDuplicidade(salva?.aviso_duplicidade === true);
        exibirFeedback(`Multa MLT-${String(multaEditando.id).padStart(4, '0')} atualizada com sucesso.`);
      } else {
        salva = await multasApi.criar(dados);
        setAvisoDuplicidade(salva.aviso_duplicidade === true);
        exibirFeedback(`Multa MLT-${String(salva.id).padStart(4, '0')} registrada com sucesso.`);
      }
      carregarDados();
      return salva;
    } catch (error) {
      if (invalidarEstadoProtegido(error)) throw error;
      exibirFeedback(mensagemDeErro(error), true);
      throw error;
    }
  };

  const handleDecidirVinculo = async (id: number, dados: DecisaoVinculoInput): Promise<Multa> => {
    try {
      const atualizada = await multasApi.decidirVinculo(id, dados);
      exibirFeedback(`Vínculo da multa MLT-${String(id).padStart(4, '0')} registrado com sucesso.`);
      carregarDados();
      return atualizada;
    } catch (error) {
      if (invalidarEstadoProtegido(error)) throw error;
      carregarDados();
      throw error;
    }
  };

  const handleConfirmarExclusao = async () => {
    if (!multaExcluir) return;
    try {
      await multasApi.excluir(multaExcluir.id);
      exibirFeedback(`Multa MLT-${String(multaExcluir.id).padStart(4, '0')} excluída com sucesso.`);
      carregarDados();
    } catch (error) {
      if (!invalidarEstadoProtegido(error)) exibirFeedback(mensagemDeErro(error), true);
    } finally {
      setMultaExcluir(null);
    }
  };

  const paraRevisao = resumoDocumentos?.por_status.REVISAO_CADASTRAL ?? 0;
  const alertasVencimento = alertaDocumentos.vencidos + alertaDocumentos.proximos;

  return (
    <div className="grid gap-6">
      {feedback && <Alert tone={feedback.erro ? 'danger' : 'success'}>{feedback.msg}</Alert>}
      {avisoDuplicidade && (
        <Alert tone="info" onClose={() => setAvisoDuplicidade(false)}>
          Possível duplicidade. Confira os registros do veículo com a mesma data e valor.
        </Alert>
      )}
      {avisoDependencias && <Alert tone="warning">{avisoDependencias}</Alert>}

      {/* Alerta Preventivo de Vencimento de CNH/CRLV (RN15) */}
      {paraRevisao > 0 && (
        <Alert tone="warning">
          <strong>Revisão cadastral de documentos</strong>
          <p>{paraRevisao} documento(s) com validade que precisa ser conferida.</p>
        </Alert>
      )}
      {alertasVencimento > 0 && (
        <Alert tone={alertaDocumentos.vencidos > 0 ? 'danger' : 'warning'}>
          <strong>Atenção operacional (RN15):</strong>{' '}
          {alertaDocumentos.vencidos} documento(s) vencido(s) e {alertaDocumentos.proximos} com vencimento próximo. Entre eles, {alertaDocumentos.cnhVencidas} CNH vencida(s), que impedem escalar o motorista, e{' '}
          {alertaDocumentos.cnhProximas} CNH a vencer.
        </Alert>
      )}

      {ehDesktop ? (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <MetricCard
            label="Multas registradas"
            value={resumo ? kpis.total : '—'}
            tone="neutral"
            subtitle={resumo ? `${kpis.qtdPendentes} pendentes de regularização` : 'Resumo indisponível'}
          />
          <MetricCard
            label="Total a pagar"
            value={resumo ? kpis.valorPendentes : '—'}
            tone={kpis.qtdPendentes > 0 ? 'danger' : 'success'}
            subtitle="Valor acumulado pendente"
          />
          <MetricCard
            label="Vencidas ou vencendo hoje"
            value={resumo ? kpis.vencidas : '—'}
            tone={kpis.vencidas > 0 ? 'danger' : 'neutral'}
            subtitle={resumo ? `Dia de referência ${dataCivil(resumo.data_referencia)}` : 'Pendentes com prazo esgotado'}
          />
          <MetricCard
            label="Sem condutor identificado"
            value={resumo ? kpis.semMotorista : '—'}
            tone={kpis.semMotorista > 0 ? 'warning' : 'neutral'}
            subtitle="Risco de penalidade à instituição"
          />
        </div>
      ) : (
        <Card className="overflow-hidden p-0">
          <div className="grid grid-cols-2 divide-x divide-divider">
            <div className="px-3.5 py-2.5">
              <div className="text-[0.625rem] font-semibold tracking-wide text-text-muted uppercase">
                Multas
              </div>
              <div className="mt-0.5 truncate font-display text-base font-extrabold text-text">
                {resumo ? kpis.total : '—'}
              </div>
            </div>
            <div className="px-3.5 py-2.5">
              <div className="text-[0.625rem] font-semibold tracking-wide text-text-muted uppercase">
                Total a pagar
              </div>
              <div
                className={cn(
                  'mt-0.5 truncate font-display text-base font-extrabold',
                  kpis.qtdPendentes > 0 ? 'text-danger' : 'text-success',
                )}
              >
                {resumo ? kpis.valorPendentes : '—'}
              </div>
            </div>
          </div>
          <div className="grid grid-cols-2 divide-x divide-divider border-t border-divider">
            <div className="px-3.5 py-2.5">
              <div className="text-[0.625rem] font-semibold tracking-wide text-text-muted uppercase">
                Vencidas
              </div>
              <div
                className={cn(
                  'mt-0.5 truncate font-display text-base font-extrabold',
                  kpis.vencidas > 0 ? 'text-danger' : 'text-text',
                )}
              >
                {resumo ? kpis.vencidas : '—'}
              </div>
            </div>
            <div className="px-3.5 py-2.5">
              <div className="text-[0.625rem] font-semibold tracking-wide text-text-muted uppercase">
                Sem condutor
              </div>
              <div
                className={cn(
                  'mt-0.5 truncate font-display text-base font-extrabold',
                  kpis.semMotorista > 0 ? 'text-warning' : 'text-text',
                )}
              >
                {resumo ? kpis.semMotorista : '—'}
              </div>
            </div>
          </div>
        </Card>
      )}

      <Card className="overflow-hidden">
        <TableToolbar
          title={ehDesktop ? 'Multas & Autuações' : 'Infrações'}
          subtitle={
            carregando
              ? 'Carregando autuações...'
              : listagemLimitada && resumo
                ? `${filtradas.length} exibidos de ${resumo.total_filtrado} (limite de ${resumo.limite_listagem})`
                : resumo ? `${filtradas.length} ${filtradas.length === 1 ? 'registro' : 'registros'}` : `${filtradas.length} nesta página (total indisponível)`
          }
          actions={<BotaoExportarRelatorio tipo="multas" />}
          newLabel={podeRegistrar ? (ehDesktop ? 'Registrar multa' : 'Registrar') : undefined}
          onNew={podeRegistrar ? abrirNova : undefined}
          onFilter={ehDesktop ? () => setFiltrosAbertosMobile((f) => !f) : undefined}
          isFilterActive={temFiltro || filtrosAbertosMobile}
        />

        {ehDesktop ? (
          <TableFilterCollapse isOpen={filtrosAbertosMobile}>
            <SearchInput
              value={busca}
              onChange={setBusca}
              placeholder="Buscar por placa, condutor, código..."
            />

            <FilterSelect
              aria-label="Filtrar por status"
              value={filtroStatus}
              onChange={(val) => setFiltroStatus(val as '' | StatusPagamentoMulta)}
              options={[
                { value: '', label: 'Todos os status' },
                { value: 'PENDENTE', label: 'Pendente' },
                { value: 'PAGO', label: 'Paga' },
                { value: 'CANCELADO', label: 'Cancelada' },
              ]}
            />

            <FilterSelect
              aria-label="Filtrar por vencimento"
              value={filtroVencimento}
              onChange={(val) => setFiltroVencimento(val as '' | SituacaoVencimento)}
              options={[
                { value: '', label: 'Todos os vencimentos' },
                ...(Object.keys(LABELS_SITUACAO_VENCIMENTO) as SituacaoVencimento[]).map((s) => ({
                  value: s,
                  label: comContagem(LABELS_SITUACAO_VENCIMENTO[s], resumo?.por_situacao_vencimento[s]),
                })),
              ]}
            />

            <FilterSelect
              aria-label="Filtrar por verificação"
              value={filtroVerificacao}
              onChange={(val) => setFiltroVerificacao(val as '' | SituacaoVerificacao)}
              options={[
                { value: '', label: 'Todas as verificações' },
                ...(Object.keys(LABELS_SITUACAO_VERIFICACAO) as SituacaoVerificacao[]).map((s) => ({
                  value: s,
                  label: comContagem(LABELS_SITUACAO_VERIFICACAO[s], resumo?.por_situacao_verificacao[s]),
                })),
              ]}
            />

            <FilterSelect
              aria-label="Filtrar por origem da informação"
              value={filtroOrigem}
              onChange={(val) => setFiltroOrigem(val as '' | OrigemVerificacao)}
              options={[
                { value: '', label: 'Todas as origens' },
                ...(Object.keys(LABELS_ORIGEM_VERIFICACAO) as OrigemVerificacao[]).map((o) => ({
                  value: o,
                  label: comContagem(LABELS_ORIGEM_VERIFICACAO[o], resumo?.por_origem_verificacao[o]),
                })),
              ]}
            />

            <FilterSelect
              aria-label="Ordenar multas"
              value={ordenar}
              onChange={(val) => setOrdenar(val as OrdenacaoMultas)}
              options={opcoesOrdenacao}
            />

            <div className="flex items-center gap-2 text-xs text-text-muted">
              <span>Infração de:</span>
              <input
                type="date"
                aria-label="Infração a partir de"
                value={de}
                onChange={(e) => setDe(e.target.value)}
                className="h-[38px] rounded-md border border-border-strong bg-surface px-2.5 text-xs text-text-strong focus:border-primary focus:outline-none focus:ring-1 focus:ring-primary"
              />
              <span>Até:</span>
              <input
                type="date"
                aria-label="Infração até"
                value={ate}
                onChange={(e) => setAte(e.target.value)}
                className="h-[38px] rounded-md border border-border-strong bg-surface px-2.5 text-xs text-text-strong focus:border-primary focus:outline-none focus:ring-1 focus:ring-primary"
              />
            </div>

            {temFiltro && (
              <Button variant="ghost" size="sm" onClick={limparFiltros}>
                Limpar
              </Button>
            )}
          </TableFilterCollapse>
        ) : (
          <div className="border-b border-divider px-4 py-2.5">
            <div className="flex items-center gap-2">
              <div className="min-w-0 flex-1">
                <SearchInput
                  value={busca}
                  onChange={setBusca}
                  placeholder="Buscar por placa, condutor, código..."
                />
              </div>
              <button
                type="button"
                aria-label="Filtrar multas"
                aria-expanded={filtrosAbertosMobile}
                onClick={() => setFiltrosAbertosMobile((f) => !f)}
                className={cn(
                  'relative flex h-9 w-9 shrink-0 cursor-pointer items-center justify-center rounded-md border transition-colors',
                  filtrosAbertosMobile || temFiltro
                    ? 'border-primary bg-primary-soft text-primary'
                    : 'border-border bg-surface text-text-muted hover:bg-surface-hover hover:text-text',
                )}
              >
                <Filter size={16} aria-hidden="true" />
                {temFiltro && (
                  <span
                    className="absolute -top-1 -right-1 h-2 w-2 rounded-full bg-primary"
                    aria-hidden="true"
                  />
                )}
              </button>
            </div>

            {filtrosAbertosMobile && (
              <div className="mt-2.5 flex flex-col gap-2.5">
                <div className="grid grid-cols-2 gap-2">
                  <FilterSelect
                    aria-label="Filtrar por status"
                    value={filtroStatus}
                    onChange={(val) => setFiltroStatus(val as '' | StatusPagamentoMulta)}
                    options={[
                      { value: '', label: 'Todos os status' },
                      { value: 'PENDENTE', label: 'Pendente' },
                      { value: 'PAGO', label: 'Paga' },
                      { value: 'CANCELADO', label: 'Cancelada' },
                    ]}
                  />
                  <FilterSelect
                    aria-label="Filtrar por vencimento"
                    value={filtroVencimento}
                    onChange={(val) => setFiltroVencimento(val as '' | SituacaoVencimento)}
                    options={[
                      { value: '', label: 'Todos os vencimentos' },
                      ...(Object.keys(LABELS_SITUACAO_VENCIMENTO) as SituacaoVencimento[]).map((s) => ({
                        value: s,
                        label: comContagem(LABELS_SITUACAO_VENCIMENTO[s], resumo?.por_situacao_vencimento[s]),
                      })),
                    ]}
                  />
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <FilterSelect
                    aria-label="Filtrar por verificação"
                    value={filtroVerificacao}
                    onChange={(val) => setFiltroVerificacao(val as '' | SituacaoVerificacao)}
                    options={[
                      { value: '', label: 'Todas as verificações' },
                      ...(Object.keys(LABELS_SITUACAO_VERIFICACAO) as SituacaoVerificacao[]).map((s) => ({
                        value: s,
                        label: comContagem(LABELS_SITUACAO_VERIFICACAO[s], resumo?.por_situacao_verificacao[s]),
                      })),
                    ]}
                  />
                  <FilterSelect
                    aria-label="Ordenar multas"
                    value={ordenar}
                    onChange={(val) => setOrdenar(val as OrdenacaoMultas)}
                    options={opcoesOrdenacao}
                  />
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <input
                    type="date"
                    aria-label="Infração a partir de"
                    value={de}
                    onChange={(e) => setDe(e.target.value)}
                    className="h-[38px] rounded-md border border-border-strong bg-surface px-2.5 text-xs text-text-strong focus:border-primary focus:outline-none focus:ring-1 focus:ring-primary"
                  />
                  <input
                    type="date"
                    aria-label="Infração até"
                    value={ate}
                    onChange={(e) => setAte(e.target.value)}
                    className="h-[38px] rounded-md border border-border-strong bg-surface px-2.5 text-xs text-text-strong focus:border-primary focus:outline-none focus:ring-1 focus:ring-primary"
                  />
                </div>
                {temFiltro && (
                  <div className="flex justify-end">
                    <Button variant="ghost" size="sm" onClick={limparFiltros}>
                      Limpar filtros
                    </Button>
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {ehDesktop ? (
          <Table>
            <thead>
              <tr>
                {COLUNAS_TABELA.map((coluna) => (
                  <SortableHeader
                    key={coluna}
                    label={ROTULO_COLUNA[coluna]}
                    direction={direcaoDe(coluna)}
                    onSort={() => alternarOrdenacao(coluna)}
                  />
                ))}
                <th>Ações</th>
              </tr>
            </thead>
            <tbody>
              {carregando ? (
                <tr>
                  <td colSpan={9} className="p-9 text-center text-text-muted">
                    Carregando autuações da API...
                  </td>
                </tr>
              ) : erroCarga ? (
                <tr>
                  <td colSpan={9} className="p-9 text-center text-danger">
                    <div className="flex flex-col items-center justify-center gap-2">
                      <p className="font-medium">Falha na comunicação com o servidor: {erroCarga}</p>
                      <Button variant="outline" size="sm" onClick={carregarDados}>
                        Tentar novamente
                      </Button>
                    </div>
                  </td>
                </tr>
              ) : filtradas.length === 0 ? (
                <tr>
                  <td colSpan={9} className="p-8 text-center text-text-subtle">
                    {temFiltro ? 'Nenhuma multa corresponde aos filtros aplicados.' : 'Nenhuma multa registrada.'}
                  </td>
                </tr>
              ) : (
                filtradas.map((m) => (
                  <tr
                    key={m.id}
                    onClick={(event) => {
                      if ((event.target as HTMLElement).closest('button, a, input, select, textarea, [role=button]')) return;
                      setDetalhesId(m.id);
                    }}
                    data-selecionada={detalhesId === m.id || undefined}
                    className="cursor-pointer data-selecionada:!bg-primary-soft"
                    title="Clique para ver os detalhes da multa"
                  >
                    <td className="py-4">
                      <button
                        type="button"
                        aria-label={`Ver detalhes da multa #${m.id}`}
                        aria-haspopup="dialog"
                        aria-expanded={detalhesId === m.id}
                        className="rounded-sm font-mono text-xs font-medium whitespace-nowrap text-text-subtle transition-colors hover:text-text focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
                        onClick={(event) => {
                          event.stopPropagation();
                          setDetalhesId(m.id);
                        }}
                      >
                        #{m.id}
                      </button>
                    </td>
                    <td className="py-4">
                      <div className="text-[0.8125rem] font-medium whitespace-nowrap text-text-strong">
                        {formatarDataHora(m.data_infracao)}
                      </div>
                      {m.data_vencimento && (
                        <div
                          className={cn(
                            'mt-0.5 text-xs whitespace-nowrap',
                            m.situacao_vencimento === 'VENCIDA' || m.situacao_vencimento === 'VENCE_HOJE'
                              ? 'font-medium text-danger'
                              : m.situacao_vencimento === 'PROXIMA'
                                ? 'font-medium text-warning'
                                : 'font-normal text-text-subtle',
                          )}
                        >
                          {m.situacao_vencimento &&
                          m.situacao_vencimento !== 'ENCERRADA' &&
                          m.situacao_vencimento !== 'NO_PRAZO'
                            ? `${LABELS_SITUACAO_VENCIMENTO[m.situacao_vencimento]} · ${dataCivil(m.data_vencimento)}`
                            : `Venc.: ${dataCivil(m.data_vencimento)}`}
                        </div>
                      )}
                    </td>
                    <td className="py-4">
                      <div>
                        <span className="text-[0.8125rem] font-semibold whitespace-nowrap text-text">
                          {m.placa_veiculo ?? 'Sem placa histórica'}
                        </span>
                        {m.veiculo_placa && m.veiculo_placa !== m.placa_veiculo && (
                          <div className="mt-0.5 text-xs font-normal text-text-subtle">
                            Cadastro atual: {m.veiculo_placa}
                          </div>
                        )}
                        {m.veiculo_modelo && (
                          <div className="mt-0.5 text-xs font-normal text-text-subtle">{m.veiculo_modelo}</div>
                        )}
                      </div>
                    </td>
                    <td className="py-4">
                      {m.somente_leitura ? (
                        <Badge tone="neutral">Vínculo restrito</Badge>
                      ) : m.motorista_nome ? (
                        <span className="text-[0.8125rem] font-medium text-text-strong">{m.motorista_nome}</span>
                      ) : (
                        <span className="text-[0.8125rem] font-normal text-text-subtle">
                          Não identificado
                        </span>
                      )}
                    </td>
                    <td className="py-4">
                      <div className="text-[0.8125rem] font-medium text-text-strong">
                        {m.id_infracao ?? (m.descricao ? m.descricao.slice(0, 30) : '—')}
                      </div>
                      {m.orgao_autuador && (
                        <div className="mt-0.5 text-xs font-normal text-text-subtle">{m.orgao_autuador}</div>
                      )}
                    </td>
                    <td className="py-4">
                      <div className="text-[0.8125rem] font-semibold whitespace-nowrap text-text">
                        {brl(Number(m.valor))}
                      </div>
                      <div className="mt-0.5 text-xs font-normal whitespace-nowrap text-text-subtle">
                        {m.pontos} pts
                      </div>
                    </td>
                    <td className="py-4">
                      <Badge
                        tone={
                          m.status_pagamento === 'PAGO'
                            ? 'success'
                            : m.status_pagamento === 'CANCELADO'
                              ? 'neutral'
                              : 'warning'
                        }
                      >
                        {LABELS_STATUS_MULTA[m.status_pagamento]}
                      </Badge>
                    </td>
                    <td className="py-4">
                      {m.verificacao ? (
                        <div>
                          <div
                            className={cn(
                              'text-[0.8125rem] font-medium whitespace-nowrap',
                              m.verificacao.situacao === 'CONFERIDA_MANUALMENTE' ||
                                m.verificacao.situacao === 'CONFIRMADA_INTEGRACAO'
                                ? 'text-success'
                                : m.verificacao.situacao === 'CONFERIDA_COM_DIVERGENCIA' ||
                                    m.verificacao.situacao === 'IDENTIFICACAO_ALTERADA'
                                  ? 'text-danger'
                                  : m.verificacao.situacao === 'INCONCLUSIVA'
                                    ? 'text-warning'
                                    : 'text-text-strong',
                            )}
                          >
                            {m.verificacao.situacao === 'NAO_VERIFICADA'
                              ? 'Não verificado'
                              : LABELS_SITUACAO_VERIFICACAO[m.verificacao.situacao]}
                          </div>
                          <div className="mt-0.5 text-xs font-normal whitespace-nowrap text-text-subtle">
                            {m.verificacao.ultima_conferencia
                              ? `${LABELS_RESULTADO_CONFERENCIA[m.verificacao.ultima_conferencia.resultado]} em ${formatarDataHora(m.verificacao.ultima_conferencia.consultado_em)}`
                              : LABELS_ORIGEM_VERIFICACAO[m.verificacao.origem]}
                          </div>
                        </div>
                      ) : (
                        <span className="text-xs text-text-subtle">—</span>
                      )}
                    </td>
                    <td className="py-4 whitespace-nowrap" onClick={(e) => e.stopPropagation()}>
                      <div className="flex items-center justify-start gap-1.5 whitespace-nowrap">
                        <MenuAcoesViagem
                          ariaLabel={`Ações da multa #${m.id}`}
                          itens={[
                            {
                              id: 'detalhes',
                              label: 'Ver detalhes',
                              icon: <Eye size={14} />,
                              onClick: () => setDetalhesId(m.id),
                            },
                            ...(podeGerenciar(m)
                              ? [
                                  {
                                    id: 'editar',
                                    label: 'Editar',
                                    icon: <Pencil size={14} />,
                                    onClick: () => abrirEdicao(m),
                                  },
                                  {
                                    id: 'excluir',
                                    label: 'Excluir',
                                    icon: <Trash2 size={14} />,
                                    tone: 'danger' as const,
                                    onClick: () => setMultaExcluir(m),
                                  },
                                ]
                              : []),
                          ]}
                        />
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </Table>
        ) : (
          <div className="divide-y divide-divider">
            {carregando ? (
              <div className="px-4 py-8 text-center text-sm text-text-muted">
                Carregando autuações da API...
              </div>
            ) : erroCarga ? (
              <div className="flex flex-col items-center justify-center gap-2 px-4 py-8 text-center text-sm text-danger">
                <p className="font-medium">Falha na comunicação com o servidor: {erroCarga}</p>
                <Button variant="outline" size="sm" onClick={carregarDados}>
                  Tentar novamente
                </Button>
              </div>
            ) : filtradas.length === 0 ? (
              <div className="px-4 py-8 text-center text-sm text-text-subtle">
                {temFiltro ? 'Nenhuma multa corresponde aos filtros aplicados.' : 'Nenhuma multa registrada.'}
              </div>
            ) : (
              filtradas.map((m) => (
                <div
                  key={m.id}
                  onClick={(event) => {
                    if ((event.target as HTMLElement).closest('button, a, input, select, textarea, [role=button]')) return;
                    setDetalhesId(m.id);
                  }}
                  className="cursor-pointer px-4 py-3.5 transition-colors active:bg-surface-hover"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <IdBadge id={`#${m.id}`} />
                      <Badge
                        tone={
                          m.status_pagamento === 'PAGO'
                            ? 'success'
                            : m.status_pagamento === 'CANCELADO'
                              ? 'neutral'
                              : 'warning'
                        }
                      >
                        {LABELS_STATUS_MULTA[m.status_pagamento]}
                      </Badge>
                      <Badge tone={m.pontos >= 7 ? 'danger' : m.pontos >= 4 ? 'warning' : 'neutral'}>
                        {m.pontos} pts
                      </Badge>
                    </div>
                    <MenuAcoesViagem
                      ariaLabel={`Ações da multa #${m.id}`}
                      itens={[
                        {
                          id: 'detalhes',
                          label: 'Ver detalhes',
                          icon: <Eye size={14} />,
                          onClick: () => setDetalhesId(m.id),
                        },
                        ...(podeGerenciar(m)
                          ? [
                              {
                                id: 'editar',
                                label: 'Editar',
                                icon: <Pencil size={14} />,
                                onClick: () => abrirEdicao(m),
                              },
                              {
                                id: 'excluir',
                                label: 'Excluir',
                                icon: <Trash2 size={14} />,
                                tone: 'danger' as const,
                                onClick: () => setMultaExcluir(m),
                              },
                            ]
                          : []),
                      ]}
                    />
                  </div>

                  <div className="mt-2 flex items-baseline justify-between gap-3">
                    <div className="min-w-0 truncate text-sm font-semibold text-text">
                      {m.veiculo_modelo ?? m.placa_veiculo ?? 'Sem placa histórica'}
                      {m.veiculo_modelo && m.placa_veiculo && (
                        <span className="ml-1.5 font-mono text-xs font-normal text-text-muted">
                          {m.placa_veiculo}
                        </span>
                      )}
                    </div>
                    <span className="shrink-0 font-display text-sm font-bold text-primary">
                      {brl(Number(m.valor))}
                    </span>
                  </div>

                  <div className="mt-1 flex flex-wrap items-center gap-x-1.5 text-xs text-text-muted">
                    <span>
                      {m.somente_leitura
                        ? 'Vínculo restrito'
                        : m.motorista_nome ?? 'Condutor não identificado'}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span>{formatarDataHora(m.data_infracao)}</span>
                    {m.data_vencimento && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span>Venc. {dataCivil(m.data_vencimento)}</span>
                      </>
                    )}
                  </div>
                </div>
              ))
            )}
          </div>
        )}

        {resumo ? (
          (ehDesktop || resumo.total_filtrado > 200) && (
            <Pagination currentPage={pagina} pageSize={200} totalItems={resumo.total_filtrado} onPageChange={setPagina} />
          )
        ) : (
          <p role="status">Contagem indisponível; tente recarregar.</p>
        )}
      </Card>

      {/* Painel lateral com os detalhes; Editar e Excluir para quem gerencia a multa */}
      <DrawerDetalhesMulta
        key={drawerEpoch}
        multa={detalhes}
        podeGerenciar={detalhes ? podeGerenciar(detalhes) : false}
        onClose={() => setDetalhesId(null)}
        onEditar={(m) => {
          setDetalhesId(null);
          abrirEdicao(m);
        }}
        onExcluir={(m) => {
          setDetalhesId(null);
          setMultaExcluir(m);
        }}
      />

      {modalAberto && (
        <ModalMulta
          multa={multaEditando}
          filtrarVeiculo={(v) => podeNaFrota('multas.gerenciar', v.tipo_frota)}
          onClose={() => setModalAberto(false)}
          onSalvar={handleSalvar}
          onDecidirVinculo={handleDecidirVinculo}
          onRecarregar={() => { void carregarDados(); }}
          onConferenciaRegistrada={() => void carregarDados()}
        />
      )}

      {multaExcluir && (
        <ConfirmDialog
          isOpen={Boolean(multaExcluir)}
          title="Excluir multa"
          confirmLabel="Excluir"
          variant="danger"
          onClose={() => setMultaExcluir(null)}
          onConfirm={handleConfirmarExclusao}
          description={
            <span>
              Deseja realmente excluir a autuação <strong>MLT-{String(multaExcluir.id).padStart(4, '0')}</strong>?
            </span>
          }
        />
      )}
    </div>
  );
}
