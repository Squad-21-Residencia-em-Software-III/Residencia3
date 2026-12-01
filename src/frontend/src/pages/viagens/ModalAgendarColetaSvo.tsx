import { EditorRoteiroSvo } from '../../components/roteiro/EditorRoteiroSvo';
import { useRoteiroSvoPorOrdem } from '../../hooks/useRoteiroSvoPorOrdem';
import { roteiroSvoApi, type RoteiroSvoVigente } from '../../services/api/roteiroSvoApi';
import { pontosVisuaisRoteiroSvo, roteiroSvoInicial, serializarRoteiroSvo, validarRoteiroSvo, type LocalSvo, type RoteiroSvo } from '../../utils/roteiroSvo';
import { useEffect, useRef, useState } from 'react';
import type { ChangeEvent, FormEvent } from 'react';
import { AlertTriangle } from 'lucide-react';
import { Alert, Button, Checkbox, IdBadge, Input, Modal, ModalFooter, Select, Textarea } from '../../components/ui';
import { recursoAtivo } from '../../config/recursosBackend';
import { ApiError, mensagemDeErro } from '../../services/api/http';
import { equipesSvoApi, type IntegranteSvo } from '../../services/api/equipesSvoApi';
import { motoristasApi } from '../../services/api/motoristasApi';
import type { EquipeSvo } from '../../types/equipeSvo';
import { periodoConsultaEquipes } from '../../utils/periodoEquipesSvo';
import { SeletorEquipeSvo } from './SeletorEquipeSvo';
import { veiculosApi } from '../../services/api/veiculosApi';
import { viagensApi } from '../../services/api/viagensApi';
import type { Motorista, StatusMotorista } from '../../types/motorista';
import { AGUARDANDO_CNH_NO_PERIODO, motivoImpedimentoCnh } from '../../utils/situacaoCnh';
import type { OcupacaoVeiculoSvo, Veiculo } from '../../types/veiculo';
import {
  CODIGO_CONFIRMAR_INTERVALO,
  type AgendamentoColetaSvoInput,
  type ConflitoIntervaloSvo,
  type OrdemPendenteSvo,
  type Viagem,
} from '../../types/viagem';
import { motivoBloqueioSvo, OcupacaoVeiculoSvoPainel, rotuloOcupacao } from './OcupacaoVeiculoSvo';

interface ModalAgendarColetaSvoProps {
  ordem: OrdemPendenteSvo;
  veiculos: Veiculo[];
  motoristas: Motorista[];
  onClose: () => void;
  /** Chamado só depois que a API confirma o agendamento. */
  onAgendada: () => Promise<void> | void;
  onAtualizarRecursos?: () => Promise<void>;
  viagemReprogramar?: Viagem;
  viagensSvo?: readonly Viagem[];
}

const CABINE_NAO_CADASTRADA = 'Cadastre a lotação da cabine deste veículo para agendar uma coleta com equipe.';
const MOTORISTA_BLOQUEADO: StatusMotorista[] = ['AFASTADO', 'INATIVO'];
const RECURSO_LABEL: Record<ConflitoIntervaloSvo['recurso'], string> = {
  VEICULO: 'Veículo',
  MOTORISTA: 'Motorista',
  EQUIPE: 'Equipe',
  INTEGRANTE: 'Integrante',
};

const horario = (iso: string) =>
  new Date(iso).toLocaleString('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });

/** `datetime-local` (horário local do navegador) para ISO 8601 em UTC. */
const paraIso = (valor: string) => new Date(valor).toISOString();
const paraCampoLocal = (valor?: string | null) => {
  if (!valor) return '';
  const data = new Date(valor);
  if (Number.isNaN(data.getTime())) return '';
  const local = new Date(data.getTime() - data.getTimezoneOffset() * 60_000);
  return local.toISOString().slice(0, 16);
};

function conflitosDoErro(error: ApiError): ConflitoIntervaloSvo[] {
  const contexto = error.contexto as { conflitos?: ConflitoIntervaloSvo[] } | undefined;
  return Array.isArray(contexto?.conflitos) ? contexto.conflitos : [];
}

/**
 * Agendar coleta de uma ordem SVO aguardando alocação (SCRUM-172), em Viagens > SVO.
 * Com o agendamento temporal do backend (SCRUM-182): período previsto, bloqueio de sobreposição
 * e segunda confirmação quando a folga para outra reserva for menor que 20 minutos. Antes dele,
 * aloca veículo e motorista para atendimento imediato, como a API atual faz.
 */
export function ModalAgendarColetaSvo({
  ordem,
  veiculos,
  motoristas,
  onClose,
  onAgendada,
  onAtualizarRecursos,
  viagemReprogramar,
  viagensSvo = [],
}: ModalAgendarColetaSvoProps) {
  const comPeriodo = recursoAtivo('agendamentoTemporalSvo');
  const comRoteiro = comPeriodo && recursoAtivo('mapasSvo') && ordem.ordem_id !== null;
  const veiculosSvo = veiculos.filter((v) => v.tipo_frota === 'SVO' && v.status !== 'MANUTENCAO');
  const motoristasSvo = motoristas.filter(
    (m) => m.tipo_motorista === 'SVO' && !MOTORISTA_BLOQUEADO.includes(m.status),
  );

  const [inicio, setInicio] = useState(() => paraCampoLocal(viagemReprogramar?.inicio_previsto));
  const [fim, setFim] = useState(() => paraCampoLocal(viagemReprogramar?.fim_previsto));
  const [veiculoId, setVeiculoId] = useState(viagemReprogramar ? String(viagemReprogramar.veiculo_id) : veiculosSvo[0] ? String(veiculosSvo[0].id) : '');
  const [motoristaEscolhido, setMotoristaEscolhido] = useState(
    viagemReprogramar ? String(viagemReprogramar.motorista_id) : null,
  );
  const [cnhNoPeriodo, setCnhNoPeriodo] = useState<{
    chave: string; impedimentos: Map<number, string | null>;
  } | null>(null);
  const [erroCnhNoPeriodo, setErroCnhNoPeriodo] = useState<{ chave: string; mensagem: string } | null>(null);
  const [revisaoCnhNoPeriodo, setRevisaoCnhNoPeriodo] = useState(0);
  const periodoValido = inicio && fim && new Date(inicio) < new Date(fim);
  const chaveConsultaCnh = JSON.stringify([comPeriodo, inicio, fim, revisaoCnhNoPeriodo,
    motoristasSvo.map((m) => [m.id, m.status, m.validade_cnh])]);
  const impedimentosCnh = cnhNoPeriodo?.chave === chaveConsultaCnh ? cnhNoPeriodo.impedimentos : null;
  const erroConsultaCnh = erroCnhNoPeriodo?.chave === chaveConsultaCnh ? erroCnhNoPeriodo.mensagem : null;
  const consultandoCnh = Boolean(comPeriodo && periodoValido && !impedimentosCnh && !erroConsultaCnh);
  const impedimentoMotorista = (m: Motorista) => {
    if (!comPeriodo) return motivoImpedimentoCnh(m);
    if (!periodoValido) return 'Informe um período válido.';
    if (erroConsultaCnh) return 'Consulta de elegibilidade indisponível.';
    if (!impedimentosCnh) return AGUARDANDO_CNH_NO_PERIODO;
    const motivo = impedimentosCnh.get(m.id);
    return motivo === undefined ? 'Motorista indisponível para o período.' : motivo;
  };
  const motoristaSelecionado = motoristaEscolhido === null
    ? motoristasSvo.find((m) => !impedimentoMotorista(m))
    : motoristasSvo.find((m) => String(m.id) === motoristaEscolhido);
  const impedimentoSelecionado = motoristaSelecionado && impedimentoMotorista(motoristaSelecionado);
  const motoristaId = motoristaSelecionado && !impedimentoSelecionado ? String(motoristaSelecionado.id) : '';
  const motoristaAnterior = motoristasSvo.find((m) => m.id === viagemReprogramar?.motorista_id);
  const impedimentoAnterior = motoristaAnterior ? impedimentoMotorista(motoristaAnterior) : 'Motorista indisponível.';
  const [equipes, setEquipes] = useState<EquipeSvo[]>([]);
  const [revisaoEquipes, setRevisaoEquipes] = useState(0);
  const [equipeId, setEquipeId] = useState(viagemReprogramar?.equipe_id ? String(viagemReprogramar.equipe_id) : '');
  const [integrantes, setIntegrantes] = useState<IntegranteSvo[]>([]);
  const [selecionados, setSelecionados] = useState<number[]>([]);
  const ordemReprogramadaId = viagemReprogramar?.id;
  const equipeOriginalId = viagemReprogramar?.equipe_id ?? null;
  const [designacoesOriginais, setDesignacoesOriginais] = useState<Awaited<ReturnType<typeof equipesSvoApi.designacoes>> | null>(null);
  const [erroDesignacoes, setErroDesignacoes] = useState<string | null>(null);
  const [erroIntegrantes, setErroIntegrantes] = useState<string | null>(null);
  const [carregandoIntegrantes, setCarregandoIntegrantes] = useState(false);
  const [disponibilidade, setDisponibilidade] = useState<Record<number, boolean> | null>(null);
  const [erroDisponibilidade, setErroDisponibilidade] = useState<string | null>(null);
  const [erroEquipes, setErroEquipes] = useState<string | null>(null);
  const [carregandoEquipes, setCarregandoEquipes] = useState(false);
  const [ocupacoes, setOcupacoes] = useState<OcupacaoVeiculoSvo[]>([]);
  const [erroOcupacao, setErroOcupacao] = useState<string | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [salvando, setSalvando] = useState(false);
  // Pedido de segunda confirmação devolvido pelo servidor (intervalo menor que 20 min)
  const [conflitos, setConflitos] = useState<ConflitoIntervaloSvo[] | null>(null);
  const envioEmCurso = useRef(false);
  const [sede, setSede] = useState<LocalSvo | null>(null);
  const [sedeCarregada, setSedeCarregada] = useState(false);
  const [erroSede, setErroSede] = useState<string | null>(null);
  const [referencia, setReferencia] = useState('');
  const fonte = useRoteiroSvoPorOrdem(comRoteiro ? viagemReprogramar?.id ?? (Number(referencia) || undefined) : undefined);
  const [edicao, setEdicao] = useState<{ roteiro: RoteiroSvo; base: RoteiroSvoVigente | null } | null>(null);
  const [edicaoAnterior, setEdicaoAnterior] = useState<RoteiroSvo | null>(null);
  const [justificativa, setJustificativa] = useState('');
  const [conflitoRoteiro, setConflitoRoteiro] = useState(false);
  const opcoesCompartilhadas = viagensSvo.filter((v) =>
    v.tipo_operacao === 'SVO' && String(v.veiculo_id) === veiculoId && String(v.motorista_id) === motoristaId &&
    ['AGENDADA', 'EM_ANDAMENTO', 'NO_LOCAL'].includes(v.status),
  );
  const problemasRoteiro = edicao ? validarRoteiroSvo(edicao.roteiro) : [];

  const [ciente, setCiente] = useState(false);
  const [tokenConfirmacao, setTokenConfirmacao] = useState<string | null>(null);

  useEffect(() => {
    if (!comPeriodo || !periodoValido) return;
    setCnhNoPeriodo(null);
    setErroCnhNoPeriodo(null);
    const controle = new AbortController();
    motoristasApi.consultarCnhNoPeriodo('SVO', paraIso(fim), controle.signal)
      .then((dados) => {
        if (controle.signal.aborted) return;
        const impedimentos = new Map<number, string | null>();
        for (const m of dados) {
          if (m.impedimento_cnh_no_periodo !== undefined) impedimentos.set(m.id, m.impedimento_cnh_no_periodo);
        }
        setCnhNoPeriodo({ chave: chaveConsultaCnh, impedimentos });
      })
      .catch((erro) => {
        if (!controle.signal.aborted) setErroCnhNoPeriodo({ chave: chaveConsultaCnh, mensagem: mensagemDeErro(erro) });
      });
    return () => controle.abort();
  }, [comPeriodo, periodoValido, fim, chaveConsultaCnh]);

  useEffect(() => {
    let ativo = true;
    veiculosApi
      .listarOcupacaoSvo()
      .then((dados) => ativo && setOcupacoes(dados))
      .catch((error) => ativo && setErroOcupacao(mensagemDeErro(error)));
    return () => {
      ativo = false;
    };
  }, []);

  useEffect(() => {
    let ativo = true;
    setEquipes([]);
    setErroEquipes(null);
    if (comPeriodo && (!inicio || !fim || new Date(fim) <= new Date(inicio))) {
      setCarregandoEquipes(false);
      return () => { ativo = false; };
    }
    const periodo = comPeriodo ? { inicio: paraIso(inicio), fim: paraIso(fim),
      ...(viagemReprogramar ? { ignorar_ordem_id: viagemReprogramar.id } : {}) } : periodoConsultaEquipes();
    setCarregandoEquipes(true);
    equipesSvoApi.listarDisponiveis(periodo)
      .then((resposta) => { if (ativo) setEquipes(resposta.equipes); })
      .catch((error) => { if (ativo) setErroEquipes(mensagemDeErro(error)); })
      .finally(() => { if (ativo) setCarregandoEquipes(false); });
    return () => { ativo = false; };
  }, [comPeriodo, inicio, fim, viagemReprogramar, revisaoEquipes]);

  const ocupacaoDoVeiculo = ocupacoes.find((o) => String(o.id) === veiculoId);
  const lotacaoCabine = veiculosSvo.find((v) => String(v.id) === veiculoId)?.lotacao_cabine;
  const maxIntegrantes = Math.max(0, (lotacaoCabine ?? 0) - 1);

  useEffect(() => {
    if (!ordemReprogramadaId) return;
    let ativo = true;
    setDesignacoesOriginais(null);
    setErroDesignacoes(null);
    equipesSvoApi.designacoes(ordemReprogramadaId).then((designacoes) => {
      if (!ativo) return;
      if (designacoes.iniciada || designacoes.equipe_id !== equipeOriginalId) {
        setErroDesignacoes('A coleta já foi iniciada ou a equipe mudou. Feche o formulário e atualize a lista.');
        return;
      }
      setSelecionados(designacoes.integrantes_ids);
      setDesignacoesOriginais(designacoes);
    }).catch((e) => { if (ativo) setErroDesignacoes(mensagemDeErro(e)); });
    return () => { ativo = false; };
  }, [ordemReprogramadaId, equipeOriginalId]);

  useEffect(() => {
    let ativo = true;
    setIntegrantes([]);
    setErroIntegrantes(null);
    setCarregandoIntegrantes(Boolean(equipeId));
    if (equipeId) {
      equipesSvoApi.integrantesEquipe(Number(equipeId))
        .then((itens) => { if (ativo) setIntegrantes(itens); })
        .catch((e) => { if (ativo) setErroIntegrantes(mensagemDeErro(e)); })
        .finally(() => { if (ativo) setCarregandoIntegrantes(false); });
    }
    return () => { ativo = false; };
  }, [equipeId]);
  useEffect(() => {
    let ativo = true; setDisponibilidade(null); setErroDisponibilidade(null);
    if (!equipeId || (comPeriodo && (!inicio || !fim || new Date(fim) <= new Date(inicio)))) return () => { ativo = false; };
    const periodo = comPeriodo ? { inicio: paraIso(inicio), fim: paraIso(fim), ...(viagemReprogramar ? { ignorar_ordem_id: viagemReprogramar.id } : {}) } : periodoConsultaEquipes();
    equipesSvoApi.disponibilidadeIntegrantes(Number(equipeId), periodo)
      .then((dados) => { if (ativo) setDisponibilidade(Object.fromEntries(dados.map((i) => [i.id, i.disponivel]))); })
      .catch((e) => { if (ativo) setErroDisponibilidade(mensagemDeErro(e)); });
    return () => { ativo = false; };
  }, [equipeId, comPeriodo, inicio, fim, viagemReprogramar]);
  const bloqueio = !comPeriodo && ocupacaoDoVeiculo ? motivoBloqueioSvo(ocupacaoDoVeiculo) : null;

  // Qualquer mudança invalida a confirmação anterior: o servidor precisa validar de novo
  const alterar = (setter: (valor: string) => void) => (valor: string) => {
    setter(valor);
    setConflitos(null);
    setTokenConfirmacao(null);
    setCiente(false);
    setErro(null);
  };

  useEffect(() => {
    if (!comRoteiro) return;
    const controle = new AbortController();
    roteiroSvoApi.sede(controle.signal).then((dados) => {
      if (!controle.signal.aborted) setSede(dados);
    }).catch((error) => {
      if (!controle.signal.aborted) setErroSede(mensagemDeErro(error));
    }).finally(() => { if (!controle.signal.aborted) setSedeCarregada(true); });
    return () => controle.abort();
  }, [comRoteiro]);

  function iniciarRoteiro(base: RoteiroSvoVigente | null) {
    if (ordem.ordem_id === null) return;
    if (edicao) setEdicaoAnterior(edicao.roteiro);
    const localSalvo = (endereco: string, latitude?: number | null, longitude?: number | null): LocalSvo => ({
      endereco,
      coordenadas: latitude != null && longitude != null ? { latitude, longitude } : null,
    });
    const inicial = roteiroSvoInicial([{
      ordemId: ordem.ordem_id,
      localOcorrencia: localSalvo(ordem.local_ocorrencia, ordem.local_lat, ordem.local_lng),
      destino: ordem.destino ? localSalvo(ordem.destino, ordem.destino_lat, ordem.destino_lng) : undefined,
    }], sede);
    setEdicao({
      base,
      roteiro: base ? {
        ...base.roteiro,
        etapas: viagemReprogramar ? base.roteiro.etapas : [...base.roteiro.etapas, ...inicial.etapas],
      } : inicial,
    });
    setConflitoRoteiro(false);
    setErro(null);
    setConflitos(null);
    setTokenConfirmacao(null);
    setCiente(false);
  }

  const aguardandoDesignacoes = Boolean(ordemReprogramadaId && !designacoesOriginais);
  const selecionadosSemVinculo = selecionados.filter((id) => !integrantes.some((item) => item.id === id));

  function validar(): string | null {
    if (comRoteiro && viagemReprogramar && (fonte.carregando || fonte.erro)) {
      return fonte.erro ?? 'Aguarde a consulta do roteiro atual.';
    }
    if (comRoteiro && (referencia || fonte.dados) && !edicao) return 'Carregue o roteiro do deslocamento selecionado.';
    if (edicao && conflitoRoteiro) return 'Compare a versão publicada antes de reenviar o agendamento.';
    if (edicao && problemasRoteiro.length) return problemasRoteiro[0]!.mensagem;
    if (edicao && justificativa.trim().length < 3) return 'Informe uma justificativa com pelo menos 3 caracteres.';
    if (edicao?.base && !viagemReprogramar && !opcoesCompartilhadas.some((v) => String(v.id) === referencia)) {
      return 'O deslocamento compartilhado usa outro veículo ou motorista. Verifique os recursos selecionados.';
    }
    if (aguardandoDesignacoes) return erroDesignacoes ?? 'Aguarde o carregamento das designações atuais.';
    if (comPeriodo) {
      if (!inicio || !fim) return 'Informe o início e o término previstos da coleta.';
      if (!periodoValido) return 'O término previsto deve ser depois do início.';
      if (new Date(inicio) < new Date(Date.now() - 60_000)) return 'O início previsto não pode estar no passado.';
    }
    if (impedimentoSelecionado) return impedimentoSelecionado;
    if (!veiculosSvo.some((v) => String(v.id) === veiculoId) || !motoristasSvo.some((m) => String(m.id) === motoristaId)) return 'Selecione o veículo e o motorista da coleta.';
    if (bloqueio) return bloqueio;
    if (equipeId && lotacaoCabine == null) return CABINE_NAO_CADASTRADA;
    if (equipeId && !equipes.some((e) => String(e.id) === equipeId)) return 'A equipe selecionada não está mais disponível.';
    if (equipeId && (carregandoIntegrantes || erroIntegrantes)) return 'Não foi possível confirmar os integrantes da equipe.';
    if (equipeId && (!disponibilidade || erroDisponibilidade)) return 'Aguarde ou verifique a disponibilidade dos integrantes.';
    if (equipeId && selecionadosSemVinculo.length) return 'Remova os participantes que não têm mais vínculo ativo.';
    if (equipeId && selecionados.some((id) => disponibilidade?.[id] !== true)) return 'Um integrante selecionado está indisponível no período.';
    if (equipeId && selecionados.length < 1) return 'Selecione pelo menos um integrante da equipe.';
    if (equipeId && selecionados.length > maxIntegrantes) return 'A lotação da cabine não comporta os integrantes selecionados.';
    return null;
  }

  async function enviar(confirmarIntervalo: boolean) {
    const problema = validar();
    if (problema) {
      setErro(problema);
      return;
    }
    if (envioEmCurso.current) return;
    const dados: AgendamentoColetaSvoInput = {
      solicitacao_id: ordem.solicitacao_id,
      ...(comRoteiro && edicao ? { roteiro_svo: {
        versao: edicao.base?.versao ?? 0,
        ...(edicao.base ? { deslocamentoId: edicao.base.deslocamentoId } : {}),
        justificativa: justificativa.trim(),
        roteiro: serializarRoteiroSvo(edicao.roteiro),
      } } : {}),
      veiculo_id: Number(veiculoId),
      motorista_id: Number(motoristaId),
      ...(viagemReprogramar?.capacidade_utilizada
        ? { capacidade_utilizada: viagemReprogramar.capacidade_utilizada } : {}),
      ...(equipeId ? { equipe_id: Number(equipeId) } : {}),
      ...(equipeId ? { integrantes_ids: selecionados } : {}),
      ...(comPeriodo
        ? {
            inicio_previsto: paraIso(inicio),
            fim_previsto: paraIso(fim),
            ...(confirmarIntervalo && tokenConfirmacao
              ? { confirmar_intervalo_reduzido: true, token_confirmacao: tokenConfirmacao } : {}),
          }
        : {}),
    };

    envioEmCurso.current = true;
    setSalvando(true);
    setErro(null);
    try {
      if (viagemReprogramar) await viagensApi.reprogramarColetaSvo(viagemReprogramar.id, dados);
      else await viagensApi.agendarColetaSvo(dados);
      await onAgendada();
      onClose();
    } catch (error) {
      envioEmCurso.current = false;
      setSalvando(false);
      if (
        comPeriodo &&
        error instanceof ApiError &&
        error.codigo === CODIGO_CONFIRMAR_INTERVALO
      ) {
        setConflitos(conflitosDoErro(error));
        const contexto = error.contexto as { token_confirmacao?: unknown } | undefined;
        setTokenConfirmacao(typeof contexto?.token_confirmacao === 'string' ? contexto.token_confirmacao : null);
        setCiente(false);
        return;
      }
      if (edicao?.base && error instanceof ApiError && error.status === 409) {
        fonte.recarregar();
        setConflitoRoteiro(true);
      }
      // Sobreposição real, recurso ocupado, CNH ou capacidade: só a mensagem, sem forçar
      setConflitos(null);
      setErro(mensagemDeErro(error));
      // Atualizações são informativas: o backend continua decidindo a disponibilidade temporal.
      setRevisaoEquipes((valor) => valor + 1);
      void veiculosApi.listarOcupacaoSvo().then((dados) => { setOcupacoes(dados); setErroOcupacao(null); }).catch((e) => setErroOcupacao(mensagemDeErro(e)));
      if (onAtualizarRecursos) void onAtualizarRecursos().catch((e) => setErroOcupacao(`Não foi possível atualizar os recursos: ${mensagemDeErro(e)}`));
    }
  }

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    void enviar(false);
  };

  return (
    <Modal title={viagemReprogramar ? 'Reagendar coleta SVO' : 'Agendar coleta SVO'} onClose={onClose} gerenciarFoco bloquearFechamento={salvando} maxWidth="600px">
      <form onSubmit={handleSubmit} noValidate>
        <fieldset className="min-w-0" disabled={salvando || aguardandoDesignacoes}>
        {erroDesignacoes && <Alert tone="danger" className="mb-4">{erroDesignacoes}</Alert>}
        {aguardandoDesignacoes && !erroDesignacoes && <p role="status">Carregando participantes da coleta…</p>}
        {erro && (
          <Alert tone="danger" className="mb-4">
            {erro}
          </Alert>
        )}

        <div className="mb-4 rounded-lg border border-divider bg-surface-alt p-3.5 text-sm">
          <div className="flex flex-wrap items-center gap-2 font-semibold text-slate-900">
            {ordem.ordem_id !== null && <IdBadge id={`Ordem #${ordem.ordem_id}`} />}
            <span>Solicitação SVO #{ordem.solicitacao_id}</span>
          </div>
          <p className="mt-1 text-slate-600">{ordem.local_ocorrencia}</p>
        </div>

        {comPeriodo ? (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Input
              label="Início previsto *"
              type="datetime-local"
              value={inicio}
              onChange={(e: ChangeEvent<HTMLInputElement>) => {
                setCnhNoPeriodo(null);
                setErroCnhNoPeriodo(null);
                alterar(setInicio)(e.target.value);
              }}
              required
            />
            <Input
              label="Término previsto *"
              type="datetime-local"
              value={fim}
              min={inicio || undefined}
              onChange={(e: ChangeEvent<HTMLInputElement>) => {
                setCnhNoPeriodo(null);
                setErroCnhNoPeriodo(null);
                alterar(setFim)(e.target.value);
              }}
              required
            />
          </div>
        ) : (
          <Alert tone="info" className="mb-3.5">
            A coleta será alocada para atendimento imediato.
          </Alert>
        )}

        {comPeriodo && <Alert tone="info" className="mb-3.5">A ocupação exibida é atual. A disponibilidade para o período escolhido será validada pelo servidor ao agendar.</Alert>}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Select
            label="Veículo SVO *"
            value={veiculoId}
            onChange={(e: ChangeEvent<HTMLSelectElement>) => alterar(setVeiculoId)(e.target.value)}
            required
          >
            {veiculosSvo.length === 0 && <option value="">Nenhum veículo SVO elegível cadastrado</option>}
            {veiculosSvo.map((v) => {
              const ocupacao = ocupacoes.find((o) => o.id === v.id);
              return (
                <option key={v.id} value={v.id}>
                  {v.modelo} ({v.placa}){ocupacao ? ` — ocupação atual: ${rotuloOcupacao(ocupacao)}` : ''}
                </option>
              );
            })}
          </Select>

          <Select
            label="Motorista SVO *"
            value={motoristaId}
            onChange={(e: ChangeEvent<HTMLSelectElement>) =>
              alterar((valor) => setMotoristaEscolhido(valor))(e.target.value)
            }
            required
          >
            <option value="">{motoristasSvo.length === 0 ? 'Nenhum motorista SVO disponível' : 'Selecione um motorista'}</option>
            {motoristasSvo.map((m) => {
              const impedimento = impedimentoMotorista(m);
              const atual = viagemReprogramar?.motorista_id === m.id;
              return (
                <option key={m.id} value={m.id} disabled={Boolean(impedimento)}>
                  {m.nome} (CNH {m.categoria_cnh}){atual ? ' — designado anteriormente' : ''}{impedimento ? ` — ${impedimento}` : ''}
                </option>
              );
            })}
          </Select>
        </div>

        {viagemReprogramar && impedimentoAnterior && (
          <Alert tone="warning" className="mb-3.5">
            Motorista designado anteriormente: {viagemReprogramar.motorista_nome}. {impedimentoAnterior}
          </Alert>
        )}
        {erroConsultaCnh && <Alert tone="warning" className="mb-3.5">Não foi possível consultar a elegibilidade: {erroConsultaCnh}</Alert>}
        {comPeriodo && periodoValido && (
          <div className="mb-3.5 flex flex-wrap items-center gap-2">
            {consultandoCnh && <p role="status">Consultando elegibilidade da CNH…</p>}
            <Button type="button" variant="outline" disabled={salvando || consultandoCnh}
              onClick={() => setRevisaoCnhNoPeriodo((v) => v + 1)}>
              {erroConsultaCnh ? 'Tentar novamente' : 'Atualizar elegibilidade'}
            </Button>
          </div>
        )}

        <SeletorEquipeSvo equipes={equipes} carregando={carregandoEquipes} erro={erroEquipes}
          valor={equipeId} onChange={(valor) => {
            setSelecionados(designacoesOriginais && valor === String(designacoesOriginais.equipe_id) ? designacoesOriginais.integrantes_ids : []);
            alterar(setEquipeId)(valor);
          }} />

        {equipeId && <fieldset className="mt-4 space-y-2">
          <legend className="font-semibold">Integrantes da coleta</legend>
          {lotacaoCabine == null
            ? erro !== CABINE_NAO_CADASTRADA && <Alert tone="warning">{CABINE_NAO_CADASTRADA}</Alert>
            : <p className="text-sm text-slate-600">Vagas para integrantes: {maxIntegrantes} (uma vaga é reservada ao motorista).</p>}
          {carregandoIntegrantes && <p>Carregando integrantes...</p>}
          {erroIntegrantes && <Alert tone="danger">{erroIntegrantes}</Alert>}
          {erroDisponibilidade && <Alert tone="danger">{erroDisponibilidade}</Alert>}
          {!carregandoIntegrantes && !erroIntegrantes && integrantes.length === 0 && <p>Nenhum integrante vinculado à equipe.</p>}
          {!carregandoIntegrantes && !erroIntegrantes && selecionadosSemVinculo.map((id) => (
            <div key={id} className="flex flex-wrap items-center gap-2">
              <span>Integrante #{id} sem vínculo ativo</span>
              <Button type="button" variant="outline" size="sm" onClick={() => {
                setSelecionados((atual) => atual.filter((item) => item !== id));
                setConflitos(null);
              }}>Remover integrante #{id}</Button>
            </div>
          ))}
          {integrantes.map((item) => <Checkbox key={item.id} checked={selecionados.includes(item.id)}
              disabled={!selecionados.includes(item.id) && (selecionados.length >= maxIntegrantes || disponibilidade?.[item.id] !== true)}
              onChange={(e) => { setSelecionados((atual) => e.target.checked ? [...atual, item.id] : atual.filter((id) => id !== item.id)); setConflitos(null); setTokenConfirmacao(null); setCiente(false); }}>
            {item.nome}{disponibilidade?.[item.id] === false ? ' — indisponível' : ''}
          </Checkbox>)}
        </fieldset>}

        {erroOcupacao && (
          <Alert tone="warning" className="mt-3.5">
            Não foi possível carregar a ocupação dos veículos: {erroOcupacao}
          </Alert>
        )}
        {ocupacaoDoVeiculo && <OcupacaoVeiculoSvoPainel veiculo={ocupacaoDoVeiculo} apenasInformativo={comPeriodo} />}

        {conflitos && (
          <div
            role="alert"
            className="mt-4 rounded-lg border border-amber-300 bg-amber-50 p-3.5 text-sm text-amber-900"
          >
            <p className="flex items-center gap-1.5 font-bold">
              <AlertTriangle size={15} /> Intervalo menor que 20 minutos
            </p>
            <p className="mt-1">
              Há pouco tempo livre entre esta coleta e outra reserva do mesmo recurso. Um atraso na
              coleta anterior pode atrasar esta.
            </p>
            {conflitos.length > 0 && (
              <ul className="mt-2 list-disc space-y-0.5 pl-5">
                {conflitos.map((c, i) => (
                  <li key={i}>
                    {RECURSO_LABEL[c.recurso] ?? c.recurso} {c.descricao}: reserva de{' '}
                    {horario(c.inicio)} a {horario(c.fim)} ({c.intervalo_minutos} min de intervalo)
                  </li>
                ))}
              </ul>
            )}
            <label className="mt-3 flex items-start gap-2 font-medium">
              <input
                type="checkbox"
                checked={ciente}
                onChange={(e) => setCiente(e.target.checked)}
                className="mt-0.5"
              />
              Estou ciente do intervalo reduzido e quero agendar mesmo assim.
            </label>
          </div>
        )}

        </fieldset>
        {comRoteiro && <section className="my-4 min-w-0 space-y-3" aria-label="Planejamento do roteiro">
          {erroSede && <Alert tone="info">Sede indisponível. Você pode informar os endereços manualmente.</Alert>}
          {!edicao && !viagemReprogramar && <>
            {opcoesCompartilhadas.length > 0 && <Select label="Ordem de um deslocamento existente" value={referencia}
              disabled={salvando} onChange={(e) => setReferencia(e.target.value)}>
              <option value="">Novo deslocamento</option>
              {opcoesCompartilhadas.map((v) => <option key={v.id} value={v.id}>Ordem #{v.id}</option>)}
            </Select>}
            {!referencia && <Button type="button" variant="outline" disabled={salvando || !sedeCarregada}
              onClick={() => iniciarRoteiro(null)}>Planejar novo roteiro</Button>}
          </>}
          {(referencia || viagemReprogramar) && !edicao && <>
            {fonte.carregando && <p role="status">Consultando roteiro…</p>}
            {fonte.erro && <Alert tone="danger">{fonte.erro}{' '}
              <Button type="button" variant="outline" onClick={fonte.recarregar}>Tentar novamente</Button>
            </Alert>}
            {!fonte.carregando && !fonte.erro && referencia && !fonte.dados && <p>Esta ordem não tem um roteiro publicado.</p>}
            {fonte.dados && <Button type="button" variant="outline" disabled={salvando || !sedeCarregada}
              onClick={() => iniciarRoteiro(fonte.dados)}>Carregar roteiro v{fonte.dados.versao}</Button>}
          </>}
          {edicao && <>
            {conflitoRoteiro && <Alert tone="warning">
              Sua edição está aberta. {fonte.carregando ? 'Consultando a versão publicada…' : fonte.erro ??
                (fonte.dados ? `Versão publicada: ${fonte.dados.versao}.` : 'O roteiro publicado está indisponível.')}
              {fonte.dados && <details><summary className="cursor-pointer">Ver versão publicada</summary>
                <ol className="list-inside list-decimal break-words text-sm">
                  {pontosVisuaisRoteiroSvo(fonte.dados.roteiro).map((ponto) => <li key={ponto.id ?? ponto.tipo}>
                    {ponto.rotulo} · {ponto.endereco}
                    {ponto.coordenadas && ` (${ponto.coordenadas.latitude}, ${ponto.coordenadas.longitude})`}
                  </li>)}
                </ol>
              </details>}
              {fonte.dados && (fonte.dados.deslocamentoId !== edicao.base?.deslocamentoId ||
                fonte.dados.versao !== edicao.base?.versao || fonte.dados.status !== edicao.base?.status ||
                fonte.dados.roteiro.etapas.some((e, i) => e.realizadaEm !== edicao.base?.roteiro.etapas[i]?.realizadaEm)) &&
                <Button type="button" variant="outline" onClick={() => iniciarRoteiro(fonte.dados)}>
                  Usar versão publicada como base
                </Button>}
              {fonte.dados && fonte.dados.deslocamentoId === edicao.base?.deslocamentoId &&
                fonte.dados.versao === edicao.base?.versao && fonte.dados.status === edicao.base?.status &&
                fonte.dados.roteiro.etapas.every((e, i) => e.realizadaEm === edicao.base?.roteiro.etapas[i]?.realizadaEm) &&
                <Button type="button" variant="outline" onClick={() => setConflitoRoteiro(false)}>Continuar editando</Button>}
              {fonte.erro && <Button type="button" variant="outline" onClick={fonte.recarregar}>Consultar novamente</Button>}
            </Alert>}
            {edicaoAnterior && <details><summary className="cursor-pointer">Consultar a edição anterior</summary>
              <ol className="list-inside list-decimal break-words text-sm">
                {pontosVisuaisRoteiroSvo(edicaoAnterior).map((ponto) => <li key={ponto.id ?? ponto.tipo}>
                  {ponto.rotulo} · {ponto.endereco}
                  {ponto.coordenadas && ` (${ponto.coordenadas.latitude}, ${ponto.coordenadas.longitude})`}
                </li>)}
              </ol>
            </details>}
            <EditorRoteiroSvo chaveRegistro={`agendamento-${ordem.ordem_id}-${edicao.base?.deslocamentoId ?? 0}-${edicao.base?.versao ?? 0}`}
              roteiro={edicao.roteiro} desabilitado={salvando}
              origemBloqueada={edicao.base?.status === 'EM_CURSO'}
              etapasRealizadas={new Set(edicao.base?.roteiro.etapas.filter((e) => e.realizadaEm).map((e) => e.id))}
              problemas={problemasRoteiro}
              onChange={(roteiro) => {
                setEdicao({ ...edicao, roteiro });
                setConflitos(null);
                setTokenConfirmacao(null);
                setCiente(false);
              }} />
            <Textarea label="Justificativa do roteiro" maxLength={500} value={justificativa} disabled={salvando}
              onChange={(e) => setJustificativa(e.target.value)} />
            {!viagemReprogramar && <Button type="button" variant="outline" disabled={salvando} onClick={() => {
              setEdicao(null);
              setEdicaoAnterior(null);
              setReferencia('');
              setConflitoRoteiro(false);
              setConflitos(null);
              setTokenConfirmacao(null);
              setCiente(false);
            }}>Remover roteiro deste agendamento</Button>}
          </>}
        </section>}

        <ModalFooter>
          <Button variant="ghost" type="button" onClick={onClose} disabled={salvando}>
            Cancelar
          </Button>
          {conflitos ? (
            <Button
              type="button"
              onClick={() => void enviar(true)}
              disabled={!ciente || !tokenConfirmacao || salvando || aguardandoDesignacoes || !motoristaId}
            >
              {salvando ? 'Agendando...' : 'Confirmar agendamento'}
            </Button>
          ) : (
            <Button type="submit" disabled={salvando || aguardandoDesignacoes || Boolean(bloqueio) || veiculosSvo.length === 0 ||
              motoristasSvo.length === 0 || ((!comPeriodo || Boolean(periodoValido)) && !motoristaId)}>
              {salvando ? 'Agendando...' : viagemReprogramar ? 'Reagendar coleta' : 'Agendar coleta'}
            </Button>
          )}
        </ModalFooter>
      </form>
    </Modal>
  );
}
