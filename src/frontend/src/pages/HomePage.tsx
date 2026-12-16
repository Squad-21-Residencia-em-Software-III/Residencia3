import { useEffect, useLayoutEffect, useRef, useState, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  ClipboardCheck,
  Clock,
  CornerLeftUp,
  Fuel,
  Navigation,
  ParkingSquare,
  Truck,
  Wrench,
} from 'lucide-react';
import { Button, Card, Badge, MetricCard, PageHeader, Alert } from '../components/ui';
import { dashboardApi, type DashboardData } from '../services/api/dashboardApi';
import { solicitacoesApi } from '../services/api/solicitacoesApi';
import { viagensApi } from '../services/api/viagensApi';
import { abastecimentosApi } from '../services/api/abastecimentosApi';
import { multasApi } from '../services/api/multasApi';
import type { NovaSolicitacaoApiInput, SolicitacaoViagem } from '../types/solicitacao';
import type { NovoAbastecimentoInput } from '../types/abastecimento';
import type { NovaMultaInput } from '../types/multa';
import { ModalNovaSolicitacao } from './solicitacoes/ModalNovaSolicitacao';
import { ModalAnaliseSolicitacao } from './solicitacoes/ModalAnaliseSolicitacao';
import { ModalAbastecimento } from './abastecimento/ModalAbastecimento';
import { ModalMulta } from './multas/ModalMulta';
import { ModalNovaManutencao } from './manutencoes/ModalNovaManutencao';
import { cn } from '../utils/cn';
import { useAuth } from '../contexts/AuthContext';
import { useMediaQuery } from '../hooks/useMediaQuery';
import { usePermissao } from '../utils/permissoes';
import type { Permissao } from '../utils/permissoes';

type ModalRapidoHome = 'solicitacao' | 'abastecimento' | 'multa' | 'manutencao';

const ATALHOS = [
  {
    id: 'solicitacoes',
    rota: '/solicitacoes',
    icone: ClipboardCheck,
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
    id: 'multas',
    rota: '/multas',
    icone: AlertTriangle,
    titulo: 'Registrar Multa',
    descricao: 'Lançar auto de infração',
    permissao: 'multas.gerenciar',
  },
  {
    id: 'manutencoes',
    rota: '/manutencoes',
    icone: Wrench,
    titulo: 'Nova Manutenção',
    descricao: 'Registrar ordem de oficina',
    permissao: 'manutencoes.gerenciar',
  },
] as const;

function formatarDataHoraCurta(iso?: string | null): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  const dia = String(d.getDate()).padStart(2, '0');
  const mes = String(d.getMonth() + 1).padStart(2, '0');
  const hora = String(d.getHours()).padStart(2, '0');
  const min = String(d.getMinutes()).padStart(2, '0');
  return `${dia}/${mes} · ${hora}:${min}`;
}

function formatarHoraApenas(iso?: string | null): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  const hora = String(d.getHours()).padStart(2, '0');
  const min = String(d.getMinutes()).padStart(2, '0');
  return `${hora}:${min}`;
}

function consultarOrdensSvoQuandoDisponivel() {
  return typeof viagensApi.listarOrdensPendentesSvo === 'function'
    ? viagensApi.listarOrdensPendentesSvo()
    : Promise.resolve([]);
}

export default function HomePage() {
  const navigate = useNavigate();
  const ehDesktop = useMediaQuery('(min-width: 48rem)', true);
  const { usuario, geracaoSessao, versaoSessao, autorizacao: autorizacaoEfetiva } = useAuth();
  const { pode, podeNaFrota, temCapacidade } = usePermissao();
  const autorizacao = autorizacaoEfetiva ?? null;
  // Indicadores e filas são do Dashboard gerencial (Admin, Gestor de Frota e Gestor SVO)
  const gerencial = pode('inicio.painelGerencial');
  const podeAnalisar = pode('solicitacoes.analisar');
  const podeAgendar = pode('solicitacoes.agendar');
  const podeConsultarOrdensSvo = autorizacaoEfetiva !== undefined
    ? temCapacidade('coletas_svo.consultar_pendentes')
    : pode('viagens.alocarSvo');
  const podeAgendarSvo = autorizacaoEfetiva !== undefined
    ? temCapacidade('viagens.agendar', { operacao: 'SVO' })
    : pode('viagens.alocarSvo');
  const podeAcessarOperacaoSvo = pode('viagens.operacaoSvo');
  const podeCriarSolicitacao = pode('solicitacoes.criar');
  const podeRegistrarAbastecimento = pode('abastecimentos.registrar');
  const podeCriarMulta = autorizacao ? temCapacidade('multas.criar') : pode('multas.gerenciar');
  const podeCriarManutencao = autorizacao
    ? temCapacidade('manutencoes.criar')
    : pode('manutencoes.gerenciar');
  const filtrarVeiculoAbastecimento = useCallback(
    (v: { status?: string | null; tipo_frota?: string | null }) =>
      v.status !== 'INATIVO' && podeNaFrota('abastecimentos.registrar', v.tipo_frota),
    [podeNaFrota],
  );
  const filtrarVeiculoMulta = useCallback(
    (v: { tipo_frota?: string | null }) =>
      autorizacao
        ? temCapacidade('multas.criar', { operacao: v.tipo_frota === 'SVO' ? 'SVO' : 'ADM' })
        : podeNaFrota('multas.gerenciar', v.tipo_frota),
    [autorizacao, podeNaFrota, temCapacidade],
  );
  const filtrarVeiculoManutencao = useCallback(
    (v: { tipo_frota?: string | null }) =>
      autorizacao
        ? temCapacidade('manutencoes.criar', { operacao: v.tipo_frota === 'SVO' ? 'SVO' : 'ADM' })
        : podeNaFrota('manutencoes.gerenciar', v.tipo_frota),
    [autorizacao, podeNaFrota, temCapacidade],
  );
  const contextoOperacao = JSON.stringify([
    geracaoSessao,
    versaoSessao,
    usuario?.id,
    usuario?.perfil,
    gerencial,
    podeAnalisar,
    podeAgendar,
    podeConsultarOrdensSvo,
    podeAgendarSvo,
    podeAcessarOperacaoSvo,
    podeCriarSolicitacao,
    podeRegistrarAbastecimento,
    podeCriarMulta,
    podeCriarManutencao,
    autorizacaoEfetiva?.versao_autorizacao,
    autorizacaoEfetiva?.classe.versao_permissoes,
    podeNaFrota('abastecimentos.registrar', 'ADMINISTRATIVA'),
    podeNaFrota('abastecimentos.registrar', 'SVO'),
    autorizacao
      ? temCapacidade('multas.criar', { operacao: 'ADM' })
      : podeNaFrota('multas.gerenciar', 'ADMINISTRATIVA'),
    autorizacao
      ? temCapacidade('multas.criar', { operacao: 'SVO' })
      : podeNaFrota('multas.gerenciar', 'SVO'),
    autorizacao
      ? temCapacidade('manutencoes.criar', { operacao: 'ADM' })
      : podeNaFrota('manutencoes.gerenciar', 'ADMINISTRATIVA'),
    autorizacao
      ? temCapacidade('manutencoes.criar', { operacao: 'SVO' })
      : podeNaFrota('manutencoes.gerenciar', 'SVO'),
  ]);
  const contextoOperacaoRef = useRef(contextoOperacao);
  const paginaMontadaRef = useRef(false);
  const sequenciaModalRapidoRef = useRef(0);
  const aberturaModalRapidoRef = useRef<
    Partial<Record<ModalRapidoHome, { id: number; contexto: string }>>
  >({});
  const idRecarregamentoRef = useRef(0);
  const idFilaRef = useRef(0);
  const filaEmAndamentoRef = useRef(false);
  const sequenciaSessaoAnaliseRef = useRef(0);
  const timerFeedbackRef = useRef<number | null>(null);
  const atalhos = ATALHOS.filter((atalho) => {
    if (atalho.id === 'solicitacoes') return podeCriarSolicitacao;
    if (atalho.id === 'abastecimento') return podeRegistrarAbastecimento;
    if (atalho.id === 'multas') return podeCriarMulta;
    if (atalho.id === 'manutencoes') return podeCriarManutencao;
    return false;
  });
  /** Só navega para telas que o perfil pode abrir. */
  const irPara = (rota: string, permissao: Permissao) =>
    pode(permissao) ? () => navigate(rota) : undefined;
  const [metricasApi, setMetricasApi] = useState<DashboardData | null>(null);
  const [solicitacoesPendentes, setSolicitacoesPendentes] = useState<SolicitacaoViagem[]>([]);
  // SCRUM-318: aprovadas que ainda não viraram viagem; sem isso o gestor esquecia de agendar
  const [aguardandoAgendamento, setAguardandoAgendamento] = useState<SolicitacaoViagem[]>([]);
  const [ordensSvoPendentes, setOrdensSvoPendentes] = useState<
    Awaited<ReturnType<typeof viagensApi.listarOrdensPendentesSvo>>
  >([]);
  const [carregando, setCarregando] = useState(true);
  const [carregandoFila, setCarregandoFila] = useState(true);
  const [erroMetricas, setErroMetricas] = useState<string | null>(null);
  const [erroSolicitacoes, setErroSolicitacoes] = useState<string | null>(null);
  const [erroOrdensSvo, setErroOrdensSvo] = useState<string | null>(null);
  const [modalNovaSolicitacaoAberto, setModalNovaSolicitacaoAberto] = useState(false);
  const [modalAbastecimentoAberto, setModalAbastecimentoAberto] = useState(false);
  const [modalMultaAberto, setModalMultaAberto] = useState(false);
  const [modalManutencaoAberto, setModalManutencaoAberto] = useState(false);
  const [aberturasModalRapido, setAberturasModalRapido] = useState<Record<ModalRapidoHome, number>>({
    solicitacao: 0,
    abastecimento: 0,
    multa: 0,
    manutencao: 0,
  });
  const [solicitacaoEmAnalise, setSolicitacaoEmAnalise] = useState<SolicitacaoViagem | null>(null);
  const [mensagemFeedback, setMensagemFeedback] = useState<string | null>(null);

  const exibirFeedback = useCallback((mensagem: string) => {
    if (timerFeedbackRef.current !== null) {
      window.clearTimeout(timerFeedbackRef.current);
    }
    setMensagemFeedback(mensagem);
    timerFeedbackRef.current = window.setTimeout(() => {
      setMensagemFeedback(null);
      timerFeedbackRef.current = null;
    }, 5000);
  }, []);

  const contextoEstaAtivo = useCallback(
    (contexto: string) =>
      paginaMontadaRef.current && contextoOperacaoRef.current === contexto,
    [],
  );

  const podeAbrirModalRapido = (tipo: ModalRapidoHome) => {
    if (tipo === 'solicitacao') return podeCriarSolicitacao;
    if (tipo === 'abastecimento') return podeRegistrarAbastecimento;
    if (tipo === 'multa') return podeCriarMulta;
    return podeCriarManutencao;
  };

  const abrirModalRapido = (tipo: ModalRapidoHome) => {
    if (!podeAbrirModalRapido(tipo)) return;
    const id = ++sequenciaModalRapidoRef.current;
    aberturaModalRapidoRef.current[tipo] = { id, contexto: contextoOperacao };
    setAberturasModalRapido((atuais) => ({ ...atuais, [tipo]: id }));
    if (tipo === 'solicitacao') setModalNovaSolicitacaoAberto(true);
    else if (tipo === 'abastecimento') setModalAbastecimentoAberto(true);
    else if (tipo === 'multa') setModalMultaAberto(true);
    else setModalManutencaoAberto(true);
  };

  const fecharModalRapido = (tipo: ModalRapidoHome, id: number) => {
    const abertura = aberturaModalRapidoRef.current[tipo];
    if (
      !paginaMontadaRef.current ||
      !abertura ||
      abertura.id !== id ||
      abertura.contexto !== contextoOperacaoRef.current
    ) {
      return;
    }
    delete aberturaModalRapidoRef.current[tipo];
    if (tipo === 'solicitacao') setModalNovaSolicitacaoAberto(false);
    else if (tipo === 'abastecimento') setModalAbastecimentoAberto(false);
    else if (tipo === 'multa') setModalMultaAberto(false);
    else setModalManutencaoAberto(false);
  };

  useEffect(() => {
    return () => {
      if (timerFeedbackRef.current !== null) {
        window.clearTimeout(timerFeedbackRef.current);
      }
    };
  }, []);

  useEffect(() => {
    paginaMontadaRef.current = true;
    return () => {
      paginaMontadaRef.current = false;
      aberturaModalRapidoRef.current = {};
    };
  }, []);

  useLayoutEffect(() => {
    if (contextoOperacaoRef.current === contextoOperacao) return;
    contextoOperacaoRef.current = contextoOperacao;
    aberturaModalRapidoRef.current = {};
    idRecarregamentoRef.current += 1;
    idFilaRef.current += 1;
    filaEmAndamentoRef.current = false;
    sequenciaSessaoAnaliseRef.current += 1;
    if (timerFeedbackRef.current !== null) {
      window.clearTimeout(timerFeedbackRef.current);
      timerFeedbackRef.current = null;
    }
    setMetricasApi(null);
    setSolicitacoesPendentes([]);
    setAguardandoAgendamento([]);
    setOrdensSvoPendentes([]);
    setErroMetricas(null);
    setErroSolicitacoes(null);
    setErroOrdensSvo(null);
    setSolicitacaoEmAnalise(null);
    setModalNovaSolicitacaoAberto(false);
    setModalAbastecimentoAberto(false);
    setModalMultaAberto(false);
    setModalManutencaoAberto(false);
    setMensagemFeedback(null);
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
    setErroOrdensSvo(null);

    const [metricasRes, solicitacoesRes, aprovadasRes, ordensSvoRes] = await Promise.allSettled([
      dashboardApi.consultar(),
      podeAnalisar ? solicitacoesApi.listar('PENDENTE_APROVACAO') : Promise.resolve([]),
      podeAgendar ? solicitacoesApi.listar('APROVADA') : Promise.resolve([]),
      podeConsultarOrdensSvo ? consultarOrdensSvoQuandoDisponivel() : Promise.resolve([]),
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
    if (podeConsultarOrdensSvo && ordensSvoRes.status === 'rejected') {
      setOrdensSvoPendentes([]);
      setErroOrdensSvo('Não foi possível carregar as ordens SVO.');
    } else {
      if (podeConsultarOrdensSvo && ordensSvoRes.status === 'fulfilled') {
        setOrdensSvoPendentes(ordensSvoRes.value);
      } else {
        setOrdensSvoPendentes([]);
      }
      setErroOrdensSvo(null);
    }

    setCarregando(false);
    setCarregandoFila(false);
    filaEmAndamentoRef.current = false;
  }, [contextoOperacao, gerencial, podeAnalisar, podeAgendar, podeConsultarOrdensSvo]);

  const recarregarFila = useCallback(async () => {
    const contexto = contextoOperacao;
    if (!gerencial || contextoOperacaoRef.current !== contexto || filaEmAndamentoRef.current) return;
    filaEmAndamentoRef.current = true;
    const idFila = ++idFilaRef.current;
    const aindaAtual = () => contextoOperacaoRef.current === contexto && idFilaRef.current === idFila;
    setCarregandoFila(true);
    setErroSolicitacoes(null);
    setErroOrdensSvo(null);

    try {
      const [pendentesRes, aprovadasRes, ordensSvoRes] = await Promise.allSettled([
        podeAnalisar ? solicitacoesApi.listar('PENDENTE_APROVACAO') : Promise.resolve([]),
        podeAgendar ? solicitacoesApi.listar('APROVADA') : Promise.resolve([]),
        podeConsultarOrdensSvo ? consultarOrdensSvoQuandoDisponivel() : Promise.resolve([]),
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
      if (podeConsultarOrdensSvo && ordensSvoRes.status === 'rejected') {
        setOrdensSvoPendentes([]);
        setErroOrdensSvo('Não foi possível carregar as ordens SVO.');
      } else {
        if (podeConsultarOrdensSvo && ordensSvoRes.status === 'fulfilled') {
          setOrdensSvoPendentes(ordensSvoRes.value);
        } else {
          setOrdensSvoPendentes([]);
        }
        setErroOrdensSvo(null);
      }
    } finally {
      if (aindaAtual()) {
        setCarregandoFila(false);
        filaEmAndamentoRef.current = false;
      }
    }
  }, [contextoOperacao, gerencial, podeAnalisar, podeAgendar, podeConsultarOrdensSvo]);

  useEffect(() => {
    carregarDados();
  }, [carregarDados]);

  const abrirAnalise = useCallback((s: SolicitacaoViagem) => {
    sequenciaSessaoAnaliseRef.current += 1;
    setSolicitacaoEmAnalise(s);
  }, []);

  const handleSalvarNovaSolicitacao = async (nova: NovaSolicitacaoApiInput) => {
    const contexto = contextoOperacao;
    const criada = await solicitacoesApi.criar(nova);
    if (!contextoEstaAtivo(contexto)) return;
    exibirFeedback(`Solicitação #${criada.id} cadastrada com sucesso! Aguardando análise.`);
    void carregarDados();
  };

  const totalSolicitacoesPendentes =
    metricasApi?.solicitacoes_pendentes ?? (erroSolicitacoes || carregandoFila ? null : solicitacoesPendentes.length);
  const totalAguardandoAgendamento =
    metricasApi?.solicitacoes_aguardando_agendamento ?? (erroSolicitacoes || carregandoFila ? null : aguardandoAgendamento.length);
  const textoAguardando = (n: number) =>
    n === 1 ? '1 aguardando agendamento' : `${n} aguardando agendamento`;
  const filaVazia = !carregandoFila && !erroSolicitacoes && solicitacoesPendentes.length === 0 && aguardandoAgendamento.length === 0;
  // SCRUM-400: sem os indicadores (carregando ou erro) o cartão mostra "—", nunca um zero falso
  const semIndicador = carregando ? '…' : '—';
  const exibir = (n: number | null | undefined) => (metricasApi && n != null ? n : semIndicador);
  const exibirFilaSvo = gerencial && podeConsultarOrdensSvo;
  const podeAlocarDaHome =
    exibirFilaSvo && podeAcessarOperacaoSvo && podeAgendarSvo;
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
  const totalVeiculosManutencao = metricasApi?.alertas.veiculos_em_manutencao ?? 0;
  const totalCnhImpedida = metricasApi?.alertas.motoristas_cnh_impedida ?? metricasApi?.alertas.motoristas_cnh_vencida ?? 0;
  // SCRUM-309: informativos (não entram no total de alertas)
  const totalCnhAVencer = metricasApi?.alertas.motoristas_cnh_a_vencer ?? 0;
  const totalCnhIncompleta = metricasApi?.alertas.motoristas_cnh_incompleta ?? 0;
  const diasAvisoCnh = metricasApi?.alertas.dias_aviso_cnh ?? 30;

  return (
    <div className="flex flex-col gap-6">
      {/* 1. Header compacto da Central de Operações (apenas desktop) */}
      {gerencial ? (
        ehDesktop && (
          <h1 className="font-display text-lg font-bold tracking-tight text-text">
            Central de Operações
          </h1>
        )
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

      {/* 2. Grid 70/30 no desktop | Layout mobile compacto */}
      {gerencial ? (
        ehDesktop ? (
        <div className="grid grid-cols-1 items-start gap-5 lg:grid-cols-[minmax(0,1fr)_320px] xl:grid-cols-[minmax(0,1fr)_350px]">
          {/* Coluna Esquerda (~70% — Fluxo Vivo) */}
          <div className="flex min-w-0 flex-col gap-5">
            {/* 3 KPIs de fluxo em linha */}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              {exibirFilaSvo ? (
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
            </div>

            {/* Fila SVO: consulta independente das filas administrativas */}
            {exibirFilaSvo && (
              <Card className="flex flex-col p-5">
                <div className="mb-4 flex items-center justify-between gap-2">
                  <h2 className="m-0 font-display text-sm font-semibold text-text sm:text-base">
                    Fila de Ordens SVO
                  </h2>
                  {podeAcessarOperacaoSvo && <button
                    type="button"
                    onClick={() => navigate('/viagens?aba=svo')}
                    className="inline-flex shrink-0 cursor-pointer items-center gap-1 text-xs font-semibold text-primary transition-colors hover:underline"
                  >
                    Ver todas <ArrowRight size={13} aria-hidden="true" />
                  </button>}
                </div>

                {carregando || carregandoFila ? (
                  <div className="flex items-center justify-center px-4 py-8 text-center text-text-muted">
                    <span className="text-sm">Carregando ordens SVO...</span>
                  </div>
                ) : erroOrdensSvo ? (
                  <div className="flex flex-col items-center justify-center px-4 py-8 text-center text-text-muted">
                    <AlertTriangle size={32} className="mx-auto mb-2 block text-danger" />
                    <p className="m-0 text-sm font-semibold text-text-strong">Falha na comunicação</p>
                    <span className="mb-3 text-xs">{erroOrdensSvo}</span>
                    <Button size="sm" variant="outline" onClick={() => void recarregarFila()}>
                      Tentar novamente
                    </Button>
                  </div>
                ) : ordensSvoPendentes.length === 0 ? (
                  <div className="flex flex-col items-center justify-center px-4 py-8 text-center text-text-muted">
                    <CheckCircle2 size={32} className="mx-auto mb-2 block text-success opacity-70" />
                    <p className="m-0 text-sm font-semibold text-text-strong">Fila limpa</p>
                    <span className="text-xs">Nenhuma ordem SVO aguardando alocação.</span>
                  </div>
                ) : (
                  <div className="-mx-5 divide-y divide-divider border-t border-divider">
                    {ordensSvoPendentes.slice(0, 4).map((o) => {
                      const confirmado = formatarDataHoraCurta(o.confirmado_em);
                      return (
                        <div
                          key={`${o.solicitacao_id}-${o.ordem_id ?? 'p'}`}
                          className="flex items-center justify-between gap-3 px-5 py-3 transition-colors hover:bg-surface-hover"
                        >
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-2">
                              <span className="text-xs font-semibold text-text-muted">
                                {o.ordem_id != null ? `Ordem #${o.ordem_id}` : `Solicitação #${o.solicitacao_id}`}
                              </span>
                              <span className="truncate text-sm font-semibold text-text">
                                {o.destino || 'Destino não informado'}
                              </span>
                            </div>
                            {confirmado && (
                              <div className="mt-0.5 text-xs text-text-muted">Confirmada: {confirmado}</div>
                            )}
                          </div>
                          {podeAlocarDaHome && <Button
                            size="sm"
                            variant="outline"
                            onClick={() => {
                              navigate('/viagens?aba=svo', {
                                state: { agendarSolicitacaoSvoId: o.solicitacao_id },
                              });
                            }}
                          >
                            Alocar
                          </Button>}
                        </div>
                      );
                    })}
                  </div>
                )}
              </Card>
            )}

            {/* Fila de Aprovação: só para quem aprova e recusa */}
            {podeAnalisar && (
            <Card className="flex flex-col p-5">
              <div className="mb-4 flex items-center justify-between gap-2">
                <h2 className="m-0 font-display text-sm font-semibold text-text sm:text-base">
                  Fila de Aprovação
                </h2>
                <button
                  type="button"
                  onClick={() => navigate('/solicitacoes')}
                  className="inline-flex shrink-0 cursor-pointer items-center gap-1 text-xs font-semibold text-primary transition-colors hover:underline"
                >
                  Ver todas <ArrowRight size={13} aria-hidden="true" />
                </button>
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
                <div className="flex flex-col">
                  {solicitacoesPendentes.length === 0 ? (
                    <p className="m-0 py-2 text-xs text-text-muted">Nenhuma solicitação aguardando aprovação.</p>
                  ) : (
                    <div className="-mx-5 overflow-x-auto">
                      <table className="w-full table-fixed border-collapse text-left">
                        <thead>
                          <tr className="border-y border-divider bg-surface-alt/60 text-[0.625rem] font-bold tracking-wider text-text-subtle uppercase">
                            <th className="w-28 py-2 pr-3 pl-5 whitespace-nowrap">Solicitação</th>
                            <th className="hidden w-32 py-2 pr-2 pl-3 md:table-cell">Solicitante</th>
                            <th className="px-2 py-2">Trajeto Solicitado</th>
                            <th className="hidden w-36 px-2 py-2 whitespace-nowrap sm:table-cell">Período Pretendido</th>
                            <th className="w-28 py-2 pr-5 pl-2 text-right whitespace-nowrap">Ação</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-divider">
                          {solicitacoesPendentes.slice(0, 4).map((s) => {
                            const criada = formatarDataHoraCurta(s.criado_em);
                            const saida = formatarDataHoraCurta(s.data_saida_desejada);
                            const retorno = formatarHoraApenas(s.data_chegada_desejada);
                            return (
                              <tr
                                key={s.id}
                                onClick={() => abrirAnalise(s)}
                                title="Clique para ver os detalhes da solicitação"
                                className="cursor-pointer transition-colors hover:bg-surface-hover/70"
                              >
                                <td className="py-2.5 pr-3 pl-5 align-middle whitespace-nowrap">
                                  <div className="font-mono text-xs font-semibold text-text-strong">#{s.id}</div>
                                  {criada && (
                                    <div className="mt-0.5 text-[0.6875rem] text-text-subtle">{criada}</div>
                                  )}
                                </td>
                                <td className="hidden py-2.5 pr-2 pl-3 align-middle md:table-cell">
                                  <div className="truncate text-xs font-medium text-text" title={s.solicitante_nome}>
                                    {s.solicitante_nome}
                                  </div>
                                  {s.unidade_nome && (
                                    <div className="mt-0.5 truncate text-[0.6875rem] text-text-muted" title={s.unidade_nome}>
                                      {s.unidade_nome}
                                    </div>
                                  )}
                                </td>
                                <td className="px-2 py-2.5 align-middle">
                                  <div className="truncate text-xs font-semibold text-text" title={s.destino}>
                                    {s.destino}
                                  </div>
                                  <div className="mt-0.5 flex items-center gap-1.5 pl-2">
                                    <CornerLeftUp
                                      size={11}
                                      className="shrink-0 text-text-subtle"
                                      aria-hidden="true"
                                    />
                                    <span className="truncate text-[0.6875rem] text-text-muted" title={s.origem}>
                                      {s.origem}
                                    </span>
                                  </div>
                                  {s.material_sensivel && (
                                    <div className="mt-0.5 pl-5 text-[0.6875rem] font-semibold text-warning">
                                      Material sensível
                                    </div>
                                  )}
                                </td>
                                <td className="hidden px-2 py-2.5 align-middle whitespace-nowrap sm:table-cell">
                                  <div className="text-xs font-semibold text-text">{saida ?? '—'}</div>
                                  <div className="mt-0.5 text-[0.6875rem] text-text-muted">
                                    {retorno ? `Retorno: ${retorno}` : 'Sem retorno previsto'}
                                  </div>
                                </td>
                                <td className="py-2.5 pr-5 pl-2 text-right align-middle whitespace-nowrap">
                                  <Button
                                    size="sm"
                                    variant="primary"
                                    className="w-24 justify-center"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      abrirAnalise(s);
                                    }}
                                  >
                                    Analisar
                                  </Button>
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  )}

                  {/* SCRUM-318: aprovadas ainda sem viagem */}
                  {podeAgendar && aguardandoAgendamento.length > 0 && (
                    <section
                      aria-labelledby="titulo-aguardando-agendamento"
                      className="mt-3 border-t border-divider pt-3"
                    >
                      <h3
                        id="titulo-aguardando-agendamento"
                        className="m-0 mb-2 text-xs font-bold tracking-wider text-text-muted uppercase"
                      >
                        Aguardando agendamento ({aguardandoAgendamento.length})
                      </h3>
                      <div className="-mx-5 overflow-x-auto">
                        <table className="w-full table-fixed border-collapse text-left">
                          <tbody className="divide-y divide-divider border-t border-divider">
                            {aguardandoAgendamento.slice(0, 4).map((s) => {
                              const criada = formatarDataHoraCurta(s.criado_em);
                              const saida = formatarDataHoraCurta(s.data_saida_desejada);
                              const retorno = formatarHoraApenas(s.data_chegada_desejada);
                              return (
                                <tr
                                  key={s.id}
                                  onClick={() => abrirAnalise(s)}
                                  title="Clique para ver os detalhes da solicitação"
                                  className="cursor-pointer transition-colors hover:bg-surface-hover/70"
                                >
                                  <td className="w-28 py-2.5 pr-3 pl-5 align-middle whitespace-nowrap">
                                    <div className="font-mono text-xs font-semibold text-text-strong">#{s.id}</div>
                                    {criada && (
                                      <div className="mt-0.5 text-[0.6875rem] text-text-subtle">{criada}</div>
                                    )}
                                  </td>
                                  <td className="hidden w-32 py-2.5 pr-2 pl-3 align-middle md:table-cell">
                                    <div className="truncate text-xs font-medium text-text" title={s.solicitante_nome}>
                                      {s.solicitante_nome}
                                    </div>
                                    {s.unidade_nome && (
                                      <div className="mt-0.5 truncate text-[0.6875rem] text-text-muted" title={s.unidade_nome}>
                                        {s.unidade_nome}
                                      </div>
                                    )}
                                  </td>
                                  <td className="px-2 py-2.5 align-middle">
                                    <div className="truncate text-xs font-semibold text-text" title={s.destino}>
                                      {s.destino}
                                    </div>
                                    <div className="mt-0.5 flex items-center gap-1.5 pl-2">
                                      <CornerLeftUp
                                        size={11}
                                        className="shrink-0 text-text-subtle"
                                        aria-hidden="true"
                                      />
                                      <span className="truncate text-[0.6875rem] text-text-muted" title={s.origem}>
                                        {s.origem}
                                      </span>
                                    </div>
                                    {s.material_sensivel && (
                                      <div className="mt-0.5 pl-5 text-[0.6875rem] font-semibold text-warning">
                                        Material sensível
                                      </div>
                                    )}
                                  </td>
                                  <td className="hidden w-36 px-2 py-2.5 align-middle whitespace-nowrap sm:table-cell">
                                    <div className="text-xs font-semibold text-text">{saida ?? '—'}</div>
                                    <div className="mt-0.5 text-[0.6875rem] text-text-muted">
                                      {retorno ? `Retorno: ${retorno}` : 'Sem retorno previsto'}
                                    </div>
                                  </td>
                                  <td className="w-28 py-2.5 pr-5 pl-2 text-right align-middle whitespace-nowrap">
                                    <Button
                                      size="sm"
                                      variant="outline"
                                      className="w-24 justify-center border-primary/50 text-primary hover:border-primary hover:bg-primary-soft"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        navigate('/solicitacoes?status=aprovadas');
                                      }}
                                      aria-label={`Agendar a solicitação #${s.id}`}
                                    >
                                      Agendar
                                    </Button>
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>
                      {aguardandoAgendamento.length > 4 && (
                        <div className="mt-1">
                          <Button variant="ghost" size="sm" onClick={() => navigate('/solicitacoes?status=aprovadas')}>
                            Ver as {aguardandoAgendamento.length} aprovadas
                          </Button>
                        </div>
                      )}
                    </section>
                  )}
                </div>
              )}

            </Card>
          )}
          </div>

          {/* Coluna Direita (~30% — Acesso Rápido em cima + Alertas e Bloqueios embaixo) */}
          <div className="flex min-w-0 flex-col gap-5">
            {atalhos.length > 0 && (
              <Card className="overflow-hidden p-0">
                <div className="border-b border-divider px-5 py-3.5">
                  <h2 className="m-0 font-display text-sm font-semibold text-text sm:text-base">
                    Acesso Rápido
                  </h2>
                </div>
                <div className="divide-y divide-divider">
                  {atalhos.map((atalho) => {
                    const Icone = atalho.icone;
                    const handleClick = () => {
                      if (atalho.id === 'solicitacoes') abrirModalRapido('solicitacao');
                      else if (atalho.id === 'abastecimento') abrirModalRapido('abastecimento');
                      else if (atalho.id === 'multas') abrirModalRapido('multa');
                      else if (atalho.id === 'manutencoes') abrirModalRapido('manutencao');
                    };
                    return (
                      <button
                        key={atalho.id}
                        type="button"
                        onClick={handleClick}
                        className="group flex w-full cursor-pointer items-center justify-between gap-3 px-4 py-2.5 text-left transition-colors hover:bg-primary-soft/80 active:bg-primary-soft"
                      >
                        <div className="flex min-w-0 items-center gap-3">
                          <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-primary-soft text-primary">
                            <Icone size={16} aria-hidden="true" />
                          </div>
                          <div className="truncate text-sm font-semibold text-text">
                            {atalho.titulo}
                          </div>
                        </div>
                        <ArrowRight
                          size={14}
                          aria-hidden="true"
                          className="shrink-0 text-text-subtle transition-transform group-hover:translate-x-0.5 group-hover:text-primary"
                        />
                      </button>
                    );
                  })}
                </div>
              </Card>
            )}

            {(() => {
              const alertasAtivos: Array<{
                id: string;
                quantidade: number;
                severidade: 'danger' | 'warning' | 'neutral';
                icone: typeof AlertTriangle;
                titulo: string;
                impacto: string;
                rota: string;
                visivelAcao: boolean;
              }> = [];

              if (metricasApi) {
                if (totalCnhImpedida > 0) {
                  alertasAtivos.push({
                    id: 'cnh-impedida',
                    quantidade: totalCnhImpedida,
                    severidade: 'danger',
                    icone: AlertTriangle,
                    titulo:
                      totalCnhImpedida === 1
                        ? '1 motorista com CNH impedida'
                        : `${totalCnhImpedida} motoristas com CNH impedida`,
                    impacto: 'Condutores bloqueados para escala',
                    rota: '/motoristas',
                    visivelAcao: pode('equipe.acessar'),
                  });
                }
                if (totalVeiculosManutencao > 0) {
                  alertasAtivos.push({
                    id: 'veiculos-manutencao',
                    quantidade: totalVeiculosManutencao,
                    severidade: 'warning',
                    icone: Truck,
                    titulo:
                      totalVeiculosManutencao === 1
                        ? '1 veículo em manutenção'
                        : `${totalVeiculosManutencao} veículos em manutenção`,
                    impacto: 'Retidos para reparo ou revisão',
                    rota: '/veiculos',
                    visivelAcao: true,
                  });
                }
                if (totalCnhAVencer > 0) {
                  alertasAtivos.push({
                    id: 'cnh-a-vencer',
                    quantidade: totalCnhAVencer,
                    severidade: 'warning',
                    icone: Clock,
                    titulo:
                      totalCnhAVencer === 1
                        ? `1 CNH vence em até ${diasAvisoCnh} dias`
                        : `${totalCnhAVencer} CNHs vencem em até ${diasAvisoCnh} dias`,
                    impacto: 'Renovação preventiva recomendada',
                    rota: '/motoristas',
                    visivelAcao: pode('equipe.acessar'),
                  });
                }
                if (totalCnhIncompleta > 0) {
                  alertasAtivos.push({
                    id: 'cnh-incompleta',
                    quantidade: totalCnhIncompleta,
                    severidade: 'neutral',
                    icone: AlertTriangle,
                    titulo:
                      totalCnhIncompleta === 1
                        ? '1 cadastro de CNH incompleto'
                        : `${totalCnhIncompleta} cadastros de CNH incompletos`,
                    impacto: 'Pendência documental no cadastro',
                    rota: '/motoristas',
                    visivelAcao: pode('equipe.acessar'),
                  });
                }
              }

              const totalSinais = alertasAtivos.reduce((acc, item) => acc + item.quantidade, 0);
              const maiorSeveridade = alertasAtivos.some((a) => a.severidade !== 'neutral')
                ? 'danger'
                : 'neutral';

              return (
                <Card className="flex flex-col p-5">
                  <div className="mb-3 flex items-start justify-between gap-2">
                    <div>
                      <h2 className="m-0 font-display text-sm font-semibold whitespace-nowrap text-text sm:text-base">
                        Alertas e Bloqueios
                      </h2>
                      <p className="mt-0.5 text-xs text-text-muted">
                        Manutenções e infrações
                      </p>
                    </div>
                    {!metricasApi ? (
                      <Badge tone="neutral">{carregando ? '…' : 'Indisponível'}</Badge>
                    ) : totalSinais === 0 ? (
                      <Badge tone="success">Regular</Badge>
                    ) : (
                      <Badge tone={maiorSeveridade}>
                        {`${totalSinais} ${totalSinais === 1 ? 'alerta' : 'alertas'}`}
                      </Badge>
                    )}
                  </div>

                  {!metricasApi ? (
                    <p className="m-0 py-2 text-xs text-text-muted">
                      {carregando ? 'Carregando…' : 'Indicador indisponível no momento.'}
                    </p>
                  ) : alertasAtivos.length === 0 ? (
                    <div className="flex items-center gap-3 py-1">
                      <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-success-bg text-success">
                        <CheckCircle2 size={17} aria-hidden="true" />
                      </span>
                      <div className="min-w-0">
                        <div className="text-xs font-semibold text-text sm:text-sm">
                          Frota e condutores regulares
                        </div>
                        <div className="mt-0.5 text-xs text-text-muted">
                          Nenhum bloqueio ou pendência ativa no momento.
                        </div>
                      </div>
                    </div>
                  ) : (
                    <div className="-mx-5 divide-y divide-divider border-t border-divider">
                      {alertasAtivos.map((alerta) => {
                        const IconeAlerta = alerta.icone;
                        return (
                          <button
                            key={alerta.id}
                            type="button"
                            disabled={!alerta.visivelAcao}
                            onClick={() => alerta.visivelAcao && navigate(alerta.rota)}
                            className={cn(
                              'group flex w-full items-center justify-between gap-3 px-5 py-3 text-left transition-colors',
                              alerta.visivelAcao
                                ? 'cursor-pointer hover:bg-danger-bg/65 active:bg-danger-bg'
                                : 'cursor-default',
                            )}
                          >
                            <div className="flex min-w-0 items-center gap-3">
                              <span
                                className={cn(
                                  'flex h-8 w-8 shrink-0 items-center justify-center rounded-lg',
                                  alerta.severidade === 'neutral'
                                    ? 'bg-surface-alt text-text-muted'
                                    : 'bg-danger-bg text-danger',
                                )}
                              >
                                <IconeAlerta size={16} aria-hidden="true" />
                              </span>
                              <div className="min-w-0">
                                <div className="truncate text-xs font-semibold text-text sm:text-sm">
                                  {alerta.titulo}
                                </div>
                                <div className="mt-0.5 truncate text-xs text-text-muted">
                                  {alerta.impacto}
                                </div>
                              </div>
                            </div>
                            {alerta.visivelAcao && (
                              <ArrowRight
                                size={14}
                                aria-hidden="true"
                                className="shrink-0 text-text-subtle transition-transform group-hover:translate-x-0.5 group-hover:text-primary"
                              />
                            )}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </Card>
              );
            })()}
          </div>
        </div>
        ) : (
          /* Layout Mobile: KPIs 2x2 (com Alertas como 4º quadrante) → Acesso Rápido 2x2 → Fila em cartões */
          <div className="flex flex-col gap-4">
            {/* Bloco 1: 4 KPIs unificados em 1 única caixa horizontal */}
            <Card className="grid grid-cols-4 divide-x divide-divider overflow-hidden p-0">
              {exibirFilaSvo ? (
                <button
                  type="button"
                  onClick={irPara('/viagens', 'viagens.acessar')}
                  className="px-2 py-3 text-center active:bg-surface-hover"
                >
                  <div className="font-display text-lg leading-none font-extrabold text-warning">
                    {exibir(totalOrdensSvoAguardando)}
                  </div>
                  <div className="mt-1 text-[0.625rem] leading-tight font-semibold text-text-muted">
                    Ordens
                    <br />
                    SVO
                  </div>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={irPara(
                    podeAgendar && totalSolicitacoesPendentes === 0 && totalAguardandoAgendamento != null && totalAguardandoAgendamento > 0
                      ? '/solicitacoes?status=aprovadas'
                      : '/solicitacoes?status=pendentes',
                    'solicitacoes.acessar',
                  )}
                  className="px-1.5 py-2.5 text-center active:bg-surface-hover"
                >
                  <div className="font-display text-lg leading-none font-extrabold text-warning">
                    {exibir(metricasApi ? totalSolicitacoesPendentes : null)}
                  </div>
                  <div className="mt-1 text-[0.625rem] leading-tight font-semibold text-text-muted">
                    Solicitações
                    <br />
                    pendentes
                  </div>
                </button>
              )}

              <button
                type="button"
                onClick={irPara('/viagens', 'viagens.acessar')}
                className="px-1.5 py-2.5 text-center active:bg-surface-hover"
              >
                <div className="font-display text-lg leading-none font-extrabold text-info">
                  {exibir(totalViagensAtivas)}
                </div>
                <div className="mt-1 text-[0.625rem] leading-tight font-semibold text-text-muted">
                  Viagens
                  <br />
                  ativas
                </div>
              </button>

              <button
                type="button"
                onClick={irPara('/veiculos', 'veiculos.detalhes')}
                className="px-1.5 py-2.5 text-center active:bg-surface-hover"
              >
                <div className="font-display text-lg leading-none font-extrabold text-success">
                  {exibir(veiculosDisponiveis)}
                </div>
                <div className="mt-1 text-[0.625rem] leading-tight font-semibold text-text-muted">
                  Veículos
                  <br />
                  livres
                </div>
              </button>

              {(() => {
                const totalSinais =
                  totalCnhImpedida + totalVeiculosManutencao + totalCnhAVencer + totalCnhIncompleta;
                const temAlerta = metricasApi && totalSinais > 0;
                const destinoAlerta =
                  (totalCnhImpedida > 0 || totalCnhAVencer > 0 || totalCnhIncompleta > 0) &&
                  pode('equipe.acessar')
                    ? irPara('/motoristas', 'equipe.acessar')
                    : irPara('/veiculos', 'veiculos.detalhes');
                return (
                  <button
                    type="button"
                    onClick={destinoAlerta}
                    className={cn(
                      'px-1.5 py-2.5 text-center active:bg-surface-hover',
                      temAlerta && 'bg-danger-soft/50',
                    )}
                  >
                    <div
                      className={cn(
                        'font-display text-lg leading-none font-extrabold',
                        temAlerta ? 'text-danger' : 'text-success',
                      )}
                    >
                      {exibir(metricasApi ? totalSinais : null)}
                    </div>
                    <div
                      className={cn(
                        'mt-1 text-[0.625rem] leading-tight font-semibold',
                        temAlerta ? 'text-danger' : 'text-text-muted',
                      )}
                    >
                      {!metricasApi ? (
                        <>
                          Alertas
                          <br />
                          ativos
                        </>
                      ) : totalSinais === 0 ? (
                        <>
                          Sem
                          <br />
                          alertas
                        </>
                      ) : totalSinais === 1 ? (
                        <>
                          Alerta
                          <br />
                          ativo
                        </>
                      ) : (
                        <>
                          Alertas
                          <br />
                          ativos
                        </>
                      )}
                    </div>
                  </button>
                );
              })()}
            </Card>

            {/* Acesso Rápido 2x2 compacto */}
            {atalhos.length > 0 && (
              <div className="grid grid-cols-2 gap-2">
                {atalhos.map((atalho) => {
                  const Icone = atalho.icone;
                  const handleClick = () => {
                    if (atalho.id === 'solicitacoes') abrirModalRapido('solicitacao');
                    else if (atalho.id === 'abastecimento') abrirModalRapido('abastecimento');
                    else if (atalho.id === 'multas') abrirModalRapido('multa');
                    else if (atalho.id === 'manutencoes') abrirModalRapido('manutencao');
                  };
                  return (
                    <button
                      key={atalho.id}
                      type="button"
                      onClick={handleClick}
                      className="flex min-w-0 cursor-pointer items-center gap-2.5 rounded-xl border border-border bg-surface px-3 py-2.5 text-left shadow-xs active:bg-surface-hover"
                    >
                      <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-primary-soft text-primary">
                        <Icone size={15} aria-hidden="true" />
                      </span>
                      <span className="truncate text-xs font-semibold text-text">
                        {atalho.titulo}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}

            {/* Fila de Ordens SVO em cartões mobile */}
            {exibirFilaSvo && (
              <Card className="p-4">
                <div className="mb-3 flex items-center justify-between gap-2">
                  <h2 className="m-0 font-display text-sm font-semibold text-text">
                    Fila de Ordens SVO
                  </h2>
                  {podeAcessarOperacaoSvo && <button
                    type="button"
                    onClick={() => navigate('/viagens?aba=svo')}
                    className="inline-flex shrink-0 items-center gap-1 text-xs font-semibold text-primary"
                  >
                    Ver todas <ArrowRight size={13} aria-hidden="true" />
                  </button>}
                </div>

                {carregando || carregandoFila ? (
                  <p className="m-0 py-4 text-center text-xs text-text-muted">Carregando ordens SVO...</p>
                ) : erroOrdensSvo ? (
                  <div className="flex flex-col items-center gap-2 py-4 text-center text-xs text-text-muted">
                    <span>{erroOrdensSvo}</span>
                    <Button size="sm" variant="outline" onClick={() => void recarregarFila()}>
                      Tentar novamente
                    </Button>
                  </div>
                ) : ordensSvoPendentes.length === 0 ? (
                  <div className="flex items-center gap-2.5 py-2">
                    <CheckCircle2 size={18} className="shrink-0 text-success" />
                    <span className="text-xs font-medium text-text-muted">
                      Fila limpa — nenhuma ordem SVO aguardando alocação.
                    </span>
                  </div>
                ) : (
                  <div className="-mx-4 divide-y divide-divider border-t border-divider">
                    {ordensSvoPendentes.slice(0, 4).map((o) => {
                      const confirmado = formatarDataHoraCurta(o.confirmado_em);
                      return (
                        <div
                          key={`${o.solicitacao_id}-${o.ordem_id ?? 'p'}`}
                          className="px-4 py-3"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-xs font-bold text-text-muted">
                              {o.ordem_id != null ? `Ordem #${o.ordem_id}` : `Solicitação #${o.solicitacao_id}`}
                            </span>
                            {confirmado && <span className="text-xs text-text-muted">{confirmado}</span>}
                          </div>
                          <div className="mt-1 truncate text-sm font-semibold text-text">
                            {o.destino || 'Destino não informado'}
                          </div>
                          {podeAlocarDaHome && <div className="mt-2.5">
                            <Button
                              size="sm"
                              variant="outline"
                              className="h-9 w-full justify-center"
                              onClick={() => navigate('/viagens?aba=svo', {
                                state: { agendarSolicitacaoSvoId: o.solicitacao_id },
                              })}
                            >
                              Alocar
                            </Button>
                          </div>}
                        </div>
                      );
                    })}
                  </div>
                )}
              </Card>
            )}

            {/* Fila de Aprovação em cartões mobile */}
            {podeAnalisar && (
              <Card className="p-4">
                <div className="mb-3 flex items-center justify-between gap-2">
                  <h2 className="m-0 font-display text-sm font-semibold text-text">
                    Fila de Aprovação
                  </h2>
                  <button
                    type="button"
                    onClick={() => navigate('/solicitacoes')}
                    className="inline-flex shrink-0 items-center gap-1 text-xs font-semibold text-primary"
                  >
                    Ver todas <ArrowRight size={13} aria-hidden="true" />
                  </button>
                </div>

                {carregando || carregandoFila ? (
                  <p className="m-0 py-4 text-center text-xs text-text-muted">Carregando solicitações...</p>
                ) : erroSolicitacoes ? (
                  <div className="flex flex-col items-center gap-2 py-4 text-center text-xs text-text-muted">
                    <span>{erroSolicitacoes}</span>
                    <Button size="sm" variant="outline" onClick={recarregarFila}>
                      Tentar novamente
                    </Button>
                  </div>
                ) : filaVazia ? (
                  <div className="flex items-center gap-2.5 py-2">
                    <CheckCircle2 size={18} className="shrink-0 text-success" />
                    <span className="text-xs font-medium text-text-muted">
                      Fila limpa — nenhuma solicitação pendente.
                    </span>
                  </div>
                ) : (
                  <div className="-mx-4 divide-y divide-divider border-t border-divider">
                    {solicitacoesPendentes.slice(0, 4).map((s) => {
                      const saida = formatarDataHoraCurta(s.data_saida_desejada);
                      return (
                        <div
                          key={s.id}
                          onClick={() => abrirAnalise(s)}
                          className="cursor-pointer px-4 py-3 active:bg-surface-hover/80"
                        >
                          <div className="flex items-center justify-between gap-2 text-xs">
                            <span className="font-mono font-semibold text-text-subtle">#{s.id}</span>
                            {saida && <span className="font-semibold text-text-strong">{saida}</span>}
                          </div>
                          <div className="mt-1 text-sm leading-snug font-bold text-text">{s.destino}</div>
                          <div className="mt-0.5 truncate text-xs text-text-muted">
                            De: {s.origem} · {s.solicitante_nome}
                          </div>
                          <div className="mt-2.5" onClick={(e) => e.stopPropagation()}>
                            <Button
                              size="sm"
                              variant="primary"
                              className="h-9 w-full justify-center"
                              onClick={() => abrirAnalise(s)}
                            >
                              Analisar
                            </Button>
                          </div>
                        </div>
                      );
                    })}

                    {podeAgendar &&
                      aguardandoAgendamento.slice(0, 4).map((s) => {
                        const saida = formatarDataHoraCurta(s.data_saida_desejada);
                        return (
                          <div
                            key={`aprov-${s.id}`}
                            onClick={() => abrirAnalise(s)}
                            className="cursor-pointer px-4 py-3 active:bg-surface-hover/80"
                          >
                            <div className="flex items-center justify-between gap-2 text-xs">
                              <span className="inline-flex items-center gap-1.5">
                                <span className="font-mono font-semibold text-text-subtle">#{s.id}</span>
                                <Badge tone="success">Aprovada</Badge>
                              </span>
                              {saida && <span className="font-semibold text-text-strong">{saida}</span>}
                            </div>
                            <div className="mt-1 text-sm leading-snug font-bold text-text">{s.destino}</div>
                            <div className="mt-0.5 truncate text-xs text-text-muted">
                              De: {s.origem} · {s.solicitante_nome}
                            </div>
                            <div className="mt-2.5" onClick={(e) => e.stopPropagation()}>
                              <Button
                                size="sm"
                                variant="outline"
                                className="h-9 w-full justify-center border-primary/50 text-primary hover:bg-primary-soft"
                                onClick={() => navigate('/solicitacoes?status=aprovadas')}
                                aria-label={`Agendar a solicitação #${s.id}`}
                              >
                                Agendar
                              </Button>
                            </div>
                          </div>
                        );
                      })}
                  </div>
                )}
              </Card>
            )}
          </div>
        )
      ) : (
        atalhos.length > 0 && (
          <div className="flex flex-col">
            <div className="mb-3 text-xs font-bold tracking-wider text-text-muted uppercase">
              Ações Rápidas
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
              {atalhos.map((atalho) => {
                const Icone = atalho.icone;
                const handleClick = () => {
                  if (atalho.id === 'solicitacoes') abrirModalRapido('solicitacao');
                  else if (atalho.id === 'abastecimento') abrirModalRapido('abastecimento');
                  else if (atalho.id === 'multas') abrirModalRapido('multa');
                  else if (atalho.id === 'manutencoes') abrirModalRapido('manutencao');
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
                    <div className="truncate text-sm font-semibold text-text">
                      {atalho.titulo}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        )
      )}

      {/* Drawer de Análise e Detalhes da Solicitação */}
      <ModalAnaliseSolicitacao
        solicitacao={
          solicitacaoEmAnalise
            ? [...solicitacoesPendentes, ...aguardandoAgendamento].find(
                (s) => s.id === solicitacaoEmAnalise.id,
              ) ?? null
            : null
        }
        idSessao={solicitacaoEmAnalise ? sequenciaSessaoAnaliseRef.current : null}
        contextoSessao={contextoOperacao}
        onClose={(idSessao) => {
          if (idSessao === sequenciaSessaoAnaliseRef.current) {
            setSolicitacaoEmAnalise(null);
          }
        }}
        podeDecidir={podeAnalisar}
        onAprovar={async (id) => {
          const contexto = contextoOperacao;
          const idSessao = sequenciaSessaoAnaliseRef.current;
          try {
            await solicitacoesApi.aprovar(id);
          } catch (err) {
            if (contextoOperacaoRef.current === contexto) void carregarDados();
            throw err;
          }
          if (contextoOperacaoRef.current !== contexto) return;
          if (idSessao === sequenciaSessaoAnaliseRef.current) {
            setSolicitacaoEmAnalise(null);
          }
          exibirFeedback(`Solicitação #${id} aprovada com sucesso! Liberada para agendamento.`);
          void carregarDados();
        }}
        onRecusar={async (id, motivo) => {
          const contexto = contextoOperacao;
          const idSessao = sequenciaSessaoAnaliseRef.current;
          try {
            await solicitacoesApi.recusar(id, motivo);
          } catch (err) {
            if (contextoOperacaoRef.current === contexto) void carregarDados();
            throw err;
          }
          if (contextoOperacaoRef.current !== contexto) return;
          if (idSessao === sequenciaSessaoAnaliseRef.current) {
            setSolicitacaoEmAnalise(null);
          }
          exibirFeedback(`Solicitação #${id} foi recusada.`);
          void carregarDados();
        }}
        onAgendar={
          podeAgendar
            ? (s) => {
                setSolicitacaoEmAnalise(null);
                navigate('/viagens', { state: { solicitacaoId: s.id } });
              }
            : undefined
        }
        onRoteiroRevisado={() => void carregarDados()}
      />

      {/* Modal Reutilizado de Nova Solicitação */}
      {modalNovaSolicitacaoAberto && podeCriarSolicitacao && (
        <ModalNovaSolicitacao
          onClose={() => fecharModalRapido('solicitacao', aberturasModalRapido.solicitacao)}
          onSalvar={handleSalvarNovaSolicitacao}
        />
      )}

      {/* Modal Reutilizado de Registrar Abastecimento */}
      {modalAbastecimentoAberto && podeRegistrarAbastecimento && (
        <ModalAbastecimento
          onClose={() => fecharModalRapido('abastecimento', aberturasModalRapido.abastecimento)}
          filtrarVeiculo={filtrarVeiculoAbastecimento}
          onSalvar={async (novo: NovoAbastecimentoInput) => {
            const contexto = contextoOperacao;
            const criado = await abastecimentosApi.criar({
              veiculo_id: novo.veiculo_id,
              motorista_id: novo.motorista_id,
              data_abastecimento: novo.data_abastecimento,
              quilometragem: novo.quilometragem,
              litros: novo.litros,
              valor_total: novo.valor_total,
              posto_combustivel: novo.posto_combustivel || 'Posto Credenciado',
            });
            if (!contextoEstaAtivo(contexto)) return;
            exibirFeedback(
              `Abastecimento ABS-${String(criado.id).padStart(4, '0')} registrado com sucesso!`,
            );
            void carregarDados();
          }}
        />
      )}

      {/* Modal Reutilizado de Registrar Multa */}
      {modalMultaAberto && podeCriarMulta && (
        <ModalMulta
          onClose={() => fecharModalRapido('multa', aberturasModalRapido.multa)}
          filtrarVeiculo={filtrarVeiculoMulta}
          onSalvar={async (dados: NovaMultaInput) => {
            const contexto = contextoOperacao;
            const salva = await multasApi.criar(dados);
            if (!contextoEstaAtivo(contexto)) return salva;
            exibirFeedback(`Multa #${salva.id} registrada com sucesso!`);
            void carregarDados();
            return salva;
          }}
        />
      )}

      {/* Modal Reutilizado de Nova Manutenção */}
      {modalManutencaoAberto && podeCriarManutencao && (
        <ModalNovaManutencao
          onClose={() => fecharModalRapido('manutencao', aberturasModalRapido.manutencao)}
          filtrarVeiculo={filtrarVeiculoManutencao}
          onSalvo={(criada) => {
            if (!contextoEstaAtivo(contextoOperacao)) return;
            exibirFeedback(`Manutenção #${criada.id} registrada com sucesso!`);
            void carregarDados();
          }}
        />
      )}
    </div>
  );
}
