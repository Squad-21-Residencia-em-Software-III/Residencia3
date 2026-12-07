import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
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
  Table,
  TableFilterCollapse,
  TableToolbar,
} from '../components/ui';
import type { BadgeTone, MetricTone } from '../components/ui';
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
import { IndicadorConferenciaCnh } from '../components/IndicadorConferenciaCnh';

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

function formatarData(iso: string) {
  if (!dataCivilValida(iso)) return '—';
  const [ano, mes, dia] = iso.split('-');
  return `${dia}/${mes}/${ano}`;
}

export default function MotoristasPage() {
  const { usuario, versaoSessao } = useAuth();
  return usuario && <ListagemMotoristas key={[usuario.id, usuario.perfil, versaoSessao].join(':')} />;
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
    } catch {
      // Aviso complementar: a falha não bloqueia a listagem, que tem o próprio tratamento de erro.
      if (!signal?.aborted) setSemCnh([]);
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
      setCadastrado(salvo?.nome ?? null);
      void carregarSemCnh();
    }
    void carregar();
  };

  const totais = useMemo(
    () => ({
      total: motoristas.length,
      disponiveis: motoristas.filter((m) => m.status === 'DISPONIVEL').length,
      designados: motoristas.filter((m) => m.status === 'DESIGNADO').length,
      emViagem: motoristas.filter((m) => m.status === 'EM_VIAGEM').length,
      // SCRUM-309: a situação vem do backend (dia civil em Brasília), não do relógio do navegador
      vencidas: motoristas.filter((m) => m.situacao_cnh?.situacao === 'VENCIDA').length,
      impedidos: motoristas.filter((m) => m.situacao_cnh?.impedido_por_validade ?? m.situacao_cnh?.situacao === 'VENCIDA').length,
      aVencer: motoristas.filter((m) => m.situacao_cnh?.situacao === 'A_VENCER').length,
      incompletas: motoristas.filter((m) => m.situacao_cnh?.situacao === 'INCOMPLETA').length,
    }),
    [motoristas],
  );

  const filtrados = useMemo(
    () =>
      motoristas.filter((m) => {
        const bateTipo = filtroTipo === 'TODOS' || m.tipo_motorista === filtroTipo;
        const bateStatus = filtroStatus === 'TODOS' || m.status === filtroStatus;
        if (!bateTipo || !bateStatus) return false;
        // A busca é só por nome: a lista não recebe o número da CNH (SCRUM-308).
        if (busca.trim() && !m.nome.toLowerCase().includes(busca.trim().toLowerCase())) return false;
        return true;
      }),
    [motoristas, filtroTipo, filtroStatus, busca],
  );

  const alternarStatus = (status: StatusMotorista) =>
    setFiltroStatus(filtroStatus === status ? 'TODOS' : status);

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
          <p>Eles só entram na lista, na escala e nos seletores de viagem depois que a CNH for cadastrada.</p>
          <ul className="mt-2 grid gap-1.5">
            {semCnh.map((u) => (
              <li key={u.id} className="flex flex-wrap items-center gap-2">
                <strong className="font-semibold">{u.nome}</strong>
                <Badge tone={u.perfil === 'MOTORISTA_SVO' ? 'purple' : 'neutral'}>
                  {u.perfil === 'MOTORISTA_SVO' ? 'SVO' : 'FROTA'}
                </Badge>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  aria-label={`Cadastrar CNH de ${u.nome}`}
                  onClick={() => setModal({ modo: 'criar', usuarioInicialId: u.id })}
                >
                  Cadastrar CNH
                </Button>
              </li>
            ))}
          </ul>
        </Alert>
      )}
      {/* ── Cards de Resumo (Clicáveis como Filtros Rápidos) ── */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-5 lg:gap-4">
        <MetricCard
          label="Total de Motoristas"
          value={totais.total}
          tone="neutral"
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
          subtitle={`${totais.vencidas} CNH vencida(s) · ${totais.aVencer} a vencer · ${totais.incompletas} com cadastro incompleto`}
          className="col-span-2 px-5 py-4 lg:col-span-1"
        />
      </div>

      <Card>
        <TableToolbar
          title="Motoristas"
          subtitle={`${filtrados.length} de ${motoristas.length} motoristas listados`}
          onFilter={() => setFiltrosAbertosMobile((f) => !f)}
          actions={
            escritaAtiva ? (
              <Button size="sm" onClick={() => setModal({ modo: 'criar' })}>
                Cadastrar motorista
              </Button>
            ) : undefined
          }
          isFilterActive={
            filtroTipo !== 'TODOS' ||
            filtroStatus !== 'TODOS' ||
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
            onChange={(val) => setFiltroStatus(val as FiltroStatus)}
            options={[
              { value: 'TODOS', label: 'Todos os status' },
              { value: 'DISPONIVEL', label: 'Disponível' },
              { value: 'DESIGNADO', label: 'Designado' },
              { value: 'EM_VIAGEM', label: 'Em Viagem' },
              { value: 'AFASTADO', label: 'Afastado' },
              { value: 'INATIVO', label: 'Inativo' },
            ]}
          />

          {(filtroTipo !== 'TODOS' || filtroStatus !== 'TODOS' || busca) && (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                setBusca('');
                setFiltroTipo('TODOS');
                setFiltroStatus('TODOS');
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
              <th>Motorista</th>
              <th>Número da CNH</th>
              <th>Categoria</th>
              <th>Validade da CNH</th>
              {conferenciaAtiva && <th>Conferência</th>}
              <th>Tipo</th>
              <th>Status</th>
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
              filtrados.map((m) => {
                const statusInfo = STATUS_MAP[m.status] ?? { label: m.status, tone: 'neutral' as BadgeTone };
                return (
                  <tr key={m.id}>
                    <td>
                      <span className="flex min-w-[10rem] items-center gap-2.5">
                        <Avatar name={m.nome} />
                        <strong className="font-semibold break-normal text-text">{m.nome}</strong>
                      </span>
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
                      <td>
                        <span className="flex flex-wrap gap-1">
                          {escritaAtiva && m.usuario_id != null && podeGerenciarMotorista(m.tipo_motorista) && (
                            <Button
                              variant="ghost"
                              size="sm"
                              aria-label={`Editar CNH de ${m.nome}`}
                              onClick={() => setModal({ modo: 'editar', motoristaId: m.id })}
                            >
                              Editar
                            </Button>
                          )}
                          {conferenciaAtiva && m.usuario_id != null && podeGerenciarMotorista(m.tipo_motorista) && m.conferencia_cnh && (
                            <Button
                              variant="ghost"
                              size="sm"
                              aria-label={`Conferências da CNH de ${m.nome}`}
                              onClick={() => setConferindo(m.id)}
                            >
                              Conferências
                            </Button>
                          )}
                        </span>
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
