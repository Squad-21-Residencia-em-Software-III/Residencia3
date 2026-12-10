import { useEffect, useMemo, useRef, useState } from 'react';
import type { ChangeEvent, FormEvent } from 'react';
import { Alert, Button, FormRow, Input, Modal, ModalFooter, ModalForm, Select, Textarea } from '../../components/ui';
import { veiculosApi } from '../../services/api/veiculosApi';
import { manutencoesApi } from '../../services/api/manutencoesApi';
import { mensagemDeErro } from '../../services/api/http';
import type { Veiculo } from '../../types/veiculo';
import type { Manutencao, StatusManutencao, TipoManutencao } from '../../types/manutencao';

interface ModalNovaManutencaoProps {
  onClose: () => void;
  filtrarVeiculo?: (veiculo: Veiculo) => boolean;
  onSalvo?: (manutencao: Manutencao) => void;
}

function hojeCivil(): string {
  const hoje = new Date();
  const mes = String(hoje.getMonth() + 1).padStart(2, '0');
  const dia = String(hoje.getDate()).padStart(2, '0');
  return `${hoje.getFullYear()}-${mes}-${dia}`;
}

export function ModalNovaManutencao({ onClose, filtrarVeiculo, onSalvo }: ModalNovaManutencaoProps) {
  const [veiculos, setVeiculos] = useState<Veiculo[]>([]);
  const [carregandoVeiculos, setCarregandoVeiculos] = useState(true);
  const [veiculoId, setVeiculoId] = useState('');
  const [tipo, setTipo] = useState<TipoManutencao>('PREVENTIVA');
  const [dataManutencao, setDataManutencao] = useState(hojeCivil);
  const [custo, setCusto] = useState('');
  const [status, setStatus] = useState<StatusManutencao>('CONCLUIDA');
  const [descricao, setDescricao] = useState('');
  const [salvando, setSalvando] = useState(false);
  const salvandoRef = useRef(false);
  const [erro, setErro] = useState<string | null>(null);

  useEffect(() => {
    let ativo = true;
    setCarregandoVeiculos(true);
    veiculosApi
      .listar()
      .then((lista) => {
        if (!ativo) return;
        setVeiculos(lista);
      })
      .catch((e) => {
        if (ativo) setErro(mensagemDeErro(e));
      })
      .finally(() => {
        if (ativo) setCarregandoVeiculos(false);
      });
    return () => {
      ativo = false;
    };
  }, []);

  const veiculosFiltrados = useMemo(
    () => (filtrarVeiculo ? veiculos.filter(filtrarVeiculo) : veiculos),
    [filtrarVeiculo, veiculos],
  );

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (salvandoRef.current || carregandoVeiculos) return;
    setErro(null);
    const custoNum = Number(custo.trim().replace(',', '.'));
    if (!veiculoId) {
      setErro('Selecione um veículo.');
      return;
    }
    if (!veiculosFiltrados.some((v) => String(v.id) === veiculoId)) {
      setErro('Veículo selecionado não está disponível para esta operação.');
      return;
    }
    if (!Number.isFinite(custoNum) || custoNum < 0) {
      setErro('Informe um valor de custo válido.');
      return;
    }
    if (!descricao.trim()) {
      setErro('Informe a descrição do serviço.');
      return;
    }
    salvandoRef.current = true;
    setSalvando(true);
    try {
      const criada = await manutencoesApi.criar({
        veiculo_id: Number(veiculoId),
        tipo_manutencao: tipo,
        data_manutencao: dataManutencao,
        custo: custoNum,
        status,
        descricao: descricao.trim(),
        atualizar_status_veiculo: status === 'EM_ANDAMENTO',
      });
      onSalvo?.(criada);
      onClose();
    } catch (error) {
      setErro(mensagemDeErro(error));
    } finally {
      salvandoRef.current = false;
      setSalvando(false);
    }
  };

  return (
    <Modal
      title="Registrar Manutenção"
      onClose={() => {
        if (!salvando) onClose();
      }}
      bloquearFechamento={salvando}
      fecharComEscape={false}
    >
      <ModalForm onSubmit={handleSubmit}>
        {erro && <Alert tone="danger">{erro}</Alert>}

        <FormRow>
          <Select
            label="Veículo *"
            value={veiculoId}
            onChange={(e: ChangeEvent<HTMLSelectElement>) => setVeiculoId(e.target.value)}
            disabled={salvando || carregandoVeiculos}
            required
          >
            <option value="">
              {carregandoVeiculos ? 'Carregando veículos...' : 'Selecione um veículo'}
            </option>
            {veiculosFiltrados.map((v) => (
              <option key={v.id} value={v.id}>
                {v.placa} ({v.modelo})
              </option>
            ))}
          </Select>

          <Select
            label="Tipo de Manutenção *"
            value={tipo}
            onChange={(e: ChangeEvent<HTMLSelectElement>) =>
              setTipo(e.target.value as TipoManutencao)
            }
            disabled={salvando}
            required
          >
            <option value="PREVENTIVA">Preventiva (Revisão periódica)</option>
            <option value="CORRETIVA">Corretiva (Reparo / Avaria)</option>
          </Select>
        </FormRow>

        <FormRow>
          <Input
            label="Data da Manutenção *"
            type="date"
            value={dataManutencao}
            onChange={(e: ChangeEvent<HTMLInputElement>) => setDataManutencao(e.target.value)}
            disabled={salvando}
            required
          />

          <Input
            label="Custo Estimado / Real (R$) *"
            type="text"
            value={custo}
            onChange={(e: ChangeEvent<HTMLInputElement>) => setCusto(e.target.value)}
            disabled={salvando}
            placeholder="Ex: 450,00"
            required
          />
        </FormRow>

        <Select
          label="Status Inicial *"
          value={status}
          onChange={(e: ChangeEvent<HTMLSelectElement>) =>
            setStatus(e.target.value as StatusManutencao)
          }
          disabled={salvando}
          required
        >
          <option value="CONCLUIDA">Concluída (Serviço finalizado)</option>
          <option value="EM_ANDAMENTO">Em Oficina (Bloqueia o veículo)</option>
          <option value="AGENDADA">Agendada (Planejada)</option>
        </Select>

        <Textarea
          label="Descrição Detalhada do Serviço *"
          value={descricao}
          onChange={(e: ChangeEvent<HTMLTextAreaElement>) => setDescricao(e.target.value)}
          disabled={salvando}
          placeholder="Ex: Troca de pastilhas de freio dianteiras, óleo do motor e alinhamento/balanceamento."
          rows={3}
          required
        />

        <ModalFooter>
          <Button variant="primary" type="submit" disabled={salvando}>
            {salvando ? 'Registrando...' : 'Registrar Manutenção'}
          </Button>
        </ModalFooter>
      </ModalForm>
    </Modal>
  );
}
