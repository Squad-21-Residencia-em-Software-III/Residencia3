import { useEffect, useLayoutEffect, useRef, useState, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowRight,
  Calendar,
  CheckCircle2,
  Clock,
  Fuel,
  Navigation,
  ParkingSquare,
  Route,
  ShieldAlert,
  Truck,
} from 'lucide-react';
import { Button, Card, IdBadge, Badge, MetricCard, PageHeader, Alert } from '../components/ui';
import { dashboardApi, type DashboardData } from '../services/api/dashboardApi';
import { solicitacoesApi } from '../services/api/solicitacoesApi';
import type { NovaSolicitacaoApiInput, SolicitacaoViagem } from '../types/solicitacao';
import { ModalNovaSolicitacao } from './solicitacoes/ModalNovaSolicitacao';
import { cn } from '../utils/cn';
import { useAuth } from '../contexts/AuthContext';
import { usePermissao } from '../utils/permissoes';
import type { Permissao } from '../utils/permissoes';

const ATALHOS = [
  {
    id: 'solicitacoes',
    rota: '/solicitacoes',
    icone: Route,
    titulo: 'Nova Solicitação',
    descricao: 'Cadastrar ou analisar pedido',
    permissao: 'solicitacoes.criar',
  },
  {
    id: 'abastecimento',
    rota: '/abastecimento',
    icone: Fuel,
    titulo: 'Registrar Abastecimento',
    descricao: 'Lançar cupom e KM',
    permissao: 'abastecimentos.registrar',
  },
  {
    id: 'agenda',
    rota: '/agenda',
    icone: Calendar,
    titulo: 'Ver Agenda',
    descricao: 'Cronograma de saídas',
    permissao: 'agenda.acessar',
  },
  {
    id: 'veiculos',
    rota: '/veiculos',
    icone: Truck,
    titulo: 'Gestão de Veículos',
    descricao: 'Pátio e manutenções',
    permissao: 'veiculos.detalhes',
  },
] as const;

export default function HomePage() {
  const navigate = useNavigate();
  const { usuario, geracaoSessao, versaoSessao } = useAuth();
  const { pode } = usePermissao();
  // Indicadores e filas são do Dashboard gerencial (Admin, Gestor de Frota e Gestor SVO)
  const gerencial = pode('inicio.painelGerencial');
  const podeAnalisar = pode('solicitacoes.analisar');
  const podeAgendar = pode('solicitacoes.agendar');
  const contextoOperacao = JSON.stringify([
    geracaoSessao,
    versaoSessao,
    usuario?.id,
    usuario?.perfil,
    gerencial,
    podeAnalisar,
    podeAgendar,
  ]);
  const contextoOperacaoRef = useRef(contextoOperacao);
  const idRecarregamentoRef = useRef(0);
  const idFilaRef = useRef(0);
  const filaEmAndamentoRef = useRef(false);
  const atalhos = ATALHOS.filter((atalho) => pode(atalho.permissao));
  /** Só navega para telas que o perfil pode abrir. */
  const irPara = (rota: string, permissao: Permissao) =>
    pode(permissao) ? () => navigate(rota) : undefined;
  const [metricasApi, setMetricasApi] = useState<DashboardData | null>(null);
  const [solicitacoesPendentes, setSolicitacoesPendentes] = useState<SolicitacaoViagem[]>([]);
  // SCRUM-318: aprovadas que ainda não viraram viagem; sem isso o gestor esquecia de agendar
  const [aguardandoAgendamento, setAguardandoAgendamento] = useState<SolicitacaoViagem[]>([]);
  const [carregando, setCarregando] = useState(true);
  const [carregandoFila, setCarregandoFila] = useState(true);
  const [erroMetricas, setErroMetricas] = useState<string | null>(null);
  const [erroSolicitacoes, setErroSolicitacoes] = useState<string | null>(null);
  const [modalNovaSolicitacaoAberto, setModalNovaSolicitacaoAberto] = useState(false);
  const [mensagemFeedback, setMensagemFeedback] = useState<string | null>(null);

  useLayoutEffect(() => {
    if (contextoOperacaoRef.current === contextoOperacao) return;
    contextoOperacaoRef.current = contextoOperacao;
    idRecarregamentoRef.current += 1;
    idFilaRef.current += 1;
    filaEmAndamentoRef.current = false;
    setMetricasApi(null);
    setSolicitacoesPendentes([]);
    setAguardandoAgendamento([]);
    setErroMetricas(null);
    setErroSolicitacoes(null);
    setCarregando(gerencial);
    setCarregandoFila(gerencial);
  }, [contextoOperacao, gerencial]);

  const carregarDados = useCallback(async () => {
    const contexto = contextoOperacao;
    if (contextoOperacaoRef.current !== contexto) return;
    const idRecarregamento = ++idRecarregamentoRef.current;
    const aindaAtual = () =>
      contextoOperacaoRef.current === contexto && idRecarregamentoRef.current === idRecarregamento;

    // Sem o painel gerencial, não consulta a API (evita 403 para quem não tem acesso)
    if (!gerencial) {
      setCarregando(false);
      setCarregandoFila(false);
      return;
    }
    idFilaRef.current += 1;
    filaEmAndamentoRef.current = true;
    setCarregando(true);
    setCarregandoFila(true);
    setErroMetricas(null);
    setErroSolicitacoes(null);

    const [metricasRes, solicitacoesRes, aprovadasRes] = await Promise.allSettled([
      dashboardApi.consultar(),
      podeAnalisar ? solicitacoesApi.listar('PENDENTE_APROVACAO') : Promise.resolve([]),
      podeAgendar ? solicitacoesApi.listar('APROVADA') : Promise.resolve([]),
    ]);

    if (!aindaAtual()) return;

    if (metricasRes.status === 'fulfilled') {
      setMetricasApi(metricasRes.value);
    } else {
      setMetricasApi(null);
      setErroMetricas('Não foi possível carregar os indicadores operacionais da frota.');
    }

    if (solicitacoesRes.status === 'fulfilled' && aprovadasRes.status === 'fulfilled') {
      setSolicitacoesPendentes(solicitacoesRes.value);
      setAguardandoAgendamento(aprovadasRes.value);
    } else {
      setSolicitacoesPendentes([]);
      setAguardandoAgendamento([]);
      setErroSolicitacoes('Não foi possível carregar a fila de solicitações pendentes.');
    }

    setCarregando(false);
    setCarregandoFila(false);
    filaEmAndamentoRef.current = false;
  }, [contextoOperacao, gerencial, podeAnalisar, podeAgendar]);

  const recarregarFila = useCallback(async () => {
    const contexto = contextoOperacao;
    if (!gerencial || contextoOperacaoRef.current !== contexto || filaEmAndamentoRef.current) return;
    filaEmAndamentoRef.current = true;
    const idFila = ++idFilaRef.current;
    const aindaAtual = () => contextoOperacaoRef.current === contexto && idFilaRef.current === idFila;
    setCarregandoFila(true);
    setErroSolicitacoes(null);

    try {
      const [pendentesRes, aprovadasRes] = await Promise.allSettled([
        podeAnalisar ? solicitacoesApi.listar('PENDENTE_APROVACAO') : Promise.resolve([]),
        podeAgendar ? solicitacoesApi.listar('APROVADA') : Promise.resolve([]),
      ]);
      if (!aindaAtual()) return;

      if (pendentesRes.status === 'fulfilled' && aprovadasRes.status === 'fulfilled') {
        setSolicitacoesPendentes(pendentesRes.value);
        setAguardandoAgendamento(aprovadasRes.value);
      } else {
        setSolicitacoesPendentes([]);
        setAguardandoAgendamento([]);
        setErroSolicitacoes('Não foi possível carregar a fila de solicitações pendentes.');
      }
    } finally {
      if (aindaAtual()) {
        setCarregandoFila(false);
        filaEmAndamentoRef.current = false;
      }
    }
  }, [contextoOperacao, gerencial, podeAnalisar, podeAgendar]);

  useEffect(() => {
    carregarDados();
  }, [carregarDados]);

  const handleSalvarNovaSolicitacao = async (nova: NovaSolicitacaoApiInput) => {
    const criada = await solicitacoesApi.criar(nova);
    setMensagemFeedback(`Solicitação #${criada.id} cadastrada com sucesso! Aguardando análise.`);
    carregarDados();
    setTimeout(() => setMensagemFeedback(null), 5000);
  };

  const totalSolicitacoesPendentes =
    metricasApi?.solicitacoes_pendentes ?? (erroSolicitacoes || carregandoFila ? null : solicitacoesPendentes.length);
  const totalAguardandoAgendamento =
    metricasApi?.solicitacoes_aguardando_agendamento ?? (erroSolicitacoes || carregandoFila ? null : aguardandoAgendamento.length);
  const textoAguardando = (n: number) =>
    n === 1 ? '1 aprovada aguardando agendamento' : `${n} aprovadas aguardando agendamento`;
  const filaVazia = !carregandoFila && !erroSolicitacoes && solicitacoesPendentes.length === 0 && aguardandoAgendamento.length === 0;
  // SCRUM-400: sem os indicadores (carregando ou erro) o cartão mostra "—", nunca um zero falso
  const semIndicador = carregando ? '…' : '—';
  const exibir = (n: number | null | undefined) => (metricasApi && n != null ? n : semIndicador);
  const operacaoSvoSomente = !podeAnalisar && pode('viagens.alocarSvo');
  const totalOrdensSvoAguardando = metricasApi?.ordens_svo_aguardando_alocacao ?? null;
  const totalViagensAtivas = metricasApi?.viagens_em_andamento ?? 0;
  const viagensPorFrota = metricasApi?.viagens_em_andamento_por_frota;
  const veiculosDisponiveis = metricasApi?.veiculos_disponiveis.total ?? 0;
  const frotaAdmDisp = metricasApi?.veiculos_disponiveis.administrativa ?? null;
  const svoDisp = metricasApi?.veiculos_disponiveis.svo ?? null;
  /** "2 Adm. • 1 SVO" quando o perfil vê as duas frotas; senão, o nome da única frota. */
  const porFrota = (adm: number | null | undefined, svo: number | null | undefined, padrao: string) => {
    if (!metricasApi) return carregando ? 'Carregando…' : 'Indicador indisponível';
    if (adm != null && svo != null) return `${adm} Adm. • ${svo} SVO`;
    if (adm != null) return 'Frota administrativa';
    if (svo != null) return 'Frota SVO';
    return padrao;
  };
  const totalAlertas = metricasApi?.alertas.total ?? 0;
  const totalVeiculosManutencao = metricasApi?.alertas.veiculos_em_manutencao ?? 0;
  const totalCnhImpedida = metricasApi?.alertas.motoristas_cnh_impedida ?? metricasApi?.alertas.motoristas_cnh_vencida ?? 0;
  // SCRUM-309: informativos (não entram no total de alertas)
  const totalCnhAVencer = metricasApi?.alertas.motoristas_cnh_a_vencer ?? 0;
  const totalCnhIncompleta = metricasApi?.alertas.motoristas_cnh_incompleta ?? 0;
  const diasAvisoCnh = metricasApi?.alertas.dias_aviso_cnh ?? 30;

  const temCnhIrregular = totalCnhImpedida > 0;

  return (
    <div className="flex flex-col gap-6">
      {/* 1. Header da Central de Operações */}
      {gerencial ? (
        <PageHeader
          title="Central de Operações da Frota"
          subtitle="Ações prioritárias para manter veículos liberados e viagens sem atrito."
        />
      ) : (
        <PageHeader
          title={`Olá, ${usuario?.nome?.split(' ')[0] ?? 'bem-vindo'}`}
          subtitle="Acesse rapidamente as funções disponíveis para o seu perfil."
        />
      )}

      {/* Alerta de Feedback de Operações */}
      {mensagemFeedback && (
        <Alert tone="success" className="animate-in fade-in duration-200">
          {mensagemFeedback}
        </Alert>
      )}

      {/* Alerta de Erro na Comunicação de Métricas */}
      {erroMetricas && (
        <div className="flex items-center justify-between gap-3 rounded-lg border border-danger/30 bg-danger-soft p-4 text-sm text-danger">
          <div className="flex items-center gap-2">
            <AlertTriangle size={18} className="shrink-0" />
            <span>{erroMetricas}</span>
          </div>
          <Button size="sm" variant="outline" onClick={carregarDados} className="shrink-0">
            Tentar novamente
          </Button>
        </div>
      )}

      {/* 2. Indicadores Operacionais Executivos (KPIs integrados à API REST) */}
      {gerencial && (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {operacaoSvoSomente ? (
            <MetricCard
              label="Ordens SVO aguardando alocação"
              value={exibir(totalOrdensSvoAguardando)}
              tone="warning"
              icon={<Clock size={20} className="text-warning" />}
              subtitle={metricasApi ? 'Alocar veículo e equipe' : carregando ? 'Carregando…' : 'Indicador indisponível'}
              onClick={irPara('/viagens', 'viagens.acessar')}
            />
          ) : (
          <MetricCard
            label="Solicitações pendentes"
            value={exibir(metricasApi ? totalSolicitacoesPendentes : null)}
            tone="warning"
            icon={<Clock size={20} className="text-warning" />}
            subtitle={
              !metricasApi
                ? carregando ? 'Carregando…' : 'Indicador indisponível'
                : podeAgendar && totalAguardandoAgendamento != null && totalAguardandoAgendamento > 0
                  ? textoAguardando(totalAguardandoAgendamento)
                  : 'Ação de triagem requerida'
            }
            onClick={irPara(
              podeAgendar && totalSolicitacoesPendentes === 0 &&
                totalAguardandoAgendamento != null && totalAguardandoAgendamento > 0
                ? '/solicitacoes?status=aprovadas'
                : '/solicitacoes?status=pendentes',
              'solicitacoes.acessar',
            )}
          />
          )}

          <MetricCard
            label="Viagens em andamento"
            value={exibir(totalViagensAtivas)}
            tone="info"
            icon={<Navigation size={20} className="text-info" />}
            subtitle={porFrota(viagensPorFrota?.administrativa, viagensPorFrota?.svo, 'Em deslocamento agora')}
            onClick={irPara('/viagens', 'viagens.acessar')}
          />

          <MetricCard
            label="Veículos no pátio"
            value={exibir(veiculosDisponiveis)}
            tone="success"
            icon={<ParkingSquare size={20} className="text-success" />}
            subtitle={porFrota(frotaAdmDisp, svoDisp, 'Disponíveis agora')}
            onClick={irPara('/veiculos', 'veiculos.detalhes')}
          />

          <MetricCard
            label="Alertas da operação"
            value={exibir(totalAlertas)}
            tone="danger"
            icon={<AlertTriangle size={20} className="text-danger" />}
            subtitle={
              metricasApi
                ? `${totalVeiculosManutencao} manutenção • ${totalCnhImpedida} CNH`
                : 'Indicador indisponível'
            }
            onClick={irPara('/veiculos', 'veiculos.detalhes')}
          />
        </div>
      )}

      {/* 3. Ações Rápidas (Atalhos Funcionais com Micro-interações) */}
      {atalhos.length > 0 && (
        <div className="flex flex-col">
          <div className="mb-3 text-xs font-bold tracking-wider text-text-muted uppercase">
            Ações Rápidas
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {atalhos.map((atalho) => {
              const Icone = atalho.icone;
              const handleClick = () => {
                if (atalho.id === 'solicitacoes') {
                  setModalNovaSolicitacaoAberto(true);
                } else {
                  navigate(atalho.rota);
                }
              };
              return (
                <button
                  key={atalho.id}
                  type="button"
                  onClick={handleClick}
                  className="relative flex cursor-pointer items-center gap-3 overflow-hidden rounded-lg border border-border bg-surface p-4 text-left transition-colors duration-150 hover:border-border-strong hover:bg-surface-alt active:bg-surface-hover"
                >
                  <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md bg-primary-soft text-primary">
                    <Icone size={18} />
                  </div>
                  <div className="min-w-0">
                    <div className="mb-0.5 text-sm font-semibold text-text">
                      {atalho.titulo}
                    </div>
                    <div className="text-xs text-text-muted">
                      {atalho.descricao}
                    </div>
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* 4. Painéis Principais: Fila de Decisão & Regularidade */}
      {gerencial && (
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
          {/* Fila de Aprovação: só para quem aprova e recusa */}
          {podeAnalisar && (
            <Card className="flex flex-col p-5">
              <div className="mb-4 flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Clock size={18} className="text-warning" />
                  <h2 className="m-0 font-display text-sm font-semibold text-text sm:text-base">
                    Fila de Aprovação
                  </h2>
                </div>
                <Badge tone={carregando || carregandoFila || erroSolicitacoes ? 'neutral' : solicitacoesPendentes.length > 0 ? 'warning' : 'neutral'}>
                  {carregando || carregandoFila
                    ? '…'
                    : erroSolicitacoes
                      ? 'Indisponível'
                      : `${solicitacoesPendentes.length} pendente${solicitacoesPendentes.length !== 1 ? 's' : ''}`}
                </Badge>
              </div>

              {carregando || carregandoFila ? (
                <div className="flex items-center justify-center px-4 py-8 text-center text-text-muted">
                  <span className="text-sm">Carregando solicitações...</span>
                </div>
              ) : erroSolicitacoes ? (
                <div className="flex flex-col items-center justify-center px-4 py-8 text-center text-text-muted">
                  <AlertTriangle size={32} className="mx-auto mb-2 block text-danger" />
                  <p className="m-0 text-sm font-semibold text-text-strong">Falha na comunicação</p>
                  <span className="mb-3 text-xs">{erroSolicitacoes}</span>
                  <Button size="sm" variant="outline" onClick={() => void recarregarFila()}>
                    Tentar novamente
                  </Button>
                </div>
              ) : filaVazia ? (
                <div className="px-4 py-8 text-center text-text-muted">
                  <CheckCircle2 size={32} className="mx-auto mb-2 block text-success" />
                  <p className="m-0 text-sm font-semibold text-text-strong">Fila limpa</p>
                  <span className="text-xs">
                    Nenhuma solicitação aguardando despacho no momento.
                  </span>
                </div>
              ) : (
                <div className="flex flex-col gap-2">
                  {solicitacoesPendentes.length === 0 && (
                    <p className="m-0 text-xs text-text-muted">Nenhuma solicitação aguardando aprovação.</p>
                  )}
                  {solicitacoesPendentes.slice(0, 4).map((s) => (
                    <div
                      key={s.id}
                      className="flex items-center justify-between gap-3 rounded-md border border-border bg-surface-alt p-3 transition-all duration-150 hover:border-border-strong hover:bg-surface hover:shadow-xs"
                    >
                      <div className="min-w-0">
                        <div className="mb-0.5 flex items-center gap-2">
                          <IdBadge id={`#${s.id}`} />
                          <strong className="truncate text-xs text-text sm:text-sm">
                            {s.solicitante_nome}
                          </strong>
                        </div>
                        <div className="truncate text-xs text-text-muted">
                          {s.origem} → {s.destino}
                        </div>
                      </div>
                      <Button
                        size="sm"
                        variant="outline"
                        className="shrink-0 hover:border-primary hover:bg-primary-soft hover:text-primary active:bg-primary-soft"
                        onClick={() => navigate('/solicitacoes?status=pendentes')}
                      >
                        Analisar
                      </Button>
                    </div>
                  ))}

                  {/* SCRUM-318: aprovadas ainda sem viagem */}
                  {podeAgendar && aguardandoAgendamento.length > 0 && (
                    <section aria-labelledby="titulo-aguardando-agendamento" className="mt-3 flex flex-col gap-2">
                      <div className="flex items-center justify-between gap-2">
                        <h3 id="titulo-aguardando-agendamento" className="m-0 text-xs font-bold tracking-wider text-text-muted uppercase">
                          Aguardando agendamento
                        </h3>
                        <Badge tone="info">{aguardandoAgendamento.length}</Badge>
                      </div>
                      {aguardandoAgendamento.slice(0, 4).map((s) => (
                        <div
                          key={s.id}
                          className="flex items-center justify-between gap-3 rounded-md border border-border bg-surface-alt p-3 transition-all duration-150 hover:border-border-strong hover:bg-surface hover:shadow-xs"
                        >
                          <div className="min-w-0">
                            <div className="mb-0.5 flex items-center gap-2">
                              <IdBadge id={`#${s.id}`} />
                              <strong className="truncate text-xs text-text sm:text-sm">
                                {s.solicitante_nome}
                              </strong>
                            </div>
                            <div className="truncate text-xs text-text-muted">
                              {s.origem} → {s.destino}
                            </div>
                          </div>
                          <Button
                            size="sm"
                            variant="outline"
                            className="shrink-0 hover:border-primary hover:bg-primary-soft hover:text-primary active:bg-primary-soft"
                            onClick={() => navigate('/solicitacoes?status=aprovadas')}
                            aria-label={`Agendar a solicitação #${s.id}`}
                          >
                            Agendar
                          </Button>
                        </div>
                      ))}
                      {aguardandoAgendamento.length > 4 && (
                        <Button variant="ghost" size="sm" onClick={() => navigate('/solicitacoes?status=aprovadas')}>
                          Ver as {aguardandoAgendamento.length} aprovadas
                        </Button>
                      )}
                    </section>
                  )}
                </div>
              )}

              <div className="mt-auto border-t border-divider pt-3">
                <Button
                  variant="outline"
                  size="sm"
                  className="w-full justify-center hover:border-primary hover:bg-primary-soft hover:text-primary active:bg-primary-soft"
                  onClick={() => navigate('/viagens')}
                >
                  Gerenciar Todas as Viagens <ArrowRight size={13} className="ml-1" />
                </Button>
              </div>
            </Card>
          )}

          {/* Painel: Bloqueios Operacionais */}
          <Card className="flex flex-col p-5">
            <div className="mb-4 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <ShieldAlert
                  size={18}
                  className={!metricasApi ? 'text-text-muted' : totalAlertas > 0 ? 'text-danger' : 'text-success'}
                />
                <h2 className="m-0 font-display text-sm font-semibold text-text sm:text-base">
                  Bloqueios & Regularidade
                </h2>
              </div>
              {totalAlertas > 0 && (
                <Badge tone="danger">{totalAlertas} atenção</Badge>
              )}
            </div>

            <div className="flex flex-col gap-3">
              {/* CNHs */}
              <div
                className={cn(
                  'rounded-md border px-4 py-3 transition-all duration-150',
                  temCnhIrregular
                    ? 'border-danger/25 bg-danger-soft hover:border-danger hover:shadow-xs'
                    : 'border-border bg-surface-alt hover:border-border-strong hover:bg-surface hover:shadow-xs'
                )}
              >
                <div className="flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div
                      className={cn(
                        'text-xs font-semibold sm:text-sm',
                        temCnhIrregular ? 'text-danger-strong' : 'text-text'
                      )}
                    >
                      Motoristas com CNH Vencida
                    </div>
                    <div className="mt-0.5 text-xs text-text-muted">
                      {!metricasApi
                        ? carregando ? 'Carregando…' : 'Indicador indisponível no momento.'
                        : totalCnhImpedida === 0
                        ? 'Nenhum condutor impedido pela validade cadastrada.'
                        : `${totalCnhImpedida} motorista(s) impedidos pela validade cadastrada.`}
                    </div>
                    {(totalCnhAVencer > 0 || totalCnhIncompleta > 0) && (
                      <div className="mt-0.5 text-xs text-text-muted">
                        {totalCnhAVencer} a vencer em até {diasAvisoCnh} dias · {totalCnhIncompleta} com cadastro incompleto
                      </div>
                    )}
                  </div>
                  <Button
                    size="sm"
                    variant="outline"
                    className="shrink-0 hover:border-primary hover:bg-primary-soft hover:text-primary active:bg-primary-soft"
                    onClick={() => navigate('/motoristas')}
                    hidden={!pode('equipe.acessar')}
                  >
                    Ver
                  </Button>
                </div>
              </div>

              {/* Veículos em Oficina */}
              <div className="rounded-md border border-border bg-surface-alt px-4 py-3 transition-all duration-150 hover:border-border-strong hover:bg-surface hover:shadow-xs">
                <div className="flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-text sm:text-sm">
                      Veículos em Manutenção
                    </div>
                    <div className="mt-0.5 text-xs text-text-muted">
                      {!metricasApi
                        ? carregando ? 'Carregando…' : 'Indicador indisponível no momento.'
                        : totalVeiculosManutencao === 0
                        ? 'Toda a frota operacional ativa no pátio.'
                        : `${totalVeiculosManutencao} veículo(s) retidos para reparo/revisão.`}
                    </div>
                  </div>
                  <Button
                    size="sm"
                    variant="outline"
                    className="shrink-0 hover:border-primary hover:bg-primary-soft hover:text-primary active:bg-primary-soft"
                    onClick={() => navigate('/veiculos')}
                  >
                    Ver
                  </Button>
                </div>
              </div>
            </div>

            <div className="mt-auto border-t border-divider pt-3">
              <div className="flex items-center justify-between gap-3">
                <span className="text-xs text-text-muted">
                  Deseja consultar o cronograma de saídas?
                </span>
                <Button
                  variant="outline"
                  size="sm"
                  className="shrink-0 hover:border-primary hover:bg-primary-soft hover:text-primary active:bg-primary-soft"
                  onClick={() => navigate('/agenda')}
                >
                  Abrir Agenda
                </Button>
              </div>
            </div>
          </Card>
        </div>
      )}

      {/* Modal Reutilizado de Nova Solicitação */}
      {modalNovaSolicitacaoAberto && (
        <ModalNovaSolicitacao
          onClose={() => setModalNovaSolicitacaoAberto(false)}
          onSalvar={handleSalvarNovaSolicitacao}
        />
      )}
    </div>
  );
}
