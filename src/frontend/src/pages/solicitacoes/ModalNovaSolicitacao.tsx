import { useRef, useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { Alert, Button, Input, Modal, Select, Textarea } from '../../components/ui';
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
    <Modal onClose={fechar} bloquearFechamento={salvando} fecharComEscape={false} title="Nova Solicitação de Viagem" maxWidth={comParadas ? '720px' : '560px'}>
      <form onSubmit={handleSubmit} className="grid gap-4">
        {erro && <Alert tone="danger">{erro}</Alert>}

        {/* Solicitante (usuário autenticado) e Unidade que analisará o pedido */}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Input label="Solicitante" value={usuario?.nome ?? ''} disabled />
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

        {/* Trajeto */}
        {comParadas ? (
          <EditorRoteiro
            roteiro={roteiro}
            onChange={(novo) => {
              setRoteiro(novo);
              if (problemasRoteiro.length) setProblemasRoteiro(validarRoteiro(novo));
            }}
            problemas={problemasRoteiro}
            desabilitado={salvando}
          />
        ) : (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Input
            label="Local de Origem"
            placeholder="Ex: Sede FSPH - Aracaju"
            value={origem}
            onChange={(e) => setOrigem(e.target.value)}
            maxLength={255}
            required
          />
          <Input
            label="Local de Destino"
            placeholder="Ex: HUSE - Hospital de Urgência"
            value={destino}
            onChange={(e) => setDestino(e.target.value)}
            maxLength={255}
            required
          />
        </div>
        )}

        {/* Horários */}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Input
            type="datetime-local"
            label="Data/Hora de Saída Desejada"
            value={dataSaida}
            onChange={(e) => setDataSaida(e.target.value)}
            required
          />
          <Input
            type="datetime-local"
            label="Retorno Previsto (Opcional)"
            value={dataChegada}
            onChange={(e) => setDataChegada(e.target.value)}
          />
        </div>

        {/* Finalidade */}
        <Textarea
          id="nova-solicitacao-finalidade"
          label="Finalidade Institucional *"
          value={finalidade}
          onChange={(e) => setFinalidade(e.target.value)}
          placeholder="Descreva o motivo da viagem, passageiros previstos, transporte de cargas ou documentos..."
          rows={3}
          required
        />

        {/* Rodapé de Ações */}
        <label className="flex items-center gap-2 text-sm text-text">
          <input type="checkbox" checked={materialSensivel} onChange={(e) => setMaterialSensivel(e.target.checked)} />
          Transporte de material sensível
        </label>
        <div className="mt-2 flex justify-end gap-2 border-t border-slate-100 pt-3">
          <Button variant="ghost" type="button" onClick={fechar} disabled={salvando}>
            Cancelar
          </Button>
          <Button variant="primary" type="submit" disabled={salvando}>
            {salvando ? 'Cadastrando...' : 'Cadastrar Solicitação'}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
