import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Eye, ShieldCheck } from 'lucide-react';
import {
  Alert,
  Avatar,
  Badge,
  Button,
  Card,
  FilterSelect,
  IdBadge,
  MetricCard,
  Pagination,
  SearchInput,
  SortableHeader,
  Table,
  TableFilterCollapse,
  TableToolbar,
} from '../components/ui';
import type { BadgeTone, MetricTone, SortDirection } from '../components/ui';
import type { Motorista, MotoristaGravado, StatusMotorista, TipoMotorista, UsuarioElegivel } from '../types/motorista';
import { RECURSOS_BACKEND } from '../config/recursosBackend';
import { ApiError, mensagemDeErro } from '../services/api/http';
import { motoristasApi } from '../services/api/motoristasApi';
import { IndicadorCnh } from '../components/IndicadorCnh';
import { dataCivilValida, mascararCnh } from '../utils/cnh';
import { AVISO_FONTE_CNH } from '../utils/situacaoCnh';
import { usePermissao } from '../utils/permissoes';
import { useAuth } from '../contexts/AuthContext';
import { ModalMotorista } from './motoristas/ModalMotorista';
import { ModalConferenciasCnh } from './motoristas/ModalConferenciasCnh';
import { DrawerDetalhesMotorista, type ItemEquipe } from './motoristas/DrawerDetalhesMotorista';
import { IndicadorConferenciaCnh } from '../components/IndicadorConferenciaCnh';
import { MenuAcoesViagem, type ItemMenuAcao } from './viagens/MenuAcoesViagem';

type FiltroTipo = 'TODOS' | TipoMotorista;
type FiltroStatus = 'TODOS' | StatusMotorista;

// Status é definido pelo backend (sincronização com viagens); a tela apenas exibe.
const STATUS_MAP: Record<
  StatusMotorista,
  { label: string; tone: BadgeTone; metricTone: MetricTone; activeClass: string }
> = {
  DISPONIVEL: {
    label: 'Disponível',
    tone: 'success',
    metricTone: 'success',
    activeClass: 'border-success bg-success text-white',
  },
  DESIGNADO: {
    label: 'Designado',
    tone: 'warning',
    metricTone: 'warning',
    activeClass: 'border-warning bg-warning text-white',
  },
  EM_VIAGEM: {
    label: 'Em Viagem',
    tone: 'info',
    metricTone: 'primary',
    activeClass: 'border-primary bg-action-primary text-on-action',
  },
  AFASTADO: {
    label: 'Afastado',
    tone: 'danger',
    metricTone: 'danger',
    activeClass: 'border-danger bg-action-danger text-on-action',
  },
  INATIVO: {
    label: 'Inativo',
    tone: 'neutral',
    metricTone: 'neutral',
    activeClass: 'border-text-muted bg-neutral text-white',
  },
};

// Ordem de disponibilidade: quem pode ser escalado primeiro; CNH pendente (sem cadastro) por último.
const ORDEM_STATUS: Record<StatusMotorista, number> = {
  DISPONIVEL: 0,
  DESIGNADO: 1,
  EM_VIAGEM: 2,
  AFASTADO: 3,
  INATIVO: 4,
};
const ORDEM_CNH_PENDENTE = 5;

type ColunaOrdenacao = 'nome' | 'status';
type Ordenacao = { coluna: ColunaOrdenacao; direcao: SortDirection };
// Padrão: por disponibilidade (Disponível primeiro) e, no mesmo status, por nome.
const ORDENACAO_PADRAO: Ordenacao = { coluna: 'status', direcao: 'asc' };

/** Linha da tabela: motorista com CNH cadastrada ou usuário motorista ainda sem CNH (SCRUM-314). */
type LinhaEquipe =
  | { tipo: 'motorista'; nome: string; ordemStatus: number; motorista: Motorista }
  | { tipo: 'pendente'; nome: string; ordemStatus: number; usuario: UsuarioElegivel };

const compararNome = (a: LinhaEquipe, b: LinhaEquipe) => a.nome.localeCompare(b.nome, 'pt-BR', { sensitivity: 'base' });

function ordenarLinhas(linhas: LinhaEquipe[], { coluna, direcao }: Ordenacao): LinhaEquipe[] {
  const sinal = direcao === 'asc' ? 1 : -1;
  return [...linhas].sort((a, b) => {
    if (coluna === 'nome') return sinal * compararNome(a, b) || a.ordemStatus - b.ordemStatus;
    return sinal * (a.ordemStatus - b.ordemStatus) || compararNome(a, b);
  });
}

/** CNH impede a escala (vencida pela regra do backend, que considera o dia civil em Brasília). */
const impedidoPelaCnh = (m: Motorista) =>
  m.situacao_cnh?.impedido_por_validade ?? m.situacao_cnh?.situacao === 'VENCIDA';

const tipoDoPerfil = (perfil: UsuarioElegivel['perfil']): TipoMotorista =>
  perfil === 'MOTORISTA_SVO' ? 'SVO' : 'FROTA';

function formatarData(iso: string) {
  if (!dataCivilValida(iso)) return '—';
  const [ano, mes, dia] = iso.split('-');
  return `${dia}/${mes}/${ano}`;
}

export default function MotoristasPage() {
  const { usuario, geracaoSessao } = useAuth();
  const chaveSessao = `${geracaoSessao ?? 'anonima'}:${usuario?.id ?? ''}:${usuario?.perfil ?? ''}`;
  return usuario && <ListagemMotoristas key={chaveSessao} />;
}

function ListagemMotoristas() {
  const consulta = useRef<AbortController | null>(null);
  const [listaAutorizada, setListaAutorizada] = useState(false);
  const [gravacaoConfirmada, setGravacaoConfirmada] = useState(false);
  const [motoristas, setMotoristas] = useState<Motorista[]>([]);
  const [carregando, setCarregando] = useState(true);
  const [erroCarga, setErroCarga] = useState<string | null>(null);
  const [filtroTipo, setFiltroTipo] = useState<FiltroTipo>('TODOS');
  const [filtroStatus, setFiltroStatus] = useState<FiltroStatus>('TODOS');
  // Filtro do card "Impedidos pela CNH" (inclui quem ainda não tem CNH cadastrada)
  const [apenasImpedidos, setApenasImpedidos] = useState(false);
  const [ordenacao, setOrdenacao] = useState<Ordenacao>(ORDENACAO_PADRAO);
  // Painel de detalhes: guarda só a chave e lê o item das listas atuais, para refletir recargas.
  const [detalhesChave, setDetalhesChave] = useState<string | null>(null);
  const [drawerEpoch, setDrawerEpoch] = useState(0);
  const [busca, setBusca] = useState('');
  const [filtrosAbertosMobile, setFiltrosAbertosMobile] = useState(false);
  const [modal, setModal] = useState<
    { modo: 'criar'; usuarioInicialId?: number } | { modo: 'editar'; motoristaId: number } | null
  >(null);
  // SCRUM-314: usuários com perfil de motorista que ainda não têm CNH cadastrada não entram na
  // listagem (ela vem da tabela de motoristas). A tela os mostra à parte para não parecerem perdidos.
  const [semCnh, setSemCnh] = useState<UsuarioElegivel[]>([]);
  const [cadastrado, setCadastrado] = useState<string | null>(null);
  const { pode, podeGerenciarMotorista } = usePermissao();
  // SCRUM-308: a escrita depende da flag e da competência; o servidor repete as duas checagens.
  const escritaAtiva = RECURSOS_BACKEND.escritaMotoristas && listaAutorizada && pode('motoristas.gerenciar');
  // SCRUM-310: conferência da CNH com a mesma competência; o servidor repete as checagens.
  const conferenciaAtiva = RECURSOS_BACKEND.conferenciaCnh && listaAutorizada && pode('motoristas.gerenciar');
  const [conferindo, setConferindo] = useState<number | null>(null);
  const comAcoes = escritaAtiva || conferenciaAtiva;
  const colunas = 6 + (conferenciaAtiva ? 1 : 0) + (comAcoes ? 1 : 0);

  const carregar = useCallback(async () => {
    consulta.current?.abort();
    const atual = new AbortController();
    consulta.current = atual;
    setCarregando(true);
    try {
      const lista = await motoristasApi.listar(atual.signal);
      if (atual.signal.aborted) return;
      setMotoristas(lista);
      setListaAutorizada(true);
      setErroCarga(null);
    } catch (erro) {
      if (atual.signal.aborted) return;
      if (erro instanceof ApiError && (erro.status === 401 || erro.status === 403)) {
        setMotoristas([]);
        setSemCnh([]);
        setDetalhesChave(null);
        setDrawerEpoch((epoch) => epoch + 1);
        setListaAutorizada(false);
        setModal(null);
        setConferindo(null);
      }
      setErroCarga(mensagemDeErro(erro));
    } finally {
      if (!atual.signal.aborted) setCarregando(false);
    }
  }, []);

  useEffect(() => {
    void carregar();
    return () => consulta.current?.abort();
  }, [carregar]);

  const carregarSemCnh = useCallback(async (signal?: AbortSignal) => {
    try {
      const lista = await motoristasApi.listarUsuariosElegiveis(signal);
      if (!signal?.aborted) setSemCnh(Array.isArray(lista) ? lista : []);
    } catch (erro) {
      // Uma revogação na consulta complementar limpa toda a área protegida.
      if (signal?.aborted) return;
      setSemCnh([]);
      if (erro instanceof ApiError && (erro.status === 401 || erro.status === 403)) {
        consulta.current?.abort();
        setMotoristas([]);
        setDetalhesChave(null);
        setDrawerEpoch((epoch) => epoch + 1);
        setListaAutorizada(false);
        setModal(null);
        setConferindo(null);
        setCarregando(false);
        setErroCarga(mensagemDeErro(erro));
      }
    }
  }, []);

  useEffect(() => {
    if (!escritaAtiva) {
      setSemCnh([]);
      return;
    }
    const consultaSemCnh = new AbortController();
    void carregarSemCnh(consultaSemCnh.signal);
    return () => consultaSemCnh.abort();
  }, [escritaAtiva, carregarSemCnh]);

  const aoSalvar = (salvo: MotoristaGravado) => {
    const criacao = modal?.modo === 'criar';
    setGravacaoConfirmada(true);
    if (criacao) {
      // O novo cadastro precisa aparecer: limpa filtros e busca que poderiam escondê-lo.
      setBusca('');
      setFiltroTipo('TODOS');
      setFiltroStatus('TODOS');
      setApenasImpedidos(false);
      setCadastrado(salvo?.nome ?? null);
      void carregarSemCnh();
    }
    void carregar();
  };

  const totais = useMemo(
    () => ({
      total: motoristas.length + semCnh.length,
      semCnh: semCnh.length,
      disponiveis: motoristas.filter((m) => m.status === 'DISPONIVEL').length,
      designados: motoristas.filter((m) => m.status === 'DESIGNADO').length,
      emViagem: motoristas.filter((m) => m.status === 'EM_VIAGEM').length,
      // SCRUM-309: a situação vem do backend (dia civil em Brasília), não do relógio do navegador
      vencidas: motoristas.filter((m) => m.situacao_cnh?.situacao === 'VENCIDA').length,
      impedidos: motoristas.filter(impedidoPelaCnh).length + semCnh.length,
      aVencer: motoristas.filter((m) => m.situacao_cnh?.situacao === 'A_VENCER').length,
      incompletas: motoristas.filter((m) => m.situacao_cnh?.situacao === 'INCOMPLETA').length,
    }),
    [motoristas, semCnh],
  );

  const filtrados = useMemo(() => {
    // A busca é só por nome: a lista não recebe o número da CNH (SCRUM-308).
    const termo = busca.trim().toLowerCase();
    const bateNome = (nome: string) => !termo || nome.toLowerCase().includes(termo);
    const bateTipo = (tipo: TipoMotorista) => filtroTipo === 'TODOS' || tipo === filtroTipo;

    const linhas: LinhaEquipe[] = motoristas
      .filter(
        (m) =>
          bateTipo(m.tipo_motorista) &&
          (filtroStatus === 'TODOS' || m.status === filtroStatus) &&
          (!apenasImpedidos || impedidoPelaCnh(m)) &&
          bateNome(m.nome),
      )
      .map((m) => ({ tipo: 'motorista', nome: m.nome, ordemStatus: ORDEM_STATUS[m.status] ?? ORDEM_CNH_PENDENTE, motorista: m }));
    // Sem CNH não há status operacional: aparecem só sem filtro de status (e contam como impedidos).
    if (filtroStatus === 'TODOS') {
      for (const u of semCnh) {
        if (bateTipo(tipoDoPerfil(u.perfil)) && bateNome(u.nome)) {
          linhas.push({ tipo: 'pendente', nome: u.nome, ordemStatus: ORDEM_CNH_PENDENTE, usuario: u });
        }
      }
    }
    return ordenarLinhas(linhas, ordenacao);
  }, [motoristas, semCnh, filtroTipo, filtroStatus, apenasImpedidos, busca, ordenacao]);

  const chaveDe = (linha: LinhaEquipe) =>
    linha.tipo === 'motorista' ? `m-${linha.motorista.id}` : `p-${linha.usuario.id}`;
  const detalhes = useMemo<ItemEquipe | null>(() => {
    if (!detalhesChave) return null;
    const id = Number(detalhesChave.slice(2));
    if (detalhesChave.startsWith('m-')) {
      const motorista = motoristas.find((m) => m.id === id);
      return motorista ? { tipo: 'motorista', motorista } : null;
    }
    const usuario = semCnh.find((u) => u.id === id);
    return usuario ? { tipo: 'pendente', usuario } : null;
  }, [detalhesChave, motoristas, semCnh]);
  const tipoDetalhes: TipoMotorista | null = !detalhes
    ? null
    : detalhes.tipo === 'motorista'
      ? detalhes.motorista.tipo_motorista
      : tipoDoPerfil(detalhes.usuario.perfil);
  const gerenciaDetalhes = tipoDetalhes !== null && podeGerenciarMotorista(tipoDetalhes);
  const usuarioVinculado = detalhes?.tipo !== 'motorista' || detalhes.motorista.usuario_id != null;

  // Cards como filtros rápidos e exclusivos entre si; clicar no ativo volta para todos.
  const alternarStatus = (status: StatusMotorista) => {
    setApenasImpedidos(false);
    setFiltroStatus(filtroStatus === status ? 'TODOS' : status);
  };
  const mostrarTodos = () => {
    setApenasImpedidos(false);
    setFiltroStatus('TODOS');
  };
  const alternarImpedidos = () => {
    setFiltroStatus('TODOS');
    setApenasImpedidos((atual) => !atual);
  };

  // 1º clique numa coluna: crescente; cliques seguintes alternam.
  const alternarOrdenacao = (coluna: ColunaOrdenacao) =>
    setOrdenacao((atual) =>
      atual.coluna === coluna
        ? { coluna, direcao: atual.direcao === 'asc' ? 'desc' : 'asc' }
        : { coluna, direcao: 'asc' },
    );
  const direcaoDe = (coluna: ColunaOrdenacao) => (ordenacao.coluna === coluna ? ordenacao.direcao : undefined);

  return (
    <div className="grid gap-6">
      {gravacaoConfirmada && (
        <Alert tone="success" onClose={() => { setGravacaoConfirmada(false); setCadastrado(null); }}>
          {cadastrado ? `Motorista "${cadastrado}" cadastrado e incluído na lista.` : 'Dados da CNH salvos.'}
        </Alert>
      )}
      {erroCarga && (
        <Alert tone="danger">
          <p>Não foi possível atualizar a listagem. {erroCarga}</p>
          {motoristas.length > 0 && <p>Os dados exibidos podem estar desatualizados.</p>}
          <Button type="button" variant="ghost" size="sm" onClick={carregar} disabled={carregando} className="mt-2">
            {carregando ? 'Atualizando…' : 'Tentar atualizar'}
          </Button>
        </Alert>
      )}
      {escritaAtiva && semCnh.length > 0 && (
        <Alert tone="warning" title={`${semCnh.length} usuário(s) com perfil de motorista sem CNH cadastrada`}>
          <p>
            Eles aparecem na lista com o status &quot;CNH pendente&quot; e só entram na escala e nos seletores de
            viagem depois que a CNH for cadastrada.
          </p>
        </Alert>
      )}
      {/* ── Cards de Resumo (Clicáveis como Filtros Rápidos) ── */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-5 lg:gap-4">
        <MetricCard
          label="Total de Motoristas"
          value={totais.total}
          tone="neutral"
          subtitle={totais.semCnh > 0 ? `${totais.semCnh} com CNH pendente` : undefined}
          isActive={filtroStatus === 'TODOS' && !apenasImpedidos}
          onClick={mostrarTodos}
          className="px-5 py-4"
        />
        <MetricCard
          label="Disponíveis"
          value={totais.disponiveis}
          tone="success"
          isActive={filtroStatus === 'DISPONIVEL'}
          onClick={() => alternarStatus('DISPONIVEL')}
          className="px-5 py-4"
        />
        <MetricCard
          label="Designados"
          value={totais.designados}
          tone="warning"
          isActive={filtroStatus === 'DESIGNADO'}
          onClick={() => alternarStatus('DESIGNADO')}
          className="px-5 py-4"
        />
        <MetricCard
          label="Em Viagem"
          value={totais.emViagem}
          tone="primary"
          isActive={filtroStatus === 'EM_VIAGEM'}
          onClick={() => alternarStatus('EM_VIAGEM')}
          className="px-5 py-4"
        />
        <MetricCard
          label="Impedidos pela CNH"
          value={totais.impedidos}
          tone="danger"
          subtitle={`${totais.vencidas} CNH vencida(s) · ${totais.aVencer} a vencer · ${totais.incompletas} com cadastro incompleto${totais.semCnh > 0 ? ` · ${totais.semCnh} sem CNH cadastrada` : ''}`}
          isActive={apenasImpedidos}
          onClick={alternarImpedidos}
          className="col-span-2 px-5 py-4 lg:col-span-1"
        />
      </div>

      <Card>
        <TableToolbar
          title="Motoristas"
          subtitle={`${filtrados.length} de ${totais.total} motoristas listados`}
          onFilter={() => setFiltrosAbertosMobile((f) => !f)}
          isFilterActive={
            filtroTipo !== 'TODOS' ||
            filtroStatus !== 'TODOS' ||
            apenasImpedidos ||
            Boolean(busca) ||
            filtrosAbertosMobile
          }
        />

        {/* Barra de Filtros: Busca + Tipo + Status */}
        <TableFilterCollapse isOpen={filtrosAbertosMobile}>
          {/* Busca textual na esquerda */}
          <SearchInput
            value={busca}
            onChange={setBusca}
            placeholder="Buscar por nome..."
          />

          {/* Filtros em dropdown na sequência */}
          <FilterSelect
            aria-label="Filtrar por tipo de motorista"
            value={filtroTipo}
            onChange={(val) => setFiltroTipo(val as FiltroTipo)}
            options={[
              { value: 'TODOS', label: 'Todos os tipos' },
              { value: 'FROTA', label: 'Motoristas Frota' },
              { value: 'SVO', label: 'Motoristas SVO' },
            ]}
          />

          <FilterSelect
            aria-label="Filtrar por status do motorista"
            value={filtroStatus}
            onChange={(val) => {
              setApenasImpedidos(false);
              setFiltroStatus(val as FiltroStatus);
            }}
            options={[
              { value: 'TODOS', label: 'Todos os status' },
              { value: 'DISPONIVEL', label: 'Disponível' },
              { value: 'DESIGNADO', label: 'Designado' },
              { value: 'EM_VIAGEM', label: 'Em Viagem' },
              { value: 'AFASTADO', label: 'Afastado' },
              { value: 'INATIVO', label: 'Inativo' },
            ]}
          />

          {(filtroTipo !== 'TODOS' || filtroStatus !== 'TODOS' || apenasImpedidos || busca) && (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                setBusca('');
                setFiltroTipo('TODOS');
                setFiltroStatus('TODOS');
                setApenasImpedidos(false);
              }}
            >
              Limpar
            </Button>
          )}
        </TableFilterCollapse>

        <p className="m-0 px-4 pb-2 text-xs text-text-muted sm:px-5">{AVISO_FONTE_CNH}</p>
        <Table>
          <thead>
            <tr>
              <SortableHeader label="Motorista" direction={direcaoDe('nome')} onSort={() => alternarOrdenacao('nome')} />
              <th>Número da CNH</th>
              <th>Categoria</th>
              <th>Validade da CNH</th>
              {conferenciaAtiva && <th>Conferência</th>}
              <th>Tipo</th>
              <SortableHeader label="Status" direction={direcaoDe('status')} onSort={() => alternarOrdenacao('status')} />
              {comAcoes && <th>Ações</th>}
            </tr>
          </thead>
          <tbody>
            {filtrados.length === 0 ? (
              <tr>
                <td colSpan={colunas} className="p-8 text-center text-text-muted">
                  {carregando ? 'Carregando motoristas...' : erroCarga ? 'Listagem indisponível.' : 'Nenhum motorista encontrado para este filtro.'}
                </td>
              </tr>
            ) : (
              filtrados.map((linha) => {
                if (linha.tipo === 'pendente') {
                  const u = linha.usuario;
                  const tipo = tipoDoPerfil(u.perfil);
                  return (
                    <tr
                      key={`pendente-${u.id}`}
                      onClick={(event) => {
                      if ((event.target as HTMLElement).closest('button, a, input, select, textarea, [role=button]')) return;
                      setDetalhesChave(chaveDe(linha));
                    }}
                      data-selecionada={detalhesChave === chaveDe(linha) || undefined}
                      className="cursor-pointer data-selecionada:!bg-primary-soft"
                      title="Clique para ver os detalhes do motorista"
                    >
                      <td>
                        <button
                          type="button"
                          aria-label={`Ver detalhes do motorista ${u.nome}`}
                          aria-haspopup="dialog"
                          aria-expanded={detalhesChave === chaveDe(linha)}
                          className="flex min-w-[10rem] items-center gap-2.5 rounded-sm text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
                          onClick={(event) => {
                            event.stopPropagation();
                            setDetalhesChave(chaveDe(linha));
                          }}
                        >
                          <Avatar name={u.nome} />
                          <strong className="font-semibold break-normal text-text">{u.nome}</strong>
                        </button>
                      </td>
                      <td className="text-text-muted">—</td>
                      <td className="text-text-muted">—</td>
                      <td className="text-xs text-text-muted">Não cadastrada</td>
                      {conferenciaAtiva && <td className="text-text-muted">—</td>}
                      <td>
                        <Badge tone={tipo === 'SVO' ? 'purple' : 'neutral'}>{tipo}</Badge>
                      </td>
                      <td>
                        <Badge tone="warning">CNH pendente</Badge>
                      </td>
                      {comAcoes && (
                        <td onClick={(e) => e.stopPropagation()}>
                          {escritaAtiva && (
                            <Button
                              variant="ghost"
                              size="sm"
                              aria-label={`Cadastrar CNH de ${u.nome}`}
                              onClick={() => setModal({ modo: 'criar', usuarioInicialId: u.id })}
                            >
                              Cadastrar CNH
                            </Button>
                          )}
                        </td>
                      )}
                    </tr>
                  );
                }
                const m = linha.motorista;
                const statusInfo = STATUS_MAP[m.status] ?? { label: m.status, tone: 'neutral' as BadgeTone };
                return (
                  <tr
                    key={m.id}
                    onClick={(event) => {
                      if ((event.target as HTMLElement).closest('button, a, input, select, textarea, [role=button]')) return;
                      setDetalhesChave(chaveDe(linha));
                    }}
                    data-selecionada={detalhesChave === chaveDe(linha) || undefined}
                    className="cursor-pointer data-selecionada:!bg-primary-soft"
                    title="Clique para ver os detalhes do motorista"
                  >
                    <td>
                      <button
                        type="button"
                        aria-label={`Ver detalhes do motorista ${m.nome}`}
                        aria-haspopup="dialog"
                        aria-expanded={detalhesChave === chaveDe(linha)}
                        className="flex min-w-[10rem] items-center gap-2.5 rounded-sm text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
                        onClick={(event) => {
                          event.stopPropagation();
                          setDetalhesChave(chaveDe(linha));
                        }}
                      >
                        <Avatar name={m.nome} />
                        <strong className="font-semibold break-normal text-text">{m.nome}</strong>
                      </button>
                    </td>
                    <td>
                      <IdBadge id={mascararCnh(m.cnh_final)} />
                    </td>
                    <td>{m.categoria_cnh}</td>
                    <td>
                      <span className="flex items-center gap-2">
                        {/* SCRUM-327: a tabela base usa wrap-anywhere; sem isto a data quebrava em "31/12/2" + "030" */}
                        <span className="whitespace-nowrap">{formatarData(m.validade_cnh)}</span>
                        {/* SCRUM-309: validade fora dos limites aparece como "Cadastro incompleto" (revise validade) */}
                        <IndicadorCnh indicacao={m.situacao_cnh} />
                      </span>
                    </td>
                    {conferenciaAtiva && (
                      <td>
                        {/* SCRUM-310: o servidor só envia o resumo das linhas que o usuário pode consultar */}
                        {podeGerenciarMotorista(m.tipo_motorista) ? (
                          <IndicadorConferenciaCnh resumo={m.conferencia_cnh} />
                        ) : (
                          <span className="text-text-muted" title="Fora da sua operação">—</span>
                        )}
                      </td>
                    )}
                    <td>
                      <Badge tone={m.tipo_motorista === 'SVO' ? 'purple' : 'neutral'}>{m.tipo_motorista}</Badge>
                    </td>
                    <td>
                      <Badge tone={statusInfo.tone}>{statusInfo.label}</Badge>
                    </td>
                    {comAcoes && (
                      <td onClick={(e) => e.stopPropagation()}>
                        {(() => {
                          const itensMenu: ItemMenuAcao[] = [
                            {
                              id: 'detalhes',
                              label: 'Ver detalhes',
                              icon: <Eye size={14} />,
                              onClick: () => setDetalhesChave(`m:${m.id}`),
                            },
                          ];
                          if (
                            conferenciaAtiva &&
                            m.usuario_id != null &&
                            podeGerenciarMotorista(m.tipo_motorista) &&
                            m.conferencia_cnh
                          ) {
                            itensMenu.push({
                              id: 'conferencias',
                              label: 'Conferências',
                              icon: <ShieldCheck size={14} />,
                              onClick: () => setConferindo(m.id),
                            });
                          }
                          return (
                            <span className="inline-flex items-center gap-1.5">
                              {escritaAtiva && m.usuario_id != null && podeGerenciarMotorista(m.tipo_motorista) && (
                                <Button
                                  variant="outline"
                                  size="sm"
                                  aria-label={`Editar CNH de ${m.nome}`}
                                  onClick={() => setModal({ modo: 'editar', motoristaId: m.id })}
                                >
                                  Editar
                                </Button>
                              )}
                              <MenuAcoesViagem
                                ariaLabel={`Ações do motorista ${m.nome}`}
                                itens={itensMenu}
                              />
                            </span>
                          );
                        })()}
                      </td>
                    )}
                  </tr>
                );
              })
            )}
          </tbody>
        </Table>

        <Pagination showing={`1–${filtrados.length}`} total={filtrados.length} />
      </Card>

      {/* Painel lateral com os detalhes; ações com as mesmas permissões da tabela */}
      <DrawerDetalhesMotorista
        key={drawerEpoch}
        item={detalhes}
        statusMap={STATUS_MAP}
        mostrarConferencia={conferenciaAtiva && gerenciaDetalhes}
        podeEditar={escritaAtiva && gerenciaDetalhes && usuarioVinculado}
        podeConferir={conferenciaAtiva && gerenciaDetalhes && usuarioVinculado}
        onClose={() => setDetalhesChave(null)}
        onEditar={(m) => {
          setDetalhesChave(null);
          setModal({ modo: 'editar', motoristaId: m.id });
        }}
        onConferencias={(m) => {
          setDetalhesChave(null);
          setConferindo(m.id);
        }}
        onCadastrarCnh={(u) => {
          setDetalhesChave(null);
          setModal({ modo: 'criar', usuarioInicialId: u.id });
        }}
      />

      {escritaAtiva && modal && (
        <ModalMotorista
          {...modal}
          onClose={() => setModal(null)}
          onSalvo={aoSalvar}
        />
      )}

      {conferenciaAtiva && conferindo !== null && (
        <ModalConferenciasCnh
          motoristaId={conferindo}
          podeRegistrar
          leituraCadastral={RECURSOS_BACKEND.escritaMotoristas}
          onClose={() => setConferindo(null)}
          onRegistrada={() => void carregar()}
        />
      )}
    </div>
  );
}
