import { useCallback, useEffect, useRef, useState, useMemo } from 'react';
import { Filter } from 'lucide-react';
import {
  Alert,
  Badge,
  Button,
  Card,
  FilterSelect,
  MetricCard,
  Pagination,
  PlacaMercosul,
  SearchInput,
  SeletorOperacao,
  SortableHeader,
  Table,
  TableFilterCollapse,
  TableToolbar,
} from '../components/ui';
import type { BadgeTone, SortDirection } from '../components/ui';
import type { NovoVeiculoInput, StatusVeiculo, TipoFrota, Veiculo } from '../types/veiculo';
import type { NovoAbastecimentoInput } from '../types/abastecimento';
import type { NovaMultaInput } from '../types/multa';
import { ApiError, mensagemDeErro } from '../services/api/http';
import { veiculosApi } from '../services/api/veiculosApi';
import { abastecimentosApi } from '../services/api/abastecimentosApi';
import { multasApi } from '../services/api/multasApi';
import { recursoAtivo } from '../config/recursosBackend';
import { useAbaOperacao, useFiltrosPorOperacao } from '../utils/abaOperacao';
import { ModalVeiculo } from './veiculos/ModalVeiculo';
import { DrawerDetalhesVeiculo } from './veiculos/DrawerDetalhesVeiculo';
import { ModalSituacaoVeiculo } from './veiculos/ModalSituacaoVeiculo';
import { ModalAbastecimento } from './abastecimento/ModalAbastecimento';
import { ModalMulta } from './multas/ModalMulta';
import { VeiculosDisponiveis } from './veiculos/VeiculosDisponiveis';
import { usePermissao } from '../utils/permissoes';
import { useAuth } from '../contexts/AuthContext';
import { useMediaQuery } from '../hooks/useMediaQuery';
import { cn } from '../utils/cn';

const STATUS_MAP: Record<StatusVeiculo, { label: string; tone: BadgeTone }> = {
  DISPONIVEL: { label: 'Disponível', tone: 'success' },
  RESERVADO: { label: 'Reservado', tone: 'warning' },
  EM_USO: { label: 'Em Uso', tone: 'info' },
  MANUTENCAO: { label: 'Manutenção', tone: 'danger' },
  INATIVO: { label: 'Inativo', tone: 'neutral' },
};

type ColunaOrdenavelVeiculo = 'placa' | 'modelo' | 'capacidade' | 'cabine' | 'km' | 'status';

type OrdenacaoVeiculos = { coluna: ColunaOrdenavelVeiculo; direcao: SortDirection };

// Padrão ao abrir: por status, com os disponíveis primeiro
const ORDENACAO_PADRAO_VEICULOS: OrdenacaoVeiculos = { coluna: 'status', direcao: 'asc' };

// Ordem operacional do status (a mesma dos indicadores do topo), não a alfabética
const ORDEM_STATUS: Record<StatusVeiculo, number> = {
  DISPONIVEL: 0,
  RESERVADO: 1,
  EM_USO: 2,
  MANUTENCAO: 3,
  INATIVO: 4,
};

/** Valor que cada coluna ordena: o mesmo dado que a célula exibe. */
const VALOR_ORDENACAO_VEICULO: Record<
  ColunaOrdenavelVeiculo,
  (v: Veiculo) => string | number | null
> = {
  placa: (v) => v.placa,
  modelo: (v) => v.modelo,
  capacidade: (v) => v.capacidade_maxima,
  cabine: (v) => v.lotacao_cabine ?? null,
  km: (v) => v.km_atual,
  status: (v) => ORDEM_STATUS[v.status] ?? Number.MAX_SAFE_INTEGER,
};

function ordenarVeiculos(lista: Veiculo[], { coluna, direcao }: OrdenacaoVeiculos): Veiculo[] {
  const valor = VALOR_ORDENACAO_VEICULO[coluna];
  const sinal = direcao === 'asc' ? 1 : -1;
  const porPlaca = (a: Veiculo, b: Veiculo) =>
    a.placa.localeCompare(b.placa, 'pt-BR', { sensitivity: 'base', numeric: true });
  return [...lista].sort((a, b) => {
    const va = valor(a);
    const vb = valor(b);
    // Sem valor (ex.: cabine não informada) fica no fim nas duas direções
    if (va === null || vb === null) {
      if (va !== vb) return va === null ? 1 : -1;
    } else {
      const diferenca =
        typeof va === 'number' && typeof vb === 'number'
          ? va - vb
          : String(va).localeCompare(String(vb), 'pt-BR', { sensitivity: 'base', numeric: true });
      if (diferenca !== 0) return sinal * diferenca;
    }
    // Empate: pela placa
    return porPlaca(a, b);
  });
}

/**
 * Quem tem acesso aos detalhes vê a gestão completa da frota; o Solicitante vê só os
 * veículos disponíveis, sem dados sensíveis (a API já devolve a lista reduzida).
 */
export default function VeiculosPage() {
  const { usuario, geracaoSessao } = useAuth();
  const { pode } = usePermissao();
  const chaveSessao = `${geracaoSessao ?? 'anonima'}:${usuario?.id ?? ''}:${usuario?.perfil ?? ''}`;
  return pode('veiculos.detalhes')
    ? <GestaoDeVeiculos key={chaveSessao} />
    : <VeiculosDisponiveis key={chaveSessao} />;
}

const TEXTOS_FROTA: Record<TipoFrota, { titulo: string; capacidade: string }> = {
  ADMINISTRATIVA: { titulo: 'Frota Administrativa', capacidade: 'Passageiros' },
  SVO: { titulo: 'Frota SVO', capacidade: 'Corpos (máx. 4)' },
};

const FILTROS_INICIAIS = { status: 'TODOS', busca: '', abertos: false };

interface PainelVeiculosProps {
  frota: TipoFrota;
  filtros: typeof FILTROS_INICIAIS;
  atualizarFiltros: (parcial: Partial<typeof FILTROS_INICIAIS>) => void;
}

/** Veículos com a alternância Administrativo/SVO (SCRUM-173); a frota do perfil vem primeiro. */
function GestaoDeVeiculos() {
  const { abasDeVeiculos } = usePermissao();
  const abas = abasDeVeiculos();
  const { ativa, mudar } = useAbaOperacao(abas);
  const { filtros, atualizarFiltros } = useFiltrosPorOperacao(ativa, FILTROS_INICIAIS);
  if (!ativa) return null;

  return (
    <div className="grid gap-4 md:gap-6">
      <div className="flex justify-center md:justify-start">
        <SeletorOperacao operacoes={abas} ativa={ativa} onChange={mudar} />
      </div>
      <div key={ativa} className="animate-tab-fade">
        <PainelVeiculos frota={ativa} filtros={filtros} atualizarFiltros={atualizarFiltros} />
      </div>
    </div>
  );
}

function PainelVeiculos({ frota, filtros, atualizarFiltros }: PainelVeiculosProps) {
  const ehDesktop = useMediaQuery('(min-width: 48rem)', true);
  const { podeNaFrota, podeVerDetalhesDaFrota } = usePermissao();
  const textos = TEXTOS_FROTA[frota];
  // Cada gestor só cadastra e edita veículos da própria frota (o Administrador, nas duas)
  const podeCadastrar = podeNaFrota('veiculos.cadastrar', frota);
  const podeEditar = (v: Veiculo) => podeNaFrota('veiculos.cadastrar', v.tipo_frota);
  // Da outra frota o gestor vê só a consulta básica: sem km (nem custos e históricos no drawer)
  const veKm = podeVerDetalhesDaFrota(frota);
  // Lotação da cabine SVO depende da coluna nova (SCRUM-175/181)
  const mostraCabine = frota === 'SVO' && recursoAtivo('lotacaoCabine');
  const totalColunas = 5 + (veKm ? 1 : 0) + (mostraCabine ? 1 : 0);
  const [veiculos, setVeiculos] = useState<Veiculo[]>([]);
  const [carregando, setCarregando] = useState(true);
  const [erroCarga, setErroCarga] = useState<string | null>(null);
  const { status: filtroStatus, busca, abertos: filtrosAbertosMobile } = filtros;
  const [modalAberto, setModalAberto] = useState(false);
  const [veiculoEditando, setVeiculoEditando] = useState<Veiculo | null>(null);
  const [veiculoDetalhes, setVeiculoDetalhes] = useState<Veiculo | null>(null);
  const [drawerEpoch, setDrawerEpoch] = useState(0);
  const [veiculoSituacao, setVeiculoSituacao] = useState<Veiculo | null>(null);
  const [veiculoPreSelecionado, setVeiculoPreSelecionado] = useState<Veiculo | null>(null);
  const [modalAbastecimentoAberto, setModalAbastecimentoAberto] = useState(false);
  const [modalMultaAberto, setModalMultaAberto] = useState(false);
  const [mensagemSucesso, setMensagemSucesso] = useState<string | null>(null);
  const [mensagemErro, setMensagemErro] = useState<string | null>(null);

  const requisicaoListaRef = useRef(0);

  const invalidarEstadoProtegido = useCallback((erro: unknown): boolean => {
    if (!(erro instanceof ApiError) || (erro.status !== 401 && erro.status !== 403)) return false;
    requisicaoListaRef.current += 1;
    setVeiculos([]);
    setCarregando(false);
    setVeiculoDetalhes(null);
    setVeiculoEditando(null);
    setVeiculoSituacao(null);
    setVeiculoPreSelecionado(null);
    setModalAberto(false);
    setModalAbastecimentoAberto(false);
    setModalMultaAberto(false);
    setDrawerEpoch((epoch) => epoch + 1);
    setMensagemSucesso(null);
    setMensagemErro(null);
    return true;
  }, [atualizarFiltros]);

  const carregarVeiculos = useCallback(async () => {
    const requisicaoId = ++requisicaoListaRef.current;
    try {
      const lista = await veiculosApi.listar();
      if (requisicaoListaRef.current !== requisicaoId) return;
      setVeiculos(lista.filter((v) => v.tipo_frota === frota));
      setErroCarga(null);
    } catch (error) {
      if (requisicaoListaRef.current !== requisicaoId) return;
      invalidarEstadoProtegido(error);
      setErroCarga(mensagemDeErro(error));
    } finally {
      if (requisicaoListaRef.current === requisicaoId) {
        setCarregando(false);
      }
    }
  }, [frota, invalidarEstadoProtegido]);

  useEffect(() => {
    void carregarVeiculos();
    return () => {
      requisicaoListaRef.current += 1;
    };
  }, [carregarVeiculos]);

  const handleSalvarAbastecimento = async (novo: NovoAbastecimentoInput) => {
    try {
      await abastecimentosApi.criar({
        veiculo_id: novo.veiculo_id,
        motorista_id: novo.motorista_id,
        data_abastecimento: novo.data_abastecimento,
        quilometragem: novo.quilometragem,
        litros: novo.litros,
        valor_total: novo.valor_total,
        posto_combustivel: novo.posto_combustivel || 'Posto Credenciado',
      });
      setModalAbastecimentoAberto(false);
      setVeiculoPreSelecionado(null);
      await carregarVeiculos();
      exibirFeedback('Abastecimento registrado com sucesso!');
    } catch (error) {
      if (!invalidarEstadoProtegido(error)) exibirFeedback(mensagemDeErro(error), true);
      throw error;
    }
  };

  const handleSalvarMulta = async (nova: NovaMultaInput) => {
    try {
      await multasApi.criar(nova);
      setModalMultaAberto(false);
      setVeiculoPreSelecionado(null);
      await carregarVeiculos();
      exibirFeedback('Multa registrada com sucesso!');
    } catch (error) {
      if (!invalidarEstadoProtegido(error)) exibirFeedback(mensagemDeErro(error), true);
      throw error;
    }
  };

  const exibirFeedback = (msg: string, isError = false) => {
    if (isError) {
      setMensagemErro(msg);
      setMensagemSucesso(null);
    } else {
      setMensagemSucesso(msg);
      setMensagemErro(null);
    }
    setTimeout(() => {
      setMensagemSucesso(null);
      setMensagemErro(null);
    }, 4000);
  };

  // Métricas do topo
  const totais = useMemo(() => {
    return {
      total: veiculos.length,
      disponiveis: veiculos.filter((v) => v.status === 'DISPONIVEL').length,
      reservados: veiculos.filter((v) => v.status === 'RESERVADO').length,
      emUso: veiculos.filter((v) => v.status === 'EM_USO').length,
      manutencao: veiculos.filter((v) => v.status === 'MANUTENCAO').length,
      inativos: veiculos.filter((v) => v.status === 'INATIVO').length,
    };
  }, [veiculos]);

  const [ordenacao, setOrdenacao] = useState<OrdenacaoVeiculos>(ORDENACAO_PADRAO_VEICULOS);
  // 1º clique numa coluna: crescente; cliques seguintes alternam crescente/decrescente
  const alternarOrdenacao = (coluna: ColunaOrdenavelVeiculo) =>
    setOrdenacao((atual) =>
      atual.coluna === coluna
        ? { coluna, direcao: atual.direcao === 'asc' ? 'desc' : 'asc' }
        : { coluna, direcao: 'asc' },
    );
  const direcaoDe = (coluna: ColunaOrdenavelVeiculo) =>
    ordenacao.coluna === coluna ? ordenacao.direcao : undefined;

  // Filtragem combinada por Busca e Status (a aba já define a frota)
  const veiculosFiltrados = useMemo(() => {
    return veiculos.filter((v) => {
      if (filtroStatus !== 'TODOS' && v.status !== filtroStatus) return false;
      if (busca.trim()) {
        const termo = busca.trim().toLowerCase();
        const matchPlaca = v.placa.toLowerCase().includes(termo);
        const matchModelo = v.modelo.toLowerCase().includes(termo);
        if (!matchPlaca && !matchModelo) return false;
      }
      return true;
    });
  }, [veiculos, filtroStatus, busca]);

  const veiculosOrdenados = useMemo(
    () => ordenarVeiculos(veiculosFiltrados, ordenacao),
    [veiculosFiltrados, ordenacao],
  );

  const handleSalvarVeiculo = async (novo: NovoVeiculoInput) => {
    try {
      if (veiculoEditando) {
        await veiculosApi.atualizar(veiculoEditando.id, novo);
        exibirFeedback(`Veículo com placa ${novo.placa} atualizado com sucesso!`);
      } else {
        await veiculosApi.criar(novo);
        exibirFeedback(`Veículo com placa ${novo.placa} cadastrado com sucesso!`);
      }
      await carregarVeiculos();
    } catch (error) {
      if (!invalidarEstadoProtegido(error)) exibirFeedback(mensagemDeErro(error), true);
      throw error;
    }
  };

  return (
    <div className="grid gap-4 md:gap-6">
      {/* Feedback de sucesso e erro */}
      {(mensagemSucesso || mensagemErro) && (
        <Alert tone={mensagemErro ? 'danger' : 'success'}>{mensagemErro || mensagemSucesso}</Alert>
      )}

      {/* ── Cards de Resumo (Desktop: 5 MetricCards | Mobile: 1 barra unificada estilo Home) ── */}
      {ehDesktop ? (
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-5 lg:gap-4">
          <MetricCard
            label="Total na Frota"
            value={totais.total}
            tone="neutral"
            isActive={filtroStatus === 'TODOS'}
            onClick={() => atualizarFiltros({ status: 'TODOS' })}
            className="px-5 py-4"
          />

          <MetricCard
            label="Disponíveis"
            value={totais.disponiveis}
            tone="success"
            isActive={filtroStatus === 'DISPONIVEL'}
            onClick={() => atualizarFiltros({ status: filtroStatus === 'DISPONIVEL' ? 'TODOS' : 'DISPONIVEL' })}
            className="px-5 py-4"
          />

          <MetricCard
            label="Em Uso"
            value={totais.emUso}
            tone="primary"
            isActive={filtroStatus === 'EM_USO'}
            onClick={() => atualizarFiltros({ status: filtroStatus === 'EM_USO' ? 'TODOS' : 'EM_USO' })}
            className="px-5 py-4"
          />

          <MetricCard
            label="Reservados"
            value={totais.reservados}
            tone="warning"
            isActive={filtroStatus === 'RESERVADO'}
            onClick={() => atualizarFiltros({ status: filtroStatus === 'RESERVADO' ? 'TODOS' : 'RESERVADO' })}
            className="px-5 py-4"
          />

          <MetricCard
            label="Em Manutenção"
            value={totais.manutencao}
            tone="danger"
            isActive={filtroStatus === 'MANUTENCAO'}
            onClick={() => atualizarFiltros({ status: filtroStatus === 'MANUTENCAO' ? 'TODOS' : 'MANUTENCAO' })}
            className="col-span-2 px-5 py-4 lg:col-span-1"
          />
        </div>
      ) : (
        <Card className="grid grid-cols-5 divide-x divide-divider overflow-hidden p-0">
          {[
            { id: 'TODOS', label: 'Total', value: totais.total, cor: 'text-text', ativo: filtroStatus === 'TODOS' },
            { id: 'DISPONIVEL', label: 'Livres', value: totais.disponiveis, cor: 'text-success', ativo: filtroStatus === 'DISPONIVEL' },
            { id: 'EM_USO', label: 'Em uso', value: totais.emUso, cor: 'text-primary', ativo: filtroStatus === 'EM_USO' },
            { id: 'RESERVADO', label: 'Reserv.', value: totais.reservados, cor: 'text-warning', ativo: filtroStatus === 'RESERVADO' },
            { id: 'MANUTENCAO', label: 'Manut.', value: totais.manutencao, cor: 'text-danger', ativo: filtroStatus === 'MANUTENCAO' },
          ].map((item) => (
            <button
              key={item.id}
              type="button"
              aria-pressed={item.ativo}
              onClick={() =>
                atualizarFiltros({
                  status: item.id === 'TODOS' ? 'TODOS' : filtroStatus === item.id ? 'TODOS' : item.id,
                })
              }
              className={cn(
                'relative px-1 py-2.5 text-center transition-colors active:bg-surface-hover',
                item.ativo && 'bg-primary-soft/50',
              )}
            >
              <div className={cn('font-display text-lg leading-none font-extrabold', item.cor)}>
                {item.value}
              </div>
              <div className="mt-1 truncate text-[0.625rem] leading-tight font-semibold text-text-muted">
                {item.label}
              </div>
              {item.ativo && (
                <span className="absolute inset-x-0 bottom-0 h-0.5 bg-primary" aria-hidden="true" />
              )}
            </button>
          ))}
        </Card>
      )}

      {/* ── Tabela de Veículos ── */}
      <Card>
        <TableToolbar
          title={textos.titulo}
          subtitle={
            ehDesktop
              ? `${veiculosFiltrados.length} de ${veiculos.length} veículos listados${totais.inativos ? ` · ${totais.inativos} inativo(s)` : ''}`
              : `${veiculosFiltrados.length} ${veiculosFiltrados.length === 1 ? 'veículo' : 'veículos'}`
          }
          newLabel={podeCadastrar ? (ehDesktop ? 'Novo Veículo' : 'Novo') : undefined}
          onNew={podeCadastrar ? () => setModalAberto(true) : undefined}
          onFilter={ehDesktop ? () => atualizarFiltros({ abertos: !filtrosAbertosMobile }) : undefined}
          isFilterActive={
            filtroStatus !== 'TODOS' ||
            Boolean(busca) ||
            filtrosAbertosMobile
          }
        />

        {/* Barra de Filtros: Desktop usa TableFilterCollapse padrão; Mobile deixa Busca sempre visível + ícone de filtro */}
        {ehDesktop ? (
          <TableFilterCollapse isOpen={filtrosAbertosMobile}>
            {/* Busca textual na esquerda */}
            <SearchInput
              value={busca}
              onChange={(busca) => atualizarFiltros({ busca })}
              placeholder="Buscar por placa, modelo ou marca..."
            />

            <FilterSelect
              aria-label="Filtrar por status do veículo"
              value={filtroStatus}
              onChange={(status) => atualizarFiltros({ status })}
              options={[
                { value: 'TODOS', label: 'Todos os status' },
                { value: 'DISPONIVEL', label: 'Disponível' },
                { value: 'RESERVADO', label: 'Reservado' },
                { value: 'EM_USO', label: 'Em Uso' },
                { value: 'MANUTENCAO', label: 'Em Manutenção' },
                { value: 'INATIVO', label: 'Inativo' },
              ]}
            />

            {(filtroStatus !== 'TODOS' || busca) && (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => atualizarFiltros({ ...FILTROS_INICIAIS, abertos: filtrosAbertosMobile })}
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
                  onChange={(busca) => atualizarFiltros({ busca })}
                  placeholder="Buscar por placa ou modelo..."
                />
              </div>
              <button
                type="button"
                aria-label="Filtrar por status"
                aria-expanded={filtrosAbertosMobile}
                onClick={() => atualizarFiltros({ abertos: !filtrosAbertosMobile })}
                className={cn(
                  'relative flex h-9 w-9 shrink-0 cursor-pointer items-center justify-center rounded-md border transition-colors',
                  filtrosAbertosMobile || filtroStatus !== 'TODOS'
                    ? 'border-primary bg-primary-soft text-primary'
                    : 'border-border bg-surface text-text-muted hover:bg-surface-hover hover:text-text',
                )}
              >
                <Filter size={16} aria-hidden="true" />
                {filtroStatus !== 'TODOS' && (
                  <span
                    className="absolute -top-1 -right-1 h-2 w-2 rounded-full bg-primary"
                    aria-hidden="true"
                  />
                )}
              </button>
            </div>

            {filtrosAbertosMobile && (
              <div className="mt-2.5 flex items-center gap-2">
                <div className="min-w-0 flex-1">
                  <FilterSelect
                    aria-label="Filtrar por status do veículo"
                    value={filtroStatus}
                    onChange={(status) => atualizarFiltros({ status })}
                    options={[
                      { value: 'TODOS', label: 'Todos os status' },
                      { value: 'DISPONIVEL', label: 'Disponível' },
                      { value: 'RESERVADO', label: 'Reservado' },
                      { value: 'EM_USO', label: 'Em Uso' },
                      { value: 'MANUTENCAO', label: 'Em Manutenção' },
                      { value: 'INATIVO', label: 'Inativo' },
                    ]}
                  />
                </div>
                {(filtroStatus !== 'TODOS' || busca) && (
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => atualizarFiltros({ ...FILTROS_INICIAIS, abertos: filtrosAbertosMobile })}
                  >
                    Limpar
                  </Button>
                )}
              </div>
            )}
          </div>
        )}

        {ehDesktop ? (
          <>
            <Table>
              <thead>
                <tr>
                  <SortableHeader
                    label="Placa"
                    direction={direcaoDe('placa')}
                    onSort={() => alternarOrdenacao('placa')}
                  />
                  <SortableHeader
                    label="Modelo"
                    direction={direcaoDe('modelo')}
                    onSort={() => alternarOrdenacao('modelo')}
                  />
                  <SortableHeader
                    label={textos.capacidade}
                    direction={direcaoDe('capacidade')}
                    onSort={() => alternarOrdenacao('capacidade')}
                  />
                  {mostraCabine && (
                    <SortableHeader
                      label="Cabine (pessoas)"
                      direction={direcaoDe('cabine')}
                      onSort={() => alternarOrdenacao('cabine')}
                    />
                  )}
                  {veKm && (
                    <SortableHeader
                      label="Km Atual"
                      direction={direcaoDe('km')}
                      onSort={() => alternarOrdenacao('km')}
                    />
                  )}
                  <SortableHeader
                    label="Status"
                    direction={direcaoDe('status')}
                    onSort={() => alternarOrdenacao('status')}
                  />
                  <th>Ações</th>
                </tr>
              </thead>
              <tbody>
                {veiculosFiltrados.length === 0 ? (
                  <tr>
                    <td colSpan={totalColunas} className="p-9 text-center text-text-muted">
                      {carregando ? (
                        <div>Carregando veículos...</div>
                      ) : erroCarga ? (
                        <div className="flex flex-col items-center justify-center gap-2 text-danger">
                          <p className="font-medium">Falha na comunicação com o servidor: {erroCarga}</p>
                          <Button variant="outline" size="sm" onClick={carregarVeiculos}>
                            Tentar novamente
                          </Button>
                        </div>
                      ) : (
                        <div>
                          <div>Nenhum veículo encontrado com os filtros selecionados.</div>
                          {filtroStatus !== 'TODOS' && (
                            <button
                              type="button"
                              onClick={() => {
                                atualizarFiltros({ status: 'TODOS' });
                              }}
                              className="mt-2 cursor-pointer border-none bg-transparent text-xs font-semibold text-primary underline hover:text-primary-hover"
                            >
                              Remover filtros
                            </button>
                          )}
                        </div>
                      )}
                    </td>
                  </tr>
                ) : (
                  veiculosOrdenados.map((v) => {
                    const statusInfo = STATUS_MAP[v.status] || {
                      label: v.status,
                      tone: 'neutral',
                    };
                    return (
                      <tr
                        key={v.id}
                        onClick={(event) => {
                          if ((event.target as HTMLElement).closest('button, a, input, select, textarea, [role=button]')) return;
                          setVeiculoDetalhes(v);
                        }}
                        className="group cursor-pointer transition-colors duration-150 hover:!bg-surface-hover"
                        title="Clique para ver os detalhes do veículo"
                      >
                        <td>
                          <button
                            type="button"
                            aria-label={`Ver detalhes do veículo ${v.placa}`}
                            aria-haspopup="dialog"
                            aria-expanded={veiculoDetalhes?.id === v.id}
                            className="rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
                            onClick={(event) => {
                              event.stopPropagation();
                              setVeiculoDetalhes(v);
                            }}
                          >
                            <PlacaMercosul placa={v.placa} size="sm" />
                          </button>
                        </td>
                        <td>
                          <strong className="font-semibold text-text">{v.modelo}</strong>
                        </td>
                        <td>{v.capacidade_maxima}</td>
                        {mostraCabine && (
                          <td>
                            {v.lotacao_cabine ?? (
                              <span className="text-xs text-text-subtle" title="Lotação não cadastrada">
                                Não informada
                              </span>
                            )}
                          </td>
                        )}
                        {veKm && <td>{v.km_atual.toLocaleString('pt-BR')} km</td>}
                        <td>
                          <Badge tone={statusInfo.tone}>{statusInfo.label}</Badge>
                        </td>
                        <td>
                          <div className="flex items-center justify-start gap-1.5">
                            {podeEditar(v) ? (
                              <Button
                                variant="outline"
                                size="sm"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setVeiculoEditando(v);
                                }}
                                title={`Editar dados de ${v.modelo}`}
                              >
                                Editar
                              </Button>
                            ) : (
                              <span className="text-xs text-text-subtle">—</span>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </Table>

            <Pagination showing={`1–${veiculosFiltrados.length}`} total={veiculosFiltrados.length} />
          </>
        ) : (
          <div className="divide-y divide-divider">
            {veiculosFiltrados.length === 0 ? (
              <div className="px-4 py-8 text-center text-sm text-text-muted">
                {carregando ? (
                  <div>Carregando veículos...</div>
                ) : erroCarga ? (
                  <div className="flex flex-col items-center justify-center gap-2 text-danger">
                    <p className="font-medium">Falha na comunicação com o servidor: {erroCarga}</p>
                    <Button variant="outline" size="sm" onClick={carregarVeiculos}>
                      Tentar novamente
                    </Button>
                  </div>
                ) : (
                  <div>
                    <div>Nenhum veículo encontrado com os filtros selecionados.</div>
                    {filtroStatus !== 'TODOS' && (
                      <button
                        type="button"
                        onClick={() => atualizarFiltros({ status: 'TODOS' })}
                        className="mt-2 cursor-pointer border-none bg-transparent text-xs font-semibold text-primary underline hover:text-primary-hover"
                      >
                        Remover filtros
                      </button>
                    )}
                  </div>
                )}
              </div>
            ) : (
              veiculosOrdenados.map((v) => {
                const statusInfo = STATUS_MAP[v.status] || {
                  label: v.status,
                  tone: 'neutral',
                };
                return (
                  <div
                    key={v.id}
                    onClick={(event) => {
                      if ((event.target as HTMLElement).closest('button, a, input, select, textarea, [role=button]')) return;
                      setVeiculoDetalhes(v);
                    }}
                    className="cursor-pointer px-4 py-3.5 transition-colors active:bg-surface-hover"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="min-w-0 truncate text-sm font-semibold text-text">
                        {v.modelo}
                      </div>
                      <Badge tone={statusInfo.tone} className="shrink-0">
                        {statusInfo.label}
                      </Badge>
                    </div>

                    <div className="mt-2 flex items-end justify-between gap-3">
                      <div className="min-w-0">
                        <PlacaMercosul placa={v.placa} size="sm" />
                        <div className="mt-1.5 flex flex-wrap items-center gap-x-1.5 text-xs text-text-muted">
                          <span>
                            {v.capacidade_maxima} {frota === 'SVO' ? 'corpos' : 'lugares'}
                          </span>
                          {mostraCabine && v.lotacao_cabine != null && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span>Cabine {v.lotacao_cabine}</span>
                            </>
                          )}
                          {veKm && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span>{v.km_atual.toLocaleString('pt-BR')} km</span>
                            </>
                          )}
                        </div>
                      </div>

                      {podeEditar(v) && (
                        <Button
                          variant="outline"
                          size="sm"
                          className="shrink-0"
                          onClick={(e) => {
                            e.stopPropagation();
                            setVeiculoEditando(v);
                          }}
                          title={`Editar dados de ${v.modelo}`}
                        >
                          Editar
                        </Button>
                      )}
                    </div>
                  </div>
                );
              })
            )}
          </div>
        )}
      </Card>

      {/* ── Modal de Cadastro e Edição de Veículo ── */}
      {(modalAberto || veiculoEditando) && (
        <ModalVeiculo
          veiculoParaEditar={veiculoEditando}
          apenasFrota={frota}
          onClose={() => {
            setModalAberto(false);
            setVeiculoEditando(null);
          }}
          onSalvar={handleSalvarVeiculo}
        />
      )}

      {/* ── Drawer de Detalhes do Veículo ── */}
      <DrawerDetalhesVeiculo
        key={drawerEpoch}
        onAccessLost={invalidarEstadoProtegido}
        veiculo={veiculoDetalhes}
        onClose={() => setVeiculoDetalhes(null)}
        onEditar={veiculoDetalhes && podeEditar(veiculoDetalhes) ? (v) => setVeiculoEditando(v) : undefined}
        onAlterarSituacao={veiculoDetalhes && podeEditar(veiculoDetalhes) ? (v) => setVeiculoSituacao(v) : undefined}
        onNovoAbastecimento={
          // Veículo inativo não é abastecido (o servidor também recusa)
          veiculoDetalhes && veiculoDetalhes.status !== 'INATIVO' && podeNaFrota('abastecimentos.registrar', veiculoDetalhes.tipo_frota)
            ? (v) => {
                setVeiculoPreSelecionado(v);
                setModalAbastecimentoAberto(true);
              }
            : undefined
        }
        onNovaMulta={
          veiculoDetalhes && podeNaFrota('multas.gerenciar', veiculoDetalhes.tipo_frota)
            ? (v) => {
                setVeiculoPreSelecionado(v);
                setModalMultaAberto(true);
              }
            : undefined
        }
      />

      {/* ── Inativar / reativar (SCRUM-407) ── */}
      <ModalSituacaoVeiculo
        onAccessLost={invalidarEstadoProtegido}
        veiculo={veiculoSituacao}
        onClose={() => setVeiculoSituacao(null)}
        onConcluido={(atualizado) => {
          setVeiculoSituacao(null);
          setVeiculoDetalhes(atualizado);
          exibirFeedback(
            atualizado.status === 'INATIVO'
              ? `Veículo ${atualizado.placa} inativado. Ele não aparece mais para agendamentos e alocações.`
              : `Veículo ${atualizado.placa} reativado.`,
          );
          void carregarVeiculos();
        }}
      />

      {/* ── Modal de Abastecimento (Ação Rápida do Drawer) ── */}
      {modalAbastecimentoAberto && (
        <ModalAbastecimento
          onClose={() => {
            setModalAbastecimentoAberto(false);
            setVeiculoPreSelecionado(null);
          }}
          onSalvar={handleSalvarAbastecimento}
          filtrarVeiculo={(v) => v.status !== 'INATIVO' && podeNaFrota('abastecimentos.registrar', v.tipo_frota)}
          veiculoIdInicial={
            veiculoPreSelecionado ? String(veiculoPreSelecionado.id) : undefined
          }
        />
      )}

      {/* ── Modal de Multa (Ação Rápida do Drawer) ── */}
      {modalMultaAberto && (
        <ModalMulta
          onClose={() => {
            setModalMultaAberto(false);
            setVeiculoPreSelecionado(null);
          }}
          onSalvar={handleSalvarMulta}
          filtrarVeiculo={(v) => podeNaFrota('multas.gerenciar', v.tipo_frota)}
          veiculoIdInicial={
            veiculoPreSelecionado ? String(veiculoPreSelecionado.id) : undefined
          }
        />
      )}
    </div>
  );
}
