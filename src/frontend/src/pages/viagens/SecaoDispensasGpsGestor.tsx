import { useCallback, useEffect, useRef, useState } from 'react';
import { RefreshCw, ShieldCheck } from 'lucide-react';
import { Alert, Badge, Button, Input, Textarea } from '../../components/ui';
import { recursoAtivo } from '../../config/recursosBackend';
import { useAuth } from '../../contexts/AuthContext';
import { ApiError, CODIGO_CANCELADO, mensagemDeErro, tokenStorage } from '../../services/api/http';
import {
  marcoGpsApi,
  type AlvoMarcoGps,
  type DecisaoRevisaoGps,
  type EtapaMarcoGps,
  type PedidoDispensaGps,
} from '../../services/api/marcoGpsApi';
import {
  roteiroAdministrativoApi,
  type EstadoParadaAdm,
} from '../../services/api/roteiroAdministrativoApi';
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
  tipoOperacao: Viagem['tipo_operacao'],
  status: Viagem['status'],
): EtapaOperacionalModal[] {
  if (status === 'AGENDADA') return ['SAIDA'];
  if (tipoOperacao === 'SVO' && status === 'EM_ANDAMENTO') {
    return ['CHEGADA', 'ENTREGA', 'FINAL'];
  }
  if (tipoOperacao === 'SVO' && status === 'NO_LOCAL') {
    return ['ENTREGA', 'FINAL'];
  }
  if (status === 'EM_ANDAMENTO') return ['FINAL'];
  return [];
}

const ROTULO_ETAPA: Record<EtapaMarcoGps, string> = {
  SAIDA: 'Saída',
  PARADA: 'Parada',
  CHEGADA: 'Chegada ao local',
  ENTREGA: 'Entrega',
  FINAL: 'Encerramento',
};

const ROTULO_ESTADO_PARADA: Record<
  EstadoParadaAdm,
  { texto: string; tone: 'warning' | 'success' | 'neutral' }
> = {
  PENDENTE: { texto: 'Parada pendente', tone: 'warning' },
  REALIZADA: { texto: 'Parada realizada', tone: 'success' },
  NAO_REALIZADA: { texto: 'Parada não realizada', tone: 'neutral' },
};

interface ParadaAssociadaDispensa {
  id: number;
  ordem: number;
  endereco: string;
  estado: EstadoParadaAdm;
  versao: number;
}

interface ItemDispensaGestor {
  chave: string;
  etapa: EtapaMarcoGps;
  pedido: PedidoDispensaGps;
  parada?: ParadaAssociadaDispensa;
}

function ehErroAutorizacao(erro: unknown): boolean {
  return erro instanceof ApiError && (erro.status === 401 || erro.status === 403);
}

function ehFalhaIncerta(erro: unknown): boolean {
  return (
    !(erro instanceof ApiError) || erro.status === 0 || erro.status === 408 || erro.status >= 500
  );
}

function useAuthSeguro() {
  try {
    return useAuth();
  } catch {
    return null;
  }
}

/**
 * Painel gerencial de dispensas de GPS para os marcos ativos de uma viagem/coleta,
 * incluindo paradas intermediárias administrativas (etapa PARADA) do roteiro vigente.
 * Permite aprovar com validade futura, recusar ou revogar autorizações vigentes.
 */
export function SecaoDispensasGpsGestor({
  viagem,
  revisaoRoteiro = 0,
}: {
  viagem: Pick<Viagem, 'id' | 'tipo_operacao' | 'status'> & { solicitacao_id?: number };
  revisaoRoteiro?: number;
}) {
  const auth = useAuthSeguro();
  const usuario = auth?.usuario ?? null;
  const versaoSessao = auth?.versaoSessao ?? 0;
  const [revisaoToken, setRevisaoToken] = useState(() => tokenStorage.revisao());

  useEffect(() => {
    return tokenStorage.aoMudar(() => {
      setRevisaoToken(tokenStorage.revisao());
    });
  }, []);

  const ativo = recursoAtivo('gpsObrigatorio');
  const viagemId = viagem.id;
  const tipoOperacao = viagem.tipo_operacao;
  const statusViagem = viagem.status;
  const solicitacaoId = viagem.solicitacao_id;
  const etapas = etapasAtivasParaViagem(tipoOperacao, statusViagem);
  const chaveEtapas = etapas.join(',');

  const contexto = `${usuario?.id ?? ''}:${usuario?.perfil ?? ''}:${versaoSessao}:${revisaoToken}:${tipoOperacao}:${viagemId}:${statusViagem}:${solicitacaoId ?? ''}:${revisaoRoteiro}`;
  const contextoRef = useRef(contexto);
  contextoRef.current = contexto;
  const geracaoRef = useRef(0);
  const cargaCtrlRef = useRef<AbortController | null>(null);
  const acaoCtrlRef = useRef<AbortController | null>(null);
  const opCargaIdRef = useRef(0);
  const opAcaoIdRef = useRef(0);

  const [carregando, setCarregando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const [avisoParadas, setAvisoParadas] = useState<string | null>(null);
  const [acessoRevogado, setAcessoRevogado] = useState(false);
  const [itens, setItens] = useState<ItemDispensaGestor[]>([]);
  const [analisandoChave, setAnalisandoChave] = useState<string | null>(null);
  const [revogandoChave, setRevogandoChave] = useState<string | null>(null);
  const [validade, setValidade] = useState(validadePadraoLocal);
  const [justificativa, setJustificativa] = useState('');
  const [salvando, setSalvando] = useState(false);

  const cancelarTudo = useCallback(() => {
    cargaCtrlRef.current?.abort();
    cargaCtrlRef.current = null;
    acaoCtrlRef.current?.abort();
    acaoCtrlRef.current = null;
  }, []);

  const perderAcesso = useCallback(
    (falha: unknown) => {
      geracaoRef.current += 1;
      cancelarTudo();
      setAcessoRevogado(true);
      setCarregando(false);
      setSalvando(false);
      setItens([]);
      setAvisoParadas(null);
      setAnalisandoChave(null);
      setRevogandoChave(null);
      setJustificativa('');
      setErro(mensagemDeErro(falha));
    },
    [cancelarTudo],
  );

  const carregar = useCallback(async () => {
    const etapasAtuais = etapasAtivasParaViagem(tipoOperacao, statusViagem);
    if (!ativo || etapasAtuais.length === 0) return;

    cargaCtrlRef.current?.abort();
    const ctrl = new AbortController();
    cargaCtrlRef.current = ctrl;
    const ctx = contextoRef.current;
    const gen = geracaoRef.current;
    const opId = ++opCargaIdRef.current;

    const aindaValido = () =>
      !ctrl.signal.aborted &&
      ctx === contextoRef.current &&
      gen === geracaoRef.current &&
      opId === opCargaIdRef.current;

    setCarregando(true);
    setErro(null);
    setAvisoParadas(null);
    setAcessoRevogado(false);
    try {
      const politica = await marcoGpsApi.consultarPolitica(tipoOperacao, viagemId, ctrl.signal);
      if (!aindaValido()) return;
      if (!politica.gpsObrigatorio) {
        setItens([]);
        return;
      }

      const resultados: ItemDispensaGestor[] = [];
      for (const etapa of etapasAtuais) {
        const alvo: AlvoMarcoGps | null = montarAlvoMarcoGps(
          { id: viagemId, tipo_operacao: tipoOperacao },
          etapa,
          politica,
        );
        if (!alvo) continue;
        const lista = await marcoGpsApi.consultarDispensas(alvo, ctrl.signal);
        if (!aindaValido()) return;
        for (const pedido of lista) {
          resultados.push({
            chave: `${etapa}-${pedido.id}`,
            etapa,
            pedido,
          });
        }
      }

      // Paradas intermediárias administrativas (etapa PARADA) a partir do roteiro vigente.
      if (
        tipoOperacao === 'ADMINISTRATIVA' &&
        typeof solicitacaoId === 'number' &&
        solicitacaoId > 0 &&
        politica.versao !== null &&
        (statusViagem === 'AGENDADA' || statusViagem === 'EM_ANDAMENTO')
      ) {
        try {
          const roteiro = await roteiroAdministrativoApi.consultar(solicitacaoId, ctrl.signal);
          if (!aindaValido()) return;
          if (roteiro.viagemId === viagemId && roteiro.paradas.length > 0) {
            for (const parada of roteiro.paradas) {
              const alvoParada: AlvoMarcoGps = {
                operacao: 'ADMINISTRATIVA',
                viagemId,
                etapa: 'PARADA',
                paradaId: parada.id,
                versao: roteiro.versaoRoteiro,
              };
              const listaParada = await marcoGpsApi.consultarDispensas(alvoParada, ctrl.signal);
              if (!aindaValido()) return;
              for (const pedido of listaParada) {
                resultados.push({
                  chave: `PARADA-${parada.id}-v${roteiro.versaoRoteiro}-${pedido.id}`,
                  etapa: 'PARADA',
                  pedido,
                  parada: {
                    id: parada.id,
                    ordem: parada.ordem,
                    endereco: parada.endereco,
                    estado: parada.estado,
                    versao: roteiro.versaoRoteiro,
                  },
                });
              }
            }
          }
        } catch (falhaParada) {
          if (
            !aindaValido() ||
            (falhaParada instanceof ApiError && falhaParada.codigo === CODIGO_CANCELADO)
          ) {
            return;
          }
          if (ehErroAutorizacao(falhaParada)) {
            perderAcesso(falhaParada);
            return;
          }
          const recursoDesligado =
            falhaParada instanceof ApiError &&
            falhaParada.status === 404 &&
            falhaParada.codigo === 'RECURSO_DESATIVADO';
          if (!recursoDesligado) {
            setAvisoParadas(
              `Não foi possível consultar as dispensas das paradas intermediárias: ${mensagemDeErro(falhaParada)}`,
            );
          }
        }
      }

      if (!aindaValido()) return;
      setItens(resultados);
    } catch (falha) {
      if (!aindaValido() || (falha instanceof ApiError && falha.codigo === CODIGO_CANCELADO)) {
        return;
      }
      if (ehErroAutorizacao(falha)) {
        perderAcesso(falha);
        return;
      }
      setErro(mensagemDeErro(falha));
    } finally {
      if (aindaValido()) {
        setCarregando(false);
      }
    }
  }, [ativo, chaveEtapas, perderAcesso, solicitacaoId, statusViagem, tipoOperacao, viagemId]);

  useEffect(() => {
    geracaoRef.current += 1;
    cancelarTudo();
    setItens([]);
    setErro(null);
    setAvisoParadas(null);
    setAcessoRevogado(false);
    setAnalisandoChave(null);
    setRevogandoChave(null);
    setJustificativa('');
    setSalvando(false);
    void carregar();
    return () => {
      geracaoRef.current += 1;
      cancelarTudo();
    };
  }, [cancelarTudo, carregar, contexto]);

  if (!ativo || etapas.length === 0) return null;

  const decidir = async (pedidoId: number, decisao: DecisaoRevisaoGps) => {
    const texto = justificativa.trim();
    if (!texto || salvando || acessoRevogado) return;
    let expiraIso: string | undefined;
    if (decisao === 'APROVADA') {
      const convertido = localParaIsoComFuso(validade);
      if (!convertido || Date.parse(convertido) <= Date.now()) {
        setErro('Informe uma data/hora futura válida para a validade da dispensa.');
        return;
      }
      expiraIso = convertido;
    }

    acaoCtrlRef.current?.abort();
    const ctrl = new AbortController();
    acaoCtrlRef.current = ctrl;
    const ctx = contextoRef.current;
    const gen = geracaoRef.current;
    const opId = ++opAcaoIdRef.current;

    const aindaValido = () =>
      !ctrl.signal.aborted &&
      ctx === contextoRef.current &&
      gen === geracaoRef.current &&
      opId === opAcaoIdRef.current;

    setSalvando(true);
    setErro(null);
    try {
      await marcoGpsApi.decidirDispensa(pedidoId, decisao, texto, expiraIso, ctrl.signal);
      if (!aindaValido()) return;
      setAnalisandoChave(null);
      setJustificativa('');
      await carregar();
    } catch (falha) {
      if (!aindaValido() || (falha instanceof ApiError && falha.codigo === CODIGO_CANCELADO)) {
        return;
      }
      if (ehErroAutorizacao(falha)) {
        perderAcesso(falha);
        return;
      }
      setErro(
        ehFalhaIncerta(falha)
          ? `${mensagemDeErro(falha)} Atualize a lista antes de repetir a decisão para confirmar o estado atual.`
          : mensagemDeErro(falha),
      );
    } finally {
      if (aindaValido()) {
        setSalvando(false);
      }
    }
  };

  const revogar = async (pedidoId: number) => {
    const texto = justificativa.trim();
    if (!texto || salvando || acessoRevogado) return;

    acaoCtrlRef.current?.abort();
    const ctrl = new AbortController();
    acaoCtrlRef.current = ctrl;
    const ctx = contextoRef.current;
    const gen = geracaoRef.current;
    const opId = ++opAcaoIdRef.current;

    const aindaValido = () =>
      !ctrl.signal.aborted &&
      ctx === contextoRef.current &&
      gen === geracaoRef.current &&
      opId === opAcaoIdRef.current;

    setSalvando(true);
    setErro(null);
    try {
      await marcoGpsApi.revogarDispensa(pedidoId, texto, ctrl.signal);
      if (!aindaValido()) return;
      setRevogandoChave(null);
      setJustificativa('');
      await carregar();
    } catch (falha) {
      if (!aindaValido() || (falha instanceof ApiError && falha.codigo === CODIGO_CANCELADO)) {
        return;
      }
      if (ehErroAutorizacao(falha)) {
        perderAcesso(falha);
        return;
      }
      setErro(
        ehFalhaIncerta(falha)
          ? `${mensagemDeErro(falha)} Atualize a lista antes de repetir a revogação.`
          : mensagemDeErro(falha),
      );
    } finally {
      if (aindaValido()) {
        setSalvando(false);
      }
    }
  };

  if (!carregando && !erro && !avisoParadas && itens.length === 0) return null;

  return (
    <div className="rounded-xl border border-border bg-surface-alt p-4">
      <div className="mb-3 flex items-center justify-between gap-2">
        <div className="inline-flex items-center gap-1.5 font-display text-sm font-bold text-text">
          <ShieldCheck size={16} className="text-primary" aria-hidden="true" />
          <span>Dispensas de GPS deste registro</span>
        </div>
        {!acessoRevogado && (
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
        )}
      </div>

      {erro && (
        <Alert tone="danger" className="mb-3">
          {erro}
        </Alert>
      )}
      {avisoParadas && (
        <Alert tone="warning" className="mb-3">
          {avisoParadas}
        </Alert>
      )}
      {carregando && (
        <p role="status" className="text-xs text-text-muted">
          Consultando dispensas de GPS…
        </p>
      )}

      <ul className="grid gap-3">
        {itens.map((item) => {
          const { chave, etapa, pedido, parada } = item;
          const paradaEncerrada = parada !== undefined && parada.estado !== 'PENDENTE';
          const ehParada = etapa === 'PARADA' && parada !== undefined;
          const podeAnalisar =
            !acessoRevogado && pedido.status === 'PENDENTE' && !pedido.revogada && !paradaEncerrada;
          const podeRevogar =
            !acessoRevogado && pedido.status === 'APROVADA' && !pedido.revogada && !paradaEncerrada;

          return (
            <li key={chave} className="rounded-lg border border-border bg-surface p-3 text-xs">
              <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
                <span className="font-semibold text-text">
                  {ehParada
                    ? `Pedido #${pedido.id} • Parada #${parada.ordem} (v${parada.versao})`
                    : `Pedido #${pedido.id} • ${ROTULO_ETAPA[etapa]}`}
                </span>
                <div className="flex flex-wrap gap-1.5">
                  {ehParada && (
                    <Badge tone={ROTULO_ESTADO_PARADA[parada.estado].tone}>
                      {ROTULO_ESTADO_PARADA[parada.estado].texto}
                    </Badge>
                  )}
                  <Badge tone={!ehParada && pedido.excecaoFotoId ? 'info' : 'neutral'}>
                    {!ehParada && pedido.excecaoFotoId ? 'GPS + Foto' : 'Somente GPS'}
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

              {ehParada && (
                <p className="mb-1.5 break-words text-text-muted">
                  <strong>Local da parada:</strong> {parada.endereco}
                </p>
              )}

              <p className="mb-2 break-words text-text-secondary">
                <strong>Motivo:</strong> {pedido.motivo}
              </p>
              {pedido.expiraEm && pedido.status === 'APROVADA' && !pedido.revogada && (
                <p className="mb-2 text-text-muted">
                  Válida até {new Date(pedido.expiraEm).toLocaleString('pt-BR')}
                </p>
              )}

              {podeAnalisar &&
                (analisandoChave === chave ? (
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
                          setAnalisandoChave(null);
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
                      setAnalisandoChave(chave);
                      setRevogandoChave(null);
                      setValidade(validadePadraoLocal());
                      setJustificativa('');
                    }}
                  >
                    Analisar dispensa #{pedido.id}
                  </Button>
                ))}

              {podeRevogar &&
                (revogandoChave === chave ? (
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
                          setRevogandoChave(null);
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
                      setRevogandoChave(chave);
                      setAnalisandoChave(null);
                      setJustificativa('');
                    }}
                  >
                    Revogar autorização
                  </Button>
                ))}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
