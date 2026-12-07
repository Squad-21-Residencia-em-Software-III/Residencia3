import { useState } from 'react';
import type { ReactNode } from 'react';
import { Fuel, Gauge, MapPin, Pencil, Trash2, User } from 'lucide-react';
import { Alert, Button, ConfirmDialog, Drawer, IdBadge, Textarea } from '../../components/ui';
import { mensagemDeErro } from '../../services/api/http';
import type { Abastecimento } from '../../types/abastecimento';

const MIN_MOTIVO = 5;
const MAX_MOTIVO = 200;

interface DrawerDetalhesAbastecimentoProps {
  /** Registro exibido; null fecha o painel. */
  abastecimento: Abastecimento | null;
  onClose: () => void;
  onEditar: (abastecimento: Abastecimento) => void;
  onExcluir: (id: number, motivo: string) => Promise<void>;
}

const codigoAbastecimento = (id: number) => `ABS-${String(id).padStart(4, '0')}`;

function formatarData(valor: string): string {
  const partes = /^(\d{4})-(\d{2})-(\d{2})/.exec(valor);
  if (!partes) return valor;
  const data = new Date(Number(partes[1]), Number(partes[2]) - 1, Number(partes[3]));
  return isNaN(data.getTime()) ? valor : data.toLocaleDateString('pt-BR');
}

const moeda = (valor: number) => valor.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

function validarMotivo(motivo: string): string | null {
  const limpo = motivo.trim();
  if (limpo.length < MIN_MOTIVO) return `Informe o motivo com pelo menos ${MIN_MOTIVO} caracteres.`;
  if (limpo.length > MAX_MOTIVO) return `O motivo deve ter no máximo ${MAX_MOTIVO} caracteres.`;
  return null;
}

/**
 * Detalhes de um abastecimento em painel lateral. Editar e Excluir aparecem só quando a API diz que
 * quem consulta pode alterar o registro (`pode_alterar`); a regra é revalidada no servidor.
 */
export function DrawerDetalhesAbastecimento({
  abastecimento,
  onClose,
  onEditar,
  onExcluir,
}: DrawerDetalhesAbastecimentoProps) {
  // Mantém o último registro enquanto o painel anima o fechamento
  const [ultimo, setUltimo] = useState<Abastecimento | null>(abastecimento);
  const [modoExclusao, setModoExclusao] = useState(false);
  const [motivo, setMotivo] = useState('');
  const [erroMotivo, setErroMotivo] = useState<string | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [confirmarAberto, setConfirmarAberto] = useState(false);
  const [excluindo, setExcluindo] = useState(false);

  if (abastecimento && abastecimento !== ultimo) {
    if (abastecimento.id !== ultimo?.id) {
      setModoExclusao(false);
      setMotivo('');
      setErroMotivo(null);
      setErro(null);
      setConfirmarAberto(false);
    }
    setUltimo(abastecimento);
  }

  const registro = abastecimento ?? ultimo;
  if (!registro) return null;

  const podeAlterar = Boolean(registro.pode_alterar);
  const podeEditar = registro.pode_editar ?? podeAlterar;
  const podeExcluir = registro.pode_excluir ?? podeAlterar;
  const litros = Number(registro.litros);
  const valorTotal = Number(registro.valor_total);
  const precoLitro = registro.preco_por_litro ?? (litros > 0 ? valorTotal / litros : 0);

  const prepararExclusao = () => {
    const falha = validarMotivo(motivo);
    setErroMotivo(falha);
    if (!falha) setConfirmarAberto(true);
  };

  const confirmarExclusao = async () => {
    setExcluindo(true);
    setErro(null);
    try {
      await onExcluir(registro.id, motivo.trim());
      setConfirmarAberto(false);
      onClose();
    } catch (falha) {
      setConfirmarAberto(false);
      setErro(mensagemDeErro(falha));
    } finally {
      setExcluindo(false);
    }
  };

  const rodape = (
    <div className="flex flex-wrap justify-end gap-2">
      <Button variant="ghost" onClick={onClose}>
        Fechar
      </Button>
      {(podeEditar || podeExcluir) && !modoExclusao && (
        <>
          {podeExcluir && (
            <Button variant="danger-outline" onClick={() => setModoExclusao(true)}>
              <Trash2 size={15} className="mr-1.5" aria-hidden="true" />
              Excluir
            </Button>
          )}
          {podeEditar && (
            <Button variant="primary" onClick={() => onEditar(registro)}>
              <Pencil size={15} className="mr-1.5" aria-hidden="true" />
              Editar
            </Button>
          )}
        </>
      )}
    </div>
  );

  const linha = (rotulo: string, valor: ReactNode) => (
    <div className="flex items-start justify-between gap-4 py-2">
      <dt className="text-xs text-text-muted">{rotulo}</dt>
      <dd className="text-right text-[0.8125rem] font-semibold text-text">{valor}</dd>
    </div>
  );

  return (
    <>
      <Drawer
        telaInteira
        isOpen={abastecimento !== null}
        onClose={onClose}
        width="max-w-[460px]"
        title={
          <div className="flex items-center gap-2.5">
            <span>Abastecimento</span>
            <IdBadge id={codigoAbastecimento(registro.id)} />
          </div>
        }
        subtitle={`${registro.veiculo_tipo_frota === 'SVO' ? 'Frota SVO' : 'Frota Administrativa'} · ${formatarData(registro.data_abastecimento)}`}
        footer={rodape}
      >
        <div className="grid gap-4">
          {erro && <Alert tone="danger">{erro}</Alert>}

          <div className="grid grid-cols-2 gap-3">
            <div className="rounded-lg border border-border bg-surface-alt px-4 py-3">
              <div className="flex items-center gap-1.5 text-[0.6875rem] font-semibold text-text-muted uppercase">
                <Fuel size={13} aria-hidden="true" /> Volume
              </div>
              <div className="mt-1 font-display text-xl font-bold text-text">
                {litros.toLocaleString('pt-BR', { minimumFractionDigits: 1 })} L
              </div>
            </div>
            <div className="rounded-lg border border-border bg-surface-alt px-4 py-3">
              <div className="text-[0.6875rem] font-semibold text-text-muted uppercase">Valor total</div>
              <div className="mt-1 font-display text-xl font-bold text-text">{moeda(valorTotal)}</div>
              <div className="text-xs text-text-muted">{moeda(precoLitro)} por litro</div>
            </div>
          </div>

          <dl className="divide-y divide-divider rounded-lg border border-border px-4">
            {linha(
              'Veículo',
              <>
                {registro.veiculo_placa ?? 'N/D'}
                {registro.veiculo_modelo && (
                  <span className="block text-xs font-normal text-text-muted">{registro.veiculo_modelo}</span>
                )}
              </>,
            )}
            {linha(
              'Condutor',
              <span className="inline-flex items-center gap-1.5">
                <User size={13} aria-hidden="true" /> {registro.motorista_nome ?? 'N/D'}
              </span>,
            )}
            {linha('Data', formatarData(registro.data_abastecimento))}
            {linha(
              'Hodômetro',
              <span className="inline-flex items-center gap-1.5">
                <Gauge size={13} aria-hidden="true" /> {Number(registro.quilometragem).toLocaleString('pt-BR')} km
              </span>,
            )}
            {linha(
              'Posto',
              <span className="inline-flex items-center gap-1.5">
                <MapPin size={13} aria-hidden="true" /> {registro.posto_combustivel ?? '—'}
              </span>,
            )}
          </dl>

          {!podeEditar && !podeExcluir && (
            <p className="text-xs text-text-muted">
              Apenas o motorista que registrou (enquanto o veículo estiver vinculado a ele) e os gestores da
              frota podem editar ou excluir este abastecimento.
            </p>
          )}

          {modoExclusao && podeExcluir && (
            <div className="rounded-md border border-danger/25 bg-danger-soft px-4 py-3">
              <p className="mb-2 text-xs text-text-strong">
                O abastecimento sai da listagem, dos totais e do cálculo de consumo, mas continua guardado com
                autor, data e motivo (exclusão lógica).
              </p>
              <Textarea
                id="motivo-exclusao-abastecimento"
                label={`Motivo da exclusão * (${MIN_MOTIVO} a ${MAX_MOTIVO} caracteres):`}
                value={motivo}
                onChange={(e) => {
                  setMotivo(e.target.value);
                  if (erroMotivo) setErroMotivo(null);
                }}
                required
                aria-invalid={Boolean(erroMotivo)}
                aria-describedby={erroMotivo ? 'motivo-exclusao-abastecimento-erro' : undefined}
                placeholder="Ex.: Lançado em duplicidade por engano."
                maxLength={MAX_MOTIVO}
                rows={3}
                className="bg-surface text-[0.8125rem]"
                disabled={excluindo}
              />
              {erroMotivo && (
                <p
                  id="motivo-exclusao-abastecimento-erro"
                  role="alert"
                  className="-mt-2 text-xs font-semibold text-danger-strong"
                >
                  {erroMotivo}
                </p>
              )}
              <div className="mt-2 flex items-center justify-between">
                <span className="text-[0.6875rem] text-text-muted">
                  {motivo.length}/{MAX_MOTIVO} caracteres
                </span>
                <div className="flex gap-2">
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={excluindo}
                    onClick={() => {
                      setModoExclusao(false);
                      setErroMotivo(null);
                    }}
                  >
                    Voltar
                  </Button>
                  <Button size="sm" variant="danger" onClick={prepararExclusao} disabled={excluindo}>
                    Confirmar exclusão
                  </Button>
                </div>
              </div>
            </div>
          )}
        </div>
      </Drawer>
      <ConfirmDialog
        isOpen={confirmarAberto}
        onClose={() => !excluindo && setConfirmarAberto(false)}
        onConfirm={confirmarExclusao}
        variant="danger"
        title="Confirmar exclusão do abastecimento"
        description={
          <>
            Deseja excluir o abastecimento <strong>{codigoAbastecimento(registro.id)}</strong>? Ele deixa de
            contar nos totais e no consumo; o registro e o motivo ficam guardados.
          </>
        }
        confirmLabel="Excluir abastecimento"
        isLoading={excluindo}
      />
    </>
  );
}
