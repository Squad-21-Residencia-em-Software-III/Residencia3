import { useId, useRef, useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { AlertTriangle, MapPin, User } from 'lucide-react';
import { Alert, Button, Input, Modal, Select, Textarea } from '../../components/ui';
import { cn } from '../../utils/cn';
import type { NovaSolicitacaoApiInput } from '../../types/solicitacao';
import type { Unidade } from '../../types/unidade';
import { useAuth } from '../../contexts/AuthContext';
import { mensagemDeErro } from '../../services/api/http';
import { unidadesApi } from '../../services/api/unidadesApi';
import { EditorRoteiro, editorParadasDisponivel } from '../../components/roteiro/EditorRoteiro';
import { camposRoteiroNovaSolicitacao } from '../../services/api/roteiroAdministrativoApi';
import { roteiroVazio, validarRoteiro, type ProblemaRoteiro, type RoteiroEditavel } from '../../utils/roteiroAdministrativo';

interface ModalNovaSolicitacaoProps {
  onClose: () => void;
  onSalvar: (nova: NovaSolicitacaoApiInput) => Promise<void>;
}

export function ModalNovaSolicitacao({ onClose, onSalvar }: ModalNovaSolicitacaoProps) {
  const { usuario } = useAuth();
  const formId = useId();

  const padraoSaida = new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString().slice(0, 16);
  const padraoChegada = new Date(Date.now() + 6 * 60 * 60 * 1000).toISOString().slice(0, 16);

  const [unidades, setUnidades] = useState<Unidade[]>([]);
  const [unidadeId, setUnidadeId] = useState('');
  const [origem, setOrigem] = useState('');
  const [destino, setDestino] = useState('');
  const [finalidade, setFinalidade] = useState('');
  const [materialSensivel, setMaterialSensivel] = useState(false);
  const [dataSaida, setDataSaida] = useState(padraoSaida);
  const [dataChegada, setDataChegada] = useState(padraoChegada);
  const [erro, setErro] = useState<string | null>(null);
  const [salvando, setSalvando] = useState(false);
  // SCRUM-282: com a chave `multiplasParadas`, origem e destino viram o editor de roteiro (até 8 paradas).
  const [comParadas] = useState(editorParadasDisponivel);
  const [roteiro, setRoteiro] = useState<RoteiroEditavel>(roteiroVazio);
  const [problemasRoteiro, setProblemasRoteiro] = useState<ProblemaRoteiro[]>([]);
  const envioAtivo = useRef(false);
  const fechar = () => { if (!envioAtivo.current) onClose(); };

  useEffect(() => {
    let ativo = true;
    unidadesApi
      .listarOpcoes()
      .then((lista) => {
        if (ativo) setUnidades(lista);
      })
      .catch((error) => {
        if (ativo) setErro(`Não foi possível carregar as unidades: ${mensagemDeErro(error)}`);
      });
    return () => {
      ativo = false;
    };
  }, []);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (envioAtivo.current) return;
    setErro(null);

    const orig = comParadas ? roteiro.origem.endereco.trim() : origem.trim();
    const dest = comParadas ? roteiro.destino.endereco.trim() : destino.trim();
    const fin = finalidade.trim();

    if (!unidadeId) {
      setErro('Selecione a unidade da solicitação.');
      return;
    }
    if (comParadas) {
      const problemas = validarRoteiro(roteiro);
      setProblemasRoteiro(problemas);
      if (problemas.length) {
        setErro('Confira o roteiro: há locais sem endereço ou acima do limite.');
        return;
      }
    }
    if (!orig) {
      setErro('Informe o local de origem.');
      return;
    }
    if (!dest) {
      setErro('Informe o destino da solicitação.');
      return;
    }
    if (!fin) {
      setErro('Descreva a finalidade institucional da solicitação.');
      return;
    }
    if (!dataSaida) {
      setErro('Informe a data e horário de saída pretendida.');
      return;
    }
    if (dataChegada && dataChegada <= dataSaida) {
      setErro('O horário de retorno previsto deve ser posterior à saída.');
      return;
    }

    const nova: NovaSolicitacaoApiInput = {
      unidade_id: Number(unidadeId),
      origem: orig,
      destino: dest,
      finalidade: fin,
      ...(materialSensivel ? { material_sensivel: true } : {}),
      data_saida_desejada: new Date(dataSaida).toISOString(),
      data_chegada_desejada: dataChegada ? new Date(dataChegada).toISOString() : undefined,
      ...(comParadas ? camposRoteiroNovaSolicitacao(roteiro) : {}),
    };

    envioAtivo.current = true;
    setSalvando(true);
    try {
      await onSalvar(nova);
      onClose();
    } catch (error) {
      setErro(mensagemDeErro(error));
      envioAtivo.current = false;
      setSalvando(false);
    }
  };

  return (
    <Modal
      onClose={fechar}
      bloquearFechamento={salvando}
      fecharComEscape={false}
      title="Nova Solicitação de Viagem"
      maxWidth={comParadas ? '924px' : '756px'}
      headerExtra={
        usuario?.nome ? (
          <span className="inline-flex max-w-full items-center gap-1.5 rounded-full border border-border bg-surface-alt px-2.5 py-0.5 text-xs font-medium text-text-secondary">
            <User size={12} className="shrink-0 text-text-muted" aria-hidden="true" />
            <span className="truncate">
              Solicitante: <strong className="font-semibold text-text">{usuario.nome}</strong>
            </span>
          </span>
        ) : undefined
      }
      footer={
        <div className="flex w-full flex-col-reverse gap-2 sm:flex-row sm:items-center sm:justify-end sm:gap-2.5">
          <Button variant="outline" type="button" onClick={fechar} disabled={salvando}>
            Cancelar
          </Button>
          <Button variant="primary" type="submit" form={formId} disabled={salvando}>
            {salvando ? 'Cadastrando...' : 'Cadastrar Solicitação'}
          </Button>
        </div>
      }
    >
      <form id={formId} onSubmit={handleSubmit} className="grid gap-4">
        {erro && <Alert tone="danger">{erro}</Alert>}

        <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,58fr)_minmax(0,42fr)] lg:items-stretch lg:gap-8">
          {/* Coluna Esquerda (58%): O Roteiro conectado */}
          <div className="flex min-w-0 flex-col lg:border-r lg:border-border/70 lg:pr-8">
            {comParadas ? (
              <EditorRoteiro
                roteiro={roteiro}
                onChange={(novo) => {
                  setRoteiro(novo);
                  if (problemasRoteiro.length) setProblemasRoteiro(validarRoteiro(novo));
                }}
                problemas={problemasRoteiro}
                desabilitado={salvando}
                variante="timeline"
              />
            ) : (
              <div className="flex flex-col">
                <div className="relative flex gap-3 pb-2">
                  <div className="flex w-5 shrink-0 flex-col items-center pt-8" aria-hidden="true">
                    <span className="h-3 w-3 rounded-full border-2 border-primary bg-primary" />
                    <span className="mt-1 w-0.5 flex-1 bg-border-strong" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <Input
                      label="Local de Origem"
                      placeholder="Ex: Sede FSPH - Aracaju"
                      value={origem}
                      onChange={(e) => setOrigem(e.target.value)}
                      maxLength={255}
                      required
                    />
                  </div>
                </div>
                <div className="relative flex gap-3">
                  <div className="flex w-5 shrink-0 flex-col items-center pt-1" aria-hidden="true">
                    <span className="h-6 w-0.5 bg-border-strong" />
                    <MapPin size={16} className="mt-0.5 shrink-0 text-danger" />
                  </div>
                  <div className="min-w-0 flex-1 [&>div]:mb-0">
                    <Input
                      label="Local de Destino"
                      placeholder="Ex: HUSE - Hospital de Urgência"
                      value={destino}
                      onChange={(e) => setDestino(e.target.value)}
                      maxLength={255}
                      required
                    />
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* Coluna Direita (42%): Dados da Solicitação */}
          <div className="flex min-w-0 flex-col gap-3">
            <div className="[&>div]:mb-0">
              <Select
                label="Unidade *"
                value={unidadeId}
                onChange={(e) => setUnidadeId(e.target.value)}
                required
              >
                <option value="">Selecione</option>
                {unidades.map((u) => (
                  <option key={u.id} value={String(u.id)}>
                    {u.nome}
                  </option>
                ))}
              </Select>
            </div>

            <div className="grid grid-cols-2 items-end gap-2.5 sm:gap-3 [&>div]:mb-0 [&>div]:min-w-0">
              <Input
                type="datetime-local"
                label="Data/Hora de Saída Desejada"
                value={dataSaida}
                onChange={(e) => setDataSaida(e.target.value)}
                className="px-2 text-xs sm:px-3 sm:text-sm lg:px-2.5 lg:text-xs"
                required
              />
              <Input
                type="datetime-local"
                label="Retorno Previsto (Opcional)"
                value={dataChegada}
                onChange={(e) => setDataChegada(e.target.value)}
                className="px-2 text-xs sm:px-3 sm:text-sm lg:px-2.5 lg:text-xs"
              />
            </div>

            <div className="[&>div]:mb-0">
              <Textarea
                id="nova-solicitacao-finalidade"
                label="Finalidade Institucional *"
                value={finalidade}
                onChange={(e) => setFinalidade(e.target.value)}
                placeholder="Descreva o motivo da viagem, passageiros previstos, transporte de cargas ou documentos..."
                rows={4}
                maxLength={500}
                required
              />
            </div>

            <label
              className={cn(
                'mt-auto flex cursor-pointer items-center gap-2.5 rounded-lg border px-3 py-2.5 text-sm transition-all duration-200 ease-out motion-reduce:transition-none',
                materialSensivel
                  ? 'border-warning/45 bg-warning-bg text-warning font-semibold'
                  : 'border-border bg-surface-alt/60 text-text hover:border-border-strong',
              )}
            >
              <input
                type="checkbox"
                checked={materialSensivel}
                onChange={(e) => setMaterialSensivel(e.target.checked)}
                className="h-4 w-4 shrink-0 accent-primary"
              />
              <span className="flex items-center gap-1.5">
                {materialSensivel && <AlertTriangle size={15} className="shrink-0" aria-hidden="true" />}
                Transporte de material sensível
              </span>
            </label>
          </div>
        </div>
      </form>
    </Modal>
  );
}
