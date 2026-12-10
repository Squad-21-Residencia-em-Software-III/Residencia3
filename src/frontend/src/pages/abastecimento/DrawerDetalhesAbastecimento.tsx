import { useState } from 'react';
import { Car, Fuel, Gauge, MapPin, Pencil, Trash2, User } from 'lucide-react';
import { Alert, Button, ConfirmDialog, Drawer, IdBadge, PlacaMercosul, Textarea } from '../../components/ui';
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

  const rodape =
    (podeEditar || podeExcluir) && !modoExclusao ? (
      <div className="flex items-center gap-2.5">
        {podeExcluir && (
          <Button
            variant="danger-outline"
            className="h-11 flex-1 justify-center"
            onClick={() => setModoExclusao(true)}
          >
            <Trash2 size={15} className="mr-1.5" aria-hidden="true" />
            Excluir
          </Button>
        )}
        {podeEditar && (
          <Button
            variant="primary"
            className="h-11 flex-1 justify-center"
            onClick={() => onEditar(registro)}
          >
            <Pencil size={15} className="mr-1.5" aria-hidden="true" />
            Editar
          </Button>
        )}
      </div>
    ) : undefined;

  return (
    <>
      <Drawer
        telaInteira
        isOpen={abastecimento !== null}
        onClose={onClose}
        width="max-w-[500px]"
        title={
          <div className="flex items-center gap-2.5">
            <span>Abastecimento</span>
            <IdBadge id={`#${registro.id}`} />
          </div>
        }
        subtitle={`${registro.veiculo_tipo_frota === 'SVO' ? 'Frota SVO' : 'Frota Administrativa'} · ${formatarData(registro.data_abastecimento)}`}
        footer={rodape}
      >
        <div className="grid gap-4">
          {erro && <Alert tone="danger">{erro}</Alert>}

          {/* Bloco 1: VALORES DO ABASTECIMENTO */}
          <section className="space-y-2">
            <h3 className="text-[0.6875rem] font-semibold tracking-wider text-text-muted uppercase">
              Valores do Abastecimento
            </h3>
            <div className="grid grid-cols-3 gap-3 rounded-xl border border-border bg-surface-alt p-4">
              <div>
                <div className="text-[0.6875rem] font-medium text-text-muted">Valor Total</div>
                <div className="mt-1 font-display text-lg font-bold text-primary">
                  {moeda(valorTotal)}
                </div>
              </div>
              <div>
                <div className="flex items-center gap-1 text-[0.6875rem] font-medium text-text-muted">
                  <Fuel size={11} aria-hidden="true" /> Volume
                </div>
                <div className="mt-1 font-display text-lg font-bold text-text">
                  {litros.toLocaleString('pt-BR', { minimumFractionDigits: 1 })} L
                </div>
              </div>
              <div>
                <div className="text-[0.6875rem] font-medium text-text-muted">Preço / L</div>
                <div className="mt-1 font-display text-lg font-bold text-text">
                  {moeda(precoLitro)}
                </div>
              </div>
            </div>
          </section>

          {/* Bloco 2: VEÍCULO E CONDUTOR */}
          <section className="space-y-2">
            <h3 className="text-[0.6875rem] font-semibold tracking-wider text-text-muted uppercase">
              Veículo e Condutor
            </h3>
            <div className="divide-y divide-divider rounded-xl border border-border bg-surface">
              <div className="flex items-center justify-between gap-3 px-4 py-3">
                <div className="flex min-w-0 items-center gap-2 text-sm font-semibold text-text">
                  <Car size={15} className="shrink-0 text-text-muted" aria-hidden="true" />
                  <span className="truncate">{registro.veiculo_modelo ?? 'N/D'}</span>
                </div>
                {registro.veiculo_placa && <PlacaMercosul placa={registro.veiculo_placa} size="sm" />}
              </div>
              <div className="flex items-center justify-between gap-3 px-4 py-3">
                <div className="flex min-w-0 items-center gap-2 text-sm font-medium text-text">
                  <User size={15} className="shrink-0 text-text-muted" aria-hidden="true" />
                  <span className="truncate">{registro.motorista_nome ?? 'N/D'}</span>
                </div>
                <div className="inline-flex shrink-0 items-center gap-1.5 text-xs font-semibold text-text-muted">
                  <Gauge size={13} aria-hidden="true" />
                  <span>{Number(registro.quilometragem).toLocaleString('pt-BR')} km</span>
                </div>
              </div>
            </div>
          </section>

          {/* Bloco 3: ESTABELECIMENTO E REGISTRO */}
          <section className="space-y-2">
            <h3 className="text-[0.6875rem] font-semibold tracking-wider text-text-muted uppercase">
              Estabelecimento e Registro
            </h3>
            <dl className="divide-y divide-divider rounded-xl border border-border bg-surface px-4">
              <div className="flex items-center justify-between gap-4 py-3">
                <dt className="text-xs text-text-muted">Posto</dt>
                <dd className="inline-flex min-w-0 items-center gap-1.5 text-right text-[0.8125rem] font-semibold text-text">
                  <MapPin size={13} className="shrink-0 text-text-muted" aria-hidden="true" />
                  <span className="truncate">{registro.posto_combustivel ?? '—'}</span>
                </dd>
              </div>
              <div className="flex items-center justify-between gap-4 py-3">
                <dt className="text-xs text-text-muted">Data do registro</dt>
                <dd className="text-right text-[0.8125rem] font-semibold text-text">
                  {formatarData(registro.data_abastecimento)}
                </dd>
              </div>
              <div className="flex items-center justify-between gap-4 py-3">
                <dt className="text-xs text-text-muted">Categoria</dt>
                <dd className="text-right text-[0.8125rem] font-semibold text-text">
                  {registro.veiculo_tipo_frota === 'SVO' ? 'Frota SVO' : 'Frota Administrativa'}
                </dd>
              </div>
            </dl>
          </section>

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
