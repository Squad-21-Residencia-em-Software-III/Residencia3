import { useCallback, useEffect, useRef, useState } from 'react';
import { CheckCircle2, RefreshCw } from 'lucide-react';
import { Alert, Badge, Button, Drawer, Textarea } from '../../components/ui';
import { cn } from '../../utils/cn';
import { recursoAtivo } from '../../config/recursosBackend';
import { useAuth } from '../../contexts/AuthContext';
import { evidenciasOdometroApi } from '../../services/api/evidenciasOdometroApi';
import { ApiError, CODIGO_CANCELADO, mensagemDeErro, tokenStorage } from '../../services/api/http';
import {
  marcoGpsApi,
  type DecisaoRevisaoGps,
  type EmergenciaGpsPendente,
} from '../../services/api/marcoGpsApi';
import {
  LABELS_FASE_ODOMETRO,
  type DecisaoExcecaoOdometro,
  type PedidoExcecaoOdometro,
} from '../../types/evidenciaOdometro';
import type { TipoOperacaoViagem } from '../../types/viagem';

type Fila = Awaited<ReturnType<typeof evidenciasOdometroApi.listarExcecoes>>;
type AbaExcecoes = 'foto' | 'emergencias';

const LIMITE_PAGINA_EMERGENCIAS = 50;
const MAX_PAGINAS_BUSCA_POR_PASSO = 10;

function ehErroAutorizacao(erro: unknown): boolean {
  return erro instanceof ApiError && (erro.status === 401 || erro.status === 403);
}

function mesclarEmergencias(
  existentes: EmergenciaGpsPendente[],
  novas: EmergenciaGpsPendente[],
): EmergenciaGpsPendente[] {
  const porId = new Map<number, EmergenciaGpsPendente>();
  for (const item of existentes) porId.set(item.id, item);
  for (const item of novas) porId.set(item.id, item);
  return Array.from(porId.values()).sort((a, b) => a.id - b.id);
}

function useAuthSeguro() {
  try {
    return useAuth();
  } catch {
    return null;
  }
}

export function ModalExcecoesOdometro({
  isOpen = true,
  tipo,
  onClose,
}: {
  isOpen?: boolean;
  tipo: TipoOperacaoViagem;
  onClose: () => void;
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

  const exibirAbaEmergencias = recursoAtivo('gpsObrigatorio') || recursoAtivo('emergenciaGps');
  const [aba, setAba] = useState<AbaExcecoes>('foto');
  const [pagina, setPagina] = useState(1);
  const [revisao, setRevisao] = useState(0);
  const [fila, setFila] = useState<Fila | null>(null);
  const [pedido, setPedido] = useState<PedidoExcecaoOdometro | null>(null);
  const [justificativa, setJustificativa] = useState('');
  const [erro, setErro] = useState<string | null>(null);
  const [salvando, setSalvando] = useState(false);

  const [emergencias, setEmergencias] = useState<EmergenciaGpsPendente[] | null>(null);
  const [carregandoMaisEmergencias, setCarregandoMaisEmergencias] = useState(false);
  const [temMaisEmergencias, setTemMaisEmergencias] = useState(false);
  const [acessoEmergenciaRevogado, setAcessoEmergenciaRevogado] = useState(false);
  const [emergenciaSelecionada, setEmergenciaSelecionada] = useState<EmergenciaGpsPendente | null>(
    null,
  );
  const [justificativaEmergencia, setJustificativaEmergencia] = useState('');
  const [erroEmergencia, setErroEmergencia] = useState<string | null>(null);

  const contextoEmergencia = `${usuario?.id ?? ''}:${usuario?.perfil ?? ''}:${versaoSessao}:${revisaoToken}:${tipo}`;
  const contextoEmergenciaRef = useRef(contextoEmergencia);
  contextoEmergenciaRef.current = contextoEmergencia;
  const geracaoEmergenciaRef = useRef(0);
  const cursorAposRef = useRef(0);
  const cargaEmergenciaCtrlRef = useRef<AbortController | null>(null);
  const acaoEmergenciaCtrlRef = useRef<AbortController | null>(null);
  const opCargaEmergenciaIdRef = useRef(0);
  const opAcaoEmergenciaIdRef = useRef(0);

  const cancelarEmergencias = useCallback(() => {
    cargaEmergenciaCtrlRef.current?.abort();
    cargaEmergenciaCtrlRef.current = null;
    acaoEmergenciaCtrlRef.current?.abort();
    acaoEmergenciaCtrlRef.current = null;
  }, []);

  const perderAcessoEmergencias = useCallback(
    (falha: unknown) => {
      geracaoEmergenciaRef.current += 1;
      cancelarEmergencias();
      cursorAposRef.current = 0;
      setAcessoEmergenciaRevogado(true);
      setEmergencias(null);
      setTemMaisEmergencias(false);
      setCarregandoMaisEmergencias(false);
      setEmergenciaSelecionada(null);
      setJustificativaEmergencia('');
      setSalvando(false);
      setErroEmergencia(mensagemDeErro(falha));
    },
    [cancelarEmergencias],
  );

  useEffect(() => {
    let ativo = true;
    setFila(null);
    evidenciasOdometroApi.listarExcecoes(tipo, pagina).then(
      (resultado) => {
        if (ativo) setFila(resultado);
      },
      (falha) => {
        if (ativo) setErro(mensagemDeErro(falha));
      },
    );
    return () => {
      ativo = false;
    };
  }, [tipo, pagina, revisao]);

  const carregarEmergencias = useCallback(
    async (modo: 'reiniciar' | 'mais') => {
      if (!exibirAbaEmergencias) return;

      cargaEmergenciaCtrlRef.current?.abort();
      const ctrl = new AbortController();
      cargaEmergenciaCtrlRef.current = ctrl;
      const ctx = contextoEmergenciaRef.current;
      const gen = geracaoEmergenciaRef.current;
      const opId = ++opCargaEmergenciaIdRef.current;

      const aindaValido = () =>
        !ctrl.signal.aborted &&
        ctx === contextoEmergenciaRef.current &&
        gen === geracaoEmergenciaRef.current &&
        opId === opCargaEmergenciaIdRef.current;

      if (modo === 'reiniciar') {
        cursorAposRef.current = 0;
        setEmergencias(null);
        setTemMaisEmergencias(false);
        setAcessoEmergenciaRevogado(false);
      } else {
        setCarregandoMaisEmergencias(true);
      }
      setErroEmergencia(null);

      try {
        let cursor = modo === 'reiniciar' ? 0 : cursorAposRef.current;
        let temMais = false;
        const coletados: EmergenciaGpsPendente[] = [];

        for (let passo = 0; passo < MAX_PAGINAS_BUSCA_POR_PASSO; passo += 1) {
          const lote = await marcoGpsApi.listarEmergencias(cursor, ctrl.signal);
          if (!aindaValido()) return;

          for (const item of lote) {
            if (item.operacao === tipo) {
              coletados.push(item);
            }
          }

          const ultimoId = lote.length > 0 ? lote[lote.length - 1]!.id : cursor;
          if (lote.length < LIMITE_PAGINA_EMERGENCIAS || ultimoId <= cursor) {
            cursor = ultimoId;
            temMais = false;
            break;
          }

          cursor = ultimoId;
          temMais = true;
          if (coletados.length > 0) {
            break;
          }
        }

        if (!aindaValido()) return;
        cursorAposRef.current = cursor;
        setTemMaisEmergencias(temMais);
        setEmergencias((anteriores) =>
          modo === 'reiniciar'
            ? mesclarEmergencias([], coletados)
            : mesclarEmergencias(anteriores ?? [], coletados),
        );
      } catch (falha) {
        if (!aindaValido() || (falha instanceof ApiError && falha.codigo === CODIGO_CANCELADO)) {
          return;
        }
        if (ehErroAutorizacao(falha)) {
          perderAcessoEmergencias(falha);
          return;
        }
        setErroEmergencia(mensagemDeErro(falha));
      } finally {
        if (aindaValido()) {
          setCarregandoMaisEmergencias(false);
        }
      }
    },
    [exibirAbaEmergencias, perderAcessoEmergencias, tipo],
  );

  useEffect(() => {
    geracaoEmergenciaRef.current += 1;
    cancelarEmergencias();
    cursorAposRef.current = 0;
    setEmergencias(null);
    setTemMaisEmergencias(false);
    setCarregandoMaisEmergencias(false);
    setAcessoEmergenciaRevogado(false);
    setEmergenciaSelecionada(null);
    setJustificativaEmergencia('');
    setErroEmergencia(null);
    if (exibirAbaEmergencias && aba === 'emergencias') {
      void carregarEmergencias('reiniciar');
    }
    return () => {
      geracaoEmergenciaRef.current += 1;
      cancelarEmergencias();
    };
  }, [aba, cancelarEmergencias, carregarEmergencias, contextoEmergencia, exibirAbaEmergencias]);

  const decidir = async (decisao: DecisaoExcecaoOdometro) => {
    if (!pedido || salvando || justificativa.trim().length < 10) return;
    setSalvando(true);
    setErro(null);
    try {
      await evidenciasOdometroApi.decidirExcecao(pedido, decisao, justificativa.trim());
      setPedido(null);
      setJustificativa('');
      setPagina(1);
      setRevisao((atual) => atual + 1);
    } catch (falha) {
      setErro(mensagemDeErro(falha));
    } finally {
      setSalvando(false);
    }
  };

  const decidirEmergencia = async (decisao: DecisaoRevisaoGps) => {
    if (
      !emergenciaSelecionada ||
      salvando ||
      acessoEmergenciaRevogado ||
      justificativaEmergencia.trim().length < 5
    ) {
      return;
    }

    acaoEmergenciaCtrlRef.current?.abort();
    const ctrl = new AbortController();
    acaoEmergenciaCtrlRef.current = ctrl;
    const ctx = contextoEmergenciaRef.current;
    const gen = geracaoEmergenciaRef.current;
    const opId = ++opAcaoEmergenciaIdRef.current;
    const alvoId = emergenciaSelecionada.id;

    const aindaValido = () =>
      !ctrl.signal.aborted &&
      ctx === contextoEmergenciaRef.current &&
      gen === geracaoEmergenciaRef.current &&
      opId === opAcaoEmergenciaIdRef.current;

    setSalvando(true);
    setErroEmergencia(null);
    try {
      await marcoGpsApi.decidirEmergencia(
        alvoId,
        decisao,
        justificativaEmergencia.trim(),
        ctrl.signal,
      );
      if (!aindaValido()) return;
      setEmergenciaSelecionada(null);
      setJustificativaEmergencia('');
      await carregarEmergencias('reiniciar');
    } catch (falha) {
      if (!aindaValido() || (falha instanceof ApiError && falha.codigo === CODIGO_CANCELADO)) {
        return;
      }
      if (ehErroAutorizacao(falha)) {
        perderAcessoEmergencias(falha);
        return;
      }
      setErroEmergencia(mensagemDeErro(falha));
    } finally {
      if (aindaValido()) {
        setSalvando(false);
      }
    }
  };

  function atualizar(novaPagina: number) {
    setPedido(null);
    setJustificativa('');
    setErro(null);
    setPagina(novaPagina);
    setRevisao((atual) => atual + 1);
  }

  return (
    <Drawer
      isOpen={isOpen}
      width="max-w-xl"
      bloquearFechamento={salvando}
      fecharComEscape={pedido === null && emergenciaSelecionada === null}
      onClose={onClose}
      title={tipo === 'SVO' ? 'Pendências operacionais · SVO' : 'Pendências operacionais · Administrativo'}
      subtitle="Analise pedidos de dispensa de foto do odômetro e revisões de emergência GPS."
    >
      {exibirAbaEmergencias && (
        <div
          role="tablist"
          aria-label="Tipo de exceção operacional"
          className="mb-4 flex w-full items-center rounded-xl border border-border bg-neutral-bg p-1 shadow-2xs"
        >
          <button
            type="button"
            role="tab"
            aria-selected={aba === 'foto'}
            disabled={salvando}
            onClick={() => setAba('foto')}
            className={cn(
              'flex-1 cursor-pointer rounded-lg px-3 py-2 text-center text-xs font-semibold transition-all duration-200 disabled:cursor-not-allowed disabled:opacity-60 sm:text-sm',
              aba === 'foto'
                ? 'bg-surface font-bold text-text shadow-xs'
                : 'text-text-muted hover:text-text active:bg-surface-hover',
            )}
          >
            Pedidos sem foto
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={aba === 'emergencias'}
            disabled={salvando}
            onClick={() => setAba('emergencias')}
            className={cn(
              'flex-1 cursor-pointer rounded-lg px-3 py-2 text-center text-xs font-semibold transition-all duration-200 disabled:cursor-not-allowed disabled:opacity-60 sm:text-sm',
              aba === 'emergencias'
                ? 'bg-surface font-bold text-text shadow-xs'
                : 'text-text-muted hover:text-text active:bg-surface-hover',
            )}
          >
            Revisão de emergências GPS
          </button>
        </div>
      )}

      {aba === 'foto' ? (
        <>
          {erro && (
            <Alert tone="danger" className="mb-3">
              {erro}
            </Alert>
          )}
          {!fila && !erro && <p role="status" className="text-sm text-text-muted">Carregando pedidos…</p>}
          {fila?.dados.length === 0 && (
            <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-border bg-surface-alt/40 px-6 py-12 text-center">
              <div className="mb-3 flex size-12 items-center justify-center rounded-full bg-success-bg/70 text-success">
                <CheckCircle2 size={24} aria-hidden="true" />
              </div>
              <p className="font-display text-sm font-semibold text-text">
                Nenhuma dispensa de foto pendente
              </p>
              <p className="mt-1 text-xs text-text-muted">
                Tudo em dia nesta fila operacional.
              </p>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="mt-4"
                disabled={salvando}
                onClick={() => atualizar(pagina)}
              >
                <RefreshCw size={13} aria-hidden="true" /> Atualizar
              </Button>
            </div>
          )}
          <ul className="grid gap-3">
            {fila?.dados.map((item) => (
              <li key={item.id} className="min-w-0 rounded-md border border-border p-3">
                <h3 className="font-semibold">
                  #{item.viagem_id} · {LABELS_FASE_ODOMETRO[item.fase]}
                </h3>
                <p className="text-sm">
                  {item.motorista_nome} · {new Date(item.solicitada_em).toLocaleString('pt-BR')}
                </p>
                <p className="my-2 text-sm break-words">{item.motivo}</p>
                {pedido?.id === item.id ? (
                  <>
                    <Textarea
                      label="Justificativa da decisão"
                      value={justificativa}
                      maxLength={500}
                      placeholder="Informe pelo menos 10 caracteres"
                      disabled={salvando}
                      onChange={(evento) => setJustificativa(evento.target.value)}
                    />
                    <div className="flex flex-wrap gap-2 [&>button]:min-h-11">
                      <Button
                        type="button"
                        disabled={salvando || justificativa.trim().length < 10}
                        onClick={() => void decidir('APROVADA')}
                      >
                        Aprovar
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        disabled={salvando || justificativa.trim().length < 10}
                        onClick={() => void decidir('RECUSADA')}
                      >
                        Recusar
                      </Button>
                    </div>
                  </>
                ) : (
                  <Button
                    type="button"
                    variant="outline"
                    className="min-h-11"
                    disabled={salvando}
                    onClick={() => {
                      setPedido(item);
                      setJustificativa('');
                      setErro(null);
                    }}
                  >
                    Analisar pedido #{item.id}
                  </Button>
                )}
              </li>
            ))}
          </ul>
          {(fila && fila.dados.length > 0 || pagina > 1 || fila?.tem_mais) && (
            <div className="mt-4 flex flex-wrap gap-2 [&>button]:min-h-11">
              <Button
                type="button"
                variant="outline"
                disabled={salvando}
                onClick={() => atualizar(pagina)}
              >
                <RefreshCw size={14} aria-hidden="true" /> Atualizar
              </Button>
              {pagina > 1 && (
                <Button
                  type="button"
                  variant="outline"
                  disabled={salvando}
                  onClick={() => atualizar(pagina - 1)}
                >
                  Anterior
                </Button>
              )}
              {fila?.tem_mais && (
                <Button
                  type="button"
                  variant="outline"
                  disabled={salvando}
                  onClick={() => atualizar(pagina + 1)}
                >
                  Próxima
                </Button>
              )}
            </div>
          )}
        </>
      ) : (
        <>
          {erroEmergencia && (
            <Alert tone="danger" className="mb-3">
              {erroEmergencia}
            </Alert>
          )}
          {!emergencias && !erroEmergencia && <p role="status" className="text-sm text-text-muted">Carregando emergências GPS…</p>}
          {emergencias?.length === 0 && !temMaisEmergencias && (
            <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-border bg-surface-alt/40 px-6 py-12 text-center">
              <div className="mb-3 flex size-12 items-center justify-center rounded-full bg-success-bg/70 text-success">
                <CheckCircle2 size={24} aria-hidden="true" />
              </div>
              <p className="font-display text-sm font-semibold text-text">
                Nenhum alerta de GPS aguardando revisão
              </p>
              <p className="mt-1 text-xs text-text-muted">
                Tudo em dia nesta fila operacional.
              </p>
              {!acessoEmergenciaRevogado && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="mt-4"
                  disabled={salvando || carregandoMaisEmergencias}
                  onClick={() => void carregarEmergencias('reiniciar')}
                >
                  <RefreshCw size={13} aria-hidden="true" /> Atualizar
                </Button>
              )}
            </div>
          )}
          {emergencias?.length === 0 && temMaisEmergencias && (
            <Alert tone="warning" className="mb-3">
              Nenhuma emergência desta operação nas páginas consultadas até agora. Continue buscando
              para verificar o restante da fila.
            </Alert>
          )}
          <ul className="grid gap-3">
            {emergencias?.map((item) => (
              <li key={item.id} className="min-w-0 rounded-md border border-border p-3">
                <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
                  <h3 className="font-semibold">
                    Checkpoint #{item.id} · {item.etapa}
                    {item.viagemFrotaId
                      ? ` · Viagem #${item.viagemFrotaId}`
                      : item.ordemSvoId
                        ? ` · Ordem #${item.ordemSvoId}`
                        : ''}
                  </h3>
                  <Badge tone="warning">Revisão pendente</Badge>
                </div>
                <p className="text-xs text-text-muted">
                  Recebido em {new Date(item.recebidoEm).toLocaleString('pt-BR')}
                </p>
                <p className="my-2 text-sm break-words">{item.motivo}</p>
                {emergenciaSelecionada?.id === item.id ? (
                  <div className="space-y-2">
                    <Textarea
                      label="Parecer da revisão *"
                      value={justificativaEmergencia}
                      maxLength={500}
                      placeholder="Informe ao menos 5 caracteres"
                      disabled={salvando}
                      onChange={(e) => setJustificativaEmergencia(e.target.value)}
                    />
                    <div className="flex flex-wrap gap-2 [&>button]:min-h-11">
                      <Button
                        type="button"
                        disabled={salvando || justificativaEmergencia.trim().length < 5}
                        onClick={() => void decidirEmergencia('APROVADA')}
                      >
                        Aprovar revisão
                      </Button>
                      <Button
                        type="button"
                        variant="danger-outline"
                        disabled={salvando || justificativaEmergencia.trim().length < 5}
                        onClick={() => void decidirEmergencia('RECUSADA')}
                      >
                        Recusar revisão
                      </Button>
                    </div>
                  </div>
                ) : (
                  <Button
                    type="button"
                    variant="outline"
                    className="min-h-11"
                    disabled={salvando || acessoEmergenciaRevogado}
                    onClick={() => {
                      setEmergenciaSelecionada(item);
                      setJustificativaEmergencia('');
                      setErroEmergencia(null);
                    }}
                  >
                    Revisar emergência #{item.id}
                  </Button>
                )}
              </li>
            ))}
          </ul>
          {carregandoMaisEmergencias && (
            <p role="status" className="mt-3 text-xs text-text-muted">
              Carregando mais emergências GPS…
            </p>
          )}
          {!acessoEmergenciaRevogado && ((emergencias && emergencias.length > 0) || temMaisEmergencias) && (
            <div className="mt-4 flex flex-wrap gap-2 [&>button]:min-h-11">
              <Button
                type="button"
                variant="outline"
                disabled={salvando || carregandoMaisEmergencias}
                onClick={() => void carregarEmergencias('reiniciar')}
              >
                <RefreshCw size={14} aria-hidden="true" /> Atualizar
              </Button>
              {temMaisEmergencias && (
                <Button
                  type="button"
                  variant="outline"
                  disabled={salvando || carregandoMaisEmergencias}
                  onClick={() => void carregarEmergencias('mais')}
                >
                  {emergencias?.length === 0 ? 'Continuar buscando' : 'Carregar mais emergências'}
                </Button>
              )}
            </div>
          )}
        </>
      )}
    </Drawer>
  );
}
