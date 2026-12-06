import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, Badge, Button, Modal, Textarea } from '../../components/ui';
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
  tipo,
  onClose,
}: {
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
    <Modal
      gerenciarFoco
      bloquearFechamento={salvando}
      fecharComEscape={pedido === null && emergenciaSelecionada === null}
      onClose={onClose}
      title={tipo === 'SVO' ? 'Pedidos sem foto · SVO' : 'Pedidos sem foto · Administrativo'}
    >
      {exibirAbaEmergencias && (
        <div
          role="tablist"
          aria-label="Tipo de exceção operacional"
          className="mb-4 flex gap-2 border-b border-border pb-2"
        >
          <Button
            type="button"
            role="tab"
            aria-selected={aba === 'foto'}
            variant={aba === 'foto' ? 'primary' : 'outline'}
            size="sm"
            disabled={salvando}
            onClick={() => setAba('foto')}
          >
            Pedidos sem foto
          </Button>
          <Button
            type="button"
            role="tab"
            aria-selected={aba === 'emergencias'}
            variant={aba === 'emergencias' ? 'primary' : 'outline'}
            size="sm"
            disabled={salvando}
            onClick={() => setAba('emergencias')}
          >
            Revisão de emergências GPS
          </Button>
        </div>
      )}

      {aba === 'foto' ? (
        <>
          {erro && (
            <Alert tone="danger" className="mb-3">
              {erro}
            </Alert>
          )}
          {!fila && !erro && <p role="status">Carregando pedidos…</p>}
          {fila?.dados.length === 0 && <p>Nenhum pedido pendente nesta página.</p>}
          <ul className="grid gap-3">
            {fila?.dados.map((item) => (
              <li key={item.id} className="min-w-0 rounded-md border border-slate-200 p-3">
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
          <div className="mt-4 flex flex-wrap gap-2 [&>button]:min-h-11">
            <Button
              type="button"
              variant="outline"
              disabled={salvando}
              onClick={() => atualizar(pagina)}
            >
              Atualizar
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
        </>
      ) : (
        <>
          {erroEmergencia && (
            <Alert tone="danger" className="mb-3">
              {erroEmergencia}
            </Alert>
          )}
          {!emergencias && !erroEmergencia && <p role="status">Carregando emergências GPS…</p>}
          {emergencias?.length === 0 && !temMaisEmergencias && (
            <p className="text-sm text-text-muted">
              Nenhuma exceção emergencial de GPS pendente de revisão.
            </p>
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
          <div className="mt-4 flex flex-wrap gap-2 [&>button]:min-h-11">
            {!acessoEmergenciaRevogado && (
              <Button
                type="button"
                variant="outline"
                disabled={salvando || carregandoMaisEmergencias}
                onClick={() => void carregarEmergencias('reiniciar')}
              >
                Atualizar
              </Button>
            )}
            {!acessoEmergenciaRevogado && temMaisEmergencias && (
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
        </>
      )}
    </Modal>
  );
}
