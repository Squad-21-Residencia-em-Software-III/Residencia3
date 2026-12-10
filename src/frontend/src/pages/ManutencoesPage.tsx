import { useMemo, useState, useEffect, useRef } from 'react';
import type { ChangeEvent, FormEvent } from 'react';
import { Eye, Filter, Pencil, Trash2 } from 'lucide-react';
import {
  Alert,
  Badge,
  Button,
  Card,
  ConfirmDialog,
  EmptyState,
  FilterSelect,
  FormRow,
  IdBadge,
  Input,
  MetricCard,
  Modal,
  ModalFooter,
  ModalForm,
  Pagination,
  PlacaMercosul,
  SearchInput,
  Select,
  SortableHeader,
  Table,
  TableFilterCollapse,
  TableToolbar,
  Textarea,
  type BadgeTone,
  type SortDirection,
} from '../components/ui';
import { BotaoExportarRelatorio } from '../components/relatorios/BotaoExportarRelatorio';
import {
  manutencoesApi,
  type ColunaOrdenacaoManutencao,
  type ResumoManutencoes,
} from '../services/api/manutencoesApi';
import type { PaginacaoHistorico } from '../services/api/historicoPaginado';
import { veiculosApi } from '../services/api/veiculosApi';
import { ApiError, CODIGO_CANCELADO, mensagemDeErro, tokenStorage } from '../services/api/http';
import type { Veiculo } from '../types/veiculo';
import { usePermissao } from '../utils/permissoes';
import { useAuth } from '../contexts/AuthContext';
import { useMediaQuery } from '../hooks/useMediaQuery';
import { cn } from '../utils/cn';
import { DrawerDetalhesManutencao } from './manutencoes/DrawerDetalhesManutencao';
import { MenuAcoesViagem } from './viagens/MenuAcoesViagem';
import { MENSAGEM_VEICULO_NAO_PERMITIDO, useVeiculoPermitido } from '../utils/veiculoPermitido';
import type {
  Manutencao,
  NovaManutencaoInput,
  StatusManutencao,
  TipoManutencao,
} from '../types/manutencao';

const STATUS_MAP: Record<StatusManutencao, { label: string; tone: BadgeTone }> = {
  AGENDADA: { label: 'Agendada', tone: 'neutral' },
  EM_ANDAMENTO: { label: 'Em Oficina', tone: 'info' },
  CONCLUIDA: { label: 'Concluída', tone: 'success' },
};

const TIPO_MAP: Record<TipoManutencao, { label: string; tone: BadgeTone }> = {
  PREVENTIVA: { label: 'Preventiva', tone: 'info' },
  CORRETIVA: { label: 'Corretiva', tone: 'danger' },
};

const ITENS_POR_PAGINA = 10;
const DEBOUNCE_BUSCA_MS = 250;

const RESUMO_VAZIO: ResumoManutencoes = {
  total_registros: 0,
  custo_total: 0,
  custo_medio: 0,
  por_status: {
    agendada: 0,
    em_andamento: 0,
    concluida: 0,
  },
  por_tipo: {
    preventiva: 0,
    corretiva: 0,
  },
};

type OrdenacaoManutencoes = { coluna: ColunaOrdenacaoManutencao; direcao: SortDirection };
// Padrão: as manutenções mais recentes primeiro. A ordenação é feita no servidor (lista paginada).
const ORDENACAO_PADRAO: OrdenacaoManutencoes = { coluna: 'data', direcao: 'desc' };

const PAGINACAO_INICIAL: PaginacaoHistorico = {
  pagina: 1,
  limite: ITENS_POR_PAGINA,
  total: 0,
  totalPaginas: 0,
};

export default function ManutencoesPage() {
  const { usuario, geracaoSessao } = useAuth();
  const chaveSessao = `${geracaoSessao ?? 'anonima'}:${usuario?.id ?? ''}:${usuario?.perfil ?? ''}`;
  return <ManutencoesPageInterna key={chaveSessao} />;
}

function ManutencoesPageInterna() {
  const ehDesktop = useMediaQuery('(min-width: 48rem)', true);
  const [manutencoes, setManutencoes] = useState<Manutencao[]>([]);
  const [paginacao, setPaginacao] = useState<PaginacaoHistorico>(PAGINACAO_INICIAL);
  const [resumo, setResumo] = useState<ResumoManutencoes>(RESUMO_VAZIO);
  const [veiculos, setVeiculos] = useState<Veiculo[]>([]);
  const { pode, podeNaFrota } = usePermissao();
  const podeRegistrar = pode('manutencoes.gerenciar');
  const podeGerenciar = (m: Manutencao) =>
    podeNaFrota(
      'manutencoes.gerenciar',
      m.veiculo_tipo_frota ?? veiculos.find((v) => v.id === m.veiculo_id)?.tipo_frota,
    );
  const [carregando, setCarregando] = useState(true);

  // Filtros aplicados no servidor
  const [busca, setBusca] = useState('');
  const [buscaAplicada, setBuscaAplicada] = useState('');
  const [filtroVeiculo, setFiltroVeiculo] = useState<string>('TODOS');
  const [filtroTipo, setFiltroTipo] = useState<string>('TODOS');
  const [filtroStatus, setFiltroStatus] = useState<string>('TODOS');
  const [dataInicio, setDataInicio] = useState('');
  const [dataFim, setDataFim] = useState('');
  const [filtrosAbertos, setFiltrosAbertos] = useState(false);

  // Paginação no servidor
  const [paginaAtual, setPaginaAtual] = useState(1);
  const [ordenacao, setOrdenacao] = useState<OrdenacaoManutencoes>(ORDENACAO_PADRAO);

  // 1º clique numa coluna: crescente; cliques seguintes alternam. Volta para a 1ª página.
  const alternarOrdenacao = (coluna: ColunaOrdenacaoManutencao) => {
    setOrdenacao((atual) =>
      atual.coluna === coluna
        ? { coluna, direcao: atual.direcao === 'asc' ? 'desc' : 'asc' }
        : { coluna, direcao: 'asc' },
    );
    setPaginaAtual(1);
  };
  const direcaoDe = (coluna: ColunaOrdenacaoManutencao) =>
    ordenacao.coluna === coluna ? ordenacao.direcao : undefined;
  const [recarga, setRecarga] = useState(0);
  const [revisaoSessao, setRevisaoSessao] = useState(() => tokenStorage.revisao());
  const requisicaoIdRef = useRef(0);

  const periodoInvalido = Boolean(dataInicio && dataFim && dataInicio > dataFim);

  // Modal de Cadastro
  const [modalAberto, setModalAberto] = useState(false);
  const [veiculoIdForm, setVeiculoIdForm] = useState<string>('');
  const [tipoForm, setTipoForm] = useState<TipoManutencao>('PREVENTIVA');
  const [dataForm, setDataForm] = useState<string>(new Date().toISOString().split('T')[0]);
  const [custoForm, setCustoForm] = useState<string>('');
  const [statusForm, setStatusForm] = useState<StatusManutencao>('CONCLUIDA');
  const [descricaoForm, setDescricaoForm] = useState<string>('');
  const [erroForm, setErroForm] = useState<string>('');
  // Cada gestor só registra manutenção em veículo da própria frota (Admin, nas duas)
  const { permitidos: veiculosEditaveis, selecaoValida: veiculoFormValido } = useVeiculoPermitido(
    veiculos,
    (v) => podeNaFrota('manutencoes.gerenciar', v.tipo_frota),
    veiculoIdForm,
    setVeiculoIdForm,
  );

  // Modal de Edição
  const [manutencaoEditar, setManutencaoEditar] = useState<Manutencao | null>(null);
  const [tipoEditar, setTipoEditar] = useState<TipoManutencao>('PREVENTIVA');
  const [dataEditar, setDataEditar] = useState<string>('');
  const [custoEditar, setCustoEditar] = useState<string>('');
  const [statusEditar, setStatusEditar] = useState<StatusManutencao>('CONCLUIDA');
  const [descricaoEditar, setDescricaoEditar] = useState<string>('');
  const [erroEditar, setErroEditar] = useState<string>('');
  const [salvandoFormulario, setSalvandoFormulario] = useState(false);
  const salvandoFormularioRef = useRef(false);

  // Diálogo de Exclusão
  const [manutencaoExcluir, setManutencaoExcluir] = useState<Manutencao | null>(null);
  const [excluindo, setExcluindo] = useState(false);
  const excluindoRef = useRef(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [erroCarga, setErroCarga] = useState<string | null>(null);

  const recarregarLista = () => setRecarga((n) => n + 1);

  // Painel de detalhes: guarda só o id e lê o registro da página atual, para refletir recargas
  // (ex.: depois de Iniciar/Concluir). Se o registro sair da página, o painel fecha.
  const [detalhesId, setDetalhesId] = useState<number | null>(null);
  const detalhes = detalhesId === null ? null : (manutencoes.find((m) => m.id === detalhesId) ?? null);

  const [drawerEpoch, setDrawerEpoch] = useState(0);
  const invalidarEstadoProtegido = (erro: unknown): boolean => {
    if (!(erro instanceof ApiError) || (erro.status !== 401 && erro.status !== 403)) return false;
    requisicaoIdRef.current += 1;
    setManutencoes([]);
    setPaginacao(PAGINACAO_INICIAL);
    setResumo(RESUMO_VAZIO);
    setVeiculos([]);
    setDetalhesId(null);
    setManutencaoEditar(null);
    setManutencaoExcluir(null);
    setModalAberto(false);
    setDrawerEpoch((n) => n + 1);
    setFeedback(null);
    return true;
  };

  // Token refresh invalida leituras antigas sem encerrar formulários da mesma sessão.
  useEffect(() => {
    return tokenStorage.aoMudar(() => {
      requisicaoIdRef.current += 1;
      setRevisaoSessao(tokenStorage.revisao());
    });
  }, []);

  // Debounce da busca textual para evitar tempestade de requisições ao digitar.
  useEffect(() => {
    if (busca === buscaAplicada) return;
    const timer = setTimeout(() => {
      setBuscaAplicada(busca);
      setPaginaAtual(1);
    }, DEBOUNCE_BUSCA_MS);
    return () => clearTimeout(timer);
  }, [busca, buscaAplicada]);

  // Catálogo de veículos carregado uma vez por sessão (para filtros e modais).
  useEffect(() => {
    let ativo = true;
    veiculosApi
      .listar()
      .then((lista) => {
        if (ativo) setVeiculos(lista);
      })
      .catch(() => {
        // A listagem paginada do servidor continua funcional mesmo sem o catálogo auxiliar.
      });
    return () => {
      ativo = false;
    };
  }, [revisaoSessao]);

  // Consulta paginada, filtrada e consolidada diretamente no backend.
  useEffect(() => {
    if (periodoInvalido) {
      setCarregando(false);
      return;
    }

    const reqId = ++requisicaoIdRef.current;
    const controller = new AbortController();

    setCarregando(true);
    setErroCarga(null);

    const veiculoId = filtroVeiculo !== 'TODOS' ? Number(filtroVeiculo) : undefined;
    const tipo = filtroTipo !== 'TODOS' ? (filtroTipo as TipoManutencao) : undefined;
    const status = filtroStatus !== 'TODOS' ? (filtroStatus as StatusManutencao) : undefined;

    manutencoesApi
      .listarPaginado(
        {
          pagina: paginaAtual,
          limite: ITENS_POR_PAGINA,
          veiculo_id: veiculoId,
          tipo_manutencao: tipo,
          status,
          data_inicio: dataInicio || undefined,
          data_fim: dataFim || undefined,
          busca: buscaAplicada.trim() || undefined,
          ordenar: ordenacao.coluna,
          direcao: ordenacao.direcao,
        },
        { signal: controller.signal },
      )
      .then((resposta) => {
        if (reqId !== requisicaoIdRef.current) return;
        if (
          resposta.dados.length === 0 &&
          paginaAtual > 1 &&
          resposta.paginacao.totalPaginas > 0 &&
          paginaAtual > resposta.paginacao.totalPaginas
        ) {
          setPaginaAtual(resposta.paginacao.totalPaginas);
          return;
        }
        setManutencoes(resposta.dados);
        setPaginacao(resposta.paginacao);
        setResumo(resposta.resumo ?? RESUMO_VAZIO);
        setCarregando(false);
      })
      .catch((err) => {
        if (reqId !== requisicaoIdRef.current) return;
        if (controller.signal.aborted || (err instanceof ApiError && err.codigo === CODIGO_CANCELADO)) {
          return;
        }
        const negada = invalidarEstadoProtegido(err);
        const msg = mensagemDeErro(err);
        setErroCarga(msg);
        if (!negada) setFeedback(msg);
        setCarregando(false);
      });

    return () => {
      controller.abort();
    };
  }, [
    paginaAtual,
    filtroVeiculo,
    filtroTipo,
    filtroStatus,
    dataInicio,
    dataFim,
    buscaAplicada,
    recarga,
    periodoInvalido,
    revisaoSessao,
    ordenacao,
  ]);

  // Métricas consolidadas no servidor sobre todo o conjunto autorizado e filtrado.
  const metricas = useMemo(
    () => ({
      totalGasto: resumo.custo_total.toLocaleString('pt-BR', {
        style: 'currency',
        currency: 'BRL',
      }),
      emAndamento: resumo.por_status.em_andamento,
      preventivas: resumo.por_tipo.preventiva,
      corretivas: resumo.por_tipo.corretiva,
      totalQtd: resumo.total_registros,
    }),
    [resumo],
  );

  const temFiltroAtivo = Boolean(
    filtroVeiculo !== 'TODOS' ||
      filtroTipo !== 'TODOS' ||
      filtroStatus !== 'TODOS' ||
      dataInicio ||
      dataFim ||
      busca.trim(),
  );

  // Opções de Veículos para Filtro
  const opcoesFiltroVeiculo = useMemo(() => {
    return [
      { value: 'TODOS', label: 'Todos os Veículos' },
      ...veiculos.map((v) => ({
        value: String(v.id),
        label: `${v.placa} (${v.modelo})`,
      })),
    ];
  }, [veiculos]);

  const handleConcluir = async (id: number) => {
    try {
      await manutencoesApi.atualizarStatus(id, 'CONCLUIDA');
      recarregarLista();
      setFeedback('Ordem de serviço concluída e veículo liberado!');
      setTimeout(() => setFeedback(null), 4000);
    } catch (err) {
      if (!invalidarEstadoProtegido(err)) setFeedback(mensagemDeErro(err));
    }
  };

  const handleIniciar = async (id: number) => {
    try {
      await manutencoesApi.atualizarStatus(id, 'EM_ANDAMENTO');
      recarregarLista();
      setFeedback('Manutenção iniciada e veículo colocado em manutenção!');
      setTimeout(() => setFeedback(null), 4000);
    } catch (err) {
      if (!invalidarEstadoProtegido(err)) setFeedback(mensagemDeErro(err));
    }
  };

  const handleAbrirEdicao = (m: Manutencao) => {
    setManutencaoEditar(m);
    setTipoEditar(m.tipo_manutencao);
    setDataEditar(m.data_manutencao ? m.data_manutencao.slice(0, 10) : '');
    setCustoEditar(m.custo !== null && m.custo !== undefined ? String(m.custo) : '');
    setStatusEditar(m.status);
    setDescricaoEditar(m.descricao || '');
    setErroEditar('');
  };

  const handleSubmitEditar = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (salvandoFormularioRef.current) return;
    if (!manutencaoEditar) return;
    setErroEditar('');

    const custoNum = parseFloat(custoEditar.replace(',', '.'));
    if (isNaN(custoNum) || custoNum < 0) {
      setErroEditar('Informe um custo numérico válido.');
      return;
    }
    if (!descricaoEditar.trim()) {
      setErroEditar('A descrição detalhada do serviço é obrigatória.');
      return;
    }

    salvandoFormularioRef.current = true;
    setSalvandoFormulario(true);
    try {
      await manutencoesApi.atualizar(manutencaoEditar.id, {
        tipo_manutencao: tipoEditar,
        data_manutencao: dataEditar,
        custo: custoNum,
        status: statusEditar,
        descricao: descricaoEditar.trim(),
      });
      recarregarLista();
      setManutencaoEditar(null);
      setFeedback(`Manutenção #${manutencaoEditar.id} atualizada com sucesso!`);
      setTimeout(() => setFeedback(null), 4000);
    } catch (err) {
      if (!invalidarEstadoProtegido(err)) setErroEditar(mensagemDeErro(err));
    } finally {
      salvandoFormularioRef.current = false;
      setSalvandoFormulario(false);
    }
  };

  const handleConfirmarExclusao = async () => {
    if (!manutencaoExcluir || excluindoRef.current) return;
    excluindoRef.current = true;
    setExcluindo(true);
    try {
      await manutencoesApi.excluir(manutencaoExcluir.id);
      recarregarLista();
      setFeedback(`Manutenção #${manutencaoExcluir.id} excluída com sucesso!`);
      setTimeout(() => setFeedback(null), 4000);
    } catch (err) {
      if (!invalidarEstadoProtegido(err)) setFeedback(mensagemDeErro(err));
    } finally {
      excluindoRef.current = false;
      setExcluindo(false);
      setManutencaoExcluir(null);
    }
  };

  const handleSubmitNova = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (salvandoFormularioRef.current) return;
    setErroForm('');

    const vId = Number(veiculoIdForm);
    if (!vId) {
      setErroForm('Selecione um veículo.');
      return;
    }
    if (!veiculoFormValido) {
      setErroForm(MENSAGEM_VEICULO_NAO_PERMITIDO);
      return;
    }
    const custoNum = parseFloat(custoForm.replace(',', '.'));
    if (isNaN(custoNum) || custoNum < 0) {
      setErroForm('Informe um custo numérico válido.');
      return;
    }
    if (!descricaoForm.trim()) {
      setErroForm('A descrição detalhada do serviço é obrigatória.');
      return;
    }

    salvandoFormularioRef.current = true;
    setSalvandoFormulario(true);
    try {
      const payload: NovaManutencaoInput = {
        veiculo_id: vId,
        tipo_manutencao: tipoForm,
        data_manutencao: dataForm,
        descricao: descricaoForm.trim(),
        custo: custoNum,
        status: statusForm,
        atualizar_status_veiculo: statusForm === 'EM_ANDAMENTO',
      };

      await manutencoesApi.criar(payload);
      recarregarLista();
      setModalAberto(false);
      setDescricaoForm('');
      setCustoForm('');
      setFeedback('Manutenção registrada com sucesso!');
      setTimeout(() => setFeedback(null), 4000);
    } catch (err) {
      if (!invalidarEstadoProtegido(err)) setErroForm(mensagemDeErro(err));
    } finally {
      salvandoFormularioRef.current = false;
      setSalvandoFormulario(false);
    }
  };

  return (
    <div className="grid gap-4 md:gap-6">
      {feedback && (
        <Alert tone="info" className="mb-2">
          {feedback}
        </Alert>
      )}

      {/* 4 Cards de Métricas Operacionais (Desktop: 4 MetricCards | Mobile: 1 caixa 2x2 unificada) */}
      {ehDesktop ? (
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4 lg:gap-4">
          <MetricCard
            label="Total Investido"
            value={metricas.totalGasto}
            tone="neutral"
            subtitle={`${metricas.totalQtd} ordens registradas`}
            className="px-5 py-4"
          />
          <MetricCard
            label="Em Oficina"
            value={metricas.emAndamento}
            tone={metricas.emAndamento > 0 ? 'warning' : 'success'}
            subtitle="Veículos retidos no momento"
            className="px-5 py-4"
          />
          <MetricCard
            label="Preventivas"
            value={metricas.preventivas}
            tone="info"
            subtitle="Revisões periódicas"
            className="px-5 py-4"
          />
          <MetricCard
            label="Corretivas"
            value={metricas.corretivas}
            tone={metricas.corretivas > 0 ? 'danger' : 'neutral'}
            subtitle="Reparos mecânicos"
            className="px-5 py-4"
          />
        </div>
      ) : (
        <Card className="overflow-hidden p-0">
          <div className="grid grid-cols-2 divide-x divide-divider">
            <div className="px-3.5 py-2.5">
              <div className="text-[0.625rem] font-semibold tracking-wide text-text-muted uppercase">
                Total investido
              </div>
              <div className="mt-0.5 truncate font-display text-base font-extrabold text-text">
                {metricas.totalGasto}
              </div>
            </div>
            <div className="px-3.5 py-2.5">
              <div className="text-[0.625rem] font-semibold tracking-wide text-text-muted uppercase">
                Em oficina
              </div>
              <div
                className={cn(
                  'mt-0.5 truncate font-display text-base font-extrabold',
                  metricas.emAndamento > 0 ? 'text-warning' : 'text-success',
                )}
              >
                {metricas.emAndamento}
              </div>
            </div>
          </div>
          <div className="grid grid-cols-2 divide-x divide-divider border-t border-divider">
            <div className="px-3.5 py-2.5">
              <div className="text-[0.625rem] font-semibold tracking-wide text-text-muted uppercase">
                Preventivas
              </div>
              <div className="mt-0.5 truncate font-display text-base font-extrabold text-info">
                {metricas.preventivas}
              </div>
            </div>
            <div className="px-3.5 py-2.5">
              <div className="text-[0.625rem] font-semibold tracking-wide text-text-muted uppercase">
                Corretivas
              </div>
              <div
                className={cn(
                  'mt-0.5 truncate font-display text-base font-extrabold',
                  metricas.corretivas > 0 ? 'text-danger' : 'text-text',
                )}
              >
                {metricas.corretivas}
              </div>
            </div>
          </div>
        </Card>
      )}

      {/* Tabela de Manutenções */}
      <Card className="overflow-hidden">
        <TableToolbar
          title={ehDesktop ? 'Histórico de manutenções' : 'Manutenções'}
          subtitle={
            carregando
              ? 'Carregando registros...'
              : `${paginacao.total.toLocaleString('pt-BR')} manutenç${paginacao.total === 1 ? 'ão registrada' : 'ões registradas'}`
          }
          actions={<BotaoExportarRelatorio tipo="manutencoes" />}
          newLabel={podeRegistrar ? (ehDesktop ? 'Nova Manutenção' : 'Nova') : undefined}
          onNew={podeRegistrar ? () => setModalAberto(true) : undefined}
          onFilter={ehDesktop ? () => setFiltrosAbertos((f) => !f) : undefined}
          isFilterActive={temFiltroAtivo || filtrosAbertos}
        />

        {ehDesktop ? (
          <TableFilterCollapse isOpen={filtrosAbertos}>
            <SearchInput
              value={busca}
              onChange={(val) => setBusca(val)}
              placeholder="Buscar por placa, modelo ou oficina..."
            />

            <FilterSelect
              aria-label="Filtrar por Veículo"
              value={filtroVeiculo}
              onChange={(val) => {
                setFiltroVeiculo(val);
                setPaginaAtual(1);
              }}
              options={opcoesFiltroVeiculo}
            />

            <FilterSelect
              aria-label="Filtrar por Tipo"
              value={filtroTipo}
              onChange={(val) => {
                setFiltroTipo(val);
                setPaginaAtual(1);
              }}
              options={[
                { value: 'TODOS', label: 'Todos os Tipos' },
                { value: 'PREVENTIVA', label: 'Preventiva' },
                { value: 'CORRETIVA', label: 'Corretiva' },
              ]}
            />

            <FilterSelect
              aria-label="Filtrar por Status"
              value={filtroStatus}
              onChange={(val) => {
                setFiltroStatus(val);
                setPaginaAtual(1);
              }}
              options={[
                { value: 'TODOS', label: 'Todos os Status' },
                { value: 'EM_ANDAMENTO', label: 'Em Oficina' },
                { value: 'AGENDADA', label: 'Agendada' },
                { value: 'CONCLUIDA', label: 'Concluída' },
              ]}
            />

            <div className="flex flex-wrap items-center gap-2">
              <Input
                aria-label="Data inicial"
                type="date"
                value={dataInicio}
                onChange={(e: ChangeEvent<HTMLInputElement>) => {
                  setDataInicio(e.target.value);
                  setPaginaAtual(1);
                }}
              />
              <Input
                aria-label="Data final"
                type="date"
                value={dataFim}
                onChange={(e: ChangeEvent<HTMLInputElement>) => {
                  setDataFim(e.target.value);
                  setPaginaAtual(1);
                }}
              />
            </div>

            {temFiltroAtivo && (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  setBusca('');
                  setBuscaAplicada('');
                  setFiltroVeiculo('TODOS');
                  setFiltroTipo('TODOS');
                  setFiltroStatus('TODOS');
                  setDataInicio('');
                  setDataFim('');
                  setPaginaAtual(1);
                }}
              >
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
                  onChange={(val) => setBusca(val)}
                  placeholder="Buscar por placa, modelo ou oficina..."
                />
              </div>
              <button
                type="button"
                aria-label="Filtrar manutenções"
                aria-expanded={filtrosAbertos}
                onClick={() => setFiltrosAbertos((f) => !f)}
                className={cn(
                  'relative flex h-9 w-9 shrink-0 cursor-pointer items-center justify-center rounded-md border transition-colors',
                  filtrosAbertos || temFiltroAtivo
                    ? 'border-primary bg-primary-soft text-primary'
                    : 'border-border bg-surface text-text-muted hover:bg-surface-hover hover:text-text',
                )}
              >
                <Filter size={16} aria-hidden="true" />
                {temFiltroAtivo && (
                  <span
                    className="absolute -top-1 -right-1 h-2 w-2 rounded-full bg-primary"
                    aria-hidden="true"
                  />
                )}
              </button>
            </div>

            {filtrosAbertos && (
              <div className="mt-2.5 flex flex-col gap-2.5">
                <FilterSelect
                  aria-label="Filtrar por Veículo"
                  value={filtroVeiculo}
                  onChange={(val) => {
                    setFiltroVeiculo(val);
                    setPaginaAtual(1);
                  }}
                  options={opcoesFiltroVeiculo}
                />
                <div className="grid grid-cols-2 gap-2">
                  <FilterSelect
                    aria-label="Filtrar por Tipo"
                    value={filtroTipo}
                    onChange={(val) => {
                      setFiltroTipo(val);
                      setPaginaAtual(1);
                    }}
                    options={[
                      { value: 'TODOS', label: 'Todos os Tipos' },
                      { value: 'PREVENTIVA', label: 'Preventiva' },
                      { value: 'CORRETIVA', label: 'Corretiva' },
                    ]}
                  />
                  <FilterSelect
                    aria-label="Filtrar por Status"
                    value={filtroStatus}
                    onChange={(val) => {
                      setFiltroStatus(val);
                      setPaginaAtual(1);
                    }}
                    options={[
                      { value: 'TODOS', label: 'Todos os Status' },
                      { value: 'EM_ANDAMENTO', label: 'Em Oficina' },
                      { value: 'AGENDADA', label: 'Agendada' },
                      { value: 'CONCLUIDA', label: 'Concluída' },
                    ]}
                  />
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <Input
                    aria-label="Data inicial"
                    type="date"
                    value={dataInicio}
                    onChange={(e: ChangeEvent<HTMLInputElement>) => {
                      setDataInicio(e.target.value);
                      setPaginaAtual(1);
                    }}
                  />
                  <Input
                    aria-label="Data final"
                    type="date"
                    value={dataFim}
                    onChange={(e: ChangeEvent<HTMLInputElement>) => {
                      setDataFim(e.target.value);
                      setPaginaAtual(1);
                    }}
                  />
                </div>
                {temFiltroAtivo && (
                  <div className="flex justify-end">
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => {
                        setBusca('');
                        setBuscaAplicada('');
                        setFiltroVeiculo('TODOS');
                        setFiltroTipo('TODOS');
                        setFiltroStatus('TODOS');
                        setDataInicio('');
                        setDataFim('');
                        setPaginaAtual(1);
                      }}
                    >
                      Limpar filtros
                    </Button>
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {periodoInvalido && (
          <div className="px-4 pt-3">
            <Alert tone="danger">
              A data inicial deve ser anterior ou igual à data final.
            </Alert>
          </div>
        )}

        {ehDesktop ? (
          <Table>
            <thead>
              <tr>
                <SortableHeader label="ID" direction={direcaoDe('codigo')} onSort={() => alternarOrdenacao('codigo')} />
                <SortableHeader label="Veículo" direction={direcaoDe('veiculo')} onSort={() => alternarOrdenacao('veiculo')} />
                <SortableHeader label="Tipo" direction={direcaoDe('tipo')} onSort={() => alternarOrdenacao('tipo')} />
                <SortableHeader label="Data" direction={direcaoDe('data')} onSort={() => alternarOrdenacao('data')} />
                <SortableHeader
                  label="Descrição & Oficina"
                  direction={direcaoDe('descricao')}
                  onSort={() => alternarOrdenacao('descricao')}
                />
                <SortableHeader label="Custo" direction={direcaoDe('custo')} onSort={() => alternarOrdenacao('custo')} />
                <SortableHeader label="Status" direction={direcaoDe('status')} onSort={() => alternarOrdenacao('status')} />
                <th>Ações</th>
              </tr>
            </thead>
            <tbody>
              {carregando ? (
                <tr>
                  <td colSpan={8} className="p-9 text-center text-text-muted">
                    Carregando manutenções da API...
                  </td>
                </tr>
              ) : erroCarga ? (
                <tr>
                  <td colSpan={8} className="p-9 text-center text-danger">
                    <div className="flex flex-col items-center justify-center gap-2">
                      <p className="font-medium">Falha na comunicação com o servidor: {erroCarga}</p>
                      <Button variant="outline" size="sm" onClick={recarregarLista}>
                        Tentar novamente
                      </Button>
                    </div>
                  </td>
                </tr>
              ) : manutencoes.length === 0 ? (
                <tr>
                  <td colSpan={8} className="p-8">
                    <EmptyState
                      title="Nenhuma ordem de serviço encontrada"
                      description="Não há registros que correspondam aos filtros selecionados."
                    />
                  </td>
                </tr>
              ) : (
                manutencoes.map((m) => (
                  <tr
                    key={m.id}
                    onClick={(event) => {
                      if ((event.target as HTMLElement).closest('button, a, input, select, textarea, [role=button]')) return;
                      setDetalhesId(m.id);
                    }}
                    data-selecionada={detalhesId === m.id || undefined}
                    className="cursor-pointer data-selecionada:!bg-primary-soft"
                    title="Clique para ver os detalhes da manutenção"
                  >
                    <td>
                      <button
                        type="button"
                        aria-label={`Ver detalhes da manutenção ${m.id}`}
                        aria-haspopup="dialog"
                        aria-expanded={detalhesId === m.id}
                        className="rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
                        onClick={(event) => {
                          event.stopPropagation();
                          setDetalhesId(m.id);
                        }}
                      >
                        <IdBadge id={`#${m.id}`} />
                      </button>
                    </td>
                    <td>
                      <div className="flex flex-col gap-1">
                        <PlacaMercosul placa={m.veiculo_placa || 'IAI-0000'} size="sm" />
                        <span className="text-[0.6875rem] text-text-muted">{m.veiculo_modelo}</span>
                      </div>
                    </td>
                    <td>
                      <Badge tone={TIPO_MAP[m.tipo_manutencao].tone}>
                        {TIPO_MAP[m.tipo_manutencao].label}
                      </Badge>
                    </td>
                    <td>
                      <span className="text-xs whitespace-nowrap text-text-muted">
                        {new Date(m.data_manutencao).toLocaleDateString('pt-BR')}
                      </span>
                    </td>
                    <td className="max-w-xs">
                      <div className="truncate font-medium text-text" title={m.descricao}>
                        {m.descricao}
                      </div>
                      {m.fornecedor_nome && (
                        <div className="truncate text-[0.6875rem] text-text-muted">
                          Oficina: {m.fornecedor_nome}
                        </div>
                      )}
                    </td>
                    <td>
                      <span className="font-semibold whitespace-nowrap text-text">
                        {Number(m.custo || 0).toLocaleString('pt-BR', {
                          style: 'currency',
                          currency: 'BRL',
                        })}
                      </span>
                    </td>
                    <td>
                      <Badge tone={STATUS_MAP[m.status].tone}>
                        {STATUS_MAP[m.status].label}
                      </Badge>
                    </td>
                    <td className="whitespace-nowrap" onClick={(e) => e.stopPropagation()}>
                      <div className="flex items-center justify-start gap-1.5 whitespace-nowrap">
                        {m.status === 'AGENDADA' && podeGerenciar(m) && (
                          <Button
                            variant="primary"
                            size="sm"
                            onClick={() => handleIniciar(m.id)}
                            title="Iniciar manutenção na oficina"
                          >
                            Iniciar
                          </Button>
                        )}
                        {m.status === 'EM_ANDAMENTO' && podeGerenciar(m) && (
                          <Button
                            variant="primary"
                            size="sm"
                            onClick={() => handleConcluir(m.id)}
                            title="Concluir serviço e liberar veículo"
                          >
                            Concluir
                          </Button>
                        )}
                        <MenuAcoesViagem
                          ariaLabel={`Ações da manutenção #${m.id}`}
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
                                    onClick: () => handleAbrirEdicao(m),
                                  },
                                  {
                                    id: 'excluir',
                                    label: 'Excluir',
                                    icon: <Trash2 size={14} />,
                                    tone: 'danger' as const,
                                    onClick: () => setManutencaoExcluir(m),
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
                Carregando manutenções da API...
              </div>
            ) : erroCarga ? (
              <div className="flex flex-col items-center justify-center gap-2 px-4 py-8 text-center text-sm text-danger">
                <p className="font-medium">Falha na comunicação com o servidor: {erroCarga}</p>
                <Button variant="outline" size="sm" onClick={recarregarLista}>
                  Tentar novamente
                </Button>
              </div>
            ) : manutencoes.length === 0 ? (
              <div className="p-6">
                <EmptyState
                  title="Nenhuma ordem de serviço encontrada"
                  description="Não há registros que correspondam aos filtros selecionados."
                />
              </div>
            ) : (
              manutencoes.map((m) => (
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
                      <Badge tone={STATUS_MAP[m.status].tone}>{STATUS_MAP[m.status].label}</Badge>
                      <Badge tone={TIPO_MAP[m.tipo_manutencao].tone}>
                        {TIPO_MAP[m.tipo_manutencao].label}
                      </Badge>
                    </div>
                    <MenuAcoesViagem
                      ariaLabel={`Ações da manutenção #${m.id}`}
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
                                onClick: () => handleAbrirEdicao(m),
                              },
                              {
                                id: 'excluir',
                                label: 'Excluir',
                                icon: <Trash2 size={14} />,
                                tone: 'danger' as const,
                                onClick: () => setManutencaoExcluir(m),
                              },
                            ]
                          : []),
                      ]}
                    />
                  </div>

                  <div className="mt-2 flex items-baseline justify-between gap-3">
                    <div className="min-w-0 truncate text-sm font-semibold text-text">
                      {m.veiculo_modelo ?? 'N/D'}
                      {m.veiculo_placa && (
                        <span className="ml-1.5 font-mono text-xs font-normal text-text-muted">
                          {m.veiculo_placa}
                        </span>
                      )}
                    </div>
                    <span className="shrink-0 font-display text-sm font-bold text-text">
                      {Number(m.custo || 0).toLocaleString('pt-BR', {
                        style: 'currency',
                        currency: 'BRL',
                      })}
                    </span>
                  </div>

                  <div className="mt-1 truncate text-xs text-text-muted">
                    {m.descricao}
                  </div>
                  <div className="mt-0.5 truncate text-[0.6875rem] text-text-subtle">
                    {new Date(m.data_manutencao).toLocaleDateString('pt-BR')}
                    {m.fornecedor_nome ? ` · ${m.fornecedor_nome}` : ''}
                  </div>

                  {podeGerenciar(m) && (m.status === 'AGENDADA' || m.status === 'EM_ANDAMENTO') && (
                    <div className="mt-3" onClick={(e) => e.stopPropagation()}>
                      {m.status === 'AGENDADA' ? (
                        <Button
                          variant="primary"
                          className="h-10 w-full justify-center"
                          onClick={() => handleIniciar(m.id)}
                        >
                          Iniciar manutenção
                        </Button>
                      ) : (
                        <Button
                          variant="primary"
                          className="h-10 w-full justify-center"
                          onClick={() => handleConcluir(m.id)}
                        >
                          Concluir serviço
                        </Button>
                      )}
                    </div>
                  )}
                </div>
              ))
            )}
          </div>
        )}

        {(ehDesktop || paginacao.total > ITENS_POR_PAGINA) && (
          <Pagination
            currentPage={paginaAtual}
            totalItems={paginacao.total}
            pageSize={ITENS_POR_PAGINA}
            onPageChange={setPaginaAtual}
          />
        )}
      </Card>

      {/* Painel lateral com os detalhes; ações só para quem gerencia a frota do veículo */}
      <DrawerDetalhesManutencao
        key={drawerEpoch}
        manutencao={detalhes}
        podeGerenciar={detalhes ? podeGerenciar(detalhes) : false}
        statusMap={STATUS_MAP}
        tipoMap={TIPO_MAP}
        onClose={() => setDetalhesId(null)}
        onIniciar={handleIniciar}
        onConcluir={handleConcluir}
        onEditar={(m) => {
          setDetalhesId(null);
          handleAbrirEdicao(m);
        }}
        onExcluir={(m) => {
          setDetalhesId(null);
          setManutencaoExcluir(m);
        }}
      />

      {/* Modal de Nova Manutenção */}
      {modalAberto && (
        <Modal
          title="Nova Manutenção"
          onClose={() => {
            if (!salvandoFormularioRef.current) setModalAberto(false);
          }}
          bloquearFechamento={salvandoFormulario}
          fecharComEscape={false}
        >
          <ModalForm onSubmit={handleSubmitNova}>
            {erroForm && <Alert tone="danger">{erroForm}</Alert>}

            <FormRow>
              <Select
                label="Veículo *"
                value={veiculoIdForm}
                onChange={(e: ChangeEvent<HTMLSelectElement>) => setVeiculoIdForm(e.target.value)}
                disabled={salvandoFormulario}
                required
              >
                <option value="">
                  {veiculosEditaveis.length === 0 && veiculos.length > 0
                    ? 'Nenhum veículo disponível para o seu perfil'
                    : 'Selecione a viatura'}
                </option>
                {veiculosEditaveis.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.placa} ({v.modelo})
                  </option>
                ))}
              </Select>

              <Select
                label="Tipo de Manutenção *"
                value={tipoForm}
                onChange={(e: ChangeEvent<HTMLSelectElement>) =>
                  setTipoForm(e.target.value as TipoManutencao)
                }
                disabled={salvandoFormulario}
                required
              >
                <option value="PREVENTIVA">Preventiva (Revisão periódica)</option>
                <option value="CORRETIVA">Corretiva (Reparo / Avaria)</option>
              </Select>
            </FormRow>

            <FormRow>
              <Input
                label="Data da Manutenção *"
                type="date"
                value={dataForm}
                onChange={(e: ChangeEvent<HTMLInputElement>) => setDataForm(e.target.value)}
                disabled={salvandoFormulario}
                required
              />

              <Input
                label="Custo Estimado / Real (R$) *"
                type="text"
                value={custoForm}
                onChange={(e: ChangeEvent<HTMLInputElement>) => setCustoForm(e.target.value)}
                disabled={salvandoFormulario}
                placeholder="Ex: 450,00"
                required
              />
            </FormRow>

            <Select
              label="Status Inicial *"
              value={statusForm}
              onChange={(e: ChangeEvent<HTMLSelectElement>) =>
                setStatusForm(e.target.value as StatusManutencao)
              }
              disabled={salvandoFormulario}
              required
            >
              <option value="CONCLUIDA">Concluída (Serviço finalizado)</option>
              <option value="EM_ANDAMENTO">Em Oficina (Bloqueia o veículo)</option>
              <option value="AGENDADA">Agendada (Planejada)</option>
            </Select>

            <Textarea
              label="Descrição Detalhada do Serviço *"
              value={descricaoForm}
              onChange={(e: ChangeEvent<HTMLTextAreaElement>) => setDescricaoForm(e.target.value)}
              disabled={salvandoFormulario}
              placeholder="Ex: Troca de pastilhas de freio dianteiras, óleo do motor e alinhamento/balanceamento."
              rows={3}
              required
            />

            <ModalFooter>
              <Button variant="primary" type="submit" disabled={salvandoFormulario}>
                {salvandoFormulario ? 'Registrando...' : 'Registrar Manutenção'}
              </Button>
            </ModalFooter>
          </ModalForm>
        </Modal>
      )}

      {/* Modal de Editar Manutenção */}
      {manutencaoEditar && (
        <Modal
          title={`Editar Manutenção #${manutencaoEditar.id}`}
          onClose={() => {
            if (!salvandoFormularioRef.current) setManutencaoEditar(null);
          }}
          bloquearFechamento={salvandoFormulario}
          fecharComEscape={false}
        >
          <ModalForm onSubmit={handleSubmitEditar}>
            {erroEditar && <Alert tone="danger">{erroEditar}</Alert>}

            <FormRow>
              <Select
                label="Tipo de Manutenção *"
                value={tipoEditar}
                onChange={(e: ChangeEvent<HTMLSelectElement>) =>
                  setTipoEditar(e.target.value as TipoManutencao)
                }
                disabled={salvandoFormulario}
                required
              >
                <option value="PREVENTIVA">Preventiva (Revisão periódica)</option>
                <option value="CORRETIVA">Corretiva (Reparo / Avaria)</option>
              </Select>

              <Input
                label="Data da Manutenção *"
                type="date"
                value={dataEditar}
                onChange={(e: ChangeEvent<HTMLInputElement>) => setDataEditar(e.target.value)}
                disabled={salvandoFormulario}
                required
              />
            </FormRow>

            <FormRow>
              <Input
                label="Custo (R$) *"
                type="text"
                value={custoEditar}
                onChange={(e: ChangeEvent<HTMLInputElement>) => setCustoEditar(e.target.value)}
                disabled={salvandoFormulario}
                placeholder="Ex: 450,00"
                required
              />

              <Select
                label="Status *"
                value={statusEditar}
                onChange={(e: ChangeEvent<HTMLSelectElement>) =>
                  setStatusEditar(e.target.value as StatusManutencao)
                }
                disabled={salvandoFormulario}
                required
              >
                <option value="AGENDADA">Agendada (Planejada)</option>
                <option value="EM_ANDAMENTO">Em Oficina (Bloqueia o veículo)</option>
                <option value="CONCLUIDA">Concluída (Serviço finalizado)</option>
              </Select>
            </FormRow>

            <Textarea
              label="Descrição Detalhada do Serviço *"
              value={descricaoEditar}
              onChange={(e: ChangeEvent<HTMLTextAreaElement>) => setDescricaoEditar(e.target.value)}
              disabled={salvandoFormulario}
              rows={3}
              required
            />

            <ModalFooter>
              <Button variant="primary" type="submit" disabled={salvandoFormulario}>
                {salvandoFormulario ? 'Salvando...' : 'Salvar Alterações'}
              </Button>
            </ModalFooter>
          </ModalForm>
        </Modal>
      )}

      {/* Confirmação de Exclusão */}
      {manutencaoExcluir && (
        <ConfirmDialog
          isOpen={Boolean(manutencaoExcluir)}
          title="Excluir Registro de Manutenção"
          confirmLabel="Excluir"
          variant="danger"
          onClose={() => {
            if (!excluindoRef.current) setManutencaoExcluir(null);
          }}
          onConfirm={handleConfirmarExclusao}
          isLoading={excluindo}
          description={
            <span>
              Tem certeza que deseja excluir o registro de manutenção{' '}
              <strong>#{manutencaoExcluir.id}</strong> da viatura{' '}
              <strong>{manutencaoExcluir.veiculo_placa}</strong>?
            </span>
          }
        />
      )}
    </div>
  );
}
