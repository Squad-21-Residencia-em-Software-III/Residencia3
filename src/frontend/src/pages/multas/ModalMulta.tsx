import { useMemo, useState, useEffect } from 'react';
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
import { encontrarCandidato, ESCOLHA_INICIAL, resolverDecisao } from './decisaoCondutor';
import type { EscolhaCondutor } from './decisaoCondutor';
import { MENSAGEM_VEICULO_NAO_PERMITIDO, useVeiculoPermitido } from '../../utils/veiculoPermitido';

interface ModalMultaProps {
  /** Quando informado, o modal edita a multa (ex.: para vincular o motorista depois). */
  multa?: Multa;
  onClose: () => void;
  onSalvar: (multa: NovaMultaInput) => Promise<void> | void;
  /**
   * Grava, corrige ou remove o vínculo de uma multa já registrada (decisão auditada, com versão e
   * motivo). Devolve a multa atualizada, com a nova `versao_vinculo`.
   */
  onDecidirVinculo?: (multaId: number, dados: DecisaoVinculoInput) => Promise<Multa>;
  veiculoIdInicial?: string;
  /** Restringe os veículos selecionáveis (ex.: Gestor de Frota só registra multa de veículo da frota administrativa). */
  filtrarVeiculo?: (veiculo: Veiculo) => boolean;
}

/** Data/hora local no formato do input datetime-local (AAAA-MM-DDTHH:mm). */
function agoraLocal(): string {
  const d = new Date();
  d.setMinutes(d.getMinutes() - d.getTimezoneOffset());
  return d.toISOString().slice(0, 16);
}

export function ModalMulta({
  multa,
  onClose,
  onSalvar,
  onDecidirVinculo,
  veiculoIdInicial,
  filtrarVeiculo,
}: ModalMultaProps) {
  const [veiculos, setVeiculos] = useState<Veiculo[]>([]);
  const [motoristas, setMotoristas] = useState<Motorista[]>([]);
  const agora = useMemo(agoraLocal, []);

  const [veiculoId, setVeiculoId] = useState(
    multa ? String(multa.veiculo_id) : veiculoIdInicial ?? '',
  );
  // Vínculo hoje gravado e a versão vista nesta tela (controle de decisão concorrente).
  const [vinculoAtual, setVinculoAtual] = useState<{ motoristaId: number | null; versao: number }>({
    motoristaId: multa?.motorista_id ?? null,
    versao: multa?.versao_vinculo ?? 1,
  });
  const [escolha, setEscolha] = useState<EscolhaCondutor>(ESCOLHA_INICIAL);
  const [sugestao, setSugestao] = useState<SugestaoMotoristas | null>(null);
  const [buscando, setBuscando] = useState(false);
  const [erroBusca, setErroBusca] = useState('');
  const [decidindo, setDecidindo] = useState(false);
  const [avisoVinculo, setAvisoVinculo] = useState('');
  const [versaoHistorico, setVersaoHistorico] = useState(0);
  const [dataInfracao, setDataInfracao] = useState(multa?.data_infracao?.slice(0, 16) ?? agora);
  const [dataVencimento, setDataVencimento] = useState(multa?.data_vencimento ?? '');
  const [idInfracao, setIdInfracao] = useState(multa?.id_infracao ?? '');
  const [orgao, setOrgao] = useState(multa?.orgao_autuador ?? '');
  const [valor, setValor] = useState(multa ? String(multa.valor) : '');
  const [pontos, setPontos] = useState(multa ? String(multa.pontos) : '0');
  const [status, setStatus] = useState<StatusPagamentoMulta>(multa?.status_pagamento ?? 'PENDENTE');
  const [descricao, setDescricao] = useState(multa?.descricao ?? '');
  const [erro, setErro] = useState('');
  const [enviando, setEnviando] = useState(false);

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
  }, [veiculoId]);

  // Só veículos permitidos ao perfil: a seleção inicial e a de ações rápidas passam por aqui
  const { permitidos: veiculosPermitidos, selecaoValida } = useVeiculoPermitido(
    veiculos,
    filtrarVeiculo,
    veiculoId,
    setVeiculoId,
  );

  const buscaDisponivel = Boolean(Number(veiculoId)) && selecaoValida && Boolean(dataInfracao) && dataInfracao <= agoraLocal();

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
        .candidatosMotorista(Number(veiculoId), dataInfracao, controle.signal)
        .then((resposta) => {
          if (!controle.signal.aborted) setSugestao(resposta);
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
  }, [veiculoId, dataInfracao, buscaDisponivel]);

  // A sugestão mudou: a confirmação anterior não vale mais e um candidato que sumiu é descartado.
  useEffect(() => {
    setEscolha((prev) =>
      prev.modo === 'candidato' && !encontrarCandidato(sugestao, prev.candidatoMotoristaId)
        ? { ...ESCOLHA_INICIAL, motivo: prev.motivo }
        : { ...prev, confirmado: false },
    );
  }, [sugestao]);

  const resolucao = useMemo(
    () => resolverDecisao(escolha, sugestao, vinculoAtual.motoristaId),
    [escolha, sugestao, vinculoAtual.motoristaId],
  );
  const motoristaAtualNome = vinculoAtual.motoristaId
    ? motoristas.find((m) => m.id === vinculoAtual.motoristaId)?.nome ?? `Motorista ${vinculoAtual.motoristaId}`
    : undefined;
  const vinculoRevisar =
    Boolean(multa) &&
    vinculoAtual.motoristaId !== null &&
    (String(multa?.veiculo_id) !== veiculoId || multa?.data_infracao?.slice(0, 16) !== dataInfracao);

  const registrarDecisao = async () => {
    const decisao = resolucao.decisao;
    if (!multa || !onDecidirVinculo || !decisao || resolucao.erro) return;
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
      setVinculoAtual({
        motoristaId: atualizada.motorista_id ?? null,
        versao: atualizada.versao_vinculo ?? vinculoAtual.versao + 1,
      });
      setEscolha(ESCOLHA_INICIAL);
      setVersaoHistorico((v) => v + 1);
      setAvisoVinculo('Decisão de vínculo registrada.');
    } catch (err) {
      if (err instanceof ApiError && err.codigo === 'VINCULO_DESATUALIZADO') {
        // Outro gestor decidiu antes: mostra a decisão atual e exige nova revisão e confirmação.
        const atual = err.contexto as { versao_atual?: number; motorista_id_atual?: number | null } | undefined;
        if (atual?.versao_atual) {
          setVinculoAtual({ motoristaId: atual.motorista_id_atual ?? null, versao: atual.versao_atual });
        }
        setEscolha(ESCOLHA_INICIAL);
        setVersaoHistorico((v) => v + 1);
        setErro('Outro gestor decidiu o vínculo desta multa antes de você. Revise a decisão atual e o histórico antes de decidir novamente.');
      } else {
        setErro(mensagemDeErro(err));
      }
    } finally {
      setDecidindo(false);
    }
  };

  const handleSubmit = async (e?: FormEvent) => {
    e?.preventDefault();
    if (enviando) return;

    const vId = Number(veiculoId);
    const v = parseFloat(valor.replace(',', '.'));
    const p = Number(pontos);

    if (!vId) return setErro('Selecione o veículo.');
    if (!selecaoValida) return setErro(MENSAGEM_VEICULO_NAO_PERMITIDO);
    if (!dataInfracao) return setErro('Informe a data e hora da infração.');
    if (dataInfracao > agoraLocal()) return setErro('A data da infração não pode ser futura.');
    if (!v || v <= 0) return setErro('Informe um valor maior que zero.');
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

    setErro('');
    setEnviando(true);
    try {
      await onSalvar({
        veiculo_id: vId,
        // Na edição o vínculo só muda pela decisão auditada; aqui segue como está gravado.
        motorista_id: multa ? vinculoAtual.motoristaId : (decisaoCriacao?.motorista_id ?? null),
        ...(decisaoCriacao && decisaoCriacao.motorista_id !== null
          ? {
              vinculo: {
                origem_evidencia: decisaoCriacao.origem_evidencia,
                evidencia_id: decisaoCriacao.evidencia_id,
                motivo: decisaoCriacao.motivo,
              },
            }
          : {}),
        id_infracao: idInfracao.trim() || undefined,
        orgao_autuador: orgao.trim() || undefined,
        data_infracao: dataInfracao,
        data_vencimento: dataVencimento || null,
        status_pagamento: status,
        valor: Number(v.toFixed(2)),
        descricao: descricao.trim() || undefined,
        pontos: p,
      });
      onClose();
    } catch (err: any) {
      setErro(err.message || 'Erro ao salvar multa.');
    } finally {
      setEnviando(false);
    }
  };

  return (
    <Modal
      title={multa ? 'Editar multa/infração' : 'Registrar multa/infração'}
      onClose={onClose}
      onConfirm={() => handleSubmit()}
      confirmLabel={multa ? 'Salvar alterações' : 'Registrar multa'}
      gerenciarFoco
    >
      <form onSubmit={handleSubmit} noValidate>
        {erro && (
          <Alert tone="danger" className="mb-4">
            {erro}
          </Alert>
        )}

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Select
            label="Veículo *"
            value={veiculoId}
            onChange={(e: ChangeEvent<HTMLSelectElement>) => setVeiculoId(e.target.value)}
          >
            <option value="">Selecione o veículo</option>
            {veiculosPermitidos.map((v) => (
              <option key={v.id} value={v.id}>
                {v.placa} — {v.modelo}
              </option>
            ))}
          </Select>

          <Input
            label="Data e hora da infração *"
            type="datetime-local"
            value={dataInfracao}
            max={agora}
            onChange={(e: ChangeEvent<HTMLInputElement>) => setDataInfracao(e.target.value)}
          />
        </div>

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

        {vinculoRevisar && (
          <Alert tone="warning" className="mb-3">
            Veículo ou horário alterado: o vínculo atual foi decidido com os dados anteriores. Revise o condutor abaixo.
          </Alert>
        )}

        <SelecaoCondutor
          sugestao={sugestao}
          buscando={buscando}
          erroBusca={erroBusca}
          buscaDisponivel={buscaDisponivel}
          motoristas={motoristas}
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
              disabled={!resolucao.decisao || Boolean(resolucao.erro) || decidindo}
              onClick={registrarDecisao}
            >
              {decidindo ? 'Registrando…' : 'Registrar decisão de vínculo'}
            </Button>
            <span role="status" className="text-sm text-text-muted">
              {avisoVinculo}
            </span>
          </div>
        )}

        {multa && <HistoricoVinculoMulta multaId={multa.id} versao={versaoHistorico} />}
      </form>
    </Modal>
  );
}
