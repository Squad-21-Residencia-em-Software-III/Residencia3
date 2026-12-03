import { useCallback, useEffect, useState } from 'react';
import { RefreshCw, ShieldCheck } from 'lucide-react';
import { Alert, Badge, Button, Input, Textarea } from '../../components/ui';
import { recursoAtivo } from '../../config/recursosBackend';
import { mensagemDeErro } from '../../services/api/http';
import {
  marcoGpsApi,
  type AlvoMarcoGps,
  type DecisaoRevisaoGps,
  type PedidoDispensaGps,
} from '../../services/api/marcoGpsApi';
import type { Viagem } from '../../types/viagem';
import { montarAlvoMarcoGps, type EtapaOperacionalModal } from './useMarcoGps';

function validadePadraoLocal(): string {
  const futuro = new Date(Date.now() + 2 * 60 * 60 * 1000);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${futuro.getFullYear()}-${pad(futuro.getMonth() + 1)}-${pad(futuro.getDate())}T${pad(futuro.getHours())}:${pad(futuro.getMinutes())}`;
}

function localParaIsoComFuso(valor: string): string | null {
  const limpo = valor.trim();
  if (!limpo) return null;
  const data = new Date(limpo);
  if (Number.isNaN(data.getTime())) return null;
  const offset = -data.getTimezoneOffset();
  const sinal = offset >= 0 ? '+' : '-';
  const abs = Math.abs(offset);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${data.getFullYear()}-${pad(data.getMonth() + 1)}-${pad(data.getDate())}T${pad(data.getHours())}:${pad(data.getMinutes())}:00${sinal}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`;
}

function etapasAtivasParaViagem(
  viagem: Pick<Viagem, 'tipo_operacao' | 'status'>,
): EtapaOperacionalModal[] {
  if (viagem.status === 'AGENDADA') return ['SAIDA'];
  if (viagem.tipo_operacao === 'SVO' && viagem.status === 'EM_ANDAMENTO') {
    return ['CHEGADA', 'ENTREGA', 'FINAL'];
  }
  if (viagem.tipo_operacao === 'SVO' && viagem.status === 'NO_LOCAL') {
    return ['ENTREGA', 'FINAL'];
  }
  if (viagem.status === 'EM_ANDAMENTO') return ['FINAL'];
  return [];
}

const ROTULO_ETAPA: Record<EtapaOperacionalModal, string> = {
  SAIDA: 'Saída',
  CHEGADA: 'Chegada ao local',
  ENTREGA: 'Entrega',
  FINAL: 'Encerramento',
};

/**
 * Painel gerencial de dispensas de GPS para os marcos ativos de uma viagem/coleta.
 * Permite aprovar com validade futura, recusar ou revogar autorizações vigentes.
 */
export function SecaoDispensasGpsGestor({
  viagem,
}: {
  viagem: Pick<Viagem, 'id' | 'tipo_operacao' | 'status'>;
}) {
  const ativo = recursoAtivo('gpsObrigatorio');
  const etapas = etapasAtivasParaViagem(viagem);

  const [carregando, setCarregando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const [itens, setItens] = useState<
    Array<{ etapa: EtapaOperacionalModal; pedido: PedidoDispensaGps }>
  >([]);
  const [analisandoId, setAnalisandoId] = useState<number | null>(null);
  const [revogandoId, setRevogandoId] = useState<number | null>(null);
  const [validade, setValidade] = useState(validadePadraoLocal);
  const [justificativa, setJustificativa] = useState('');
  const [salvando, setSalvando] = useState(false);

  const carregar = useCallback(async () => {
    if (!ativo || etapas.length === 0) return;
    setCarregando(true);
    setErro(null);
    try {
      const politica = await marcoGpsApi.consultarPolitica(viagem.tipo_operacao, viagem.id);
      if (!politica.gpsObrigatorio) {
        setItens([]);
        return;
      }
      const resultados: Array<{ etapa: EtapaOperacionalModal; pedido: PedidoDispensaGps }> = [];
      for (const etapa of etapas) {
        const alvo: AlvoMarcoGps | null = montarAlvoMarcoGps(viagem, etapa, politica);
        if (!alvo) continue;
        const lista = await marcoGpsApi.consultarDispensas(alvo);
        for (const pedido of lista) {
          resultados.push({ etapa, pedido });
        }
      }
      setItens(resultados);
    } catch (falha) {
      setErro(mensagemDeErro(falha));
    } finally {
      setCarregando(false);
    }
  }, [ativo, etapas.join(','), viagem.id, viagem.tipo_operacao]);

  useEffect(() => {
    void carregar();
  }, [carregar]);

  if (!ativo || etapas.length === 0) return null;

  const decidir = async (pedidoId: number, decisao: DecisaoRevisaoGps) => {
    const texto = justificativa.trim();
    if (!texto || salvando) return;
    let expiraIso: string | undefined;
    if (decisao === 'APROVADA') {
      const convertido = localParaIsoComFuso(validade);
      if (!convertido || Date.parse(convertido) <= Date.now()) {
        setErro('Informe uma data/hora futura válida para a validade da dispensa.');
        return;
      }
      expiraIso = convertido;
    }
    setSalvando(true);
    setErro(null);
    try {
      await marcoGpsApi.decidirDispensa(pedidoId, decisao, texto, expiraIso);
      setAnalisandoId(null);
      setJustificativa('');
      await carregar();
    } catch (falha) {
      setErro(mensagemDeErro(falha));
    } finally {
      setSalvando(false);
    }
  };

  const revogar = async (pedidoId: number) => {
    const texto = justificativa.trim();
    if (!texto || salvando) return;
    setSalvando(true);
    setErro(null);
    try {
      await marcoGpsApi.revogarDispensa(pedidoId, texto);
      setRevogandoId(null);
      setJustificativa('');
      await carregar();
    } catch (falha) {
      setErro(mensagemDeErro(falha));
    } finally {
      setSalvando(false);
    }
  };

  if (!carregando && !erro && itens.length === 0) return null;

  return (
    <div className="rounded-xl border border-border bg-surface-alt p-4">
      <div className="mb-3 flex items-center justify-between gap-2">
        <div className="inline-flex items-center gap-1.5 font-display text-sm font-bold text-text">
          <ShieldCheck size={16} className="text-primary" aria-hidden="true" />
          <span>Dispensas de GPS deste registro</span>
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={carregando || salvando}
          onClick={() => void carregar()}
        >
          <RefreshCw size={13} aria-hidden="true" />
          Atualizar
        </Button>
      </div>

      {erro && (
        <Alert tone="danger" className="mb-3">
          {erro}
        </Alert>
      )}
      {carregando && (
        <p role="status" className="text-xs text-text-muted">
          Consultando dispensas de GPS…
        </p>
      )}

      <ul className="grid gap-3">
        {itens.map(({ etapa, pedido }) => (
          <li
            key={`${etapa}-${pedido.id}`}
            className="rounded-lg border border-border bg-surface p-3 text-xs"
          >
            <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
              <span className="font-semibold text-text">
                Pedido #{pedido.id} • {ROTULO_ETAPA[etapa]}
              </span>
              <div className="flex flex-wrap gap-1.5">
                <Badge tone={pedido.excecaoFotoId ? 'info' : 'neutral'}>
                  {pedido.excecaoFotoId ? 'GPS + Foto' : 'Somente GPS'}
                </Badge>
                <Badge
                  tone={
                    pedido.revogada
                      ? 'danger'
                      : pedido.status === 'APROVADA'
                        ? 'success'
                        : pedido.status === 'RECUSADA'
                          ? 'danger'
                          : 'warning'
                  }
                >
                  {pedido.revogada
                    ? 'Revogada'
                    : pedido.status === 'APROVADA'
                      ? 'Aprovada'
                      : pedido.status === 'RECUSADA'
                        ? 'Recusada'
                        : 'Pendente'}
                </Badge>
              </div>
            </div>

            <p className="mb-2 break-words text-text-secondary">
              <strong>Motivo:</strong> {pedido.motivo}
            </p>
            {pedido.expiraEm && pedido.status === 'APROVADA' && !pedido.revogada && (
              <p className="mb-2 text-text-muted">
                Válida até {new Date(pedido.expiraEm).toLocaleString('pt-BR')}
              </p>
            )}

            {pedido.status === 'PENDENTE' &&
              !pedido.revogada &&
              (analisandoId === pedido.id ? (
                <div className="mt-2 space-y-2 border-t border-divider pt-2">
                  <Input
                    label="Validade da autorização (para aprovar) *"
                    type="datetime-local"
                    value={validade}
                    disabled={salvando}
                    onChange={(e) => setValidade(e.target.value)}
                  />
                  <Textarea
                    label="Justificativa da decisão *"
                    value={justificativa}
                    maxLength={500}
                    disabled={salvando}
                    placeholder="Informe a justificativa auditável"
                    onChange={(e) => setJustificativa(e.target.value)}
                  />
                  <div className="flex flex-wrap gap-2">
                    <Button
                      type="button"
                      size="sm"
                      disabled={salvando || !justificativa.trim()}
                      onClick={() => void decidir(pedido.id, 'APROVADA')}
                    >
                      Aprovar dispensa
                    </Button>
                    <Button
                      type="button"
                      variant="danger-outline"
                      size="sm"
                      disabled={salvando || !justificativa.trim()}
                      onClick={() => void decidir(pedido.id, 'RECUSADA')}
                    >
                      Recusar
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      disabled={salvando}
                      onClick={() => {
                        setAnalisandoId(null);
                        setJustificativa('');
                      }}
                    >
                      Cancelar
                    </Button>
                  </div>
                </div>
              ) : (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={salvando}
                  onClick={() => {
                    setAnalisandoId(pedido.id);
                    setRevogandoId(null);
                    setValidade(validadePadraoLocal());
                    setJustificativa('');
                  }}
                >
                  Analisar dispensa #{pedido.id}
                </Button>
              ))}

            {pedido.status === 'APROVADA' &&
              !pedido.revogada &&
              (revogandoId === pedido.id ? (
                <div className="mt-2 space-y-2 border-t border-divider pt-2">
                  <Textarea
                    label="Justificativa da revogação *"
                    value={justificativa}
                    maxLength={500}
                    disabled={salvando}
                    placeholder="Informe o motivo da revogação"
                    onChange={(e) => setJustificativa(e.target.value)}
                  />
                  <div className="flex flex-wrap gap-2">
                    <Button
                      type="button"
                      variant="danger-outline"
                      size="sm"
                      disabled={salvando || !justificativa.trim()}
                      onClick={() => void revogar(pedido.id)}
                    >
                      Confirmar revogação
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      disabled={salvando}
                      onClick={() => {
                        setRevogandoId(null);
                        setJustificativa('');
                      }}
                    >
                      Cancelar
                    </Button>
                  </div>
                </div>
              ) : (
                <Button
                  type="button"
                  variant="danger-outline"
                  size="sm"
                  disabled={salvando}
                  onClick={() => {
                    setRevogandoId(pedido.id);
                    setAnalisandoId(null);
                    setJustificativa('');
                  }}
                >
                  Revogar autorização
                </Button>
              ))}
          </li>
        ))}
      </ul>
    </div>
  );
}
