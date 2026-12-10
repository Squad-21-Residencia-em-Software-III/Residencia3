import { useState, useMemo, useEffect, useCallback, useRef } from 'react';
import type { ChangeEvent } from 'react';
import { Filter } from 'lucide-react';
import {
  Alert,
  Badge,
  Button,
  Card,
  FilterSelect,
  IdBadge,
  Input,
  MetricCard,
  Pagination,
  SearchInput,
  SortableHeader,
  Table,
  TableFilterCollapse,
  TableToolbar,
} from '../components/ui';
import type { SortDirection } from '../components/ui';
import type {
  Abastecimento,
  AtualizarAbastecimentoInput,
  ColunaOrdenacaoAbastecimento,
  NovoAbastecimentoInput,
} from '../types/abastecimento';
import type { Veiculo } from '../types/veiculo';
import { veiculosApi } from '../services/api/veiculosApi';
import {
  abastecimentosApi,
  type ResumoAbastecimentos,
} from '../services/api/abastecimentosApi';
import type { PaginacaoHistorico } from '../services/api/historicoPaginado';
import { ApiError, CODIGO_CANCELADO, mensagemDeErro, tokenStorage } from '../services/api/http';
import { cn } from '../utils/cn';
import { ModalAbastecimento } from './abastecimento/ModalAbastecimento';
import { DrawerDetalhesAbastecimento } from './abastecimento/DrawerDetalhesAbastecimento';
import { BotaoExportarRelatorio } from '../components/relatorios/BotaoExportarRelatorio';
import { usePermissao } from '../utils/permissoes';
import { useAuth } from '../contexts/AuthContext';
import { useMediaQuery } from '../hooks/useMediaQuery';
import { PERFIS } from '../types/usuario';

const ITENS_POR_PAGINA = 20;

type OrdenacaoAbastecimentos = { coluna: ColunaOrdenacaoAbastecimento; direcao: SortDirection };
// Padrão: os abastecimentos mais recentes primeiro. A ordenação é feita no servidor (lista paginada).
const ORDENACAO_PADRAO: OrdenacaoAbastecimentos = { coluna: 'data', direcao: 'desc' };
const DEBOUNCE_BUSCA_MS = 250;
function formatarDataCivil(valor: string): string {
  const partes = /^(\d{4})-(\d{2})-(\d{2})/.exec(valor);
  if (!partes) return valor;
  const data = new Date(Number(partes[1]), Number(partes[2]) - 1, Number(partes[3]));
  return Number.isNaN(data.getTime()) ? valor : data.toLocaleDateString('pt-BR');
}

const RESUMO_VAZIO: ResumoAbastecimentos = {
  total_registros: 0,
  gasto_total: 0,
  volume_total_litros: 0,
  custo_medio_litro: null,
  media_consumo_kml: null,
  veiculos_com_consumo: 0,
  eficiencia_por_veiculo: [],
  distribuicao_por_frota: {
    administrativa: { gasto: 0, percentual: 0 },
    svo: { gasto: 0, percentual: 0 },
  },
};

const PAGINACAO_INICIAL: PaginacaoHistorico = {
  pagina: 1,
  limite: ITENS_POR_PAGINA,
  total: 0,
  totalPaginas: 0,
};

export default function AbastecimentoPage() {
  const { usuario, geracaoSessao, autorizacao } = useAuth();
  const chaveSessao = `${geracaoSessao ?? 'anonima'}:${usuario?.id ?? ''}:${usuario?.perfil ?? ''}:${autorizacao?.classe?.id ?? ''}:${autorizacao?.versao_autorizacao ?? ''}`;
  return <AbastecimentoPageConteudo key={chaveSessao} />;
}

function AbastecimentoPageConteudo() {
  const ehDesktop = useMediaQuery('(min-width: 48rem)', true);
  const { pode, podeNaFrota, autorizacao, temCapacidade } = usePermissao();
  const podeRegistrar = pode('abastecimentos.registrar');
  const { usuario } = useAuth();
  // SCRUM-404: quem tem somente alcance VINCULADO consulta um veículo vinculado por vez, nunca "todos"
  const exigeVeiculo =
    autorizacao && temCapacidade
      ? !temCapacidade('abastecimentos.consultar', { alcances: ['OPERACAO', 'UNIDADES'] }) &&
        temCapacidade('abastecimentos.consultar', { alcances: ['VINCULADO'] })
      : usuario?.perfil === PERFIS.MOTORISTA_FROTA || usuario?.perfil === PERFIS.MOTORISTA_SVO;

  const [abastecimentos, setAbastecimentos] = useState<Abastecimento[]>([]);
  const [veiculos, setVeiculos] = useState<Veiculo[]>([]);
  const [veiculosCarregados, setVeiculosCarregados] = useState(false);
  const [paginacao, setPaginacao] = useState<PaginacaoHistorico>(PAGINACAO_INICIAL);
  const [resumo, setResumo] = useState<ResumoAbastecimentos>(RESUMO_VAZIO);
  const [carregando, setCarregando] = useState(true);
  const [erroCarga, setErroCarga] = useState<string | null>(null);
  const [avisoVeiculos, setAvisoVeiculos] = useState<string | null>(null);
  const [modalAberto, setModalAberto] = useState(false);

  // Filtros aplicados no backend
  const [busca, setBusca] = useState('');
  const [buscaAplicada, setBuscaAplicada] = useState('');
  const [filtroVeiculo, setFiltroVeiculo] = useState<string>('TODOS');
  const [dataInicio, setDataInicio] = useState('');
  const [dataFim, setDataFim] = useState('');
  const [paginaAtual, setPaginaAtual] = useState(1);
  const [filtrosAbertos, setFiltrosAbertos] = useState(false);
  const [ordenacao, setOrdenacao] = useState<OrdenacaoAbastecimentos>(ORDENACAO_PADRAO);
  const [detalhesId, setDetalhesId] = useState<number | null>(null);
  const [editando, setEditando] = useState<Abastecimento | null>(null);
  const [drawerEpoch, setDrawerEpoch] = useState(0);
  const detalhes = detalhesId === null ? null : (abastecimentos.find((a) => a.id === detalhesId) ?? null);

  // 1º clique numa coluna: crescente; cliques seguintes alternam. Volta para a 1ª página.
  const alternarOrdenacao = (coluna: ColunaOrdenacaoAbastecimento) => {
    setOrdenacao((atual) =>
      atual.coluna === coluna
        ? { coluna, direcao: atual.direcao === 'asc' ? 'desc' : 'asc' }
        : { coluna, direcao: 'asc' },
    );
    setPaginaAtual(1);
  };
  const direcaoDe = (coluna: ColunaOrdenacaoAbastecimento) =>
    ordenacao.coluna === coluna ? ordenacao.direcao : undefined;

  const [mensagemSucesso, setMensagemSucesso] = useState<string | null>(null);
  const [mensagemErro, setMensagemErro] = useState<string | null>(null);
  const [recarga, setRecarga] = useState(0);
  const [revisaoSessao, setRevisaoSessao] = useState(() => tokenStorage.revisao());

  const requisicaoIdRef = useRef(0);
  const feedbackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const periodoInvalido = Boolean(dataInicio && dataFim && dataInicio > dataFim);

  const exibirFeedback = useCallback((msg: string, isError = false) => {
    if (feedbackTimerRef.current) clearTimeout(feedbackTimerRef.current);
    if (isError) {
      setMensagemErro(msg);
      setMensagemSucesso(null);
    } else {
      setMensagemSucesso(msg);
      setMensagemErro(null);
    }
    feedbackTimerRef.current = setTimeout(() => {
      setMensagemSucesso(null);
      setMensagemErro(null);
    }, 4000);
  }, []);

  useEffect(() => {
    return () => {
      if (feedbackTimerRef.current) clearTimeout(feedbackTimerRef.current);
    };
  }, []);

  // Token refresh invalida leituras antigas, sem desmontar formulários da mesma sessão.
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

  // Carrega catálogo de veículos uma vez por sessão apenas para o seletor de filtro.
  useEffect(() => {
    let ativo = true;
    setAvisoVeiculos(null);
    setVeiculosCarregados(false);
    veiculosApi
      .listar()
      .then((lista) => {
        if (ativo) setVeiculos(lista);
      })
      .catch(() => {
        if (ativo) {
          setAvisoVeiculos('Não foi possível carregar a lista de veículos para o filtro.');
        }
      })
      .finally(() => {
        if (ativo) setVeiculosCarregados(true);
      });
    return () => {
      ativo = false;
    };
  }, [revisaoSessao]);

  // Motorista: abre (e volta, ao limpar os filtros) no primeiro veículo vinculado a ele.
  // A API de veículos já devolve ao motorista só os vinculados.
  useEffect(() => {
    if (exigeVeiculo && filtroVeiculo === 'TODOS' && veiculos.length > 0) {
      setFiltroVeiculo(String(veiculos[0].id));
    }
  }, [exigeVeiculo, filtroVeiculo, veiculos]);

  const semVeiculoParaConsultar = exigeVeiculo && filtroVeiculo === 'TODOS';

  // Consulta paginada, filtrada e consolidada diretamente no backend.
  useEffect(() => {
    if (periodoInvalido) {
      setCarregando(false);
      return;
    }
    if (semVeiculoParaConsultar) {
      // Sem veículo escolhido a API recusa a consulta do motorista: não há o que pedir ainda
      requisicaoIdRef.current += 1;
      setAbastecimentos([]);
      setPaginacao(PAGINACAO_INICIAL);
      setResumo(RESUMO_VAZIO);
      setErroCarga(null);
      setCarregando(false);
      return;
    }

    const reqId = ++requisicaoIdRef.current;
    const controller = new AbortController();

    setCarregando(true);
    setErroCarga(null);

    const veiculoId = filtroVeiculo !== 'TODOS' ? Number(filtroVeiculo) : undefined;

    abastecimentosApi
      .listarPaginado(
        {
          pagina: paginaAtual,
          limite: ITENS_POR_PAGINA,
          veiculo_id: veiculoId,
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
        setAbastecimentos(resposta.dados);
        setPaginacao(resposta.paginacao);
        setResumo(resposta.resumo ?? RESUMO_VAZIO);
        setMensagemErro(null);
        setCarregando(false);
      })
      .catch((err) => {
        if (reqId !== requisicaoIdRef.current) return;
        if (controller.signal.aborted || (err instanceof ApiError && err.codigo === CODIGO_CANCELADO)) {
          return;
        }
        if (err instanceof ApiError && (err.status === 401 || err.status === 403)) {
          requisicaoIdRef.current += 1;
          setAbastecimentos([]);
          setVeiculos([]);
          setResumo(RESUMO_VAZIO);
          setPaginacao(PAGINACAO_INICIAL);
          setDetalhesId(null);
          setEditando(null);
          setModalAberto(false);
          setMensagemSucesso(null);
          setMensagemErro(null);
          setDrawerEpoch((n) => n + 1);
        }
        const msg = mensagemDeErro(err);
        setErroCarga(msg);
        setCarregando(false);
      });

    return () => {
      controller.abort();
    };
  }, [paginaAtual, filtroVeiculo, dataInicio, dataFim, buscaAplicada, recarga, periodoInvalido, revisaoSessao, semVeiculoParaConsultar, ordenacao]);

  const opcoesFiltroVeiculo = useMemo(
    () => [
      ...(exigeVeiculo ? [] : [{ value: 'TODOS', label: 'Todos os Veículos' }]),
      ...veiculos.map((v) => ({
        value: String(v.id),
        label: `${v.placa} (${v.modelo})`,
      })),
    ],
    [veiculos, exigeVeiculo],
  );

  // Para o motorista o veículo é sempre escolhido: não conta como filtro ativo
  const temFiltroAtivo = Boolean(
    busca.trim() || (!exigeVeiculo && filtroVeiculo !== 'TODOS') || dataInicio || dataFim,
  );

  const limparFiltros = () => {
    setBusca('');
    setBuscaAplicada('');
    setFiltroVeiculo('TODOS');
    setDataInicio('');
    setDataFim('');
    setPaginaAtual(1);
  };

  const consumoPorVeiculo = useMemo(
    () =>
      resumo.eficiencia_por_veiculo.map((item) => {
        const belowTarget = item.consumo_kml < 8.5;
        const pct = Math.min(Math.round((item.consumo_kml / 15) * 100), 100);
        return {
          veiculoId: item.veiculo_id,
          placa: item.placa,
          consumoNum: item.consumo_kml,
          value: item.consumo_kml.toLocaleString('pt-BR', {
            minimumFractionDigits: 1,
            maximumFractionDigits: 1,
          }),
          width: `${pct}%`,
          belowTarget,
        };
      }),
    [resumo.eficiencia_por_veiculo],
  );

  const distribuicaoPorFrota = useMemo(
    () => [
      {
        label: 'Frota Administrativa',
        value: resumo.distribuicao_por_frota.administrativa.gasto.toLocaleString('pt-BR', {
          style: 'currency',
          currency: 'BRL',
        }),
        share: `${resumo.distribuicao_por_frota.administrativa.percentual}%`,
        dotClass: 'bg-[#2D5F9F]',
      },
      {
        label: 'Frota SVO (Operacional)',
        value: resumo.distribuicao_por_frota.svo.gasto.toLocaleString('pt-BR', {
          style: 'currency',
          currency: 'BRL',
        }),
        share: `${resumo.distribuicao_por_frota.svo.percentual}%`,
        dotClass: 'bg-[#7597C1]',
      },
    ],
    [resumo.distribuicao_por_frota],
  );

  const kpis = useMemo(() => {
    const temConsumo = resumo.media_consumo_kml !== null && resumo.veiculos_com_consumo > 0;
    const mediaFrota = temConsumo
      ? `${resumo.media_consumo_kml!.toLocaleString('pt-BR', {
          minimumFractionDigits: 1,
          maximumFractionDigits: 1,
        })} km/L`
      : '—';

    return {
      gastoTotal: resumo.gasto_total.toLocaleString('pt-BR', {
        style: 'currency',
        currency: 'BRL',
      }),
      volumeTotal: `${resumo.volume_total_litros.toLocaleString('pt-BR', {
        maximumFractionDigits: 1,
      })} L`,
      registrosTotal: `${resumo.total_registros.toLocaleString('pt-BR')} registro${resumo.total_registros === 1 ? '' : 's'}`,
      mediaFrota,
      subtituloMedia: temConsumo ? 'Meta: > 8.5 km/L' : 'Requer 2+ registros por veículo',
    };
  }, [resumo]);

  const invalidarEstadoProtegido = useCallback(() => {
    requisicaoIdRef.current += 1;
    setAbastecimentos([]);
    setVeiculos([]);
    setPaginacao(PAGINACAO_INICIAL);
    setResumo(RESUMO_VAZIO);
    setDetalhesId(null);
    setEditando(null);
    setModalAberto(false);
    setDrawerEpoch((n) => n + 1);
    setMensagemSucesso(null);
    setMensagemErro(null);
  }, []);

  const tratarPerdaDeAutorizacao = useCallback((erro: unknown) => {
    if (erro instanceof ApiError && (erro.status === 401 || erro.status === 403)) {
      invalidarEstadoProtegido();
      return true;
    }
    return false;
  }, [invalidarEstadoProtegido]);

  const handleAtualizarAbastecimento = async (original: Abastecimento, dados: NovoAbastecimentoInput) => {
    const alteracoes: AtualizarAbastecimentoInput = {};
    if (dados.data_abastecimento !== original.data_abastecimento.slice(0, 10)) alteracoes.data_abastecimento = dados.data_abastecimento;
    if (dados.quilometragem !== Number(original.quilometragem)) alteracoes.quilometragem = dados.quilometragem;
    if (Math.round(dados.litros * 100) !== Math.round(Number(original.litros) * 100)) alteracoes.litros = dados.litros;
    if (Math.round(dados.valor_total * 100) !== Math.round(Number(original.valor_total) * 100)) alteracoes.valor_total = dados.valor_total;
    const postoOriginal = original.posto_combustivel?.trim() ?? '';
    const postoNovo = dados.posto_combustivel?.trim() ?? '';
    if (postoNovo !== postoOriginal) alteracoes.posto_combustivel = postoNovo;
    // O motorista não troca o condutor; só envia quando o gestor muda.
    if (dados.motorista_id !== Number(original.motorista_id)) alteracoes.motorista_id = dados.motorista_id;
    if (Object.keys(alteracoes).length === 0) return;

    try {
      await abastecimentosApi.atualizar(original.id, alteracoes);
      exibirFeedback(`Abastecimento ABS-${String(original.id).padStart(4, '0')} atualizado com sucesso!`);
      setRecarga((n) => n + 1);
    } catch (error) {
      if (tratarPerdaDeAutorizacao(error)) throw error;
      exibirFeedback(mensagemDeErro(error), true);
      throw error;
    }
  };

  const handleExcluirAbastecimento = async (id: number, motivo: string) => {
    try {
      await abastecimentosApi.excluir(id, motivo);
      exibirFeedback(`Abastecimento ABS-${String(id).padStart(4, '0')} excluído.`);
      setRecarga((n) => n + 1);
    } catch (error) {
      tratarPerdaDeAutorizacao(error);
      throw error;
    }
  };

  const handleSalvarAbastecimento = async (novo: NovoAbastecimentoInput) => {
    try {
      const criado = await abastecimentosApi.criar({
        veiculo_id: novo.veiculo_id,
        motorista_id: novo.motorista_id,
        data_abastecimento: novo.data_abastecimento,
        quilometragem: novo.quilometragem,
        litros: novo.litros,
        valor_total: novo.valor_total,
        posto_combustivel: novo.posto_combustivel || 'Posto Credenciado',
      });
      exibirFeedback(
        `Abastecimento ABS-${String(criado.id).padStart(4, '0')} registrado com sucesso!`,
      );
      setRecarga((n) => n + 1);
    } catch (error) {
      if (tratarPerdaDeAutorizacao(error)) throw error;
      exibirFeedback(mensagemDeErro(error), true);
      throw error;
    }
  };

  return (
    <div className="grid gap-4 md:gap-6">
      {/* Feedback de sucesso e erro */}
      {(mensagemSucesso || mensagemErro) && (
        <Alert tone={mensagemErro ? 'danger' : 'success'}>{mensagemErro || mensagemSucesso}</Alert>
      )}
      {avisoVeiculos && <Alert tone="warning">{avisoVeiculos}</Alert>}

      {/* 4 Cards de Métricas Operacionais (Desktop: 4 MetricCards | Mobile: 1 caixa 2x2 unificada) */}
      {ehDesktop ? (
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4 lg:gap-4">
          <MetricCard
            label="Gasto Acumulado"
            value={kpis.gastoTotal}
            tone="neutral"
            subtitle={kpis.registrosTotal}
            className="px-5 py-4"
          />
          <MetricCard
            label="Volume Total"
            value={kpis.volumeTotal}
            tone="neutral"
            subtitle="Diesel / Gasolina"
            className="px-5 py-4"
          />
          <MetricCard
            label="Média da Frota"
            value={kpis.mediaFrota}
            tone={resumo.media_consumo_kml !== null ? 'success' : 'neutral'}
            subtitle={kpis.subtituloMedia}
            className="px-5 py-4"
          />
          <MetricCard
            label="Registros Cadastrados"
            value={resumo.total_registros}
            tone="info"
            subtitle={temFiltroAtivo ? 'No recorte filtrado' : 'Histórico oficial'}
            className="px-5 py-4"
          />
        </div>
      ) : (
        <Card className="overflow-hidden p-0">
          <div className="grid grid-cols-2 divide-x divide-divider">
            <div className="px-3.5 py-2.5">
              <div className="text-[0.625rem] font-semibold tracking-wide text-text-muted uppercase">
                Gasto acumulado
              </div>
              <div className="mt-0.5 truncate font-display text-base font-extrabold text-text">
                {kpis.gastoTotal}
              </div>
            </div>
            <div className="px-3.5 py-2.5">
              <div className="text-[0.625rem] font-semibold tracking-wide text-text-muted uppercase">
                Volume total
              </div>
              <div className="mt-0.5 truncate font-display text-base font-extrabold text-text">
                {kpis.volumeTotal}
              </div>
            </div>
          </div>
          <div className="grid grid-cols-2 divide-x divide-divider border-t border-divider">
            <div className="px-3.5 py-2.5">
              <div className="text-[0.625rem] font-semibold tracking-wide text-text-muted uppercase">
                Média da frota
              </div>
              <div
                className={cn(
                  'mt-0.5 truncate font-display text-base font-extrabold',
                  resumo.media_consumo_kml !== null ? 'text-success' : 'text-text',
                )}
              >
                {kpis.mediaFrota}
              </div>
            </div>
            <div className="px-3.5 py-2.5">
              <div className="text-[0.625rem] font-semibold tracking-wide text-text-muted uppercase">
                Registros
              </div>
              <div className="mt-0.5 truncate font-display text-base font-extrabold text-info">
                {resumo.total_registros}
              </div>
            </div>
          </div>
        </Card>
      )}

      {/* Grid Principal: Tabela (2 colunas) e Painéis Laterais (1 coluna) */}
      <div className="grid grid-cols-1 items-start gap-4 md:gap-6 lg:grid-cols-3">
        {/* Coluna 1 e 2: Tabela Principal */}
        <Card className="overflow-hidden lg:col-span-2">
          <TableToolbar
            title={ehDesktop ? 'Registros de Abastecimentos' : 'Abastecimentos'}
            subtitle={
              carregando
                ? 'Carregando dados...'
                : `${paginacao.total.toLocaleString('pt-BR')} abastecimento${paginacao.total === 1 ? '' : 's'}`
            }
            actions={<BotaoExportarRelatorio tipo="abastecimentos" />}
            newLabel={podeRegistrar ? (ehDesktop ? 'Novo Abastecimento' : 'Novo') : undefined}
            onNew={podeRegistrar ? () => setModalAberto(true) : undefined}
            onFilter={ehDesktop ? () => setFiltrosAbertos((f) => !f) : undefined}
            isFilterActive={temFiltroAtivo || filtrosAbertos}
          />

          {ehDesktop ? (
            <TableFilterCollapse isOpen={filtrosAbertos}>
              <SearchInput
                value={busca}
                onChange={(val) => setBusca(val)}
                placeholder="Buscar por placa, motorista ou posto..."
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
                    onChange={(val) => setBusca(val)}
                    placeholder="Buscar por placa, motorista ou posto..."
                  />
                </div>
                <button
                  type="button"
                  aria-label="Filtrar abastecimentos"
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
                      <Button variant="ghost" size="sm" onClick={limparFiltros}>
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
                  <SortableHeader label="Data" direction={direcaoDe('data')} onSort={() => alternarOrdenacao('data')} />
                  <th>Veículo</th>
                  <SortableHeader label="Condutor" direction={direcaoDe('condutor')} onSort={() => alternarOrdenacao('condutor')} />
                  <SortableHeader label="Volume (L)" direction={direcaoDe('litros')} onSort={() => alternarOrdenacao('litros')} />
                  <SortableHeader label="Valor Total" direction={direcaoDe('valor_total')} onSort={() => alternarOrdenacao('valor_total')} />
                  <SortableHeader label="Posto" direction={direcaoDe('posto')} onSort={() => alternarOrdenacao('posto')} />
                </tr>
              </thead>
              <tbody>
                {carregando || (semVeiculoParaConsultar && !veiculosCarregados) ? (
                  <tr>
                    <td colSpan={7} className="p-9 text-center text-text-muted">
                      Carregando registros da API...
                    </td>
                  </tr>
                ) : erroCarga ? (
                  <tr>
                    <td colSpan={7} className="p-9 text-center text-danger">
                      <div className="flex flex-col items-center justify-center gap-2">
                        <p className="font-medium">Falha na comunicação com o servidor: {erroCarga}</p>
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => setRecarga((n) => n + 1)}
                        >
                          Tentar novamente
                        </Button>
                      </div>
                    </td>
                  </tr>
                ) : semVeiculoParaConsultar ? (
                  <tr>
                    <td colSpan={7} className="p-9 text-center text-text-muted">
                      Nenhum veículo vinculado a você. O histórico de abastecimentos aparece aqui
                      quando houver um veículo atribuído.
                    </td>
                  </tr>
                ) : abastecimentos.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="p-9 text-center text-text-muted">
                      Nenhum abastecimento encontrado.
                    </td>
                  </tr>
                ) : (
                  abastecimentos.map((a) => (
                    <tr
                      key={a.id}
                      onClick={() => setDetalhesId(a.id)}
                      data-selecionada={detalhesId === a.id || undefined}
                      className="cursor-pointer data-selecionada:!bg-primary-soft"
                      title="Clique para ver os detalhes do abastecimento"
                    >
                      <td>
                        <button
                          type="button"
                          aria-label={`Ver detalhes do abastecimento #${a.id}`}
                          aria-haspopup="dialog"
                          aria-expanded={detalhesId === a.id}
                          className="rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
                          onClick={(event) => {
                            event.stopPropagation();
                            setDetalhesId(a.id);
                          }}
                        >
                          <IdBadge id={`#${a.id}`} />
                        </button>
                      </td>
                      <td>
                        <span className="text-[0.8125rem] whitespace-nowrap text-text-muted">
                          {formatarDataCivil(a.data_abastecimento)}
                        </span>
                      </td>
                      <td>
                        <div>
                          <div className="text-[0.8125rem] font-semibold text-text">{a.veiculo_modelo ?? 'N/D'}</div>
                          <div className="font-mono text-[0.6875rem] whitespace-nowrap text-text-muted">
                            {a.veiculo_placa ?? 'N/D'}
                          </div>
                        </div>
                      </td>
                      <td>
                        <span className="text-[0.8125rem] text-text-strong">{a.motorista_nome ?? 'N/D'}</span>
                      </td>
                      <td>
                        <span className="font-medium whitespace-nowrap text-text">
                          {Number(a.litros).toLocaleString('pt-BR', { minimumFractionDigits: 1 })} L
                        </span>
                      </td>
                      <td>
                        <span className="font-semibold whitespace-nowrap text-text">
                          {Number(a.valor_total).toLocaleString('pt-BR', {
                            style: 'currency',
                            currency: 'BRL',
                          })}
                        </span>
                      </td>
                      <td>
                        <span className="text-xs text-text-muted">{a.posto_combustivel ?? '—'}</span>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </Table>
          ) : (
            <div className="divide-y divide-divider">
              {carregando || (semVeiculoParaConsultar && !veiculosCarregados) ? (
                <div className="px-4 py-8 text-center text-sm text-text-muted">
                  Carregando registros da API...
                </div>
              ) : erroCarga ? (
                <div className="flex flex-col items-center justify-center gap-2 px-4 py-8 text-center text-sm text-danger">
                  <p className="font-medium">Falha na comunicação com o servidor: {erroCarga}</p>
                  <Button variant="outline" size="sm" onClick={() => setRecarga((n) => n + 1)}>
                    Tentar novamente
                  </Button>
                </div>
              ) : semVeiculoParaConsultar ? (
                <div className="px-4 py-8 text-center text-sm text-text-muted">
                  Nenhum veículo vinculado a você. O histórico de abastecimentos aparece aqui
                  quando houver um veículo atribuído.
                </div>
              ) : abastecimentos.length === 0 ? (
                <div className="px-4 py-8 text-center text-sm text-text-muted">
                  Nenhum abastecimento encontrado.
                </div>
              ) : (
                abastecimentos.map((a) => (
                  <div
                    key={a.id}
                    onClick={() => setDetalhesId(a.id)}
                    className="cursor-pointer px-4 py-3.5 transition-colors active:bg-surface-hover"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <IdBadge id={`#${a.id}`} />
                        <span className="text-xs text-text-muted">
                          {formatarDataCivil(a.data_abastecimento)}
                        </span>
                      </div>
                      <span className="font-display text-sm font-bold text-primary">
                        {Number(a.valor_total).toLocaleString('pt-BR', {
                          style: 'currency',
                          currency: 'BRL',
                        })}
                      </span>
                    </div>

                    <div className="mt-2 flex items-baseline justify-between gap-3">
                      <div className="min-w-0 truncate text-sm font-semibold text-text">
                        {a.veiculo_modelo ?? 'N/D'}
                        {a.veiculo_placa && (
                          <span className="ml-1.5 font-mono text-xs font-normal text-text-muted">
                            {a.veiculo_placa}
                          </span>
                        )}
                      </div>
                      <span className="shrink-0 text-xs font-semibold text-text-strong">
                        {Number(a.litros).toLocaleString('pt-BR', { minimumFractionDigits: 1 })} L
                      </span>
                    </div>

                    <div className="mt-1 truncate text-xs text-text-muted">
                      {a.posto_combustivel ?? 'Posto não informado'} · {a.motorista_nome ?? 'N/D'}
                    </div>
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

        {/* Coluna 3: Painéis Analíticos Auxiliares (consolidados no servidor sobre todo o conjunto filtrado) */}
        <div className="flex flex-col gap-6">
          <Card>
            <div className="border-b border-divider p-4">
              <h3 className="text-sm font-semibold text-text">Eficiência por Veículo</h3>
              <p className="mt-0.5 text-xs text-text-muted">Média calculada de consumo (km/L)</p>
            </div>
            <div className="flex flex-col gap-3 p-4">
              {consumoPorVeiculo.length === 0 ? (
                <p className="py-4 text-center text-xs text-text-subtle">
                  Requer pelo menos 2 abastecimentos registrados por veículo para o cálculo de km/L.
                </p>
              ) : (
                consumoPorVeiculo.map((item) => (
                  <div key={item.veiculoId} className="flex flex-col gap-1">
                    <div className="flex flex-wrap justify-between gap-x-2 text-xs">
                      <span className="font-medium text-text">{item.placa}</span>
                      <span
                        className={cn(
                          'font-semibold',
                          item.belowTarget ? 'text-danger-strong' : 'text-success',
                        )}
                      >
                        {item.value} km/L · {item.belowTarget ? 'Abaixo da meta' : 'Na meta ou acima'}
                      </span>
                    </div>
                    <div
                      className="barra-indicador h-1.5 w-full overflow-hidden rounded-full bg-neutral-bg"
                      aria-hidden="true"
                    >
                      <div
                        className={cn(
                          'h-full rounded-full transition-all',
                          item.belowTarget ? 'bg-danger' : 'bg-success',
                        )}
                        style={{ width: item.width }}
                      />
                    </div>
                  </div>
                ))
              )}
            </div>
          </Card>

          <Card>
            <div className="border-b border-divider p-4">
              <h3 className="text-sm font-semibold text-text">Distribuição por Frota</h3>
              <p className="mt-0.5 text-xs text-text-muted">Consumo segmentado de combustível</p>
            </div>
            <div className="flex flex-col gap-3 p-4">
              {distribuicaoPorFrota.map((cat) => (
                <div key={cat.label} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-xs">
                  <div className="flex min-w-0 items-center gap-2">
                    <span className={cn('h-2 w-2 shrink-0 rounded-full', cat.dotClass)} aria-hidden="true" />
                    <span className="text-text-strong">{cat.label}</span>
                  </div>
                  <div className="flex shrink-0 items-center gap-2 font-medium whitespace-nowrap text-text">
                    <span>{cat.value}</span>
                    <Badge tone="neutral">{cat.share}</Badge>
                  </div>
                </div>
              ))}
            </div>
          </Card>
        </div>
      </div>

      {/* Painel lateral com os detalhes; Editar e Excluir quando a API permite */}
      <DrawerDetalhesAbastecimento
        key={drawerEpoch}
        abastecimento={detalhes}
        onClose={() => setDetalhesId(null)}
        onEditar={(registro) => {
          setDetalhesId(null);
          setEditando(registro);
        }}
        onExcluir={handleExcluirAbastecimento}
      />

      {editando && (
        <ModalAbastecimento
          key={editando.id}
          abastecimento={editando}
          onClose={() => setEditando(null)}
          onSalvar={(dados) => handleAtualizarAbastecimento(editando, dados)}
        />
      )}

      {/* Modal de Novo Abastecimento */}
      {modalAberto && (
        <ModalAbastecimento
          // Cada perfil só abastece veículos da própria frota (o Administrador, nas duas)
          filtrarVeiculo={(v) => v.status !== 'INATIVO' && podeNaFrota('abastecimentos.registrar', v.tipo_frota)}
          onClose={() => setModalAberto(false)}
          onSalvar={handleSalvarAbastecimento}
        />
      )}
    </div>
  );
}
