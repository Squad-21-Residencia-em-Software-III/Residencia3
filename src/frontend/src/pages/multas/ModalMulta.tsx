import { useMemo, useState, useEffect, useRef } from 'react';
import type { ChangeEvent, FormEvent } from 'react';
import { Alert, Button, Input, Modal, Select } from '../../components/ui';
import { LABELS_STATUS_MULTA, STATUS_MULTA } from '../../types/multa';
import type {
  DecisaoVinculoInput,
  Multa,
  NovaMultaInput,
  StatusPagamentoMulta,
  SugestaoMotoristas,
} from '../../types/multa';
import type { Veiculo } from '../../types/veiculo';
import type { Motorista } from '../../types/motorista';
import { veiculosApi } from '../../services/api/veiculosApi';
import { motoristasApi } from '../../services/api/motoristasApi';
import { multasApi } from '../../services/api/multasApi';
import { ApiError, mensagemDeErro } from '../../services/api/http';
import { SelecaoCondutor } from './SelecaoCondutor';
import { HistoricoVinculoMulta } from './HistoricoVinculoMulta';
import { ConferenciaMulta } from './ConferenciaMulta';
import { encontrarCandidato, ESCOLHA_INICIAL, resolverDecisao } from './decisaoCondutor';
import type { EscolhaCondutor } from './decisaoCondutor';
import { MENSAGEM_VEICULO_NAO_PERMITIDO, useVeiculoPermitido } from '../../utils/veiculoPermitido';
import { dataCivilLocalMulta, dataHoraLocalMulta } from '../../utils/dataMulta';
import { tokenStorage } from '../../services/api/http';

interface ModalMultaProps {
  /** Quando informado, o modal edita a multa (ex.: para vincular o motorista depois). */
  multa?: Multa;
  onClose: () => void;
  onSalvar: (multa: NovaMultaInput) => Promise<Multa | void> | Multa | void;
  /**
   * Grava, corrige ou remove o vínculo de uma multa já registrada (decisão auditada, com versão e
   * motivo). Devolve a multa atualizada, com a nova `versao_vinculo`.
   */
  onDecidirVinculo?: (multaId: number, dados: DecisaoVinculoInput) => Promise<Multa>;
  onRecarregar?: () => void;
  /** Conferência por órgão registrada (o modal continua aberto; a listagem pode ser atualizada). */
  onConferenciaRegistrada?: () => void;
  veiculoIdInicial?: string;
  /** Restringe os veículos selecionáveis (ex.: Gestor de Frota só registra multa de veículo da frota administrativa). */
  filtrarVeiculo?: (veiculo: Veiculo) => boolean;
}

function dtoMultaValido(atual: Multa | void, id: number): atual is Multa {
  return Boolean(atual && atual.id === id && Number.isInteger(atual.versao_vinculo) && (atual.versao_vinculo ?? 0) >= 1 &&
    Number.isInteger(atual.veiculo_id) && atual.veiculo_id > 0 &&
    ['DATA', 'INSTANTE', 'LEGADO_DESCONHECIDO'].includes(atual.precisao_data_infracao ?? '') &&
    typeof atual.data_infracao === 'string' && Number.isFinite(Date.parse(atual.data_infracao)) &&
    Number.isFinite(Number(atual.valor)) && Number(atual.valor) > 0 && Number.isInteger(atual.pontos) && atual.pontos >= 0 &&
    (atual.motorista_id == null || Number.isInteger(atual.motorista_id)) &&
    ['PENDENTE', 'PAGO', 'CANCELADO'].includes(atual.status_pagamento));
}

export function ModalMulta({
  multa,
  onClose,
  onSalvar,
  onDecidirVinculo,
  onRecarregar,
  onConferenciaRegistrada,
  veiculoIdInicial,
  filtrarVeiculo,
}: ModalMultaProps) {
  const [veiculos, setVeiculos] = useState<Veiculo[]>([]);
  const [motoristas, setMotoristas] = useState<Motorista[]>([]);
  const agora = useMemo(() => dataHoraLocalMulta(new Date()), []);

  const [veiculoId, setVeiculoId] = useState(
    multa ? String(multa.veiculo_id) : veiculoIdInicial ?? '',
  );
  // Vínculo hoje gravado e a versão vista nesta tela (controle de decisão concorrente).
  const [vinculoAtual, setVinculoAtual] = useState<{ motoristaId: number | null; versao?: number }>({
    motoristaId: multa?.motorista_id ?? null,
    versao: multa?.versao_vinculo,
  });
  const [escolha, setEscolha] = useState<EscolhaCondutor>(ESCOLHA_INICIAL);
  const [sugestao, setSugestao] = useState<SugestaoMotoristas | null>(null);
  const [buscando, setBuscando] = useState(false);
  const [erroBusca, setErroBusca] = useState('');
  const [decidindo, setDecidindo] = useState(false);
  const [avisoVinculo, setAvisoVinculo] = useState('');
  const [versaoHistorico, setVersaoHistorico] = useState(0);
  const [estadoPersistidoPendente, setEstadoPersistidoPendente] = useState<Multa | null>(null);
  const precisaoOriginal = multa?.precisao_data_infracao ?? (multa ? 'LEGADO_DESCONHECIDO' : 'DATA');
  const dataOriginal = multa
    ? (precisaoOriginal === 'INSTANTE' ? dataHoraLocalMulta(multa.data_infracao) : dataCivilLocalMulta(multa.data_infracao))
    : undefined;
  const [precisaoData, setPrecisaoData] = useState<'DATA' | 'INSTANTE' | 'LEGADO_DESCONHECIDO'>(precisaoOriginal);
  const [dataInfracao, setDataInfracao] = useState(dataOriginal ?? (multa ? agora : dataCivilLocalMulta(agora)));
  const [horarioInfracao, setHorarioInfracao] = useState(
    precisaoOriginal === 'INSTANTE' ? dataOriginal?.slice(11, 16) ?? '' : '',
  );
  const [contextoPersistido, setContextoPersistido] = useState({
    veiculoId: multa?.veiculo_id ?? null,
    data: dataOriginal ?? '',
    instante: multa?.data_infracao ?? '',
  });
  const operacaoEmAndamento = useRef(false);
  const recargaEmAndamento = useRef(false);
  const montado = useRef(true);
  const [recarregarObrigatorio, setRecarregarObrigatorio] = useState(false);
  const [dataVencimento, setDataVencimento] = useState(multa?.data_vencimento ?? '');
  const [idInfracao, setIdInfracao] = useState(multa?.id_infracao ?? '');
  const [orgao, setOrgao] = useState(multa?.orgao_autuador ?? '');
  const [valor, setValor] = useState(multa ? String(multa.valor) : '');
  const [pontos, setPontos] = useState(multa ? String(multa.pontos) : '0');
  const [status, setStatus] = useState<StatusPagamentoMulta>(multa?.status_pagamento ?? 'PENDENTE');
  const [descricao, setDescricao] = useState(multa?.descricao ?? '');
  const [erro, setErro] = useState('');
  const [enviando, setEnviando] = useState(false);
  const multaIdAtual = useRef(multa?.id);
  multaIdAtual.current = multa?.id;

  useEffect(() => {
    montado.current = true;
    return () => { montado.current = false; };
  }, []);

  const aplicarEstadoPersistido = (atual: Multa) => {
    const precisao = atual.precisao_data_infracao!;
    const dataExibida = precisao === 'INSTANTE'
      ? dataHoraLocalMulta(atual.data_infracao)
      : dataCivilLocalMulta(atual.data_infracao);
    setVeiculoId(String(atual.veiculo_id));
    setPrecisaoData(precisao);
    setDataInfracao(dataExibida);
    setHorarioInfracao(precisao === 'INSTANTE' ? dataExibida.slice(11, 16) : '');
    setContextoPersistido({ veiculoId: atual.veiculo_id, data: dataExibida, instante: atual.data_infracao });
    setVinculoAtual({ motoristaId: atual.motorista_id ?? null, versao: atual.versao_vinculo });
    setDataVencimento(atual.data_vencimento ?? '');
    setIdInfracao(atual.id_infracao ?? '');
    setOrgao(atual.orgao_autuador ?? '');
    setValor(String(atual.valor));
    setPontos(String(atual.pontos));
    setStatus(atual.status_pagamento);
    setDescricao(atual.descricao ?? '');
    setEscolha(ESCOLHA_INICIAL);
    setSugestao(null);
    setChaveSugestao('');
    setEstadoPersistidoPendente(null);
    setRecarregarObrigatorio(false);
    setVersaoHistorico((v) => v + 1);
    setErro('');
    setAvisoVinculo('Estado persistido atualizado. Revise e confirme novamente antes de decidir.');
  };

  const relerEstadoPersistido = async (id: number) => {
    if (recargaEmAndamento.current) return;
    recargaEmAndamento.current = true;
    setRecarregarObrigatorio(true);
    const revisaoSessao = tokenStorage.revisao();
    try {
      const atual = await multasApi.buscarPorId(id);
      if (!montado.current || multaIdAtual.current !== id || tokenStorage.revisao() !== revisaoSessao) return;
      if (!dtoMultaValido(atual, id)) {
        throw new Error('A resposta não corresponde à multa ou não contém uma versão válida.');
      }
      const alteracoesLocais = multa && (
        veiculoId !== String(multa.veiculo_id) || dataInfracao !== dataOriginal ||
        dataVencimento !== (multa.data_vencimento ?? '') || idInfracao !== (multa.id_infracao ?? '') ||
        orgao !== (multa.orgao_autuador ?? '') || valor !== String(multa.valor) ||
        pontos !== String(multa.pontos) || status !== multa.status_pagamento || descricao !== (multa.descricao ?? '')
      );
      if (alteracoesLocais) {
        setEstadoPersistidoPendente(atual);
        setErro('O estado salvo foi consultado. Há alterações locais não salvas; escolha explicitamente se deseja descartá-las e carregar o estado salvo.');
      } else {
        aplicarEstadoPersistido(atual);
      }
      onRecarregar?.();
    } catch (erroLeitura) {
      if (!montado.current || multaIdAtual.current !== id || tokenStorage.revisao() !== revisaoSessao) return;
      setRecarregarObrigatorio(true);
      setErro(`Não foi possível confirmar o estado salvo. Nenhuma nova decisão está liberada. ${mensagemDeErro(erroLeitura)}`);
    } finally {
      recargaEmAndamento.current = false;
    }
  };

  useEffect(() => {
    let ativo = true;
    Promise.allSettled([veiculosApi.listar(), motoristasApi.listar()]).then(
      ([vRes, mRes]) => {
        if (!ativo) return;

        if (vRes.status === 'fulfilled') {
          setVeiculos(vRes.value);
        } else {
          setErro('Falha ao carregar veículos.');
        }

        if (mRes.status === 'fulfilled') {
          setMotoristas(mRes.value);
        } else {
          setErro((prev) =>
            prev
              ? `${prev} | Falha ao carregar motoristas para vinculação.`
              : 'Falha ao carregar lista de motoristas para vinculação.'
          );
        }
      }
    );
    return () => {
      ativo = false;
    };
  }, []);

  // Só veículos permitidos ao perfil: a seleção inicial e a de ações rápidas passam por aqui
  const { permitidos: veiculosPermitidos, selecaoValida } = useVeiculoPermitido(
    veiculos,
    filtrarVeiculo,
    veiculoId,
    setVeiculoId,
  );

  const contextoEditado = Boolean(multa && (String(contextoPersistido.veiculoId) !== veiculoId || contextoPersistido.data !== dataInfracao));
  const instanteConsulta = multa && !contextoEditado ? contextoPersistido.instante : dataInfracao;
  const buscaDisponivel = !contextoEditado && precisaoData === 'INSTANTE' && Boolean(veiculoId) && selecaoValida && Boolean(dataInfracao);
  const chaveContexto = JSON.stringify([multa?.id, veiculoId, instanteConsulta, vinculoAtual.versao]);
  const [chaveSugestao, setChaveSugestao] = useState('');
  const sugestaoAtual = chaveSugestao === chaveContexto ? sugestao : null;
  const veiculoSelecionado = veiculosPermitidos.find((v) => String(v.id) === veiculoId);
  const frota = veiculoSelecionado?.tipo_frota;
  const trocouVeiculo = Boolean(multa && veiculoId && Number(veiculoId) !== contextoPersistido.veiculoId);
  // A conferência vale para os identificadores salvos; edição pendente bloqueia o registro.
  const identificacaoEditada = Boolean(
    multa &&
      (trocouVeiculo || contextoEditado ||
        idInfracao.trim() !== (multa.id_infracao ?? '').trim() ||
        orgao.trim() !== (multa.orgao_autuador ?? '').trim()),
  );
  const motoristasPermitidos = frota ? motoristas.filter((m) => m.tipo_motorista === (frota === 'SVO' ? 'SVO' : 'FROTA')) : [];

  const alterarContexto = (atualizar: (valor: string) => void, valor: string) => {
    setEscolha(ESCOLHA_INICIAL);
    setChaveSugestao('');
    atualizar(valor);
  };

  // Busca candidatos (somente leitura) pelo veículo e horário; cancela a busca anterior.
  useEffect(() => {
    setSugestao(null);
    setErroBusca('');
    if (!buscaDisponivel) {
      setBuscando(false);
      return;
    }
    const controle = new AbortController();
    setBuscando(true);
    const espera = setTimeout(() => {
      multasApi
        .candidatosMotorista(Number(veiculoId), instanteConsulta, controle.signal)
        .then((resposta) => {
          if (!controle.signal.aborted) {
            setSugestao(resposta);
            setChaveSugestao(chaveContexto);
          }
        })
        .catch((err) => {
          if (!controle.signal.aborted) setErroBusca(mensagemDeErro(err));
        })
        .finally(() => {
          if (!controle.signal.aborted) setBuscando(false);
        });
    }, 400);
    return () => {
      clearTimeout(espera);
      controle.abort();
    };
  }, [veiculoId, instanteConsulta, buscaDisponivel, chaveContexto]);

  // A sugestão mudou: a confirmação anterior não vale mais e um candidato que sumiu é descartado.
  useEffect(() => {
    setEscolha((prev) =>
      prev.modo === 'candidato' && !encontrarCandidato(sugestao, prev.candidatoMotoristaId)
        ? { ...ESCOLHA_INICIAL, motivo: prev.motivo }
        : { ...prev, confirmado: false },
    );
  }, [sugestao]);

  const resolucao = useMemo(
    () => resolverDecisao(escolha, sugestaoAtual, vinculoAtual.motoristaId),
    [escolha, sugestaoAtual, vinculoAtual.motoristaId],
  );
  const motoristaAtualNome = vinculoAtual.motoristaId
    ? motoristasPermitidos.find((m) => m.id === vinculoAtual.motoristaId)?.nome ?? 'Vínculo atual indisponível nesta frota'
    : undefined;
  const registrarDecisao = async () => {
    const decisao = resolucao.decisao;
    if (!multa || !onDecidirVinculo || !decisao || resolucao.erro || contextoEditado ||
        !vinculoAtual.versao || recarregarObrigatorio || recargaEmAndamento.current || operacaoEmAndamento.current) return;
    if (decisao.origem_evidencia === 'MANUAL' && decisao.motorista_id !== null &&
        !motoristasPermitidos.some((m) => m.id === decisao.motorista_id)) return;
    operacaoEmAndamento.current = true;
    setDecidindo(true);
    setErro('');
    setAvisoVinculo('');
    try {
      const atualizada = await onDecidirVinculo(multa.id, {
        motorista_id: decisao.motorista_id,
        versao_vinculo: vinculoAtual.versao,
        origem_evidencia: decisao.origem_evidencia,
        evidencia_id: decisao.evidencia_id,
        motivo: decisao.motivo,
      });
      if (atualizada.id !== multa.id || atualizada.versao_vinculo !== vinculoAtual.versao + 1 ||
          atualizada.motorista_id !== decisao.motorista_id) {
        setRecarregarObrigatorio(true);
        setErro('Recarregue a multa antes de registrar outra alteração.');
        return;
      }
      setVinculoAtual({
        motoristaId: atualizada.motorista_id,
        versao: atualizada.versao_vinculo,
      });
      setEscolha(ESCOLHA_INICIAL);
      setVersaoHistorico((v) => v + 1);
      setAvisoVinculo('Decisão de vínculo registrada.');
    } catch (err) {
      if (err instanceof ApiError && (err.codigo === 'VINCULO_DESATUALIZADO' || err.status === 0 || err.status >= 500)) {
        setEscolha(ESCOLHA_INICIAL);
        setRecarregarObrigatorio(true);
        setErro('O resultado da gravação é incerto. Consultando o estado salvo antes de liberar outra decisão.');
        await relerEstadoPersistido(multa.id);
      } else {
        setErro(mensagemDeErro(err));
      }
    } finally {
      operacaoEmAndamento.current = false;
      setDecidindo(false);
    }
  };

  const handleSubmit = async (e?: FormEvent) => {
    e?.preventDefault();
    if (operacaoEmAndamento.current || recarregarObrigatorio || recargaEmAndamento.current) return;

    const vId = Number(veiculoId);
    const v = Number(valor.replace(',', '.'));
    const p = Number(pontos);

    if (!vId) return setErro('Selecione o veículo.');
    if (!selecaoValida) return setErro(MENSAGEM_VEICULO_NAO_PERMITIDO);
    if (!dataInfracao) return setErro('Informe a data e hora da infração.');
    if (dataInfracao > dataHoraLocalMulta(new Date())) return setErro('A data da infração não pode ser futura.');
    if (!Number.isFinite(v) || v <= 0) return setErro('Informe um valor maior que zero.');
    if (Number(v.toFixed(2)) !== v) return setErro('Informe um valor com até duas casas decimais.');
    if (!Number.isInteger(p) || p < 0) return setErro('Informe os pontos (número inteiro, 0 ou mais).');
    if (dataVencimento && dataVencimento < dataInfracao.slice(0, 10)) {
      return setErro('O vencimento não pode ser anterior à data da infração.');
    }

    // Decisão de vínculo escolhida e ainda não aplicada: nada é gravado sem confirmação explícita.
    if (escolha.modo !== 'inalterado' && resolucao.erro) return setErro(resolucao.erro);
    if (multa && resolucao.decisao) {
      return setErro('Registre a decisão de vínculo (botão "Registrar decisão de vínculo") ou volte para "Manter" antes de salvar.');
    }
    const decisaoCriacao = !multa ? resolucao.decisao : null;
    if (decisaoCriacao?.origem_evidencia === 'MANUAL' && decisaoCriacao.motorista_id !== null &&
        !motoristasPermitidos.some((m) => m.id === decisaoCriacao.motorista_id)) {
      return setErro('Selecione um motorista da frota do veículo.');
    }
    operacaoEmAndamento.current = true;

    setErro('');
    setEnviando(true);
    try {
      const resposta = await onSalvar({
        veiculo_id: vId,
        ...(!multa ? { motorista_id: decisaoCriacao?.motorista_id ?? null } : {}),
        ...(decisaoCriacao
          ? {
              vinculo: {
                origem_evidencia: decisaoCriacao.origem_evidencia,
                evidencia_id: decisaoCriacao.evidencia_id,
                motivo: decisaoCriacao.motivo,
              },
            }
          : {}),
        id_infracao: idInfracao,
        orgao_autuador: orgao,
        data_infracao: multa && dataInfracao === contextoPersistido.data ? contextoPersistido.instante : dataInfracao,
        data_vencimento: dataVencimento || null,
        status_pagamento: status,
        valor: v,
        descricao: descricao.trim() || undefined,
        pontos: p,
      });
      if (multa && !dtoMultaValido(resposta, multa.id)) {
        setRecarregarObrigatorio(true);
        setErro('A resposta do salvamento não corresponde ao contrato esperado. Consultando o estado salvo antes de liberar novas alterações.');
        await relerEstadoPersistido(multa.id);
        return;
      }
      onClose();
    } catch (err: any) {
      if (multa && err instanceof ApiError && (err.status === 0 || err.status === 409 || err.status >= 500)) {
        setRecarregarObrigatorio(true);
        setErro('O resultado do salvamento é incerto. Consultando o estado salvo antes de liberar outra gravação.');
        await relerEstadoPersistido(multa.id);
      } else {
        setErro(err.message || 'Erro ao salvar multa.');
      }
    } finally {
      operacaoEmAndamento.current = false;
      setEnviando(false);
    }
  };

  return (
    <Modal
      title={multa ? 'Editar multa/infração' : 'Registrar multa/infração'}
      onClose={onClose}
      onConfirm={() => handleSubmit()}
      confirmLabel={multa ? 'Salvar alterações' : 'Registrar multa'}
      hideCancelButton
      bloquearFechamento={enviando || decidindo}
      fecharComEscape={false}
      gerenciarFoco
    >
      <form onSubmit={handleSubmit} noValidate>
        {erro && (
          <Alert tone="danger" className="mb-4">
            {erro}
          </Alert>
        )}
        {recarregarObrigatorio && multa && (
          <div className="mb-4 flex flex-wrap gap-2">
            <Button type="button" variant="outline" onClick={() => void relerEstadoPersistido(multa.id)} disabled={recargaEmAndamento.current}>
              Tentar consultar estado salvo novamente
            </Button>
            {estadoPersistidoPendente && (
              <Button type="button" variant="outline" onClick={() => aplicarEstadoPersistido(estadoPersistidoPendente)}>
                Descartar alterações locais e carregar estado salvo
              </Button>
            )}
          </div>
        )}

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            <Select
              label="Veículo *"
              value={veiculoId}
              onChange={(e: ChangeEvent<HTMLSelectElement>) => alterarContexto(setVeiculoId, e.target.value)}
            >
              <option value="">Selecione o veículo</option>
              {veiculosPermitidos.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.placa} — {v.modelo}
                </option>
              ))}
            </Select>
            {multa && (
              <p className="mt-1 text-xs text-slate-500">
                {trocouVeiculo
                  ? veiculoSelecionado
                    ? `Ao salvar a troca de veículo, a placa da multa passará a ser ${veiculoSelecionado.placa}.`
                    : 'Selecione o novo veículo autorizado.'
                  : multa.placa_veiculo
                    ? `${
                        multa.placa_veiculo_origem === 'BACKFILL_LEGADO'
                          ? `Placa do cadastro na migração (legado): ${multa.placa_veiculo}.`
                          : `Placa histórica da multa: ${multa.placa_veiculo}.`
                      } Permanece inalterada enquanto o veículo não mudar.${
                        veiculoSelecionado && veiculoSelecionado.placa !== multa.placa_veiculo
                          ? ` Placa cadastral atual: ${veiculoSelecionado.placa}.`
                          : ''
                      }`
                    : `Sem placa histórica registrada na multa.${
                        veiculoSelecionado ? ` Placa cadastral atual: ${veiculoSelecionado.placa}.` : ''
                      }`}
              </p>
            )}
          </div>

          {precisaoData === 'INSTANTE' ? (
            <div>
              <Input
                label="Data e hora da infração *"
                type="datetime-local"
                value={dataInfracao}
                max={agora}
                onChange={(e: ChangeEvent<HTMLInputElement>) => {
                  setPrecisaoData('INSTANTE');
                  setHorarioInfracao(e.target.value.slice(11, 16));
                  alterarContexto(setDataInfracao, e.target.value);
                }}
              />
              <Button type="button" variant="outline" className="mt-2" onClick={() => {
                setPrecisaoData('DATA');
                setHorarioInfracao('');
                alterarContexto(setDataInfracao, dataCivilLocalMulta(dataInfracao));
              }}>
                Não sei informar o horário
              </Button>
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-2">
              <Input
                label="Data da infração *"
                type="date"
                value={dataInfracao.slice(0, 10)}
                onChange={(e: ChangeEvent<HTMLInputElement>) => {
                  setPrecisaoData('DATA');
                  alterarContexto(setDataInfracao, e.target.value);
                }}
              />
              <Input
                label="Horário (se conhecido)"
                type="time"
                step="1"
                value={horarioInfracao}
                onChange={(e: ChangeEvent<HTMLInputElement>) => {
                  const horario = e.target.value;
                  setHorarioInfracao(horario);
                  if (!horario) {
                    setPrecisaoData('DATA');
                    alterarContexto(setDataInfracao, dataCivilLocalMulta(dataInfracao));
                    return;
                  }
                  setPrecisaoData('INSTANTE');
                  alterarContexto(setDataInfracao, `${dataCivilLocalMulta(dataInfracao)}T${horario}`);
                }}
              />
            </div>
          )}
        </div>
        {precisaoData !== 'INSTANTE' && (
          <p role="status" className="mt-2 text-sm text-amber-800">
            Horário não informado ou não determinável neste registro. Não serão sugeridos motoristas por viagens. Informe um horário conhecido ou escolha uma decisão manual justificada.
          </p>
        )}

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Input
            label="Data de vencimento"
            type="date"
            value={dataVencimento}
            onChange={(e: ChangeEvent<HTMLInputElement>) => setDataVencimento(e.target.value)}
          />
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <Input
            label="Código da infração"
            placeholder="Ex.: 7455-0 (Detran)"
            value={idInfracao}
            onChange={(e: ChangeEvent<HTMLInputElement>) => setIdInfracao(e.target.value)}
          />

          <Input
            label="Órgão autuador"
            placeholder="Ex.: PRF, SMTT"
            value={orgao}
            onChange={(e: ChangeEvent<HTMLInputElement>) => setOrgao(e.target.value)}
          />

          <Select
            label="Status de pagamento *"
            value={status}
            onChange={(e: ChangeEvent<HTMLSelectElement>) =>
              setStatus(e.target.value as StatusPagamentoMulta)
            }
          >
            {STATUS_MULTA.map((s) => (
              <option key={s} value={s}>
                {LABELS_STATUS_MULTA[s]}
              </option>
            ))}
          </Select>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Input
            label="Valor (R$) *"
            placeholder="Ex.: 195,23"
            value={valor}
            onChange={(e: ChangeEvent<HTMLInputElement>) => setValor(e.target.value)}
          />

          <Input
            label="Pontos na CNH *"
            type="number"
            min="0"
            max="20"
            value={pontos}
            onChange={(e: ChangeEvent<HTMLInputElement>) => setPontos(e.target.value)}
          />
        </div>

        <Input
          label="Descrição do fato"
          placeholder="Ex.: Excesso de velocidade em até 20% na BR-101 km 92."
          value={descricao}
          onChange={(e: ChangeEvent<HTMLInputElement>) => setDescricao(e.target.value)}
        />

        {contextoEditado && (
          <Alert tone="warning" className="mb-3">
            A decisão de vínculo está disponível apenas para o veículo e o horário já salvos.
          </Alert>
        )}

        <SelecaoCondutor
          sugestao={sugestaoAtual}
          buscando={buscando}
          erroBusca={erroBusca}
          buscaDisponivel={buscaDisponivel}
          motoristas={motoristasPermitidos}
          motoristaAtualNome={motoristaAtualNome}
          edicao={Boolean(multa)}
          escolha={escolha}
          onChange={setEscolha}
          exigeMotivo={Boolean(resolucao.decisao?.exigeMotivo)}
          pendencia={escolha.modo === 'inalterado' ? null : resolucao.erro}
        />

        {multa && onDecidirVinculo && (
          <div className="mt-3 flex flex-wrap items-center gap-3">
            <Button
              type="button"
              variant="outline"
              disabled={!resolucao.decisao || Boolean(resolucao.erro) || decidindo || enviando || contextoEditado || recarregarObrigatorio || !vinculoAtual.versao}
              onClick={registrarDecisao}
            >
              {decidindo ? 'Registrando…' : 'Registrar decisão de vínculo'}
            </Button>
            <span role="status" className="text-sm text-text-muted">
              {avisoVinculo}
            </span>
          </div>
        )}

        {recarregarObrigatorio && onRecarregar && (
          <Button type="button" variant="outline" onClick={onRecarregar}>Recarregar multas</Button>
        )}
        {multa && <HistoricoVinculoMulta multaId={multa.id} versao={versaoHistorico} />}
        {multa && (
          <ConferenciaMulta
            multa={multa}
            identificacaoEditada={identificacaoEditada}
            onRegistrada={onConferenciaRegistrada}
            onRecarregar={() => { onClose(); onRecarregar?.(); }}
          />
        )}
      </form>
    </Modal>
  );
}
