import { useState, useMemo, useEffect, useRef } from 'react';
import type { ChangeEvent, FormEvent } from 'react';
import { Alert, Button, Input, Modal, Select } from '../../components/ui';
import type { Abastecimento, NovoAbastecimentoInput } from '../../types/abastecimento';
import type { Veiculo } from '../../types/veiculo';
import type { MotoristaIdentificacao } from '../../types/motorista';
import { veiculosApi } from '../../services/api/veiculosApi';
import { motoristasApi } from '../../services/api/motoristasApi';
import { mensagemDeErro } from '../../services/api/http';
import { useAuth } from '../../contexts/AuthContext';
import { usePermissao } from '../../utils/permissoes';
import { MENSAGEM_VEICULO_NAO_PERMITIDO, useVeiculoPermitido } from '../../utils/veiculoPermitido';

interface ModalAbastecimentoProps {
  onClose: () => void;
  onSalvar: (abastecimento: NovoAbastecimentoInput) => Promise<void> | void;
  veiculoIdInicial?: string;
  /** Restringe os veículos selecionáveis (ex.: Gestor de Frota só abastece veículo da frota administrativa). */
  filtrarVeiculo?: (veiculo: Veiculo) => boolean;
  /** Edição: o formulário vem preenchido e o veículo fica fixo (não é editável). */
  abastecimento?: Abastecimento;
}

/** Trata a data como valor civil, sem conversão de fuso horário. */
export function paraDataDoCampo(valor: string): string {
  const dataCivil = valor.slice(0, 10);
  const partes = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dataCivil);
  if (!partes) return '';
  const ano = Number(partes[1]);
  const mes = Number(partes[2]);
  const dia = Number(partes[3]);
  const validacao = new Date(Date.UTC(ano, mes - 1, dia));
  return validacao.getUTCFullYear() === ano && validacao.getUTCMonth() === mes - 1 && validacao.getUTCDate() === dia
    ? dataCivil
    : '';
}

function hojeCivil(): string {
  const hoje = new Date();
  const mes = String(hoje.getMonth() + 1).padStart(2, '0');
  const dia = String(hoje.getDate()).padStart(2, '0');
  return `${hoje.getFullYear()}-${mes}-${dia}`;
}

export function parseDecimal(valor: string, casas: number): number {
  const normalizado = valor.trim().replace(',', '.');
  const formato = casas === 2 ? /^(?:\d+(?:\.\d{1,2})?|\.\d{1,2})$/ : /^(?:\d+(?:\.\d{1,3})?|\.\d{1,3})$/;
  return formato.test(normalizado) ? Number(normalizado) : Number.NaN;
}

const paraCampoDecimal = (valor: number) => String(valor).replace('.', ',');

export function ModalAbastecimento({
  onClose,
  onSalvar,
  veiculoIdInicial,
  filtrarVeiculo,
  abastecimento,
}: ModalAbastecimentoProps) {
  const emEdicao = Boolean(abastecimento);
  // Na edição, se litros e preço não mudarem, o valor total gravado é mantido (sem arredondar de novo)
  const litrosIniciais = abastecimento ? paraCampoDecimal(Number(abastecimento.litros)) : '';
  const valorLitroInicial = abastecimento
    ? paraCampoDecimal(
        Number(
          (abastecimento.preco_por_litro ?? Number(abastecimento.valor_total) / Number(abastecimento.litros)).toFixed(3),
        ),
      )
    : '';
  const { usuario } = useAuth();
  const { autorizacao, temCapacidade } = usePermissao();
  const capacidade = emEdicao ? 'abastecimentos.editar' : 'abastecimentos.criar';

  const [veiculos, setVeiculos] = useState<Veiculo[]>([]);
  const [motoristas, setMotoristas] = useState<Array<MotoristaIdentificacao & { tipo_motorista?: string }>>([]);
  const [perfilProprio, setPerfilProprio] = useState<MotoristaIdentificacao | null>(null);
  const [salvando, setSalvando] = useState(false);
  const submissaoEmAndamento = useRef(false);

  const [veiculoId, setVeiculoId] = useState<string>(
    abastecimento ? String(abastecimento.veiculo_id) : veiculoIdInicial || '',
  );
  const [motoristaId, setMotoristaId] = useState<string>(
    abastecimento ? String(abastecimento.motorista_id) : '',
  );
  const [dataAbastecimento, setDataAbastecimento] = useState<string>(
    abastecimento ? paraDataDoCampo(abastecimento.data_abastecimento) : hojeCivil(),
  );
  const [quilometragem, setQuilometragem] = useState<string>(
    abastecimento ? String(abastecimento.quilometragem) : '',
  );
  const [postoCombustivel, setPostoCombustivel] = useState<string>(abastecimento?.posto_combustivel ?? '');
  const [litros, setLitros] = useState<string>(litrosIniciais);
  const [valorLitro, setValorLitro] = useState<string>(valorLitroInicial);
  const [erro, setErro] = useState<string>('');

  // O comportamento vem da capacidade e do alcance concedidos para a frota do veículo em foco.
  // Sem autorização dinâmica (mocks legados), vale a identidade operacional.
  const frotaAtual = emEdicao
    ? abastecimento?.veiculo_tipo_frota
    : veiculos.find((v) => String(v.id) === veiculoId)?.tipo_frota;
  const operacao = frotaAtual === 'SVO' ? 'SVO' : frotaAtual === 'ADMINISTRATIVA' ? 'ADM' : undefined;
  const rbac = Boolean(autorizacao);
  const identidadeMotorista =
    usuario?.tipo_usuario === 'MOTORISTA' ||
    usuario?.perfil === 'MOTORISTA_FROTA' ||
    usuario?.perfil === 'MOTORISTA_SVO';
  const gerencialEm = (op: 'ADM' | 'SVO') =>
    temCapacidade(capacidade, { operacao: op, alcances: ['OPERACAO', 'UNIDADES'] });
  const restritoEm = (op: 'ADM' | 'SVO') =>
    !gerencialEm(op) && temCapacidade(capacidade, { operacao: op, alcances: ['VINCULADO'] });
  const algumGerencial = rbac ? gerencialEm('ADM') || gerencialEm('SVO') : !identidadeMotorista;
  const algumRestrito = rbac ? restritoEm('ADM') || restritoEm('SVO') : identidadeMotorista;
  const isMotorista = rbac
    ? operacao
      ? restritoEm(operacao)
      : !algumGerencial && algumRestrito
    : identidadeMotorista;
  const semCapacidade =
    rbac && (operacao ? !gerencialEm(operacao) && !restritoEm(operacao) : !algumGerencial && !algumRestrito);
  const precisaListaMotoristas = emEdicao ? !isMotorista && !semCapacidade : algumGerencial;
  const precisaPerfilProprio = !emEdicao && algumRestrito;
  const tipoMotoristaEsperado = operacao === 'SVO' ? 'SVO' : 'FROTA';
  const motoristasCompativeis = motoristas.filter(
    (m) => !operacao || !m.tipo_motorista || m.tipo_motorista === tipoMotoristaEsperado,
  );

  // Consultas auxiliares: veículos só na criação; motoristas só quando a autorização permite escolher o condutor.
  // Na edição o veículo e o condutor já vêm do registro, e uma falha da lista não bloqueia a edição.
  useEffect(() => {
    let ativo = true;
    if (!emEdicao) {
      veiculosApi
        .listar()
        .then((lista) => ativo && setVeiculos(lista))
        .catch((err) => ativo && setErro(`Falha ao carregar veículos: ${mensagemDeErro(err)}`));
    }
    if (precisaPerfilProprio) {
      motoristasApi
        .buscarMeuPerfil()
        .then((perfil) => {
          if (!ativo) return;
          if (perfil) setPerfilProprio(perfil);
          else throw new Error('sem perfil');
        })
        .catch(() => {
          if (!ativo) return;
          setPerfilProprio(null);
          setMotoristaId('');
          setErro(
            'Seu usuário não possui um registro de motorista ativo vinculado no sistema. O cadastro de abastecimento está bloqueado.',
          );
        });
    }
    if (precisaListaMotoristas) {
      motoristasApi
        .listar()
        .then((lista) => ativo && setMotoristas(lista))
        .catch((err) => {
          if (ativo && !emEdicao) setErro(`Falha ao carregar dados do formulário: ${mensagemDeErro(err)}`);
        });
    }
    return () => {
      ativo = false;
    };
  }, [emEdicao, precisaPerfilProprio, precisaListaMotoristas]);

  // Na criação, recalcula o condutor ao trocar o veículo: restrito usa o próprio cadastro; gerencial, um compatível.
  useEffect(() => {
    if (emEdicao || !veiculoId) return;
    if (isMotorista) {
      setMotoristaId(perfilProprio ? String(perfilProprio.id) : '');
      return;
    }
    setMotoristaId((atual) =>
      motoristasCompativeis.some((m) => String(m.id) === atual)
        ? atual
        : String(motoristasCompativeis[0]?.id ?? ''),
    );
  }, [emEdicao, veiculoId, isMotorista, perfilProprio, motoristas, operacao]);
  // Total calculado dinamicamente
  const valorTotalCalculado = useMemo(() => {
    const l = parseDecimal(litros, 2);
    const vl = parseDecimal(valorLitro, 3);
    if (!isNaN(l) && !isNaN(vl) && l > 0 && vl > 0) {
      return (l * vl).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
    }
    return null;
  }, [litros, valorLitro]);

  // Só veículos permitidos ao perfil: a seleção inicial e a de ações rápidas passam por aqui
  // Na edição o veículo é fixo: a lista vazia impede o hook de trocar a seleção
  const { permitidos: veiculosPermitidos, selecaoValida } = useVeiculoPermitido(
    emEdicao ? [] : veiculos,
    filtrarVeiculo,
    veiculoId,
    setVeiculoId,
  );

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (submissaoEmAndamento.current) return;
    setErro('');

    const vId = Number(veiculoId);
    const mId = Number(motoristaId);
    const km = Number(quilometragem);
    const l = parseDecimal(litros, 2);
    const vl = parseDecimal(valorLitro, 3);

    if (!vId) {
      setErro('Selecione um veículo.');
      return;
    }
    if (!emEdicao && !selecaoValida) {
      setErro(MENSAGEM_VEICULO_NAO_PERMITIDO);
      return;
    }
    if (semCapacidade) {
      setErro('Você não tem permissão para esta operação neste veículo.');
      return;
    }
    if (!mId || (!emEdicao && isMotorista && !perfilProprio)) {
      setErro('Registro de motorista não identificado. Operação bloqueada.');
      return;
    }
    if (!paraDataDoCampo(dataAbastecimento)) {
      setErro('Informe uma data válida para o abastecimento.');
      return;
    }
    if (!Number.isInteger(km) || km < 0 || km > 2147483647) {
      setErro('Informe uma quilometragem válida.');
      return;
    }
    if (isNaN(l) || l <= 0) {
      setErro('Informe a quantidade de litros abastecida.');
      return;
    }
    if (isNaN(vl) || vl <= 0) {
      setErro('Informe o valor por litro.');
      return;
    }
    if (!postoCombustivel.trim()) {
      setErro('Informe o posto onde o veículo foi abastecido.');
      return;
    }

    const precoInalterado = emEdicao && litros === litrosIniciais && valorLitro === valorLitroInicial;
    const valorTotal = precoInalterado && abastecimento
      ? Number(abastecimento.valor_total)
      : Number((l * vl).toFixed(2));

    try {
      submissaoEmAndamento.current = true;
      setSalvando(true);
      await onSalvar({
        veiculo_id: vId,
        motorista_id: mId,
        fornecedor_id: null,
        data_abastecimento: dataAbastecimento,
        quilometragem: km,
        litros: l,
        valor_total: valorTotal,
        posto_combustivel: postoCombustivel.trim(),
      });
      onClose();
    } catch (err) {
      setErro(mensagemDeErro(err));
    } finally {
      submissaoEmAndamento.current = false;
      setSalvando(false);
    }
  };

  return (
    <Modal
      title={emEdicao ? `Editar Abastecimento ABS-${String(abastecimento?.id).padStart(4, '0')}` : 'Registrar Abastecimento'}
      onClose={onClose}
      bloquearFechamento={salvando}
      fecharComEscape={false}
    >
      <form onSubmit={handleSubmit}>
        {erro && (
          <Alert tone="danger" className="mb-4">
            {erro}
          </Alert>
        )}

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {emEdicao ? (
            <div>
              <span className="mb-1 block text-xs font-semibold text-text-strong">Veículo</span>
              <div
                className="rounded-lg border border-border bg-surface-alt px-3 py-2 text-sm text-text"
                title="Para trocar o veículo, exclua o registro e lance de novo"
              >
                {abastecimento?.veiculo_placa ?? `Veículo #${abastecimento?.veiculo_id}`}
                {abastecimento?.veiculo_modelo ? ` — ${abastecimento.veiculo_modelo}` : ''}
              </div>
            </div>
          ) : (
            <Select
              label="Veículo *"
              value={veiculoId}
              onChange={(e: ChangeEvent<HTMLSelectElement>) => setVeiculoId(e.target.value)}
              required
            >
              <option value="">Selecione o veículo</option>
              {veiculosPermitidos.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.placa} — {v.modelo}
                </option>
              ))}
            </Select>
          )}

          {isMotorista ? (
            <div>
              <label className="mb-1 block text-xs font-semibold text-text-strong">Motorista</label>
              <div className="rounded-lg border border-border bg-surface-alt px-3 py-2 text-sm text-text">
                {emEdicao
                  ? (abastecimento?.motorista_nome ?? `Motorista #${abastecimento?.motorista_id}`)
                  : (usuario?.nome ?? 'Motorista Atual')}
              </div>
            </div>
          ) : (
            <Select
              label="Motorista *"
              value={motoristaId}
              onChange={(e: ChangeEvent<HTMLSelectElement>) => setMotoristaId(e.target.value)}
              required
            >
              <option value="">Selecione o motorista</option>
              {/* O condutor atual pode não estar na lista (ex.: inativo): mantém a opção dele */}
              {emEdicao &&
                abastecimento &&
                !motoristasCompativeis.some((m) => m.id === abastecimento.motorista_id) && (
                  <option value={abastecimento.motorista_id}>
                    {abastecimento.motorista_nome ?? `Motorista #${abastecimento.motorista_id}`}
                  </option>
                )}
              {motoristasCompativeis.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.nome}
                </option>
              ))}
            </Select>
          )}
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Input
            label="Data *"
            type="date"
            value={dataAbastecimento}
            onChange={(e: ChangeEvent<HTMLInputElement>) => setDataAbastecimento(e.target.value)}
            required
          />

          <Input
            label="Hodômetro (KM) *"
            type="number"
            min="0"
            value={quilometragem}
            onChange={(e: ChangeEvent<HTMLInputElement>) => setQuilometragem(e.target.value)}
            placeholder="Ex: 45200"
            required
          />
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Input
            label="Litros *"
            type="text"
            value={litros}
            onChange={(e: ChangeEvent<HTMLInputElement>) => setLitros(e.target.value)}
            placeholder="Ex: 45,5"
            required
          />

          <Input
            label="Valor por Litro (R$) *"
            type="text"
            value={valorLitro}
            onChange={(e: ChangeEvent<HTMLInputElement>) => setValorLitro(e.target.value)}
            placeholder="Ex: 6,19"
            required
          />
        </div>

        <Input
          label="Posto de Combustível *"
          value={postoCombustivel}
          onChange={(e: ChangeEvent<HTMLInputElement>) => setPostoCombustivel(e.target.value)}
          placeholder="Ex: Posto BR Petrobras - Av. Beira Mar"
          required
        />

        {valorTotalCalculado && (
          <div className="rounded-md border border-border bg-surface-alt p-3 text-right text-xs text-text-muted">
            Total Estimado: <strong className="text-sm font-semibold text-text">{valorTotalCalculado}</strong>
          </div>
        )}

        <div className="mt-4 flex justify-end gap-2">
          <Button
            variant="primary"
            type="submit"
            disabled={salvando || semCapacidade || (!emEdicao && isMotorista && !perfilProprio)}
          >
            {salvando ? 'Salvando...' : emEdicao ? 'Salvar alterações' : 'Salvar Abastecimento'}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
