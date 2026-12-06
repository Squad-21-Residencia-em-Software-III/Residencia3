import { useRef, useEffect, useState } from 'react';
import type { ChangeEvent, FormEvent } from 'react';
import { Alert, Button, Modal, Select } from '../../components/ui';
import { useAuth } from '../../contexts/AuthContext';
import { ApiError, mensagemDeErro } from '../../services/api/http';
import { equipesSvoApi } from '../../services/api/equipesSvoApi';
import { solicitacoesApi } from '../../services/api/solicitacoesApi';
import { solicitacoesSvoApi } from '../../services/api/solicitacoesSvoApi';
import { veiculosApi } from '../../services/api/veiculosApi';
import type { EquipeSvo } from '../../types/equipeSvo';
import type { SolicitacaoSvo } from '../../types/solicitacaoSvo';
import type { Motorista, StatusMotorista } from '../../types/motorista';
import { AGUARDANDO_CNH_NO_PERIODO, impedimentoNoPeriodoAdministrativo, motivoImpedimentoCnh } from '../../utils/situacaoCnh';
import type { OcupacaoVeiculoSvo, StatusVeiculo, Veiculo } from '../../types/veiculo';
import type { DisponibilidadeSolicitacao, SolicitacaoViagem } from '../../types/solicitacao';
import { operacoesAgendaveis } from '../../utils/permissoes';
import { periodoConsultaEquipes } from '../../utils/periodoEquipesSvo';
import type { NovaViagemInput, TipoOperacaoViagem } from '../../types/viagem';
import { motivoBloqueioSvo, OcupacaoVeiculoSvoPainel, rotuloOcupacao } from './OcupacaoVeiculoSvo';
import { editorParadasDisponivel } from '../../components/roteiro/EditorRoteiro';
import { SecaoRoteiroAdministrativo } from '../solicitacoes/SecaoRoteiroAdministrativo';
import { SeletorEquipeSvo } from './SeletorEquipeSvo';

interface ModalNovaViagemProps {
  solicitacoesAprovadas: SolicitacaoViagem[];
  erroSolicitacoes?: string | null;
  veiculos: Veiculo[];
  motoristas: Motorista[];
  solicitacaoIdInicial?: number;
  /** Operações que o perfil pode agendar/alocar (ver `operacoesAgendaveis`). */
  tiposPermitidos?: TipoOperacaoViagem[];
  onClose: () => void;
  onSalvar: (novaViagem: NovaViagemInput) => Promise<void>;
}

// Mesmos bloqueios do backend. RESERVADO/EM_USO e DESIGNADO/EM_VIAGEM continuam na lista
// porque podem atender outro período; o conflito de datas é validado pelo backend.
const VEICULO_BLOQUEADO: StatusVeiculo[] = ['MANUTENCAO'];
const MOTORISTA_BLOQUEADO: StatusMotorista[] = ['AFASTADO', 'INATIVO'];

const LABEL_OCUPADO: Partial<Record<StatusVeiculo | StatusMotorista, string>> = {
  RESERVADO: 'reservado',
  EM_USO: 'em uso',
  DESIGNADO: 'designado',
  EM_VIAGEM: 'em viagem',
};

const sufixoStatus = (status: StatusVeiculo | StatusMotorista) =>
  LABEL_OCUPADO[status] ? ` — ${LABEL_OCUPADO[status]}` : '';

export function ModalNovaViagem({
  solicitacoesAprovadas,
  erroSolicitacoes,
  veiculos,
  motoristas,
  solicitacaoIdInicial,
  tiposPermitidos: tiposPermitidosProp,
  onClose,
  onSalvar,
}: ModalNovaViagemProps) {
  const { usuario } = useAuth();
  const tiposPermitidos = tiposPermitidosProp ?? operacoesAgendaveis(usuario?.perfil);
  const autorizado = tiposPermitidos.length > 0;
  // Gestor SVO só aloca ordens SVO; Gestor de Frota só agenda viagens administrativas
  const tipoInicial: TipoOperacaoViagem = tiposPermitidos[0] ?? 'ADMINISTRATIVA';
  const veiculosDoTipo = (tipo: TipoOperacaoViagem) =>
    veiculos.filter(
      (v) => v.tipo_frota === tipo && (tipo === 'SVO' || !VEICULO_BLOQUEADO.includes(v.status)),
    );
  const motoristasDoTipo = (tipo: TipoOperacaoViagem) =>
    motoristas.filter(
      (m) =>
        m.tipo_motorista === (tipo === 'SVO' ? 'SVO' : 'FROTA') &&
        !MOTORISTA_BLOQUEADO.includes(m.status),
    );
  const solicitacaoInicial =
    solicitacoesAprovadas.find((s) => s.id === solicitacaoIdInicial) ?? solicitacoesAprovadas[0];

  const [tipoOperacao, setTipoOperacao] = useState<TipoOperacaoViagem>(tipoInicial);
  const [solicitacaoId, setSolicitacaoId] = useState<string>(
    solicitacaoInicial ? String(solicitacaoInicial.id) : '',
  );
  const [veiculoId, setVeiculoId] = useState<string>(() => {
    const primeiro = veiculosDoTipo(tipoInicial)[0];
    return primeiro ? String(primeiro.id) : '';
  });
  const [motoristaEscolhido, setMotoristaEscolhido] = useState<string | null>(null);
  const [disponibilidadeAdm, setDisponibilidadeAdm] = useState<{ chave: string; dados: DisponibilidadeSolicitacao } | null>(null);
  const [erroDisponibilidadeAdm, setErroDisponibilidadeAdm] = useState<{ chave: string; mensagem: string } | null>(null);
  const [revisaoDisponibilidadeAdm, setRevisaoDisponibilidadeAdm] = useState(0);
  const [erro, setErro] = useState<string>('');
  const [salvando, setSalvando] = useState(false);
  const envioAtivo = useRef(false);
  const fechar = () => { if (!envioAtivo.current) onClose(); };
  const [ocupacoes, setOcupacoes] = useState<OcupacaoVeiculoSvo[]>([]);
  const [erroOcupacao, setErroOcupacao] = useState<string | null>(null);
  const [carregandoOcupacao, setCarregandoOcupacao] = useState(tipoInicial === 'SVO');
  // Alocação SVO (BL29): solicitações confirmadas aguardando alocação e equipes
  const [solicitacoesSvo, setSolicitacoesSvo] = useState<SolicitacaoSvo[]>([]);
  const [solicitacaoSvoId, setSolicitacaoSvoId] = useState('');
  const [erroSolicitacoesSvo, setErroSolicitacoesSvo] = useState<string | null>(null);
  const [carregandoSolicitacoesSvo, setCarregandoSolicitacoesSvo] = useState(tipoInicial === 'SVO');
  const [equipes, setEquipes] = useState<EquipeSvo[]>([]);
  const [equipeId, setEquipeId] = useState('');
  const [erroEquipes, setErroEquipes] = useState<string | null>(null);
  const [carregandoEquipes, setCarregandoEquipes] = useState(tipoInicial === 'SVO');

  // Origem e destino depois de uma revisão do roteiro feita aqui mesmo, para a lista não ficar desatualizada
  const [trajetoRevisado, setTrajetoRevisado] = useState<Record<number, { origem: string; destino: string }>>({});

  const veiculosFiltrados = veiculosDoTipo(tipoOperacao);
  const motoristasFiltrados = motoristasDoTipo(tipoOperacao);
  const isSvo = tipoOperacao === 'SVO';
  const solicitacaoSelecionada = solicitacoesAprovadas.find((s) => String(s.id) === solicitacaoId);
  const chaveConsultaAdm = JSON.stringify([isSvo, solicitacaoId, revisaoDisponibilidadeAdm,
    solicitacaoSelecionada?.data_saida_desejada, solicitacaoSelecionada?.data_chegada_desejada,
    solicitacaoSelecionada?.inicio_planejado, solicitacaoSelecionada?.fim_planejado,
    motoristasFiltrados.map((m) => [m.id, m.status, m.validade_cnh])]);
  const disponibilidadeAtual = disponibilidadeAdm?.chave === chaveConsultaAdm ? disponibilidadeAdm.dados : null;
  const erroConsultaAdm = erroDisponibilidadeAdm?.chave === chaveConsultaAdm ? erroDisponibilidadeAdm.mensagem : null;
  const consultandoAdm = !isSvo && Boolean(solicitacaoId) && !disponibilidadeAtual && !erroConsultaAdm;
  const impedimentoMotorista = (m: Motorista) => isSvo || !solicitacaoId
    ? motivoImpedimentoCnh(m)
    : disponibilidadeAtual
      ? impedimentoNoPeriodoAdministrativo(disponibilidadeAtual, m.id)
      : erroConsultaAdm ? 'Consulta de disponibilidade indisponível.' : AGUARDANDO_CNH_NO_PERIODO;
  const motoristaSelecionado = motoristaEscolhido === null
    ? motoristasFiltrados.find((m) => !impedimentoMotorista(m))
    : motoristasFiltrados.find((m) => String(m.id) === motoristaEscolhido);
  const impedimentoSelecionado = motoristaSelecionado && impedimentoMotorista(motoristaSelecionado);
  const motoristaId = motoristaSelecionado && !impedimentoSelecionado ? String(motoristaSelecionado.id) : '';
  useEffect(() => {
    if (isSvo || !solicitacaoId) return;
    let vigente = true;
    setDisponibilidadeAdm(null);
    setErroDisponibilidadeAdm(null);
    solicitacoesApi.consultarDisponibilidade(Number(solicitacaoId))
      .then((dados) => { if (vigente) setDisponibilidadeAdm({ chave: chaveConsultaAdm, dados }); })
      .catch((erro) => { if (vigente) setErroDisponibilidadeAdm({ chave: chaveConsultaAdm, mensagem: mensagemDeErro(erro) }); });
    return () => { vigente = false; };
  }, [isSvo, solicitacaoId, chaveConsultaAdm]);
  const ocupacaoDoVeiculo = ocupacoes.find((o) => String(o.id) === veiculoId);
  const ocupacaoPorId = (id: number) => ocupacoes.find((o) => o.id === id);
  const bloqueioSvo = isSvo && ocupacaoDoVeiculo ? motivoBloqueioSvo(ocupacaoDoVeiculo) : null;
  // SVO: espera a lista de solicitações e a ocupação carregarem; a equipe é opcional, mas, se
  // escolhida, precisa estar entre as disponíveis devolvidas pela API.
  const solicitacaoSvoValida = solicitacoesSvo.some((s) => String(s.id) === solicitacaoSvoId);
  const equipeValida = !equipeId || equipes.some((e) => String(e.id) === equipeId);
  const carregandoDadosSvo = carregandoSolicitacoesSvo || carregandoOcupacao;
  const podeSalvar = isSvo
    ? !carregandoDadosSvo && solicitacaoSvoValida && equipeValida && Boolean(veiculoId && motoristaId)
    : solicitacoesAprovadas.some((s) => String(s.id) === solicitacaoId) && Boolean(veiculoId && motoristaId);

  const avisoSolicitacao = isSvo
    ? erroSolicitacoesSvo
      ? `Não foi possível carregar as solicitações SVO: ${erroSolicitacoesSvo}`
      : !carregandoSolicitacoesSvo && solicitacoesSvo.length === 0
        ? 'Não há solicitações SVO confirmadas aguardando alocação.'
        : null
    : erroSolicitacoes
      ? `Não foi possível carregar as solicitações: ${erroSolicitacoes}`
      : solicitacoesAprovadas.length === 0
        ? 'Não há solicitações aprovadas aguardando agendamento.'
        : null;

  // Ocupação atual dos veículos SVO (BL30): carregada ao escolher a operação SVO
  useEffect(() => {
    if (!isSvo) return;
    let ativo = true;
    setCarregandoOcupacao(true);
    setErroOcupacao(null);
    setOcupacoes([]);
    veiculosApi
      .listarOcupacaoSvo()
      .then((dados) => {
        if (!ativo) return;
        setOcupacoes(dados);
      })
      .catch((error) => {
        if (!ativo) return;
        setOcupacoes([]);
        setErroOcupacao(mensagemDeErro(error));
      })
      .finally(() => {
        if (ativo) setCarregandoOcupacao(false);
      });
    return () => {
      ativo = false;
    };
  }, [isSvo]);

  // Solicitações SVO confirmadas (têm ordem aguardando alocação) e equipes: carregadas ao escolher SVO.
  // A equipe é opcional: se a lista falhar, a alocação continua possível sem equipe.
  useEffect(() => {
    if (!isSvo) return;
    let ativo = true;
    setCarregandoSolicitacoesSvo(true);
    setErroSolicitacoesSvo(null);
    setCarregandoEquipes(true);
    setErroEquipes(null);
    setEquipeId('');

    solicitacoesSvoApi
      .listarTodas('CONFIRMADA')
      .then((dados) => {
        if (!ativo) return;
        setSolicitacoesSvo(dados);
        setSolicitacaoSvoId(dados[0] ? String(dados[0].id) : '');
      })
      .catch((error) => {
        if (!ativo) return;
        setSolicitacoesSvo([]);
        setSolicitacaoSvoId('');
        setErroSolicitacoesSvo(mensagemDeErro(error));
      })
      .finally(() => {
        if (ativo) setCarregandoSolicitacoesSvo(false);
      });

    // Consulta da disponibilidade operacional imediata; não representa a duração da coleta.
    equipesSvoApi
      .listarDisponiveis(periodoConsultaEquipes())
      .then((resposta) => {
        if (ativo) setEquipes(resposta.equipes);
      })
      .catch((error) => {
        if (!ativo) return;
        setEquipes([]);
        setErroEquipes(mensagemDeErro(error));
      })
      .finally(() => {
        if (ativo) setCarregandoEquipes(false);
      });

    return () => {
      ativo = false;
    };
  }, [isSvo]);

  const handleMudarTipo = (novoTipo: TipoOperacaoViagem) => {
    if (!tiposPermitidos.includes(novoTipo)) return;
    setTipoOperacao(novoTipo);
    setEquipeId('');
    setErro('');
    // Marca o carregamento já na troca, para não piscar "sem solicitações" antes das consultas
    if (novoTipo === 'SVO') {
      setCarregandoOcupacao(true);
      setCarregandoSolicitacoesSvo(true);
      setCarregandoEquipes(true);
    }
    const veiculo = veiculosDoTipo(novoTipo)[0];
    setVeiculoId(veiculo ? String(veiculo.id) : '');
    setMotoristaEscolhido(null);
    setDisponibilidadeAdm(null);
    setErroDisponibilidadeAdm(null);
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (envioAtivo.current) return;
    setErro('');

    if (bloqueioSvo) {
      setErro(bloqueioSvo);
      return;
    }

    if (isSvo && !equipeValida) {
      setErro('A equipe selecionada não está mais disponível. Escolha outra ou siga sem equipe.');
      return;
    }

    if (!podeSalvar) {
      setErro(impedimentoSelecionado ?? (
        isSvo
          ? 'Selecione a solicitação SVO, o veículo e o motorista.'
          : 'Selecione a solicitação, o veículo e o motorista.'
      ));
      return;
    }

    envioAtivo.current = true;
    setSalvando(true);
    try {
      await onSalvar({
        tipo_operacao: tipoOperacao,
        solicitacao_id: Number(isSvo ? solicitacaoSvoId : solicitacaoId),
        veiculo_id: Number(veiculoId),
        motorista_id: Number(motoristaId),
        ...(isSvo && equipeId ? { equipe_id: Number(equipeId) } : {}),
      });
      onClose();
    } catch (error) {
      if (error instanceof ApiError && error.codigo === 'SOLICITACAO_EXPIRADA') setSolicitacaoId('');
      setErro(mensagemDeErro(error));
      envioAtivo.current = false;
      setSalvando(false);
    }
  };

  if (!autorizado) {
    return (
      <Modal title="Agendar Viagem" onClose={fechar} bloquearFechamento={salvando} fecharComEscape={false}>
        <Alert tone="warning">Seu perfil não tem permissão para agendar viagens.</Alert>
      </Modal>
    );
  }

  return (
    <Modal title="Agendar Viagem" onClose={fechar} bloquearFechamento={salvando} fecharComEscape={false}>
      <form onSubmit={handleSubmit}>
        {erro && (
          <Alert tone="danger" className="mb-4">
            {erro}
          </Alert>
        )}

        {/* Tipo de Operação (Frota Adm vs SVO) */}
        <div className="mb-3.5">
          <Select
            label="Tipo de Operação *"
            value={tipoOperacao}
            onChange={(e: ChangeEvent<HTMLSelectElement>) =>
              handleMudarTipo(e.target.value as TipoOperacaoViagem)
            }
          >
            {tiposPermitidos.includes('ADMINISTRATIVA') && (
              <option value="ADMINISTRATIVA">Frota Administrativa (Institucional)</option>
            )}
            {tiposPermitidos.includes('SVO') && (
              <option value="SVO">Serviço de Verificação de Óbito (SVO)</option>
            )}
          </Select>
        </div>

        {/* Solicitação de Origem */}
        {avisoSolicitacao ? (
          <Alert tone="warning" className="mb-3.5">
            {avisoSolicitacao}
          </Alert>
        ) : isSvo ? (
          carregandoSolicitacoesSvo ? (
            <div className="mb-3.5 flex items-center gap-2 text-xs text-slate-500">
              <span className="inline-block h-3 w-3 animate-spin rounded-full border-2 border-slate-400 border-t-transparent" />
              Carregando solicitações SVO...
            </div>
          ) : (
            <div className="mb-3.5">
              <Select
                label="Solicitação SVO Vinculada *"
                value={solicitacaoSvoId}
                onChange={(e: ChangeEvent<HTMLSelectElement>) => setSolicitacaoSvoId(e.target.value)}
              >
                {solicitacoesSvo.map((s) => (
                  <option key={s.id} value={s.id}>
                    #{s.id} — {s.local_ocorrencia}
                  </option>
                ))}
              </Select>
            </div>
          )
        ) : (
          <div className="mb-3.5">
            <Select
              label="Solicitação Vinculada *"
              value={solicitacaoId}
              onChange={(e: ChangeEvent<HTMLSelectElement>) => {
                setSolicitacaoId(e.target.value);
                setDisponibilidadeAdm(null);
                setErroDisponibilidadeAdm(null);
              }}
            >
              <option value="" disabled>Selecione uma solicitação</option>
              {solicitacoesAprovadas.map((s) => (
                <option key={s.id} value={s.id}>
                  #{s.id} — {s.solicitante_nome} ({trajetoRevisado[s.id]?.origem ?? s.origem} → {trajetoRevisado[s.id]?.destino ?? s.destino})
                </option>
              ))}
            </Select>
            {/* SCRUM-282: o roteiro vigente aparece antes de agendar; a viagem usa a versão atual (o servidor grava qual) */}
            {solicitacaoSelecionada && editorParadasDisponivel() && (
              <div className="mt-3">
                <SecaoRoteiroAdministrativo
                  key={solicitacaoSelecionada.id}
                  solicitacaoId={solicitacaoSelecionada.id}
                  statusSolicitacao={solicitacaoSelecionada.status}
                  podeRevisar
                  onRevisado={(roteiro) => {
                    setTrajetoRevisado((atual) => ({
                      ...atual,
                      [roteiro.solicitacaoId]: { origem: roteiro.origem.endereco, destino: roteiro.destino.endereco },
                    }));
                    // A disponibilidade é consultada de novo com o roteiro novo
                    setRevisaoDisponibilidadeAdm((v) => v + 1);
                  }}
                />
              </div>
            )}
          </div>
        )}

        {/* Veículo e Motorista */}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Select
            label="Veículo Designado *"
            value={veiculoId}
            onChange={(e: ChangeEvent<HTMLSelectElement>) => setVeiculoId(e.target.value)}
            required
          >
            {veiculosFiltrados.length === 0 && <option value="">Nenhum veículo disponível</option>}
            {veiculosFiltrados.map((v) => {
              const ocupacao = isSvo ? ocupacaoPorId(v.id) : undefined;
              return (
                <option key={v.id} value={v.id}>
                  {v.modelo} ({v.placa}){sufixoStatus(v.status)}
                  {ocupacao ? ` — ${rotuloOcupacao(ocupacao)}` : ''}
                </option>
              );
            })}
          </Select>

          <Select
            label="Motorista Responsável *"
            value={motoristaId}
            onChange={(e: ChangeEvent<HTMLSelectElement>) => setMotoristaEscolhido(e.target.value)}
            required
          >
            <option value="">{motoristasFiltrados.length === 0 ? 'Nenhum motorista disponível' : 'Selecione um motorista'}</option>
            {motoristasFiltrados.map((m) => {
              const impedimento = impedimentoMotorista(m);
              return (
                <option key={m.id} value={m.id} disabled={Boolean(impedimento)}>
                  {m.nome} (CNH {m.categoria_cnh}){impedimento ? ` — ${impedimento}` : sufixoStatus(m.status)}
                </option>
              );
            })}
          </Select>
        </div>

        {!isSvo && erroConsultaAdm && (
          <Alert tone="warning" className="mt-3.5">Não foi possível consultar a disponibilidade: {erroConsultaAdm}</Alert>
        )}
        {!isSvo && disponibilidadeAtual && impedimentoSelecionado && (
          <Alert tone="warning" className="mt-3.5">{impedimentoSelecionado}</Alert>
        )}
        {!isSvo && solicitacaoId && (
          <div className="mt-3.5 flex flex-wrap items-center gap-2">
            {consultandoAdm && <p role="status">Consultando disponibilidade…</p>}
            <Button type="button" variant="outline" disabled={salvando || consultandoAdm}
              onClick={() => setRevisaoDisponibilidadeAdm((v) => v + 1)}>
              {erroConsultaAdm ? 'Tentar novamente' : 'Atualizar disponibilidade'}
            </Button>
          </div>
        )}

        {isSvo && !carregandoOcupacao && erroOcupacao && (
          <Alert tone="warning" className="mt-3.5">
            Não foi possível carregar a ocupação dos veículos: {erroOcupacao}
          </Alert>
        )}
        {isSvo && carregandoOcupacao && (
          <div className="mt-3.5 flex items-center gap-2 text-xs text-slate-500">
            <span className="inline-block h-3 w-3 animate-spin rounded-full border-2 border-slate-400 border-t-transparent" />
            Carregando ocupação dos veículos SVO...
          </div>
        )}
        {isSvo && !carregandoOcupacao && !erroOcupacao && ocupacaoDoVeiculo && (
          <OcupacaoVeiculoSvoPainel veiculo={ocupacaoDoVeiculo} />
        )}

        {isSvo && (
          <SeletorEquipeSvo
            equipes={equipes}
            carregando={carregandoEquipes}
            erro={erroEquipes}
            valor={equipeId}
            onChange={setEquipeId}
          />
        )}

        <div className="mt-4 flex flex-col justify-end gap-2 border-t-0 p-0 md:mt-5 md:flex-row md:gap-3 [&>button]:w-full [&>button]:justify-center md:[&>button]:w-auto">
          <Button variant="ghost" type="button" onClick={fechar} disabled={salvando}>
            Cancelar
          </Button>
          <Button type="submit" disabled={!podeSalvar || salvando || Boolean(bloqueioSvo)}>
            {salvando ? 'Agendando...' : 'Agendar Viagem'}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
