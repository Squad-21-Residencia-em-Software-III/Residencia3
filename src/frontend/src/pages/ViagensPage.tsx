import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useLocation, useSearchParams } from 'react-router-dom';
import { CalendarClock, ChevronRight, Filter, Flag, MapPin, Play, ShieldAlert, X } from 'lucide-react';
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
  SeletorOperacao,
  SortableHeader,
  Table,
  TableFilterCollapse,
  TableToolbar,
  type BadgeTone,
  type SortDirection,
} from '../components/ui';
import { BotaoExportarRelatorio } from '../components/relatorios/BotaoExportarRelatorio';
import { ApiError, mensagemDeErro } from '../services/api/http';
import { recursoAtivo } from '../config/recursosBackend';
import { useFilaOfflineOpcional } from '../contexts/FilaOfflineContext';
import { evidenciasOdometroApi } from '../services/api/evidenciasOdometroApi';
import { motoristasApi } from '../services/api/motoristasApi';
import { solicitacoesApi } from '../services/api/solicitacoesApi';
import { veiculosApi } from '../services/api/veiculosApi';
import { viagensApi } from '../services/api/viagensApi';
import type { Motorista } from '../types/motorista';
import type { SolicitacaoViagem } from '../types/solicitacao';
import type { Veiculo } from '../types/veiculo';
import {
  chaveViagem,
  rotuloStatusViagem,
  viagemEmCurso,
  type NovaViagemInput,
  type OrdemPendenteSvo,
  type StatusViagem,
  type TipoOperacaoViagem,
  type Viagem,
} from '../types/viagem';
import { useAbaOperacao, useFiltrosPorOperacao } from '../utils/abaOperacao';
import { useMediaQuery } from '../hooks/useMediaQuery';
import { cn } from '../utils/cn';
import { DrawerDetalhesViagem } from './viagens/DrawerDetalhesViagem';
import { MenuAcoesViagem, type ItemMenuAcao } from './viagens/MenuAcoesViagem';
import { useMarcarReferenciaLida } from '../contexts/NotificacoesContext';
import { ModalFinalizarViagem } from './viagens/ModalFinalizarViagem';
import { ModalAgendarColetaSvo } from './viagens/ModalAgendarColetaSvo';
import { ModalChegadaLocalSvo } from './viagens/ModalChegadaLocalSvo';
import { ModalIniciarViagem } from './viagens/ModalIniciarViagem';
import type { EntradaMarcoGps } from '../services/api/marcoGpsApi';
import { ModalExcecoesOdometro } from './viagens/ModalExcecoesOdometro';
import { ModalEvidenciasOdometro } from './viagens/ModalEvidenciasOdometro';
import { ModalNovaViagem } from './viagens/ModalNovaViagem';
import {
  ModalReprogramarAdministrativa,
  podeReprogramarAdministrativa,
} from './viagens/ModalReprogramarAdministrativa';
import { useRegistrarChegada } from './viagens/useRegistrarChegada';
import { reconciliarOperacaoGps } from './viagens/reconciliarOperacaoGps';
import { usePermissao } from '../utils/permissoes';
import { useAuth } from '../contexts/AuthContext';

type ColunaOrdenavelViagem =
  | 'id'
  | 'operacao'
  | 'trajeto'
  | 'horarios'
  | 'motorista'
  | 'veiculo'
  | 'odometro'
  | 'status';

type OrdenacaoViagens = { coluna: ColunaOrdenavelViagem; direcao: SortDirection };

// Cada aba lista um só tipo de operação, com ids de uma mesma sequência: ordenar pelo id é
// ordenar pela criação. Padrão: as viagens mais recentes primeiro.
const ORDENACAO_PADRAO_VIAGENS: OrdenacaoViagens = { coluna: 'id', direcao: 'desc' };

function instante(iso?: string | null): number | null {
  if (!iso) return null;
  const t = new Date(iso).getTime();
  return isNaN(t) ? null : t;
}

function textoOrdenacao(valor?: string | null): string | null {
  return valor?.trim() || null;
}

function compararTexto(a?: string | null, b?: string | null, sinal = 1): number {
  const valorA = textoOrdenacao(a);
  const valorB = textoOrdenacao(b);
  if (valorA === null || valorB === null) {
    if (valorA === valorB) return 0;
    return valorA === null ? 1 : -1;
  }
  return (
    sinal * valorA.localeCompare(valorB, 'pt-BR', { sensitivity: 'base', numeric: true })
  );
}

function normalizarValorOrdenacao(valor: string | number | null): string | number | null {
  if (typeof valor === 'string') return textoOrdenacao(valor);
  if (typeof valor === 'number') return Number.isFinite(valor) ? valor : null;
  return null;
}

function compararValores(a: string | number | null, b: string | number | null, sinal: number): number {
  const valorA = normalizarValorOrdenacao(a);
  const valorB = normalizarValorOrdenacao(b);
  if (typeof valorA === 'string' && typeof valorB === 'string') {
    return compararTexto(valorA, valorB, sinal);
  }
  if (valorA === null || valorB === null) {
    if (valorA === valorB) return 0;
    return valorA === null ? 1 : -1;
  }
  return sinal * (valorA < valorB ? -1 : valorA > valorB ? 1 : 0);
}

/** Valor que cada coluna ordena: o mesmo dado que a célula exibe. */
const VALOR_ORDENACAO_VIAGEM: Record<
  Exclude<ColunaOrdenavelViagem, 'trajeto' | 'veiculo'>,
  (v: Viagem) => string | number | null
> = {
  id: (v) => v.id,
  operacao: (v) => (v.tipo_operacao === 'ADMINISTRATIVA' ? 'Frota' : 'SVO'),
  // Agendada mostra a partida prevista; as demais, a saída efetiva
  horarios: (v) =>
    v.status === 'AGENDADA'
      ? instante(v.inicio_previsto ?? v.data_hora_efetiva_saida)
      : instante(v.data_hora_efetiva_saida),
  motorista: (v) => v.motorista_nome ?? null,
  // Km rodados quando a viagem terminou; senão, o odômetro inicial
  odometro: (v) =>
    v.km_final != null && v.km_inicial != null ? v.km_final - v.km_inicial : v.km_inicial,
  status: (v) => rotuloStatusViagem(v),
};

function ordenarViagens(lista: Viagem[], { coluna, direcao }: OrdenacaoViagens): Viagem[] {
  const sinal = direcao === 'asc' ? 1 : -1;
  return [...lista].sort((a, b) => {
    let diferenca: number;
    if (coluna === 'trajeto') {
      diferenca = compararTexto(a.origem, b.origem, sinal) || compararTexto(a.destino, b.destino, sinal);
    } else if (coluna === 'veiculo') {
      diferenca =
        compararTexto(a.veiculo_modelo, b.veiculo_modelo, sinal) ||
        compararTexto(a.veiculo_placa, b.veiculo_placa, sinal);
    } else {
      const valor = VALOR_ORDENACAO_VIAGEM[coluna];
      diferenca = compararValores(valor(a), valor(b), sinal);
    }
    if (diferenca !== 0) return diferenca;
    // Empate: a mais recente primeiro
    return b.id - a.id;
  });
}

// EM_CURSO (só SVO): a caminho ou no local, o mesmo recorte do indicador "Em Andamento"
type FiltroStatusViagem =
  'TODOS' | 'AGENDADA' | 'EM_ANDAMENTO' | 'EM_CURSO' | 'NO_LOCAL' | 'CONCLUIDA' | 'CANCELADA';

interface FiltrosViagens {
  status: FiltroStatusViagem;
  motorista: string;
  veiculo: string;
  busca: string;
  abertos: boolean;
}

const FILTROS_INICIAIS: FiltrosViagens = {
  status: 'TODOS',
  motorista: 'TODOS',
  veiculo: 'TODOS',
  busca: '',
  abertos: false,
};

interface DadosNovaViagem {
  veiculos: Veiculo[];
  motoristas: Motorista[];
  solicitacoes: SolicitacaoViagem[];
  expiradasNaSessao: number[];
  erroSolicitacoes: string | null;
}

interface DadosAgendarColeta {
  ordem: OrdemPendenteSvo;
  veiculos: Veiculo[];
  motoristas: Motorista[];
}

const TEXTOS_OPERACAO: Record<
  TipoOperacaoViagem,
  { total: string; titulo: string; registro: string; vazio: string; carregando: string }
> = {
  ADMINISTRATIVA: {
    total: 'Total de Viagens',
    titulo: 'Viagens administrativas',
    registro: 'viagens registradas',
    vazio: 'Nenhuma viagem encontrada com os filtros selecionados.',
    carregando: 'Carregando viagens...',
  },
  SVO: {
    total: 'Total de Coletas',
    titulo: 'Coletas SVO',
    registro: 'coletas registradas',
    vazio: 'Nenhuma coleta encontrada com os filtros selecionados.',
    carregando: 'Carregando coletas...',
  },
};

function obterBadgeToneStatus(status: StatusViagem): BadgeTone {
  switch (status) {
    case 'EM_ANDAMENTO':
      return 'info';
    case 'NO_LOCAL':
      return 'warning';
    case 'AGENDADA':
      return 'purple';
    case 'CONCLUIDA':
      return 'success';
    case 'CANCELADA':
    default:
      return 'neutral';
  }
}

function formatarDataHora(isoString?: string | null): string {
  if (!isoString) return '—';
  const data = new Date(isoString);
  const dia = String(data.getDate()).padStart(2, '0');
  const mes = String(data.getMonth() + 1).padStart(2, '0');
  const horas = String(data.getHours()).padStart(2, '0');
  const minutos = String(data.getMinutes()).padStart(2, '0');
  return `${dia}/${mes} ${horas}:${minutos}`;
}

function limitarTexto(texto: string | null, maximo = 28): string {
  if (!texto) return '—';
  return texto.length > maximo ? `${texto.slice(0, maximo)}...` : texto;
}

/**
 * Viagens com a alternância Administrativo/SVO (SCRUM-171). Cada aba tem lista, indicadores e
 * filtros próprios: Administrativo mostra viagens da frota institucional; SVO mostra as coletas e
 * as ordens aguardando agendamento.
 */
export default function ViagensPage() {
  const { usuario, geracaoSessao } = useAuth();
  const chaveSessao = `${geracaoSessao ?? 'anonima'}:${usuario?.id ?? ''}:${usuario?.perfil ?? ''}`;
  return <ViagensPageInterna key={chaveSessao} />;
}

function ViagensPageInterna() {
  const { carregando: carregandoSessao, carregandoAutorizacao } = useAuth();
  const { pode, abasDeViagens } = usePermissao();
  const abas = abasDeViagens();
  const { ativa, mudar } = useAbaOperacao(abas, { priorizarAdministrativaComAlvo: true });
  const { filtros, atualizarFiltros } = useFiltrosPorOperacao(ativa, FILTROS_INICIAIS);
  const [filaExcecoesAberta, setFilaExcecoesAberta] = useState(false);
  const [exibirPendencias, setExibirPendencias] = useState(false);
  const [totalPendencias, setTotalPendencias] = useState<string | null>(null);

  if (!ativa) return null;

  // O Gestor SVO só acompanha, no Administrativo, as viagens que ele mesmo pediu (SCRUM-179)
  const somenteProprias =
    ativa === 'ADMINISTRATIVA' &&
    !pode('viagens.operacaoAdministrativa') &&
    pode('viagens.acompanharProprias');

  const temPendencias = !somenteProprias && exibirPendencias && totalPendencias !== null && totalPendencias !== '0';
  const mostrarBarraTopo = abas.length > 1 || temPendencias;

  return (
    <div className="grid w-full min-w-0 gap-5">
      {mostrarBarraTopo && (
        <div className="flex flex-col items-center gap-3 sm:flex-row sm:flex-wrap sm:justify-between">
          <SeletorOperacao
            operacoes={abas}
            ativa={ativa}
            onChange={(nova) => {
              setFilaExcecoesAberta(false);
              mudar(nova);
            }}
          />
          {temPendencias && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setFilaExcecoesAberta(true)}
              className="mb-2 w-full justify-between !border-warning/35 !bg-warning-bg !text-warning hover:!border-warning/60 hover:!bg-warning-bg/85 sm:mb-0 sm:ml-auto sm:w-auto sm:justify-center"
            >
              <span className="inline-flex items-center gap-1.5">
                <ShieldAlert size={14} aria-hidden="true" />
                Pendências operacionais ({totalPendencias})
              </span>
              <ChevronRight size={14} className="sm:hidden" aria-hidden="true" />
            </Button>
          )}
        </div>
      )}
      <div key={ativa} className="animate-tab-fade">
        <PainelViagens
          operacao={ativa}
          temAcessoAdministrativo={abas.includes('ADMINISTRATIVA')}
          autenticacaoPronta={!carregandoSessao && !carregandoAutorizacao}
          somenteProprias={somenteProprias}
          filtros={filtros}
          atualizarFiltros={atualizarFiltros}
          filaExcecoesAberta={filaExcecoesAberta}
          onFecharExcecoes={() => setFilaExcecoesAberta(false)}
          onDisponibilidadeExcecoes={setExibirPendencias}
          onTotalPendencias={setTotalPendencias}
        />
      </div>
    </div>
  );
}

interface PainelViagensProps {
  operacao: TipoOperacaoViagem;
  temAcessoAdministrativo: boolean;
  autenticacaoPronta: boolean;
  /** Só as viagens pedidas pelo próprio usuário, sem ações de gestão. */
  somenteProprias: boolean;
  filtros: FiltrosViagens;
  atualizarFiltros: (parcial: Partial<FiltrosViagens>) => void;
  filaExcecoesAberta: boolean;
  onFecharExcecoes: () => void;
  onDisponibilidadeExcecoes: (disponivel: boolean) => void;
  onTotalPendencias: (total: string | null) => void;
}

function PainelViagens({
  operacao,
  temAcessoAdministrativo,
  autenticacaoPronta,
  somenteProprias,
  filtros,
  atualizarFiltros,
  filaExcecoesAberta,
  onFecharExcecoes,
  onDisponibilidadeExcecoes,
  onTotalPendencias,
}: PainelViagensProps) {
  const location = useLocation();
  const telaLarga = useMediaQuery('(min-width: 48rem)', true);
  const { pode, podeNaFrota, temCapacidade } = usePermissao();
  const { usuario, geracaoSessao, versaoSessao, autorizacao: autorizacaoEfetiva } = useAuth();
  const isSvo = operacao === 'SVO';
  // Fotos do odômetro (SCRUM-203): cada gestor só na própria operação; o Administrador nas duas
  const podeConsultarOdometro =
    !somenteProprias &&
    podeNaFrota('evidenciasOdometro.ver', operacao);
  const [configuracaoOdometro, setConfiguracaoOdometro] = useState<Awaited<
    ReturnType<typeof evidenciasOdometroApi.configuracao>
  > | null>(null);
  const podeVerFotos = podeConsultarOdometro && configuracaoOdometro?.fotos_disponiveis;
  const podeDecidirExcecoes = Boolean(podeConsultarOdometro && configuracaoOdometro?.excecoes_disponiveis);
  useEffect(() => {
    onDisponibilidadeExcecoes(podeDecidirExcecoes);
  }, [podeDecidirExcecoes, onDisponibilidadeExcecoes]);

  useEffect(() => {
    if (!podeDecidirExcecoes || filaExcecoesAberta) return;
    let ativo = true;
    evidenciasOdometroApi
      .listarExcecoes(operacao, 1)
      .then((res) => {
        if (ativo && Array.isArray(res?.dados)) {
          onTotalPendencias(res.tem_mais ? `${res.dados.length}+` : String(res.dados.length));
        }
      })
      .catch(() => {
        if (ativo) onTotalPendencias(null);
      });
    return () => {
      ativo = false;
    };
  }, [podeDecidirExcecoes, operacao, filaExcecoesAberta, onTotalPendencias]);

  useEffect(() => {
    if (!podeConsultarOdometro) return;
    let ativo = true;
    evidenciasOdometroApi.configuracao().then(
      (dados) => {
        if (ativo) setConfiguracaoOdometro(dados);
      },
      () => {
        if (ativo) setConfiguracaoOdometro(null);
      },
    );
    return () => {
      ativo = false;
    };
  }, [podeConsultarOdometro]);
  const textos = TEXTOS_OPERACAO[operacao];
  // Agendar viagem administrativa (Admin e Gestor de Frota); alocar coleta SVO (Admin e Gestor SVO)
  const podeAgendar = !isSvo && !somenteProprias && pode('viagens.agendar');
  const podeConsultarPendentesSvo = isSvo && (autorizacaoEfetiva !== undefined
    ? temCapacidade('coletas_svo.consultar_pendentes')
    : pode('viagens.alocarSvo'));
  const podeAlocarSvo = isSvo && pode('viagens.alocarSvo') && podeConsultarPendentesSvo;
  const contextoFilaSvo = JSON.stringify([
    location.key,
    geracaoSessao,
    versaoSessao,
    usuario?.id,
    autorizacaoEfetiva?.versao_autorizacao,
    autorizacaoEfetiva?.classe.versao_permissoes,
    podeConsultarPendentesSvo,
    podeAlocarSvo,
  ]);
  const contextoFilaSvoRef = useRef(contextoFilaSvo);
  contextoFilaSvoRef.current = contextoFilaSvo;
  const idConsultaPendentesRef = useRef(0);
  const podeCancelar = !somenteProprias && pode('viagens.cancelar');
  // Motoristas registram saída e retorno das próprias viagens (a API só lista as deles). Na SVO,
  // só o Motorista SVO executa; gestores e Administrador acompanham sem as ações operacionais.
  const podeExecutar =
    !somenteProprias && (isSvo ? pode('viagens.executarSvo') : pode('viagens.executar'));
  const podeRegistrarChegada = isSvo && podeExecutar;
  const [viagens, setViagens] = useState<Viagem[]>([]);
  const [carregando, setCarregando] = useState(true);
  const [erroCarga, setErroCarga] = useState<string | null>(null);
  const {
    status: filtroStatus,
    motorista: filtroMotorista,
    veiculo: filtroVeiculo,
    busca,
    abertos: filtrosAbertos,
  } = filtros;

  const [modalNovaAberto, setModalNovaAberto] = useState(false);
  const [dadosNovaViagem, setDadosNovaViagem] = useState<DadosNovaViagem | null>(null);

  // Ordens SVO aguardando agendamento (só para quem aloca coletas)
  const [pendentes, setPendentes] = useState<OrdemPendenteSvo[]>([]);
  const [carregandoPendentes, setCarregandoPendentes] = useState(podeConsultarPendentesSvo);
  const [erroPendentes, setErroPendentes] = useState<string | null>(null);
  const [ordemAgendar, setOrdemAgendar] = useState<OrdemPendenteSvo | null>(null);
  const [viagemReprogramar, setViagemReprogramar] = useState<Viagem | null>(null);
  const [administrativaReprogramar, setAdministrativaReprogramar] = useState<Viagem | null>(null);
  const [alertasSvo, setAlertasSvo] = useState<
    Awaited<ReturnType<typeof viagensApi.listarAlertasSvo>>
  >([]);
  const [erroAlertas, setErroAlertas] = useState<string | null>(null);
  const [dadosAgendarColeta, setDadosAgendarColeta] = useState<DadosAgendarColeta | null>(null);

  useEffect(() => {
    if (location.state?.solicitacaoId && podeAgendar) {
      setModalNovaAberto(true);
    }
  }, [location.state, podeAgendar]);
  const [chaveDetalhes, setChaveDetalhes] = useState<string | null>(null);
  const [searchParams, setSearchParams] = useSearchParams();
  const deepLinkProcessadoRef = useRef<string | null>(null);
  const cargaViagensRef = useRef(0);
  const viagemDetalhes = viagens.find((v) => chaveViagem(v) === chaveDetalhes) ?? null;
  useMarcarReferenciaLida(
    viagemDetalhes ? (viagemDetalhes.tipo_operacao === 'SVO' ? 'ORDEM_SVO' : 'VIAGEM_FROTA') : null,
    viagemDetalhes?.id,
  );
  const [viagemIniciar, setViagemIniciar] = useState<Viagem | null>(null);
  const [viagemFinalizar, setViagemFinalizar] = useState<Viagem | null>(null);
  const [viagemChegada, setViagemChegada] = useState<Viagem | null>(null);
  const [viagemFotos, setViagemFotos] = useState<Viagem | null>(null);
  const [viagemCancelar, setViagemCancelar] = useState<Viagem | null>(null);
  const [cancelandoViagem, setCancelandoViagem] = useState(false);
  const [mensagemSucesso, setMensagemSucesso] = useState<string | null>(null);
  const [mensagemErro, setMensagemErro] = useState<string | null>(null);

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

  useEffect(() => {
    const temAlvo = searchParams.has('viagem') || searchParams.has('solicitacao');
    if (!temAlvo) {
      deepLinkProcessadoRef.current = null;
      return;
    }

    const viagemParam = searchParams.get('viagem');
    const solicitacaoParam = searchParams.get('solicitacao');
    const chaveAlvo = JSON.stringify([viagemParam, solicitacaoParam]);
    if (deepLinkProcessadoRef.current === chaveAlvo) return;
    if (!autenticacaoPronta) return;

    const consumirAlvo = () => {
      deepLinkProcessadoRef.current = chaveAlvo;
      const proximos = new URLSearchParams(searchParams);
      proximos.delete('viagem');
      proximos.delete('solicitacao');
      setSearchParams(proximos, { replace: true });
    };

    if (!temAcessoAdministrativo) {
      exibirFeedback('Viagem indisponível para consulta.', true);
      consumirAlvo();
      return;
    }
    // O hook primeiro normaliza a aba; só então consumimos o alvo, evitando duas navegações concorrentes.
    if (operacao !== 'ADMINISTRATIVA' || searchParams.get('aba') !== 'administrativo') return;
    if (carregando || erroCarga) return;

    const parseIdPositivo = (raw: string | null): number | null => {
      if (raw === null) return null;
      if (!/^\d+$/.test(raw)) return -1;
      const id = Number(raw);
      return Number.isSafeInteger(id) && id > 0 ? id : -1;
    };

    const viagemId = parseIdPositivo(viagemParam);
    const solicitacaoId = parseIdPositivo(solicitacaoParam);
    if (viagemId === -1 || solicitacaoId === -1) {
      exibirFeedback('Viagem indisponível para consulta.', true);
      consumirAlvo();
      return;
    }

    const encontrada = viagens.find((v) => {
      if (v.tipo_operacao !== 'ADMINISTRATIVA') return false;
      if (viagemId !== null && solicitacaoId !== null) {
        return v.id === viagemId && v.solicitacao_id === solicitacaoId;
      }
      if (viagemId !== null) return v.id === viagemId;
      if (solicitacaoId !== null) return v.solicitacao_id === solicitacaoId;
      return false;
    });

    if (encontrada) setChaveDetalhes(chaveViagem(encontrada));
    else exibirFeedback('Viagem indisponível para consulta.', true);
    consumirAlvo();
  }, [
    carregando,
    autenticacaoPronta,
    erroCarga,
    exibirFeedback,
    operacao,
    searchParams,
    setSearchParams,
    temAcessoAdministrativo,
    viagens,
  ]);

  const {
    chegadasPendentes,
    registrarChegada: registrarChegadaDireta,
    confirmarChegadaComGps,
  } = useRegistrarChegada({
    habilitado: podeRegistrarChegada,
    setViagens,
    exibirFeedback,
  });

  const handleRegistrarChegada = async (viagem: Viagem) => {
    if (recursoAtivo('gpsObrigatorio')) {
      setViagemChegada(viagem);
      return;
    }
    await registrarChegadaDireta(viagem);
  };

  const carregarViagens = useCallback(async () => {
    const idCarga = ++cargaViagensRef.current;
    const cargaAtual = () => cargaViagensRef.current === idCarga;
    if (podeAlocarSvo) {
      try {
        const alertas = await viagensApi.listarAlertasSvo();
        if (cargaAtual()) {
          setAlertasSvo(alertas);
          setErroAlertas(null);
        }
      } catch (error) {
        if (cargaAtual()) setErroAlertas(mensagemDeErro(error));
      }
    }
    try {
      const lista = somenteProprias
        ? await viagensApi.listarMinhasAdministrativas()
        : await viagensApi.listar();
      // A API lista as duas operações a quem gerencia as duas; cada aba mostra só a sua
      if (cargaAtual()) {
        setViagens(lista.filter((v) => v.tipo_operacao === operacao));
        setErroCarga(null);
      }
    } catch (error) {
      if (cargaAtual()) setErroCarga(mensagemDeErro(error));
    } finally {
      if (cargaAtual()) setCarregando(false);
    }
  }, [operacao, somenteProprias, podeAlocarSvo]);

  useEffect(() => {
    void carregarViagens();
    return () => {
      cargaViagensRef.current += 1;
    };
  }, [carregarViagens]);

  const conteudoListaVazia = carregando ? (
    textos.carregando
  ) : erroCarga ? (
    <div className="flex flex-col items-center gap-3">
      <span>{erroCarga}</span>
      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={() => {
          setCarregando(true);
          void carregarViagens();
        }}
      >
        Tentar novamente
      </Button>
    </div>
  ) : (
    textos.vazio
  );

  const filaOffline = useFilaOfflineOpcional();
  useEffect(() => {
    if (!filaOffline) return;
    return filaOffline.aoSincronizarItem((evento) => {
      if (evento.tipo !== 'LOTE_PERCURSO_GPS') {
        void carregarViagens();
      }
    });
  }, [carregarViagens, filaOffline]);

  const carregarPendentes = useCallback(async () => {
    const contexto = contextoFilaSvo;
    const idConsulta = ++idConsultaPendentesRef.current;
    const aindaAtual = () =>
      idConsultaPendentesRef.current === idConsulta &&
      contextoFilaSvoRef.current === contexto &&
      autenticacaoPronta;
    if (!podeConsultarPendentesSvo || !autenticacaoPronta) {
      setPendentes([]);
      setErroPendentes(null);
      setCarregandoPendentes(false);
      return;
    }
    setCarregandoPendentes(true);
    try {
      const resultado = await viagensApi.listarOrdensPendentesSvo();
      if (!aindaAtual()) return;
      setPendentes(resultado);
      setErroPendentes(null);
    } catch (error) {
      if (!aindaAtual()) return;
      setPendentes([]);
      setErroPendentes(mensagemDeErro(error));
    } finally {
      if (aindaAtual()) setCarregandoPendentes(false);
    }
  }, [autenticacaoPronta, contextoFilaSvo, podeConsultarPendentesSvo]);

  useEffect(() => {
    void carregarPendentes();
    return () => {
      idConsultaPendentesRef.current += 1;
    };
  }, [carregarPendentes]);

  // Atalho de Solicitações SVO: abre o agendamento da ordem confirmada
  const alvoAtalho = location.state?.agendarSolicitacaoSvoId;
  const solicitacaoSvoDoAtalho =
    typeof alvoAtalho === 'number' && Number.isSafeInteger(alvoAtalho) && alvoAtalho > 0
      ? alvoAtalho
      : null;
  const chaveAtalho = solicitacaoSvoDoAtalho === null
    ? null
    : `${location.key}:${solicitacaoSvoDoAtalho}`;
  const atalhoProcessadoRef = useRef<string | null>(null);
  useLayoutEffect(() => {
    setOrdemAgendar(null);
    setDadosAgendarColeta(null);
  }, [contextoFilaSvo]);

  useEffect(() => {
    if (
      !chaveAtalho ||
      atalhoProcessadoRef.current === chaveAtalho ||
      !autenticacaoPronta ||
      !podeAlocarSvo ||
      !podeConsultarPendentesSvo ||
      carregandoPendentes ||
      erroPendentes
    ) return;
    const ordem = pendentes.find((p) => p.solicitacao_id === solicitacaoSvoDoAtalho);
    atalhoProcessadoRef.current = chaveAtalho;
    if (ordem) setOrdemAgendar(ordem);
    else exibirFeedback('Ordem SVO indisponível para alocação.', true);
  }, [
    autenticacaoPronta,
    carregandoPendentes,
    chaveAtalho,
    erroPendentes,
    podeAlocarSvo,
    podeConsultarPendentesSvo,
    pendentes,
    solicitacaoSvoDoAtalho,
  ]);

  // Veículos e motoristas buscados a cada abertura, para refletir os status atuais
  useEffect(() => {
    if (!ordemAgendar || !podeAlocarSvo || !podeConsultarPendentesSvo || !autenticacaoPronta) {
      setDadosAgendarColeta(null);
      return;
    }
    let ativo = true;
    Promise.all([veiculosApi.listar(), motoristasApi.listar()])
      .then(([veiculos, motoristas]) => {
        if (ativo && contextoFilaSvoRef.current === contextoFilaSvo) {
          setDadosAgendarColeta({ ordem: ordemAgendar, veiculos, motoristas });
        }
      })
      .catch((error) => {
        if (!ativo) return;
        setOrdemAgendar(null);
        exibirFeedback(mensagemDeErro(error), true);
      });
    return () => {
      ativo = false;
    };
  }, [autenticacaoPronta, contextoFilaSvo, ordemAgendar, podeAlocarSvo, podeConsultarPendentesSvo]);

  useEffect(() => {
    if (podeAlocarSvo && podeConsultarPendentesSvo && autenticacaoPronta) return;
    setOrdemAgendar(null);
    setDadosAgendarColeta(null);
  }, [autenticacaoPronta, podeAlocarSvo, podeConsultarPendentesSvo]);

  // Veículos e motoristas são buscados a cada abertura para refletir os status atuais do backend
  useEffect(() => {
    if (!modalNovaAberto) {
      setDadosNovaViagem(null);
      return;
    }

    let ativo = true;
    Promise.all([
      veiculosApi.listar(),
      motoristasApi.listar(),
      // Solicitações administrativas aprovadas só interessam a quem agenda a frota administrativa
      (podeAgendar ? solicitacoesApi.listarAprovadas() : Promise.resolve([]))
        .then((solicitacoes) => ({ solicitacoes, erroSolicitacoes: null }))
        .catch((error) => ({
          solicitacoes: [],
          erroSolicitacoes: mensagemDeErro(error),
        })),
    ])
      .then(([veiculos, motoristas, resultado]) => {
        if (ativo)
          setDadosNovaViagem({ veiculos, motoristas, ...resultado, expiradasNaSessao: [] });
      })
      .catch((error) => {
        if (!ativo) return;
        setModalNovaAberto(false);
        exibirFeedback(mensagemDeErro(error), true);
      });

    return () => {
      ativo = false;
    };
  }, [modalNovaAberto, podeAgendar]);

  // No SVO "Em Andamento" soma a caminho e no local; no Administrativo só há EM_ANDAMENTO
  const statusEmAndamento: FiltroStatusViagem = isSvo ? 'EM_CURSO' : 'EM_ANDAMENTO';
  const filtrarPorStatus = (status: FiltroStatusViagem) =>
    atualizarFiltros({ status: status !== 'TODOS' && filtroStatus === status ? 'TODOS' : status });

  const totais = useMemo(
    () => ({
      total: viagens.length,
      emAndamento: viagens.filter((v) => viagemEmCurso(v.status)).length,
      agendadas: viagens.filter((v) => v.status === 'AGENDADA').length,
      concluidas: viagens.filter((v) => v.status === 'CONCLUIDA').length,
    }),
    [viagens],
  );

  // Opções de motoristas e veículos extraídas das viagens registradas
  const opcoesMotoristas = useMemo(() => {
    const mapa = new Map<number, string>();
    viagens.forEach((v) => {
      if (v.motorista_id && v.motorista_nome) {
        mapa.set(v.motorista_id, v.motorista_nome);
      }
    });
    return Array.from(mapa.entries())
      .map(([id, nome]) => ({ value: String(id), label: nome }))
      .sort((a, b) => a.label.localeCompare(b.label));
  }, [viagens]);

  const opcoesVeiculos = useMemo(() => {
    const mapa = new Map<number, { placa: string; modelo: string }>();
    viagens.forEach((v) => {
      if (v.veiculo_id && v.veiculo_placa) {
        mapa.set(v.veiculo_id, { placa: v.veiculo_placa, modelo: v.veiculo_modelo });
      }
    });
    return Array.from(mapa.entries())
      .map(([id, info]) => ({ value: String(id), label: `${info.placa} (${info.modelo})` }))
      .sort((a, b) => a.label.localeCompare(b.label));
  }, [viagens]);

  const filtradas = useMemo(() => {
    return viagens.filter((v) => {
      if (filtroStatus === 'EM_CURSO') {
        if (!viagemEmCurso(v.status)) return false;
      } else if (filtroStatus !== 'TODOS' && v.status !== filtroStatus) return false;
      if (filtroMotorista !== 'TODOS' && String(v.motorista_id) !== filtroMotorista) return false;
      if (filtroVeiculo !== 'TODOS' && String(v.veiculo_id) !== filtroVeiculo) return false;

      if (busca.trim()) {
        const termo = busca.trim().toLowerCase();
        const matchOrigem = (v.origem ?? '').toLowerCase().includes(termo);
        const matchDestino = (v.destino ?? '').toLowerCase().includes(termo);
        const matchMotorista = (v.motorista_nome ?? '').toLowerCase().includes(termo);
        const matchPlaca = (v.veiculo_placa ?? '').toLowerCase().includes(termo);
        const matchSolicitante = (v.solicitante_nome ?? '').toLowerCase().includes(termo);
        if (!matchOrigem && !matchDestino && !matchMotorista && !matchPlaca && !matchSolicitante) {
          return false;
        }
      }
      return true;
    });
  }, [viagens, filtroStatus, filtroMotorista, filtroVeiculo, busca]);

  const [ordenacao, setOrdenacao] = useState<OrdenacaoViagens>(ORDENACAO_PADRAO_VIAGENS);
  // 1º clique numa coluna: crescente; cliques seguintes alternam crescente/decrescente
  const alternarOrdenacao = (coluna: ColunaOrdenavelViagem) =>
    setOrdenacao((atual) =>
      atual.coluna === coluna
        ? { coluna, direcao: atual.direcao === 'asc' ? 'desc' : 'asc' }
        : { coluna, direcao: 'asc' },
    );
  const direcaoDe = (coluna: ColunaOrdenavelViagem) =>
    ordenacao.coluna === coluna ? ordenacao.direcao : undefined;

  const ordenadas = useMemo(() => ordenarViagens(filtradas, ordenacao), [filtradas, ordenacao]);

  const [paginaAtual, setPaginaAtual] = useState(1);
  const ITENS_POR_PAGINA = 10;

  // Reseta para a página 1 ao alterar qualquer critério de filtro ou a ordenação
  useEffect(() => {
    setPaginaAtual(1);
  }, [busca, filtroStatus, filtroMotorista, filtroVeiculo, ordenacao]);

  const totalItens = filtradas.length;
  const totalPaginas = Math.max(1, Math.ceil(totalItens / ITENS_POR_PAGINA));
  const paginaSegura = Math.min(paginaAtual, totalPaginas);

  const viagensPaginadas = useMemo(() => {
    const inicio = (paginaSegura - 1) * ITENS_POR_PAGINA;
    return ordenadas.slice(inicio, inicio + ITENS_POR_PAGINA);
  }, [ordenadas, paginaSegura]);

  const handleSalvarNovaViagem = async (nova: NovaViagemInput) => {
    try {
      await viagensApi.criar(nova);
    } catch (error) {
      if (error instanceof ApiError && error.codigo === 'SOLICITACAO_EXPIRADA') {
        let atualizadas: SolicitacaoViagem[] | undefined;
        let erroSolicitacoes: string | null = null;
        try {
          atualizadas = await solicitacoesApi.listarAprovadas();
        } catch (falhaDeConsulta) {
          erroSolicitacoes = mensagemDeErro(falhaDeConsulta);
        }
        setDadosNovaViagem((dados) => {
          if (!dados) return dados;
          const expiradasNaSessao = [...dados.expiradasNaSessao, nova.solicitacao_id];
          return {
            ...dados,
            expiradasNaSessao,
            erroSolicitacoes,
            solicitacoes: (atualizadas ?? dados.solicitacoes).filter(
              ({ id }) => !expiradasNaSessao.includes(id),
            ),
          };
        });
      }
      throw error;
    }
    await carregarViagens();
    exibirFeedback(`Viagem agendada com sucesso!`);
  };

  const handleIniciarViagem = async (
    kmInicial: number,
    evidenciaId?: string,
    marcoGps?: EntradaMarcoGps,
  ) => {
    if (!viagemIniciar) return;
    if (marcoGps) await viagensApi.iniciar(viagemIniciar, kmInicial, evidenciaId, marcoGps);
    else await viagensApi.iniciar(viagemIniciar, kmInicial, evidenciaId);
    await carregarViagens();
    exibirFeedback(`Viagem #${viagemIniciar.id} iniciada com sucesso.`);
  };

  const handleFinalizarViagem = async (
    kmFinal: number,
    evidenciaId?: string,
    marcoGps?: EntradaMarcoGps,
  ) => {
    if (!viagemFinalizar) return;
    if (marcoGps) await viagensApi.finalizar(viagemFinalizar, kmFinal, evidenciaId, marcoGps);
    else await viagensApi.finalizar(viagemFinalizar, kmFinal, evidenciaId);
    await carregarViagens();
    exibirFeedback(`Viagem #${viagemFinalizar.id} finalizada com sucesso.`);
  };

  const reconciliar =
    (registro: Viagem, fechar: () => void) =>
    async (contexto: Parameters<typeof reconciliarOperacaoGps>[1], signal: AbortSignal) => {
      const resultado = await reconciliarOperacaoGps(registro, contexto, signal);
      if (signal.aborted) return resultado;
      setViagens((anteriores) =>
        anteriores.flatMap((item) =>
          chaveViagem(item) === chaveViagem(registro)
            ? resultado.registroAtual
              ? [resultado.registroAtual]
              : []
            : [item],
        ),
      );
      if (resultado.status === 'CONCLUIDO' || resultado.status === 'OBSOLETO') fechar();
      return resultado;
    };

  const handleConfirmarCancelamento = async () => {
    if (!viagemCancelar) return;
    setCancelandoViagem(true);
    try {
      await viagensApi.cancelar(viagemCancelar);
      await carregarViagens();
      exibirFeedback(`Viagem #${viagemCancelar.id} cancelada.`);
      setViagemCancelar(null);
    } catch (error) {
      exibirFeedback(mensagemDeErro(error), true);
      setViagemCancelar(null);
    } finally {
      setCancelandoViagem(false);
    }
  };

  const handleColetaAgendada = async () => {
    await Promise.all([carregarViagens(), carregarPendentes()]);
    exibirFeedback('Coleta agendada com sucesso!');
  };

  const renderAcoesLinha = (v: Viagem) => {
    const podeReprogAdm = v.status === 'AGENDADA' && podeReprogramarAdministrativa(v, podeAgendar);
    const podeReagSvo = v.status === 'AGENDADA' && podeAlocarSvo;
    const podeChegadaSvo =
      podeRegistrarChegada && v.tipo_operacao === 'SVO' && v.status === 'EM_ANDAMENTO';
    const chegadaPendente = chegadasPendentes.has(v.id);

    const abrirReagendarSvo = () => {
      setViagemReprogramar(v);
      setOrdemAgendar({
        ordem_id: v.id,
        solicitacao_id: v.solicitacao_id,
        local_ocorrencia: v.destino ?? '',
        material_sensivel: false,
        confirmado_em: null,
      });
    };

    let acaoPrimaria: ReactNode = null;
    const itensMenu: ItemMenuAcao[] = [];

    if (v.status === 'AGENDADA') {
      if (podeExecutar) {
        acaoPrimaria = (
          <Button
            variant="primary"
            size="sm"
            onClick={(e) => {
              e.stopPropagation();
              setViagemIniciar(v);
            }}
            title="Registrar saída da viagem"
          >
            <Play size={13} className="mr-1" /> Iniciar
          </Button>
        );
        if (podeReprogAdm) {
          itensMenu.push({
            id: 'reprogramar',
            label: 'Reprogramar',
            icon: <CalendarClock size={14} aria-hidden="true" />,
            onClick: () => setAdministrativaReprogramar(v),
          });
        }
        if (podeReagSvo) {
          itensMenu.push({
            id: 'reagendar-svo',
            label: 'Reagendar coleta',
            icon: <CalendarClock size={14} aria-hidden="true" />,
            onClick: abrirReagendarSvo,
          });
        }
      } else if (podeReprogAdm) {
        acaoPrimaria = (
          <Button
            variant="outline"
            size="sm"
            onClick={(e) => {
              e.stopPropagation();
              setAdministrativaReprogramar(v);
            }}
          >
            Reprogramar
          </Button>
        );
      } else if (podeReagSvo) {
        acaoPrimaria = (
          <Button
            variant="outline"
            size="sm"
            onClick={(e) => {
              e.stopPropagation();
              abrirReagendarSvo();
            }}
          >
            Reagendar coleta
          </Button>
        );
      }

      if (podeCancelar) {
        itensMenu.push({
          id: 'cancelar',
          label: 'Cancelar viagem',
          icon: <X size={14} aria-hidden="true" />,
          tone: 'danger',
          onClick: () => setViagemCancelar(v),
        });
      }
    } else if (viagemEmCurso(v.status)) {
      if (podeChegadaSvo) {
        acaoPrimaria = (
          <Button
            variant="primary"
            size="sm"
            disabled={chegadaPendente}
            aria-busy={chegadaPendente}
            onClick={(e) => {
              e.stopPropagation();
              void handleRegistrarChegada(v);
            }}
          >
            <MapPin size={13} className="mr-1" aria-hidden="true" />
            {chegadaPendente ? 'Registrando chegada…' : 'Cheguei ao local'}
          </Button>
        );
        if (podeExecutar) {
          itensMenu.push({
            id: 'finalizar',
            label: 'Finalizar',
            icon: <Flag size={14} aria-hidden="true" />,
            disabled: isSvo && chegadaPendente,
            onClick: () => setViagemFinalizar(v),
          });
        }
      } else if (podeExecutar) {
        acaoPrimaria = (
          <Button
            variant="primary"
            size="sm"
            onClick={(e) => {
              e.stopPropagation();
              setViagemFinalizar(v);
            }}
            disabled={isSvo && chegadaPendente}
            title="Registrar retorno da viagem"
          >
            <Flag size={13} className="mr-1" /> Finalizar
          </Button>
        );
      }
    }

    if (!acaoPrimaria && itensMenu.length === 0) {
      return <span className="text-xs text-text-subtle">—</span>;
    }

    return (
      <div className="inline-flex items-center justify-start gap-1.5">
        {acaoPrimaria}
        {itensMenu.length > 0 && (
          <MenuAcoesViagem itens={itensMenu} ariaLabel={`Ações da viagem #${v.id}`} />
        )}
      </div>
    );
  };

  return (
    <div className="grid w-full min-w-0 gap-5">
      {erroAlertas && (
        <Alert tone="warning">Não foi possível atualizar os alertas SVO: {erroAlertas}</Alert>
      )}
      {alertasSvo.map((alerta) => (
        <Alert key={alerta.id} tone="warning">
          A coleta #{alerta.ordem_em_atraso_id} está atrasada e afeta a coleta #
          {alerta.ordem_afetada_id}, prevista para{' '}
          {formatarDataHora(alerta.inicio_previsto_afetada)}.
        </Alert>
      ))}
      {!viagemDetalhes && mensagemSucesso && <Alert tone="success">{mensagemSucesso}</Alert>}
      {!viagemDetalhes && mensagemErro && <Alert tone="danger">{mensagemErro}</Alert>}

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4 lg:gap-4">
        {/* Indicadores clicáveis: filtram a tabela pelo status; clicar no ativo volta a "todos" */}
        <MetricCard
          label={textos.total}
          value={totais.total}
          tone="neutral"
          isActive={filtroStatus === 'TODOS'}
          onClick={() => filtrarPorStatus('TODOS')}
          className="px-3.5 py-2.5 sm:px-5 sm:py-4"
        />
        <MetricCard
          label="Em Andamento"
          value={totais.emAndamento}
          tone="primary"
          isActive={filtroStatus === statusEmAndamento}
          onClick={() => filtrarPorStatus(statusEmAndamento)}
          className="px-3.5 py-2.5 sm:px-5 sm:py-4"
        />
        <MetricCard
          label="Agendadas"
          value={totais.agendadas}
          tone="purple"
          isActive={filtroStatus === 'AGENDADA'}
          onClick={() => filtrarPorStatus('AGENDADA')}
          className="px-3.5 py-2.5 sm:px-5 sm:py-4"
        />
        <MetricCard
          label="Concluídas"
          value={totais.concluidas}
          tone="success"
          isActive={filtroStatus === 'CONCLUIDA'}
          onClick={() => filtrarPorStatus('CONCLUIDA')}
          className="px-3.5 py-2.5 sm:px-5 sm:py-4"
        />
      </div>

      {somenteProprias && (
        <Alert tone="info">
          Aqui aparecem só as viagens administrativas das solicitações feitas por você.
        </Alert>
      )}

      {podeConsultarPendentesSvo && (
        <Card>
          <div className="flex flex-col gap-1 border-b border-divider px-3.5 py-3 md:px-6">
            <h2 className="text-[0.9375rem] font-bold text-text md:text-base">
              Aguardando agendamento
            </h2>
            <p className="text-xs text-text-muted">
              Ordens de coleta geradas na confirmação das solicitações SVO, ainda sem veículo e
              motorista.
            </p>
          </div>
          <Table>
            <thead>
              <tr>
                <th>Ordem</th>
                <th>Local da ocorrência</th>
                <th>Confirmada em</th>
                <th className="text-right">Ações</th>
              </tr>
            </thead>
            <tbody>
              {pendentes.length === 0 ? (
                <tr>
                  <td colSpan={4} className="p-6 text-center text-text-muted">
                    {carregandoPendentes
                      ? 'Carregando ordens...'
                      : erroPendentes
                        ? <div className="flex flex-col items-center gap-2">
                            <span>Não foi possível carregar as ordens SVO.</span>
                            <Button type="button" variant="outline" size="sm" onClick={() => void carregarPendentes()}>
                              Tentar novamente
                            </Button>
                          </div>
                        : 'Nenhuma ordem aguardando agendamento.'}
                  </td>
                </tr>
              ) : (
                pendentes.map((o) => (
                  <tr key={`pendente-${o.solicitacao_id}`}>
                    <td>
                      <div className="flex flex-col gap-0.5">
                        {o.ordem_id !== null && <IdBadge id={`#${o.ordem_id}`} />}
                        <span className="text-[0.6875rem] text-text-muted">
                          Solicitação #{o.solicitacao_id}
                        </span>
                      </div>
                    </td>
                    <td>
                      <span className="block max-w-xs truncate" title={o.local_ocorrencia}>
                        {o.local_ocorrencia}
                      </span>
                    </td>
                    <td className="whitespace-nowrap">{formatarDataHora(o.confirmado_em)}</td>
                    <td className="text-right whitespace-nowrap">
                      {podeAlocarSvo && <Button
                        size="sm"
                        onClick={() => setOrdemAgendar(o)}
                      >
                        <CalendarClock size={13} className="mr-1" /> Agendar coleta
                      </Button>}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </Table>
        </Card>
      )}

      <Card>
        <TableToolbar
          title={textos.titulo}
          subtitle={`${filtradas.length} de ${viagens.length} ${textos.registro}`}
          wrapActions
          actions={telaLarga && !somenteProprias ? <BotaoExportarRelatorio tipo="viagens" /> : undefined}
          mobileTitleActions={!somenteProprias ? <BotaoExportarRelatorio tipo="viagens" apenasIcone /> : undefined}
          newLabel={podeAgendar ? (telaLarga ? 'Agendar Viagem' : 'Agendar') : undefined}
          onNew={podeAgendar ? () => setModalNovaAberto(true) : undefined}
          onFilter={telaLarga ? () => atualizarFiltros({ abertos: !filtrosAbertos }) : undefined}
          isFilterActive={
            filtroStatus !== 'TODOS' ||
            filtroMotorista !== 'TODOS' ||
            filtroVeiculo !== 'TODOS' ||
            Boolean(busca) ||
            filtrosAbertos
          }
        />

        {!telaLarga && (() => {
          const qtdFiltros =
            (filtroStatus !== 'TODOS' ? 1 : 0) +
            (!somenteProprias && filtroMotorista !== 'TODOS' ? 1 : 0) +
            (!somenteProprias && filtroVeiculo !== 'TODOS' ? 1 : 0);
          return (
            <div className="flex items-center gap-2 border-b border-divider bg-surface-alt/50 px-3.5 py-2.5">
              <SearchInput
                value={busca}
                onChange={(valor) => atualizarFiltros({ busca: valor })}
                placeholder={
                  somenteProprias ? 'Buscar trajeto...' : 'Buscar motorista, placa ou destino...'
                }
                containerClassName="min-w-0 flex-1"
              />
              <Button
                type="button"
                variant={filtrosAbertos || qtdFiltros > 0 ? 'primary' : 'outline'}
                size="sm"
                onClick={() => atualizarFiltros({ abertos: !filtrosAbertos })}
                aria-label={qtdFiltros > 0 ? `Filtros (${qtdFiltros} ativos)` : 'Filtros'}
                aria-expanded={filtrosAbertos}
                title="Filtros"
                className="relative h-9 shrink-0 px-2.5"
              >
                <Filter size={15} aria-hidden="true" />
                {qtdFiltros > 0 && (
                  <span className="ml-1 inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-white/25 px-1 text-[0.625rem] font-bold">
                    {qtdFiltros}
                  </span>
                )}
              </Button>
            </div>
          );
        })()}

        <TableFilterCollapse isOpen={filtrosAbertos}>
          {/* Busca por campo de texto na esquerda (no mobile já fica fixa acima) */}
          {telaLarga && (
            <SearchInput
              value={busca}
              onChange={(busca) => atualizarFiltros({ busca })}
              placeholder={
                somenteProprias ? 'Buscar por trajeto...' : 'Buscar por trajeto, condutor ou placa...'
              }
            />
          )}

          {/* Filtros em dropdown na sequência (3 colunas compactas em 1 linha no mobile) */}
          <div className={cn('grid w-full gap-2 sm:contents', somenteProprias ? 'grid-cols-1' : 'grid-cols-3')}>
            <FilterSelect
              aria-label="Filtrar por status"
              value={filtroStatus}
              onChange={(val) => atualizarFiltros({ status: val as FiltroStatusViagem })}
              containerClassName="min-w-0 sm:min-w-[150px]"
              className="pl-2 pr-6 text-xs sm:pl-3 sm:pr-8 sm:text-[0.8125rem]"
              options={[
                { value: 'TODOS', label: telaLarga ? 'Todos os status' : 'Status' },
                { value: 'AGENDADA', label: 'Agendadas' },
                ...(isSvo ? [{ value: 'EM_CURSO', label: 'Em Andamento (a caminho ou no local)' }] : []),
                { value: 'EM_ANDAMENTO', label: isSvo ? 'A caminho' : 'Em Andamento' },
                ...(isSvo ? [{ value: 'NO_LOCAL', label: 'No local' }] : []),
                { value: 'CONCLUIDA', label: 'Concluídas' },
                { value: 'CANCELADA', label: 'Canceladas' },
              ]}
            />

            {!somenteProprias && (
              <FilterSelect
                aria-label="Filtrar por motorista"
                value={filtroMotorista}
                onChange={(motorista) => atualizarFiltros({ motorista })}
                containerClassName="min-w-0 sm:min-w-[150px]"
                className="pl-2 pr-6 text-xs sm:pl-3 sm:pr-8 sm:text-[0.8125rem]"
                options={[
                  { value: 'TODOS', label: telaLarga ? 'Todos os motoristas' : 'Motorista' },
                  ...opcoesMotoristas,
                ]}
              />
            )}

            {!somenteProprias && (
              <FilterSelect
                aria-label="Filtrar por veículo"
                value={filtroVeiculo}
                onChange={(veiculo) => atualizarFiltros({ veiculo })}
                containerClassName="min-w-0 sm:min-w-[150px]"
                className="pl-2 pr-6 text-xs sm:pl-3 sm:pr-8 sm:text-[0.8125rem]"
                options={[
                  { value: 'TODOS', label: telaLarga ? 'Todos os veículos' : 'Veículo' },
                  ...opcoesVeiculos,
                ]}
              />
            )}
          </div>

          {(filtroStatus !== 'TODOS' ||
            filtroMotorista !== 'TODOS' ||
            filtroVeiculo !== 'TODOS' ||
            busca) && (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => atualizarFiltros({ ...FILTROS_INICIAIS, abertos: filtrosAbertos })}
            >
              Limpar
            </Button>
          )}
        </TableFilterCollapse>

        {telaLarga ? (
        <Table>
          <colgroup>
            <col className="hidden w-[85px] md:table-column" />
            <col className="w-auto" />
            <col className="w-[140px]" />
            {!somenteProprias && (
              <>
                <col className="w-[160px]" />
                <col className="w-[120px]" />
                <col className="w-[130px]" />
              </>
            )}
            <col className="w-[120px]" />
            <col className="w-auto" />
          </colgroup>
          <thead>
            <tr>
              <SortableHeader
                className="hidden pr-3 md:table-cell"
                label="Operação / ID"
                direction={direcaoDe('operacao')}
                onSort={() => alternarOrdenacao('operacao')}
              />
              <SortableHeader
                label="Origem / Destino"
                direction={direcaoDe('trajeto')}
                onSort={() => alternarOrdenacao('trajeto')}
              />
              <SortableHeader
                label="Horários"
                direction={direcaoDe('horarios')}
                onSort={() => alternarOrdenacao('horarios')}
              />
              {!somenteProprias && (
                <>
                  <SortableHeader
                    label="Motorista"
                    direction={direcaoDe('motorista')}
                    onSort={() => alternarOrdenacao('motorista')}
                  />
                  <SortableHeader
                    label="Veículo"
                    direction={direcaoDe('veiculo')}
                    onSort={() => alternarOrdenacao('veiculo')}
                  />
                  <SortableHeader
                    label="Odômetro / Km"
                    direction={direcaoDe('odometro')}
                    onSort={() => alternarOrdenacao('odometro')}
                  />
                </>
              )}
              <SortableHeader
                label="Status"
                direction={direcaoDe('status')}
                onSort={() => alternarOrdenacao('status')}
              />
              {/* Coluna fixa à direita no desktop; no mobile rola junto para não cobrir a tabela */}
              <th className="text-left md:sticky md:right-0 md:z-[1] md:bg-surface md:shadow-[-8px_0_8px_-8px_rgba(15,23,42,0.18)]">Ações</th>
            </tr>
          </thead>
          <tbody>
            {filtradas.length === 0 ? (
              <tr>
                <td colSpan={somenteProprias ? 5 : 8} className="p-9 text-center text-text-muted">
                  {conteudoListaVazia}
                </td>
              </tr>
            ) : (
              viagensPaginadas.map((v) => {
                const kmRodados =
                  v.km_final !== null && v.km_final !== undefined && v.km_inicial !== null
                    ? v.km_final - v.km_inicial
                    : null;
                const chave = chaveViagem(v);

                return (
                  <tr
                    key={chave}
                    data-viagem-id={v.id}
                    onClick={(event) => {
                      if ((event.target as HTMLElement).closest('button, a, input, select, textarea, [role=button]')) return;
                      setChaveDetalhes(chave);
                    }}
                    className="group cursor-pointer transition-colors duration-150 hover:!bg-surface-hover"
                    title="Clique para ver os detalhes da viagem"
                  >
                    <td className="hidden pr-3 md:table-cell">
                      <div className="flex flex-col items-start gap-0.5">
                        <span
                          className={cn(
                            'rounded px-1.5 py-0.5 text-[0.625rem] font-bold whitespace-nowrap uppercase',
                            v.tipo_operacao === 'ADMINISTRATIVA'
                              ? 'bg-info-bg text-info'
                              : 'bg-purple-bg text-purple',
                          )}
                        >
                          {v.tipo_operacao === 'ADMINISTRATIVA' ? 'Frota' : 'SVO'}
                        </span>
                        <span className="font-mono text-[0.6875rem] font-medium text-text-muted">
                          #{v.id}
                        </span>
                      </div>
                    </td>
                    <td>
                      <button
                        type="button"
                        onClick={() => setChaveDetalhes(chave)}
                        onKeyDown={(event) => {
                          if (event.key === ' ' || event.code === 'Space') {
                            event.preventDefault();
                            setChaveDetalhes(chave);
                          }
                        }}
                        aria-label={`Ver detalhes da viagem ${v.origem || ''} para ${v.destino || ''}`.trim()}
                        className="flex w-full cursor-pointer flex-col gap-0.5 rounded-sm text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
                      >
                        <div className="flex items-center gap-1.5">
                          <MapPin size={13} className="shrink-0 text-primary" />
                          <span
                            className="truncate text-xs leading-tight font-semibold text-text"
                            title={v.origem ?? undefined}
                          >
                            {limitarTexto(v.origem, 26)}
                          </span>
                        </div>
                        <div className="flex items-center gap-1 pl-2">
                          <span className="shrink-0 text-[0.6875rem] text-text-subtle">↳</span>
                          <span
                            className="truncate text-xs leading-tight text-text-muted"
                            title={v.destino ?? undefined}
                          >
                            {limitarTexto(v.destino, 26)}
                            {v.tipo_operacao === 'ADMINISTRATIVA' && v.material_sensivel && (
                              <span className="block text-xs font-semibold text-warning">
                                Material sensível
                              </span>
                            )}
                          </span>
                        </div>
                      </button>
                    </td>
                    <td>
                      <div className="flex flex-col gap-0.5 text-xs whitespace-nowrap">
                        {v.status === 'AGENDADA' ? (
                          <>
                            <span className="font-semibold text-purple">
                              <span className="text-[0.6875rem] font-medium text-text-muted">
                                Partida:{' '}
                              </span>
                              {formatarDataHora(v.inicio_previsto ?? v.data_hora_efetiva_saida)}
                            </span>
                            <span className="text-[0.6875rem] text-text-muted">
                              Aguardando saída
                            </span>
                          </>
                        ) : (
                          <>
                            <span className="text-text">
                              <span className="text-[0.6875rem] text-text-muted">Saída: </span>
                              {formatarDataHora(v.data_hora_efetiva_saida)}
                            </span>
                            {v.data_hora_efetiva_chegada ? (
                              <span className="text-text-muted">
                                <span className="text-[0.6875rem] text-text-muted">Chegada: </span>
                                {formatarDataHora(v.data_hora_efetiva_chegada)}
                              </span>
                            ) : (
                              viagemEmCurso(v.status) && (
                                <span className="inline-flex items-center gap-1 text-[0.6875rem] font-semibold text-primary">
                                  <span className="h-1.5 w-1.5 rounded-full bg-primary" />
                                  {v.status === 'NO_LOCAL' ? 'No local da coleta' : 'Em trânsito'}
                                </span>
                              )
                            )}
                          </>
                        )}
                      </div>
                    </td>
                    {!somenteProprias && (
                      <>
                        <td>
                          <span
                            className="block max-w-[170px] truncate text-[0.8125rem] font-medium text-text"
                            title={v.motorista_nome}
                          >
                            {v.motorista_nome}
                          </span>
                        </td>
                        <td>
                          <div className="flex flex-col gap-0.5 whitespace-nowrap">
                            <span
                              className="text-[0.8125rem] leading-tight font-medium text-text"
                              title={v.veiculo_modelo}
                            >
                              {v.veiculo_modelo}
                            </span>
                            <span className="w-fit rounded border border-border bg-surface-alt px-1.5 py-0.5 font-mono text-[0.6875rem] font-semibold text-text-muted">
                              {v.veiculo_placa}
                            </span>
                          </div>
                        </td>
                        <td>
                          <div className="flex flex-col gap-0.5 whitespace-nowrap">
                            {kmRodados !== null ? (
                              <>
                                <span className="text-xs font-bold text-success">
                                  {kmRodados} km rodados
                                </span>
                                <span className="font-mono text-[0.625rem] text-text-muted">
                                  {v.km_inicial?.toLocaleString('pt-BR')} →{' '}
                                  {v.km_final?.toLocaleString('pt-BR')} km
                                </span>
                              </>
                            ) : (
                              <>
                                <span className="text-xs font-semibold text-text">
                                  {v.km_inicial !== null
                                    ? `${v.km_inicial.toLocaleString('pt-BR')} km`
                                    : '—'}
                                </span>
                                <span className="text-[0.625rem] text-text-muted">
                                  Odômetro inicial
                                </span>
                              </>
                            )}
                          </div>
                        </td>
                      </>
                    )}
                    <td>
                      <Badge tone={obterBadgeToneStatus(v.status)}>{rotuloStatusViagem(v)}</Badge>
                      {isSvo && v.status === 'AGENDADA' && v.inicio_previsto && (
                        <span className="block text-xs text-text-muted">
                          {v.liberada_em ? 'Liberada para saída' : 'Aguardando liberação'}
                        </span>
                      )}
                    </td>
                    <td className="text-left whitespace-nowrap md:sticky md:right-0 md:z-[1] md:bg-surface md:shadow-[-8px_0_8px_-8px_rgba(15,23,42,0.18)] md:group-hover:bg-surface-hover">
                      {renderAcoesLinha(v)}
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </Table>
        ) : filtradas.length === 0 ? (
          <div className="p-8 text-center text-sm text-text-muted">
            {conteudoListaVazia}
          </div>
        ) : (
          <ul className="divide-y divide-border">
            {viagensPaginadas.map((v) => {
              const kmRodados =
                v.km_final !== null && v.km_final !== undefined && v.km_inicial !== null
                  ? v.km_final - v.km_inicial
                  : null;
              const chave = chaveViagem(v);
              const horarioPrincipal =
                v.data_hora_efetiva_saida ?? v.inicio_previsto
                  ? formatarDataHora(v.data_hora_efetiva_saida ?? v.inicio_previsto)
                  : null;
              const subtitulo = [
                horarioPrincipal,
                !somenteProprias ? v.veiculo_placa : null,
                !somenteProprias ? v.motorista_nome : null,
              ]
                .filter(Boolean)
                .join(' • ');

              return (
                <li
                  key={chave}
                  data-viagem-id={v.id}
                  onClick={(event) => {
                    if ((event.target as HTMLElement).closest('button, a, input, select, textarea, [role=button]')) return;
                    setChaveDetalhes(chave);
                  }}
                  className="flex cursor-pointer flex-col gap-1.5 px-3.5 py-3 transition-colors active:bg-surface-hover"
                >
                  {/* Linha 1: Trajeto ocupando 100% da largura */}
                  <button
                    type="button"
                    onClick={() => setChaveDetalhes(chave)}
                    onKeyDown={(event) => {
                      if (event.key === ' ' || event.code === 'Space') {
                        event.preventDefault();
                        setChaveDetalhes(chave);
                      }
                    }}
                    aria-label={`Ver detalhes da viagem ${v.origem || ''} para ${v.destino || ''}`.trim()}
                    className="w-full cursor-pointer truncate rounded-sm text-left text-sm leading-snug font-bold text-text focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
                    title={`${v.origem ?? '—'} → ${v.destino ?? '—'}`}
                  >
                    {v.origem || '—'} → {v.destino || '—'}
                  </button>

                  {/* Linha 2: Data/Hora • Placa • Motorista (placa nunca cortada) */}
                  {subtitulo && (
                    <p className="w-full truncate text-xs text-text-muted">{subtitulo}</p>
                  )}

                  {/* Linha 3: Status (+ km) à esquerda + Ação primária e ⋮ à direita */}
                  <div className="flex items-center justify-between gap-2 pt-0.5">
                    <div className="flex min-w-0 flex-wrap items-center gap-2">
                      <Badge tone={obterBadgeToneStatus(v.status)}>{rotuloStatusViagem(v)}</Badge>
                      {kmRodados !== null && (
                        <span className="text-[0.6875rem] font-semibold text-success">
                          {kmRodados} km
                        </span>
                      )}
                    </div>
                    <div className="flex shrink-0 items-center">
                      {renderAcoesLinha(v)}
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
        )}

        <Pagination
          currentPage={paginaSegura}
          totalItems={filtradas.length}
          pageSize={ITENS_POR_PAGINA}
          onPageChange={setPaginaAtual}
        />
      </Card>

      {/* Modais */}
      {podeAgendar && administrativaReprogramar && (
        <ModalReprogramarAdministrativa
          viagem={administrativaReprogramar}
          onClose={() => setAdministrativaReprogramar(null)}
          onSalva={async () => {
            setAdministrativaReprogramar(null);
            await carregarViagens();
            exibirFeedback('Programação da viagem atualizada com sucesso.');
          }}
        />
      )}
      {modalNovaAberto && dadosNovaViagem && (
        <ModalNovaViagem
          solicitacoesAprovadas={dadosNovaViagem.solicitacoes}
          erroSolicitacoes={dadosNovaViagem.erroSolicitacoes}
          veiculos={dadosNovaViagem.veiculos}
          motoristas={dadosNovaViagem.motoristas}
          solicitacaoIdInicial={location.state?.solicitacaoId}
          tiposPermitidos={['ADMINISTRATIVA']}
          onClose={() => setModalNovaAberto(false)}
          onSalvar={handleSalvarNovaViagem}
        />
      )}

      {dadosAgendarColeta && podeAlocarSvo && podeConsultarPendentesSvo && autenticacaoPronta && (
        <ModalAgendarColetaSvo
          ordem={dadosAgendarColeta.ordem}
          viagensSvo={viagens}
          viagemReprogramar={viagemReprogramar ?? undefined}
          veiculos={dadosAgendarColeta.veiculos}
          motoristas={dadosAgendarColeta.motoristas}
          onClose={() => {
            setOrdemAgendar(null);
            setViagemReprogramar(null);
          }}
          onAgendada={handleColetaAgendada}
          onAtualizarRecursos={async () => {
            const [veiculos, motoristas] = await Promise.all([
              veiculosApi.listar(),
              motoristasApi.listar(),
            ]);
            setDadosAgendarColeta((atual) =>
              atual?.ordem === dadosAgendarColeta.ordem
                ? { ...atual, veiculos, motoristas }
                : atual,
            );
          }}
        />
      )}

      {/* Drawer de Detalhes da Viagem */}
      <DrawerDetalhesViagem
        viagem={viagemDetalhes}
        acessoRoteiroSvo={podeAlocarSvo ? { perfil: 'gestao' } : undefined}
        somentePropria={somenteProprias}
        onRoteiroRevisado={() => void carregarViagens()}
        onClose={() => setChaveDetalhes(null)}
        onRegistrarChegada={podeRegistrarChegada ? handleRegistrarChegada : undefined}
        registrandoChegada={
          isSvo && viagemDetalhes !== null && chegadasPendentes.has(viagemDetalhes.id)
        }
        mensagemSucesso={mensagemSucesso}
        mensagemErro={mensagemErro}
        onIniciar={
          podeExecutar
            ? (v) => {
                setChaveDetalhes(null);
                setViagemIniciar(v);
              }
            : undefined
        }
        onFinalizar={
          podeExecutar
            ? (v) => {
                setChaveDetalhes(null);
                setViagemFinalizar(v);
              }
            : undefined
        }
        onCancelar={
          podeCancelar
            ? (v) => {
                setChaveDetalhes(null);
                setViagemCancelar(v);
              }
            : undefined
        }
        onVerFotos={
          podeVerFotos
            ? (v) => {
                setChaveDetalhes(null);
                setViagemFotos(v);
              }
            : undefined
        }
      />

      {podeDecidirExcecoes && (
        <ModalExcecoesOdometro
          isOpen={filaExcecoesAberta}
          tipo={operacao}
          onClose={onFecharExcecoes}
        />
      )}
      {viagemFotos && (
        <ModalEvidenciasOdometro referencia={viagemFotos} onClose={() => setViagemFotos(null)} />
      )}

      {viagemIniciar && (
        <ModalIniciarViagem
          viagem={viagemIniciar}
          onClose={() => setViagemIniciar(null)}
          onSalvar={handleIniciarViagem}
          onReconciliarOperacao={reconciliar(viagemIniciar, () => setViagemIniciar(null))}
        />
      )}

      {viagemFinalizar && (
        <ModalFinalizarViagem
          viagem={viagemFinalizar}
          onClose={() => setViagemFinalizar(null)}
          onSalvar={handleFinalizarViagem}
          onReconciliarOperacao={reconciliar(viagemFinalizar, () => setViagemFinalizar(null))}
        />
      )}

      {viagemChegada && (
        <ModalChegadaLocalSvo
          viagem={viagemChegada}
          onClose={() => setViagemChegada(null)}
          onConfirmar={confirmarChegadaComGps}
          onReconciliarOperacao={reconciliar(viagemChegada, () => setViagemChegada(null))}
        />
      )}

      <ConfirmDialog
        isOpen={Boolean(viagemCancelar)}
        title="Cancelar Viagem"
        description={
          viagemCancelar
            ? `Tem certeza que deseja cancelar a viagem #${viagemCancelar.id}? O veículo (${viagemCancelar.veiculo_placa}) e o motorista (${viagemCancelar.motorista_nome}) serão liberados.`
            : ''
        }
        confirmLabel="Sim, Cancelar Viagem"
        cancelLabel="Voltar"
        variant="danger"
        isLoading={cancelandoViagem}
        onConfirm={handleConfirmarCancelamento}
        onClose={() => setViagemCancelar(null)}
      />
    </div>
  );
}
