import { useCallback, useEffect, useMemo, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { CalendarClock, CameraOff, ChevronRight, Flag, MapPin, Play } from 'lucide-react';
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
import { cn } from '../utils/cn';
import { DrawerDetalhesViagem } from './viagens/DrawerDetalhesViagem';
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
  const { pode, abasDeViagens } = usePermissao();
  const abas = abasDeViagens();
  const { ativa, mudar } = useAbaOperacao(abas);
  const { filtros, atualizarFiltros } = useFiltrosPorOperacao(ativa, FILTROS_INICIAIS);

  if (!ativa) return null;

  // O Gestor SVO só acompanha, no Administrativo, as viagens que ele mesmo pediu (SCRUM-179)
  const somenteProprias =
    ativa === 'ADMINISTRATIVA' &&
    !pode('viagens.operacaoAdministrativa') &&
    pode('viagens.acompanharProprias');

  return (
    <div className="grid w-full min-w-0 gap-5">
      <SeletorOperacao operacoes={abas} ativa={ativa} onChange={mudar} />
      <div key={ativa} className="animate-tab-fade">
        <PainelViagens
          operacao={ativa}
          somenteProprias={somenteProprias}
          filtros={filtros}
          atualizarFiltros={atualizarFiltros}
        />
      </div>
    </div>
  );
}

interface PainelViagensProps {
  operacao: TipoOperacaoViagem;
  /** Só as viagens pedidas pelo próprio usuário, sem ações de gestão. */
  somenteProprias: boolean;
  filtros: FiltrosViagens;
  atualizarFiltros: (parcial: Partial<FiltrosViagens>) => void;
}

function PainelViagens({
  operacao,
  somenteProprias,
  filtros,
  atualizarFiltros,
}: PainelViagensProps) {
  const location = useLocation();
  const { pode, podeNaFrota } = usePermissao();
  const isSvo = operacao === 'SVO';
  // Fotos do odômetro (SCRUM-203): cada gestor só na própria operação; o Administrador nas duas
  const podeConsultarOdometro =
    !somenteProprias &&
    podeNaFrota('evidenciasOdometro.ver', operacao);
  const [configuracaoOdometro, setConfiguracaoOdometro] = useState<Awaited<
    ReturnType<typeof evidenciasOdometroApi.configuracao>
  > | null>(null);
  const podeVerFotos = podeConsultarOdometro && configuracaoOdometro?.fotos_disponiveis;
  const podeDecidirExcecoes = podeConsultarOdometro && configuracaoOdometro?.excecoes_disponiveis;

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
  const podeAlocarSvo = isSvo && pode('viagens.alocarSvo');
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
  const [filaExcecoesAberta, setFilaExcecoesAberta] = useState(false);
  const [dadosNovaViagem, setDadosNovaViagem] = useState<DadosNovaViagem | null>(null);

  // Ordens SVO aguardando agendamento (só para quem aloca coletas)
  const [pendentes, setPendentes] = useState<OrdemPendenteSvo[]>([]);
  const [carregandoPendentes, setCarregandoPendentes] = useState(podeAlocarSvo);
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
    if (podeAlocarSvo) {
      try {
        setAlertasSvo(await viagensApi.listarAlertasSvo());
        setErroAlertas(null);
      } catch (error) {
        setErroAlertas(mensagemDeErro(error));
      }
    }
    try {
      const lista = somenteProprias
        ? await viagensApi.listarMinhasAdministrativas()
        : await viagensApi.listar();
      // A API lista as duas operações a quem gerencia as duas; cada aba mostra só a sua
      setViagens(lista.filter((v) => v.tipo_operacao === operacao));
      setErroCarga(null);
    } catch (error) {
      setErroCarga(mensagemDeErro(error));
    } finally {
      setCarregando(false);
    }
  }, [operacao, somenteProprias, podeAlocarSvo]);

  useEffect(() => {
    carregarViagens();
  }, [carregarViagens]);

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
    if (!podeAlocarSvo) return;
    setCarregandoPendentes(true);
    try {
      setPendentes(await viagensApi.listarOrdensPendentesSvo());
      setErroPendentes(null);
    } catch (error) {
      setPendentes([]);
      setErroPendentes(mensagemDeErro(error));
    } finally {
      setCarregandoPendentes(false);
    }
  }, [podeAlocarSvo]);

  useEffect(() => {
    void carregarPendentes();
  }, [carregarPendentes]);

  // Atalho de Solicitações SVO: abre o agendamento da ordem confirmada
  const solicitacaoSvoDoAtalho: number | undefined = location.state?.agendarSolicitacaoSvoId;
  const [atalhoUsado, setAtalhoUsado] = useState(false);
  useEffect(() => {
    if (atalhoUsado || !solicitacaoSvoDoAtalho || carregandoPendentes) return;
    const ordem = pendentes.find((p) => p.solicitacao_id === solicitacaoSvoDoAtalho);
    if (ordem) setOrdemAgendar(ordem);
    setAtalhoUsado(true);
  }, [atalhoUsado, solicitacaoSvoDoAtalho, carregandoPendentes, pendentes]);

  // Veículos e motoristas buscados a cada abertura, para refletir os status atuais
  useEffect(() => {
    if (!ordemAgendar) {
      setDadosAgendarColeta(null);
      return;
    }
    let ativo = true;
    Promise.all([veiculosApi.listar(), motoristasApi.listar()])
      .then(([veiculos, motoristas]) => {
        if (ativo) setDadosAgendarColeta({ ordem: ordemAgendar, veiculos, motoristas });
      })
      .catch((error) => {
        if (!ativo) return;
        setOrdemAgendar(null);
        exibirFeedback(mensagemDeErro(error), true);
      });
    return () => {
      ativo = false;
    };
  }, [ordemAgendar]);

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
          className="px-5 py-4"
        />
        <MetricCard
          label="Em Andamento"
          value={totais.emAndamento}
          tone="primary"
          isActive={filtroStatus === statusEmAndamento}
          onClick={() => filtrarPorStatus(statusEmAndamento)}
          className="px-5 py-4"
        />
        <MetricCard
          label="Agendadas"
          value={totais.agendadas}
          tone="purple"
          isActive={filtroStatus === 'AGENDADA'}
          onClick={() => filtrarPorStatus('AGENDADA')}
          className="px-5 py-4"
        />
        <MetricCard
          label="Concluídas"
          value={totais.concluidas}
          tone="success"
          isActive={filtroStatus === 'CONCLUIDA'}
          onClick={() => filtrarPorStatus('CONCLUIDA')}
          className="px-5 py-4"
        />
      </div>

      {somenteProprias && (
        <Alert tone="info">
          Aqui aparecem só as viagens administrativas das solicitações feitas por você.
        </Alert>
      )}

      {podeAlocarSvo && (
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
                        ? `Não foi possível carregar as ordens: ${erroPendentes}`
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
                      <Button
                        size="sm"
                        onClick={() => setOrdemAgendar(o)}
                      >
                        <CalendarClock size={13} className="mr-1" /> Agendar coleta
                      </Button>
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
          actions={
            !somenteProprias ? (
              <>
                {podeDecidirExcecoes && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => setFilaExcecoesAberta(true)}
                  >
                    <CameraOff size={13} aria-hidden="true" /> Pedidos sem foto
                  </Button>
                )}
                <BotaoExportarRelatorio tipo="viagens" />
              </>
            ) : undefined
          }
          newLabel={podeAgendar ? 'Agendar Viagem' : undefined}
          onNew={podeAgendar ? () => setModalNovaAberto(true) : undefined}
          onFilter={() => atualizarFiltros({ abertos: !filtrosAbertos })}
          isFilterActive={
            filtroStatus !== 'TODOS' ||
            filtroMotorista !== 'TODOS' ||
            filtroVeiculo !== 'TODOS' ||
            Boolean(busca) ||
            filtrosAbertos
          }
        />

        <TableFilterCollapse isOpen={filtrosAbertos}>
          {/* Busca por campo de texto na esquerda */}
          <SearchInput
            value={busca}
            onChange={(busca) => atualizarFiltros({ busca })}
            placeholder={
              somenteProprias ? 'Buscar por trajeto...' : 'Buscar por trajeto, condutor ou placa...'
            }
          />

          {/* Filtros em dropdown na sequência */}
          <FilterSelect
            aria-label="Filtrar por status"
            value={filtroStatus}
            onChange={(val) => atualizarFiltros({ status: val as FiltroStatusViagem })}
            options={[
              { value: 'TODOS', label: 'Todos os status' },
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
              options={[{ value: 'TODOS', label: 'Todos os motoristas' }, ...opcoesMotoristas]}
            />
          )}

          {!somenteProprias && (
            <FilterSelect
              aria-label="Filtrar por veículo"
              value={filtroVeiculo}
              onChange={(veiculo) => atualizarFiltros({ veiculo })}
              options={[{ value: 'TODOS', label: 'Todos os veículos' }, ...opcoesVeiculos]}
            />
          )}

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

        <Table>
          <colgroup>
            <col className="w-[65px]" />
            <col className="w-[85px]" />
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
            <col className="w-[200px]" />
          </colgroup>
          <thead>
            <tr>
              <SortableHeader
                className="pr-1.5"
                label="ID"
                direction={direcaoDe('id')}
                onSort={() => alternarOrdenacao('id')}
              />
              <SortableHeader
                className="px-1.5 pr-3"
                label="Operação"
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
              {/* SCRUM-315: coluna fixa à direita; com a tabela larga, as ações não somem na rolagem */}
              <th className="sticky right-0 z-[1] bg-surface shadow-[-8px_0_8px_-8px_rgba(15,23,42,0.18)] text-right">Ações</th>
            </tr>
          </thead>
          <tbody>
            {filtradas.length === 0 ? (
              <tr>
                <td colSpan={somenteProprias ? 6 : 9} className="p-9 text-center text-text-muted">
                  {carregando ? textos.carregando : (erroCarga ?? textos.vazio)}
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
                    onClick={(event) => {
                      if ((event.target as HTMLElement).closest('button, a, input, select, textarea, [role=button]')) return;
                      setChaveDetalhes(chave);
                    }}
                    className="group cursor-pointer transition-colors duration-150 hover:!bg-surface-hover"
                    title="Clique para ver os detalhes da viagem"
                  >
                    <td className="pr-1.5">
                      <IdBadge id={`#${v.id}`} />
                    </td>
                    <td className="px-1.5 pr-3">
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
                    </td>
                    <td>
                      <div className="flex flex-col gap-0.5">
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
                      </div>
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
                    <td className="sticky right-0 z-[1] bg-surface shadow-[-8px_0_8px_-8px_rgba(15,23,42,0.18)] text-right whitespace-nowrap group-hover:bg-surface-hover">
                      {/* SCRUM-315: ações empilhadas. Lado a lado, "Cancelar" ficava fora da área visível da
                          tabela em telas de notebook (1366 px), atrás de uma rolagem horizontal sem indicação. */}
                      <div className="inline-flex flex-col items-stretch gap-1.5">
                        {v.status === 'AGENDADA' && (
                          <>
                            {podeReprogramarAdministrativa(v, podeAgendar) && (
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
                            )}
                            {podeAlocarSvo && (
                              <Button
                                variant="outline"
                                size="sm"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setViagemReprogramar(v);
                                  setOrdemAgendar({
                                    ordem_id: v.id,
                                    solicitacao_id: v.solicitacao_id,
                                    local_ocorrencia: v.destino ?? '',
                                    material_sensivel: false,
                                    confirmado_em: null,
                                  });
                                }}
                              >
                                Reagendar coleta
                              </Button>
                            )}
                            {podeExecutar && (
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
                            )}
                            {podeCancelar && (
                              <Button
                                variant="danger-outline"
                                size="sm"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setViagemCancelar(v);
                                }}
                                title="Cancelar viagem e liberar veículo e motorista"
                              >
                                Cancelar
                              </Button>
                            )}
                          </>
                        )}
                        {podeRegistrarChegada &&
                          v.tipo_operacao === 'SVO' &&
                          v.status === 'EM_ANDAMENTO' && (
                            <Button
                              variant="outline"
                              size="sm"
                              disabled={chegadasPendentes.has(v.id)}
                              aria-busy={chegadasPendentes.has(v.id)}
                              onClick={(e) => {
                                e.stopPropagation();
                                void handleRegistrarChegada(v);
                              }}
                            >
                              {chegadasPendentes.has(v.id)
                                ? 'Registrando chegada…'
                                : 'Cheguei ao local'}
                            </Button>
                          )}
                        {viagemEmCurso(v.status) && podeExecutar && (
                          <Button
                            variant="primary"
                            size="sm"
                            onClick={(e) => {
                              e.stopPropagation();
                              setViagemFinalizar(v);
                            }}
                            disabled={isSvo && chegadasPendentes.has(v.id)}
                            title="Registrar retorno da viagem"
                          >
                            <Flag size={13} className="mr-1" /> Finalizar
                          </Button>
                        )}
                        <button
                          type="button"
                          className="inline-flex h-7 w-7 items-center justify-center rounded-md text-text-muted transition-all duration-200 group-hover:translate-x-0.5 group-hover:bg-primary/10 group-hover:text-primary focus-visible:ring-2 focus-visible:ring-primary"
                          title="Ver detalhes da viagem"
                          aria-label="Ver detalhes da viagem"
                          onClick={(e) => {
                            e.stopPropagation();
                            setChaveDetalhes(chave);
                          }}
                        >
                          <ChevronRight size={15} aria-hidden="true" />
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </Table>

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

      {dadosAgendarColeta && (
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

      {filaExcecoesAberta && podeDecidirExcecoes && (
        <ModalExcecoesOdometro tipo={operacao} onClose={() => setFilaExcecoesAberta(false)} />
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
