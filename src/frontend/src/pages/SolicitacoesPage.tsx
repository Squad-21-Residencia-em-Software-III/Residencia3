import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { ArrowRight, CornerLeftUp, Eye, Filter, Plus, Trash2, Truck } from 'lucide-react';
import {
  Alert,
  Badge,
  Button,
  Card,
  FilterSelect,
  IdBadge,
  MetricCard,
  Pagination,
  SearchInput,
  SeletorOperacao,
  SortableHeader,
  Table,
  TableFilterCollapse,
  TableToolbar,
} from '../components/ui';
import type { BadgeTone, SortDirection } from '../components/ui';
import { useAuth } from '../contexts/AuthContext';
import { useMediaQuery } from '../hooks/useMediaQuery';
import { mensagemDeErro } from '../services/api/http';
import { solicitacoesApi } from '../services/api/solicitacoesApi';
import type {
  NovaSolicitacaoApiInput,
  SolicitacaoViagem,
  StatusSolicitacao,
} from '../types/solicitacao';
import { LABELS_STATUS_SOLICITACAO } from '../types/solicitacao';
import { usePermissao } from '../utils/permissoes';
import { ModalAnaliseSolicitacao } from './solicitacoes/ModalAnaliseSolicitacao';
import { MenuAcoesViagem } from './viagens/MenuAcoesViagem';
import { ModalNovaSolicitacao } from './solicitacoes/ModalNovaSolicitacao';
import { useMarcarReferenciaLida } from '../contexts/NotificacoesContext';
import TriagemSvoPage from './TriagemSvoPage';
import { useAbaOperacao } from '../utils/abaOperacao';
import type { TipoFrota } from '../types/veiculo';

type FiltroStatusAba =
  'TODAS' | 'PENDENTES' | 'APROVADAS' | 'AGENDADAS' | 'CONCLUIDAS' | 'RECUSADAS' | 'EXPIRADAS';

const FILTRO_POR_PARAMETRO: Record<string, FiltroStatusAba | undefined> = {
  pendentes: 'PENDENTES',
  aprovadas: 'APROVADAS',
};

type ColunaOrdenavel = 'id' | 'criado_em' | 'solicitante' | 'trajeto' | 'periodo' | 'finalidade' | 'status';

type Ordenacao = { coluna: ColunaOrdenavel; direcao: SortDirection };

// O id é sequencial (serial): ordenar por ele é ordenar pela abertura da solicitação.
// Padrão: as abertas mais recentemente primeiro.
const ORDENACAO_PADRAO: Ordenacao = { coluna: 'id', direcao: 'desc' };

const compararTexto = (a: string, b: string) =>
  a.localeCompare(b, 'pt-BR', { sensitivity: 'base', numeric: true });

const compararData = (a: string, b: string) => {
  const ta = new Date(a).getTime();
  const tb = new Date(b).getTime();
  return (isNaN(ta) ? 0 : ta) - (isNaN(tb) ? 0 : tb);
};

const COMPARADORES: Record<
  ColunaOrdenavel,
  (a: SolicitacaoViagem, b: SolicitacaoViagem) => number
> = {
  id: (a, b) => a.id - b.id,
  criado_em: (a, b) => compararData(a.criado_em ?? '', b.criado_em ?? ''),
  solicitante: (a, b) => compararTexto(a.solicitante_nome ?? '', b.solicitante_nome ?? ''),
  trajeto: (a, b) => compararTexto(a.destino, b.destino) || compararTexto(a.origem, b.origem),
  periodo: (a, b) => compararData(a.data_saida_desejada, b.data_saida_desejada),
  finalidade: (a, b) => compararTexto(a.finalidade, b.finalidade),
  status: (a, b) =>
    compararTexto(LABELS_STATUS_SOLICITACAO[a.status], LABELS_STATUS_SOLICITACAO[b.status]),
};

function obterToneStatus(status: StatusSolicitacao): BadgeTone {
  switch (status) {
    case 'PENDENTE_APROVACAO':
      return 'warning';
    case 'APROVADA':
    case 'CONCLUIDA':
      return 'success';
    case 'AGENDADA':
      return 'info';
    case 'EXPIRADA':
      return 'warning';
    case 'RECUSADA':
      return 'danger';
    case 'CANCELADA':
    default:
      return 'neutral';
  }
}

function formatarDataHora(iso?: string | null): string {
  if (!iso) return 'N/D';
  try {
    const data = new Date(iso);
    if (isNaN(data.getTime())) return iso;
    const dia = String(data.getDate()).padStart(2, '0');
    const mes = String(data.getMonth() + 1).padStart(2, '0');
    const ano = data.getFullYear();
    const horas = String(data.getHours()).padStart(2, '0');
    const minutos = String(data.getMinutes()).padStart(2, '0');
    return `${dia}/${mes}/${ano} ${horas}:${minutos}`;
  } catch {
    return iso;
  }
}

export default function SolicitacoesPage() {
  const { usuario } = useAuth();
  const { pode } = usePermissao();
  const podeAdm =
    pode('solicitacoes.criar') ||
    pode('solicitacoes.listarTodas') ||
    pode('solicitacoes.analisar') ||
    pode('solicitacoes.excluir');
  const podeSvo = pode('triagemSvo.acessar');
  const abas: TipoFrota[] =
    usuario?.perfil === 'GESTOR_SVO' && podeSvo && podeAdm
      ? ['SVO', 'ADMINISTRATIVA']
      : [
          ...(podeAdm ? (['ADMINISTRATIVA'] as const) : []),
          ...(podeSvo ? (['SVO'] as const) : []),
        ];
  const { ativa, mudar } = useAbaOperacao(abas);
  if (!ativa) return null;
  return (
    <div className="grid w-full min-w-0 gap-5">
      <div className="flex justify-center sm:justify-start">
        <SeletorOperacao operacoes={abas} ativa={ativa} onChange={mudar} />
      </div>
      {podeAdm && (
        <div hidden={ativa !== 'ADMINISTRATIVA'} className="animate-tab-fade">
          <SolicitacoesAdministrativas />
        </div>
      )}
      {podeSvo && ativa === 'SVO' && (
        <div className="animate-tab-fade">
          <TriagemSvoPage />
        </div>
      )}
    </div>
  );
}

function SolicitacoesAdministrativas() {
  const navigate = useNavigate();
  const ehDesktop = useMediaQuery('(min-width: 48rem)', true);
  const { usuario, geracaoSessao, versaoSessao } = useAuth();
  const { pode } = usePermissao();
  // Gestores veem as solicitações encaminhadas; os demais, só as próprias (GET /minhas)
  const verTodas = pode('solicitacoes.listarTodas');
  const podeCriar = pode('solicitacoes.criar');
  const podeAnalisar = pode('solicitacoes.analisar');
  const podeAgendar = pode('solicitacoes.agendar');
  const podeExcluirPermissao = pode('solicitacoes.excluir');
  const nomeUsuario = usuario?.nome ?? '';
  const contextoListagem = JSON.stringify([
    geracaoSessao,
    versaoSessao,
    usuario?.id,
    usuario?.perfil,
    verTodas,
    nomeUsuario,
  ]);
  const contextoListagemRef = useRef(contextoListagem);
  const idRecarregamentoRef = useRef(0);
  const idFeedbackRef = useRef(0);
  const sequenciaSessaoAnaliseRef = useRef(0);

  const [solicitacoes, setSolicitacoes] = useState<SolicitacaoViagem[]>([]);
  const [carregando, setCarregando] = useState(true);
  const [erroCarga, setErroCarga] = useState<string | null>(null);
  // SCRUM-318: a Início abre a lista já filtrada (?status=pendentes ou ?status=aprovadas)
  const [parametrosUrl] = useSearchParams();
  const filtroInicial = FILTRO_POR_PARAMETRO[parametrosUrl.get('status') ?? ''];
  const [filtroAba, setFiltroAba] = useState<FiltroStatusAba>(filtroInicial ?? 'TODAS');
  const filtrarPorStatus = (status: FiltroStatusAba) =>
    setFiltroAba((atual) => (status !== 'TODAS' && atual === status ? 'TODAS' : status));
  const [busca, setBusca] = useState('');
  const [filtrosAbertos, setFiltrosAbertos] = useState(Boolean(filtroInicial));
  const [ordenacao, setOrdenacao] = useState<Ordenacao>(ORDENACAO_PADRAO);

  // 1º clique numa coluna: crescente; cliques seguintes alternam crescente/decrescente
  const alternarOrdenacao = (coluna: ColunaOrdenavel) =>
    setOrdenacao((atual) =>
      atual.coluna === coluna
        ? { coluna, direcao: atual.direcao === 'asc' ? 'desc' : 'asc' }
        : { coluna, direcao: 'asc' },
    );
  const direcaoDe = (coluna: ColunaOrdenavel) =>
    ordenacao.coluna === coluna ? ordenacao.direcao : undefined;

  const [modalNovaAberto, setModalNovaAberto] = useState(false);
  const [abrirEmExclusao, setAbrirEmExclusao] = useState(false);
  const [selecaoAnalise, setSelecaoAnalise] = useState<{
    idSessao: number;
    contexto: string;
    solicitacao: SolicitacaoViagem;
  } | null>(null);
  const solicitacaoEmAnalise = selecaoAnalise?.contexto === contextoListagem
    ? solicitacoes.find((s) => s.id === selecaoAnalise.solicitacao.id) ?? null
    : null;
  const idSessaoAnalise = solicitacaoEmAnalise ? selecaoAnalise?.idSessao ?? null : null;
  useMarcarReferenciaLida('SOLICITACAO_VIAGEM', solicitacaoEmAnalise?.id);

  const [mensagemSucesso, setMensagemSucesso] = useState<string | null>(null);
  const [mensagemErro, setMensagemErro] = useState<string | null>(null);

  useLayoutEffect(() => {
    if (contextoListagemRef.current === contextoListagem) return;
    contextoListagemRef.current = contextoListagem;
    idRecarregamentoRef.current += 1;
    idFeedbackRef.current += 1;
    setSolicitacoes([]);
    setErroCarga(null);
    setCarregando(true);
    setSelecaoAnalise(null);
    setMensagemSucesso(null);
    setMensagemErro(null);
  }, [contextoListagem]);

  const exibirFeedback = (msg: string, isError = false) => {
    if (contextoListagemRef.current !== contextoListagem) return;
    const contexto = contextoListagem;
    const idFeedback = ++idFeedbackRef.current;
    if (isError) {
      setMensagemErro(msg);
      setMensagemSucesso(null);
    } else {
      setMensagemSucesso(msg);
      setMensagemErro(null);
    }
    setTimeout(() => {
      if (contextoListagemRef.current !== contexto || idFeedbackRef.current !== idFeedback) return;
      setMensagemSucesso(null);
      setMensagemErro(null);
    }, 4000);
  };

  const recarregar = useCallback(async () => {
    const contexto = contextoListagem;
    if (contextoListagemRef.current !== contexto) return;
    const idRecarregamento = ++idRecarregamentoRef.current;
    setCarregando(true);
    setErroCarga(null);
    const aindaAtual = () =>
      contextoListagemRef.current === contexto && idRecarregamentoRef.current === idRecarregamento;
    try {
      const resultado = verTodas
        ? await solicitacoesApi.listar()
        : // /minhas não devolve o nome do solicitante: é o próprio usuário
          (await solicitacoesApi.listarMinhas()).map((s) => ({
            ...s,
            solicitante_nome: s.solicitante_nome ?? nomeUsuario,
          }));
      if (!aindaAtual()) return;
      setSolicitacoes(resultado);
      setErroCarga(null);
    } catch (error) {
      if (!aindaAtual()) return;
      setSolicitacoes([]);
      setErroCarga(mensagemDeErro(error));
    } finally {
      if (aindaAtual()) setCarregando(false);
    }
  }, [contextoListagem, verTodas, nomeUsuario]);

  useEffect(() => {
    void recarregar();
  }, [recarregar]);

  useEffect(() => {
    if (
      !selecaoAnalise ||
      solicitacoes.some((s) => s.id === selecaoAnalise.solicitacao.id)
    ) {
      return;
    }
    setSelecaoAnalise((atual) =>
      atual?.idSessao === selecaoAnalise.idSessao ? null : atual,
    );
  }, [selecaoAnalise, solicitacoes]);

  const abrirAnalise = (solicitacao: SolicitacaoViagem) => {
    setAbrirEmExclusao(false);
    setSelecaoAnalise({
      idSessao: ++sequenciaSessaoAnaliseRef.current,
      contexto: contextoListagem,
      solicitacao,
    });
  };
  const abrirExclusao = (solicitacao: SolicitacaoViagem) => {
    setAbrirEmExclusao(true);
    setSelecaoAnalise({
      idSessao: ++sequenciaSessaoAnaliseRef.current,
      contexto: contextoListagem,
      solicitacao,
    });
  };
  const fecharAnalise = (idSessao: number) => {
    setAbrirEmExclusao(false);
    setSelecaoAnalise((atual) => (atual?.idSessao === idSessao ? null : atual));
  };

  const totais = useMemo(
    () => ({
      total: solicitacoes.length,
      pendentes: solicitacoes.filter((s) => s.status === 'PENDENTE_APROVACAO').length,
      aprovadas: solicitacoes.filter((s) => s.status === 'APROVADA').length,
      agendadas: solicitacoes.filter((s) => s.status === 'AGENDADA').length,
      expiradas: solicitacoes.filter((s) => s.status === 'EXPIRADA').length,
      recusadas: solicitacoes.filter((s) => s.status === 'RECUSADA').length,
      concluidas: solicitacoes.filter((s) => s.status === 'CONCLUIDA').length,
    }),
    [solicitacoes],
  );

  const filtradas = useMemo(() => {
    return solicitacoes.filter((s) => {
      if (filtroAba === 'PENDENTES' && s.status !== 'PENDENTE_APROVACAO') return false;
      if (filtroAba === 'APROVADAS' && s.status !== 'APROVADA') return false;
      if (filtroAba === 'AGENDADAS' && s.status !== 'AGENDADA') return false;
      if (filtroAba === 'EXPIRADAS' && s.status !== 'EXPIRADA') return false;
      if (filtroAba === 'RECUSADAS' && s.status !== 'RECUSADA') return false;
      if (filtroAba === 'CONCLUIDAS' && s.status !== 'CONCLUIDA') return false;

      if (busca.trim()) {
        const termo = busca.trim().toLowerCase();
        const bateNome = s.solicitante_nome.toLowerCase().includes(termo);
        const bateOrigem = s.origem.toLowerCase().includes(termo);
        const bateDestino = s.destino.toLowerCase().includes(termo);
        const bateFinalidade = s.finalidade.toLowerCase().includes(termo);
        const bateId = String(s.id).includes(termo);
        if (!bateNome && !bateOrigem && !bateDestino && !bateFinalidade && !bateId) {
          return false;
        }
      }
      return true;
    });
  }, [solicitacoes, filtroAba, busca]);

  const ordenadas = useMemo(() => {
    const comparar = COMPARADORES[ordenacao.coluna];
    const sinal = ordenacao.direcao === 'asc' ? 1 : -1;
    // Empate: a aberta mais recentemente primeiro
    return [...filtradas].sort((a, b) => sinal * comparar(a, b) || b.id - a.id);
  }, [filtradas, ordenacao]);

  // Ações de Decisão: os erros da API são exibidos dentro do modal que disparou a ação
  const handleAprovar = async (id: number) => {
    const contexto = contextoListagem;
    try {
      await solicitacoesApi.aprovar(id);
    } catch (error) {
      await recarregar();
      throw error;
    }
    await recarregar();
    if (contextoListagemRef.current !== contexto) return;
    exibirFeedback(`Solicitação #${id} aprovada com sucesso! Liberada para agendamento.`);
  };

  const handleRecusar = async (id: number, motivo: string) => {
    const contexto = contextoListagem;
    try {
      await solicitacoesApi.recusar(id, motivo);
    } catch (error) {
      await recarregar();
      throw error;
    }
    await recarregar();
    if (contextoListagemRef.current !== contexto) return;
    exibirFeedback(`Solicitação #${id} foi recusada.`);
  };

  const handleExcluir = async (id: number, motivo: string) => {
    const contexto = contextoListagem;
    try {
      await solicitacoesApi.excluir(id, motivo);
    } catch (error) {
      await recarregar();
      throw error;
    }
    await recarregar();
    if (contextoListagemRef.current !== contexto) return;
    exibirFeedback(`Solicitação #${id} excluída da listagem. O registro foi mantido na auditoria.`);
  };

  const solicitacaoElegivelExclusao = (solicitacao: SolicitacaoViagem | null) =>
    Boolean(
      solicitacao &&
      podeExcluirPermissao &&
      (podeAnalisar || solicitacao.solicitante_id === usuario?.id) &&
      ['PENDENTE_APROVACAO', 'RECUSADA', 'CANCELADA', 'EXPIRADA'].includes(solicitacao.status) &&
      !solicitacao.possui_vinculo_operacional &&
      !solicitacao.viagem_id,
    );

  const handleSalvarNova = async (nova: NovaSolicitacaoApiInput) => {
    const contexto = contextoListagem;
    const criada = await solicitacoesApi.criar(nova);
    await recarregar();
    if (contextoListagemRef.current !== contexto) return;
    exibirFeedback(`Solicitação #${criada.id} cadastrada com sucesso! Aguardando análise.`);
  };

  const mensagemTabela = carregando
    ? 'Carregando solicitações...'
    : (erroCarga ?? 'Nenhuma solicitação encontrada para os filtros selecionados.');
  const indicadoresIndisponiveis = carregando || Boolean(erroCarga);
  const valorContagem = (valor: number) => indicadoresIndisponiveis ? '—' : valor;
  const detalheIndicador = carregando ? 'Carregando…' : erroCarga ? 'Indicador indisponível' : undefined;

  const handleAgendar = (solicitacao: SolicitacaoViagem) => {
    navigate('/viagens', { state: { solicitacaoId: solicitacao.id } });
  };

  return (
    <div className="grid w-full min-w-0 gap-5">
      {/* Toast de Feedback */}
      {mensagemSucesso && <Alert tone="success">{mensagemSucesso}</Alert>}

      {mensagemErro && <Alert tone="danger">{mensagemErro}</Alert>}

      {/* Cards de Métricas Superiores (desktop) */}
      {ehDesktop && (
        <div className="grid grid-cols-2 gap-4 lg:grid-cols-3 xl:grid-cols-6">
          {/* Indicadores clicáveis: filtram a tabela pelo status; clicar no ativo volta a "todos" */}
          <MetricCard
            label="Total de Solicitações"
            value={valorContagem(totais.total)}
            subtitle={detalheIndicador}
            tone="neutral"
            isActive={filtroAba === 'TODAS'}
            onClick={() => filtrarPorStatus('TODAS')}
          />
          <MetricCard
            label="Pendentes de Decisão"
            value={valorContagem(totais.pendentes)}
            subtitle={detalheIndicador}
            tone="warning"
            isActive={filtroAba === 'PENDENTES'}
            onClick={() => filtrarPorStatus('PENDENTES')}
          />
          <MetricCard
            label="Aprovadas (Aguard. Agendamento)"
            value={valorContagem(totais.aprovadas)}
            subtitle={detalheIndicador}
            tone="success"
            isActive={filtroAba === 'APROVADAS'}
            onClick={() => filtrarPorStatus('APROVADAS')}
          />
          <MetricCard
            label="Viagens Agendadas"
            value={valorContagem(totais.agendadas)}
            subtitle={detalheIndicador}
            tone="primary"
            isActive={filtroAba === 'AGENDADAS'}
            onClick={() => filtrarPorStatus('AGENDADAS')}
          />
          <MetricCard
            label="Solicitações Recusadas"
            value={valorContagem(totais.recusadas)}
            subtitle={detalheIndicador}
            tone="danger"
            isActive={filtroAba === 'RECUSADAS'}
            onClick={() => filtrarPorStatus('RECUSADAS')}
          />
          <MetricCard
            label="Solicitações Expiradas"
            value={valorContagem(totais.expiradas)}
            subtitle={detalheIndicador}
            tone="warning"
            isActive={filtroAba === 'EXPIRADAS'}
            onClick={() => filtrarPorStatus('EXPIRADAS')}
          />
        </div>
      )}

      {/* Tabela e Filtros Principais */}
      <Card>
        <TableToolbar
          title={
            ehDesktop
              ? verTodas
                ? 'Gestão de Solicitações de Viagem'
                : 'Minhas Solicitações de Viagem'
              : 'Solicitações'
          }
          subtitle={
            erroCarga
              ? 'Não foi possível carregar as solicitações.'
              : carregando
                ? 'Carregando solicitações…'
                : ehDesktop
                  ? verTodas
                    ? `${filtradas.length} de ${solicitacoes.length} solicitações cadastradas no sistema`
                    : `${filtradas.length} de ${solicitacoes.length} solicitações feitas por você`
                  : `${filtradas.length} ${filtradas.length === 1 ? 'registro' : 'registros'}`
          }
          newLabel={ehDesktop && podeCriar ? 'Nova Solicitação' : undefined}
          onNew={ehDesktop && podeCriar ? () => setModalNovaAberto(true) : undefined}
          onFilter={ehDesktop ? () => setFiltrosAbertos((f) => !f) : undefined}
          isFilterActive={filtroAba !== 'TODAS' || Boolean(busca) || filtrosAbertos}
          mobileTitleActions={
            !ehDesktop ? (
              <div className="flex shrink-0 items-center gap-1.5">
                <button
                  type="button"
                  aria-label="Filtros e busca"
                  aria-expanded={filtrosAbertos}
                  onClick={() => setFiltrosAbertos((f) => !f)}
                  className={`relative inline-flex h-[34px] w-[34px] shrink-0 cursor-pointer items-center justify-center rounded-sm border transition-colors ${
                    filtrosAbertos ||
                    Boolean(busca) ||
                    filtroAba === 'CONCLUIDAS' ||
                    filtroAba === 'RECUSADAS' ||
                    filtroAba === 'EXPIRADAS'
                      ? 'border-primary/50 bg-primary-soft text-primary'
                      : 'border-border bg-surface text-text-muted hover:bg-surface-hover'
                  }`}
                >
                  <Filter size={15} aria-hidden="true" />
                  {(Boolean(busca) ||
                    filtroAba === 'CONCLUIDAS' ||
                    filtroAba === 'RECUSADAS' ||
                    filtroAba === 'EXPIRADAS') && (
                    <span
                      aria-hidden="true"
                      className="absolute top-1 right-1 h-1.5 w-1.5 rounded-full bg-primary"
                    />
                  )}
                </button>
                {podeCriar && (
                  <Button
                    size="sm"
                    variant="primary"
                    onClick={() => setModalNovaAberto(true)}
                    className="shrink-0"
                  >
                    <Plus size={14} aria-hidden="true" /> Solicitar
                  </Button>
                )}
              </div>
            ) : undefined
          }
        />

        {/* Barra de Filtros e Busca */}
        {ehDesktop ? (
          <TableFilterCollapse isOpen={filtrosAbertos}>
            {/* Busca textual na esquerda */}
            <SearchInput
              value={busca}
              onChange={setBusca}
              placeholder="Buscar por solicitante, trajeto..."
            />

            {/* Dropdown de status na sequência */}
            <FilterSelect
              aria-label="Filtrar por status"
              value={filtroAba}
              onChange={(val) => setFiltroAba(val as FiltroStatusAba)}
              options={[
                { value: 'TODAS', label: `Todos os status (${valorContagem(totais.total)})` },
                { value: 'PENDENTES', label: `Pendentes de Decisão (${valorContagem(totais.pendentes)})` },
                { value: 'APROVADAS', label: `Aprovadas (${valorContagem(totais.aprovadas)})` },
                { value: 'AGENDADAS', label: `Agendadas (${valorContagem(totais.agendadas)})` },
                { value: 'CONCLUIDAS', label: `Concluídas (${valorContagem(totais.concluidas)})` },
                { value: 'EXPIRADAS', label: `Expiradas (${valorContagem(totais.expiradas)})` },
                { value: 'RECUSADAS', label: `Recusadas (${valorContagem(totais.recusadas)})` },
              ]}
            />

            {(filtroAba !== 'TODAS' || busca) && (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  setBusca('');
                  setFiltroAba('TODAS');
                }}
              >
                Limpar
              </Button>
            )}
          </TableFilterCollapse>
        ) : (
          <div className="border-b border-divider">
            {/* Abas sublinhadas dos 4 estados principais */}
            <div className="grid grid-cols-4 border-b border-divider px-1">
              {(
                [
                  { id: 'TODAS', label: 'Todas', count: valorContagem(totais.total) },
                  { id: 'PENDENTES', label: 'Pendentes', count: valorContagem(totais.pendentes) },
                  { id: 'APROVADAS', label: 'Aprovadas', count: valorContagem(totais.aprovadas) },
                  { id: 'AGENDADAS', label: 'Agendadas', count: valorContagem(totais.agendadas) },
                ] as const
              ).map((aba) => {
                const ativa = filtroAba === aba.id;
                return (
                  <button
                    key={aba.id}
                    type="button"
                    aria-pressed={ativa}
                    onClick={() => filtrarPorStatus(aba.id)}
                    className={`cursor-pointer border-b-2 px-0.5 py-2.5 text-center text-[0.6875rem] whitespace-nowrap transition-colors ${
                      ativa
                        ? 'border-primary font-bold text-primary'
                        : 'border-transparent font-medium text-text-muted hover:text-text'
                    }`}
                  >
                    {aba.label} <span className="opacity-75">({aba.count})</span>
                  </button>
                );
              })}
            </div>

            {filtrosAbertos && (
              <div className="flex flex-col gap-2.5 bg-surface-alt/40 px-4 py-3">
                <SearchInput
                  value={busca}
                  onChange={setBusca}
                  placeholder="Buscar por solicitante, trajeto..."
                />
                <div className="flex items-center gap-2">
                  <div className="min-w-0 flex-1">
                    <FilterSelect
                      aria-label="Filtrar por status"
                      value={filtroAba}
                      onChange={(val) => setFiltroAba(val as FiltroStatusAba)}
                      options={[
                        { value: 'TODAS', label: `Todos os status (${valorContagem(totais.total)})` },
                        { value: 'PENDENTES', label: `Pendentes (${valorContagem(totais.pendentes)})` },
                        { value: 'APROVADAS', label: `Aprovadas (${valorContagem(totais.aprovadas)})` },
                        { value: 'AGENDADAS', label: `Agendadas (${valorContagem(totais.agendadas)})` },
                        { value: 'CONCLUIDAS', label: `Concluídas (${valorContagem(totais.concluidas)})` },
                        { value: 'EXPIRADAS', label: `Expiradas (${valorContagem(totais.expiradas)})` },
                        { value: 'RECUSADAS', label: `Recusadas (${valorContagem(totais.recusadas)})` },
                      ]}
                    />
                  </div>
                  {(filtroAba !== 'TODAS' || busca) && (
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => {
                        setBusca('');
                        setFiltroAba('TODAS');
                      }}
                    >
                      Limpar
                    </Button>
                  )}
                </div>
              </div>
            )}
          </div>
        )}

        {/* Tabela de Dados */}
        {ehDesktop ? (
        <Table>
          <thead>
            <tr>
              <SortableHeader
                className="w-16 pr-2"
                label="ID"
                direction={direcaoDe('id')}
                onSort={() => alternarOrdenacao('id')}
              />
              <SortableHeader
                className="pl-2"
                label="Criado em"
                direction={direcaoDe('criado_em')}
                onSort={() => alternarOrdenacao('criado_em')}
              />
              <th>Solicitante</th>
              <th>Trajeto Solicitado</th>
              <SortableHeader
                label="Período Pretendido"
                direction={direcaoDe('periodo')}
                onSort={() => alternarOrdenacao('periodo')}
              />
              <th>Finalidade</th>
              <SortableHeader
                label="Status"
                direction={direcaoDe('status')}
                onSort={() => alternarOrdenacao('status')}
              />
              <th className="text-left">Ações</th>
            </tr>
          </thead>
          <tbody>
            {ordenadas.length === 0 ? (
              <tr>
                <td colSpan={8} className="p-9 text-center text-text-muted">
                  {erroCarga ? (
                    <div className="flex flex-col items-center gap-3">
                      <span role="alert">{mensagemTabela}</span>
                      <Button size="sm" variant="outline" disabled={carregando} onClick={() => void recarregar()}>
                        Tentar novamente
                      </Button>
                    </div>
                  ) : mensagemTabela}
                </td>
              </tr>
            ) : (
              ordenadas.map((s) => (
                <tr
                  key={s.id}
                  onClick={() => abrirAnalise(s)}
                  data-selecionada={solicitacaoEmAnalise?.id === s.id || undefined}
                  className="cursor-pointer data-selecionada:!bg-primary-soft"
                  title="Clique para ver os detalhes da solicitação"
                >
                  <td className="pr-2">
                    <IdBadge id={`#${s.id}`} />
                  </td>
                  <td className="pl-2">
                    {s.criado_em ? (
                      <div
                        className="text-xs whitespace-nowrap text-text-muted"
                        title={`Solicitada em ${formatarDataHora(s.criado_em)}`}
                      >
                        {formatarDataHora(s.criado_em).replace(/\/\d{4} /, ' · ')}
                      </div>
                    ) : (
                      <span className="text-xs text-text-subtle">—</span>
                    )}
                  </td>
                  <td>
                    <div className="text-[0.8125rem] font-semibold text-text">
                      {s.solicitante_nome}
                    </div>
                    <div className="text-[0.6875rem] text-text-muted">
                      {s.unidade_nome ?? 'Sem unidade'}
                    </div>
                  </td>
                  <td>
                    <div className="flex flex-col gap-0.5">
                      <span
                        className="max-w-[220px] truncate text-xs leading-tight font-semibold text-text"
                        title={s.destino}
                      >
                        {s.destino}
                      </span>
                      <div className="flex items-center gap-1.5 pl-2">
                        <CornerLeftUp
                          size={12}
                          className="shrink-0 text-text-subtle"
                          aria-hidden="true"
                        />
                        <span
                          className="max-w-[210px] truncate text-xs leading-tight text-text-muted"
                          title={s.origem}
                        >
                          {s.origem}
                        </span>
                      </div>
                      {s.material_sensivel && (
                        <span className="pl-5 text-xs font-semibold text-warning">
                          Material sensível
                        </span>
                      )}
                    </div>
                  </td>
                  <td>
                    <div className="text-xs font-semibold whitespace-nowrap text-text">
                      {formatarDataHora(s.data_saida_desejada).replace(' ', ' · ')}
                    </div>
                    <div className="mt-0.5 text-[0.6875rem] whitespace-nowrap text-text-muted">
                      {s.data_chegada_desejada
                        ? `Retorno: ${formatarDataHora(s.data_chegada_desejada).replace(/\/\d{4} /, ' · ')}`
                        : 'Sem retorno previsto'}
                    </div>
                  </td>
                  <td>
                    <div
                      className="line-clamp-2 max-w-[160px] overflow-hidden text-xs leading-snug break-words text-text-muted xl:max-w-[190px]"
                      title={s.finalidade}
                    >
                      {s.finalidade}
                    </div>
                  </td>
                  <td>
                    <Badge tone={obterToneStatus(s.status)}>
                      {LABELS_STATUS_SOLICITACAO[s.status]}
                    </Badge>
                  </td>
                  {/* Os botões tratam o próprio clique: não repassam à linha */}
                  <td className="text-left whitespace-nowrap" onClick={(e) => e.stopPropagation()}>
                    <div className="inline-flex items-center justify-start gap-1.5">
                      {s.status === 'PENDENTE_APROVACAO' && podeAnalisar ? (
                        <Button
                          size="sm"
                          variant="primary"
                          className="whitespace-nowrap"
                          onClick={() => abrirAnalise(s)}
                        >
                          Analisar
                        </Button>
                      ) : s.status === 'APROVADA' && podeAgendar ? (
                        <Button
                          size="sm"
                          variant="outline"
                          className="whitespace-nowrap border-primary text-primary hover:bg-primary-soft"
                          onClick={() => handleAgendar(s)}
                        >
                          Agendar
                        </Button>
                      ) : null}
                      <MenuAcoesViagem
                        ariaLabel={`Mais ações da solicitação #${s.id}`}
                        itens={[
                          {
                            id: 'detalhes',
                            label: 'Ver detalhes',
                            icon: <Eye size={14} />,
                            onClick: () => abrirAnalise(s),
                          },
                          ...(s.status === 'AGENDADA' || s.viagem_id
                            ? [
                                {
                                  id: 'abrir-viagem',
                                  label: 'Abrir viagem',
                                  icon: <Truck size={14} />,
                                  onClick: () =>
                                    navigate(
                                      s.viagem_id
                                        ? `/viagens?aba=administrativo&viagem=${s.viagem_id}&solicitacao=${s.id}`
                                        : `/viagens?aba=administrativo&solicitacao=${s.id}`,
                                    ),
                                },
                              ]
                            : []),
                          ...(solicitacaoElegivelExclusao(s)
                            ? [
                                {
                                  id: 'excluir',
                                  label: 'Excluir solicitação',
                                  icon: <Trash2 size={14} />,
                                  tone: 'danger' as const,
                                  onClick: () => abrirExclusao(s),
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
            {ordenadas.length === 0 ? (
              <div className="px-4 py-9 text-center text-sm text-text-muted">{mensagemTabela}</div>
            ) : (
              ordenadas.map((s) => (
                <div
                  key={s.id}
                  onClick={() => abrirAnalise(s)}
                  className="cursor-pointer px-4 py-3.5 transition-colors active:bg-surface-hover/80"
                >
                  {/* Linha 1: #ID + Status à esquerda | ⋮ à direita */}
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-2">
                      <span className="shrink-0 font-mono text-xs font-semibold text-text-subtle">
                        #{s.id}
                      </span>
                      <Badge tone={obterToneStatus(s.status)}>
                        {LABELS_STATUS_SOLICITACAO[s.status]}
                      </Badge>
                      {s.criado_em && (
                        <span className="shrink-0 text-[0.6875rem] text-text-subtle">
                          · {formatarDataHora(s.criado_em).replace(/\/\d{4} /, ' · ')}
                        </span>
                      )}
                      {s.material_sensivel && (
                        <span className="truncate text-[0.6875rem] font-semibold text-warning">
                          Material sensível
                        </span>
                      )}
                    </div>
                    <div className="shrink-0" onClick={(e) => e.stopPropagation()}>
                      <MenuAcoesViagem
                        ariaLabel={`Mais ações da solicitação #${s.id}`}
                        itens={[
                          {
                            id: 'detalhes',
                            label: 'Ver detalhes',
                            icon: <Eye size={14} />,
                            onClick: () => abrirAnalise(s),
                          },
                          ...(s.status === 'AGENDADA' || s.viagem_id
                            ? [
                                {
                                  id: 'abrir-viagem',
                                  label: 'Abrir viagem',
                                  icon: <Truck size={14} />,
                                  onClick: () =>
                                    navigate(
                                      s.viagem_id
                                        ? `/viagens?aba=administrativo&viagem=${s.viagem_id}&solicitacao=${s.id}`
                                        : `/viagens?aba=administrativo&solicitacao=${s.id}`,
                                    ),
                                },
                              ]
                            : []),
                          ...(solicitacaoElegivelExclusao(s)
                            ? [
                                {
                                  id: 'excluir',
                                  label: 'Excluir solicitação',
                                  icon: <Trash2 size={14} />,
                                  tone: 'danger' as const,
                                  onClick: () => abrirExclusao(s),
                                },
                              ]
                            : []),
                        ]}
                      />
                    </div>
                  </div>

                  {/* Linha 2: Destino (largura total) + Data fixa · Origem truncada · Solicitante */}
                  <div className="mt-2">
                    <div className="text-sm leading-snug font-bold text-text" title={s.destino}>
                      {s.destino}
                    </div>
                    <div className="mt-1 flex items-center gap-1.5 text-xs text-text-muted">
                      <span className="shrink-0 font-semibold text-text-strong">
                        {formatarDataHora(s.data_saida_desejada).replace(/\/\d{4} /, ' às ')}
                      </span>
                      <span aria-hidden="true" className="shrink-0">·</span>
                      <span className="min-w-0 truncate" title={s.origem}>
                        De: {s.origem}
                      </span>
                      <span aria-hidden="true" className="shrink-0">·</span>
                      <span className="shrink-0">{s.solicitante_nome}</span>
                    </div>
                  </div>

                  {/* Linha 3: Ação Principal em Destaque */}
                  {((s.status === 'PENDENTE_APROVACAO' && podeAnalisar) ||
                    (s.status === 'APROVADA' && podeAgendar) ||
                    s.status === 'AGENDADA' ||
                    s.viagem_id) && (
                    <div className="mt-3" onClick={(e) => e.stopPropagation()}>
                      {s.status === 'PENDENTE_APROVACAO' && podeAnalisar ? (
                        <Button
                          variant="primary"
                          className="h-10 w-full justify-center text-sm"
                          onClick={() => abrirAnalise(s)}
                        >
                          Analisar solicitação
                        </Button>
                      ) : s.status === 'APROVADA' && podeAgendar ? (
                        <Button
                          variant="outline"
                          className="h-10 w-full justify-center border-primary text-sm text-primary hover:bg-primary-soft"
                          onClick={() => handleAgendar(s)}
                        >
                          Agendar viagem <ArrowRight size={14} aria-hidden="true" />
                        </Button>
                      ) : (
                        <button
                          type="button"
                          onClick={() =>
                            navigate(
                              s.viagem_id
                                ? `/viagens?viagem=${s.viagem_id}&solicitacao=${s.id}`
                                : `/viagens?solicitacao=${s.id}`,
                            )
                          }
                          className="inline-flex items-center gap-1 text-xs font-semibold text-primary hover:underline"
                        >
                          Ver viagem <ArrowRight size={13} aria-hidden="true" />
                        </button>
                      )}
                    </div>
                  )}
                </div>
              ))
            )}
          </div>
        )}

        {ehDesktop && !carregando && !erroCarga && (
          <Pagination showing={`1–${filtradas.length}`} total={filtradas.length} />
        )}
      </Card>

      {/* Painel de Análise e Decisão (SCRUM-72 / SCRUM-73 / SCRUM-74) */}
      {/* Painel lateral: montado sempre, para animar a abertura e o fechamento */}
      <ModalAnaliseSolicitacao
        solicitacao={solicitacaoEmAnalise}
        idSessao={idSessaoAnalise}
        contextoSessao={JSON.stringify([contextoListagem, podeAnalisar])}
        onClose={fecharAnalise}
        podeDecidir={podeAnalisar}
        podeExcluir={solicitacaoElegivelExclusao(solicitacaoEmAnalise)}
        iniciarEmExclusao={abrirEmExclusao}
        onAprovar={handleAprovar}
        onRecusar={handleRecusar}
        onExcluir={handleExcluir}
        onAgendar={podeAgendar ? handleAgendar : undefined}
        onRoteiroRevisado={() => void recarregar()}
      />

      {/* Modal de Nova Solicitação */}
      {modalNovaAberto && (
        <ModalNovaSolicitacao
          onClose={() => setModalNovaAberto(false)}
          onSalvar={handleSalvarNova}
        />
      )}
    </div>
  );
}
