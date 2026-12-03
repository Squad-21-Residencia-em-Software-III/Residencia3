import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { CheckCircle2, MapPin, XCircle } from 'lucide-react';
import { Alert, Badge, Button, Card, Textarea, type BadgeTone } from '../../components/ui';
import { recursoAtivo } from '../../config/recursosBackend';
import { useAuth } from '../../contexts/AuthContext';
import { useFilaOfflineOpcional } from '../../contexts/FilaOfflineContext';
import { ApiError, CODIGO_CANCELADO, mensagemDeErro } from '../../services/api/http';
import { grupoCausalDaViagem } from '../../services/offline/filaOfflineTipos';
import {
  MENSAGENS_DECISAO_PARADA,
  capturarPosicaoAtual,
  dispensaValida,
  paradasAdministrativasApi,
  type DecisaoParada,
  type PedidoDispensaGps,
} from '../../services/api/paradasAdministrativasApi';
import {
  roteiroAdministrativoApi,
  type EstadoParadaAdm,
  type ParadaRoteiroAdm,
  type RoteiroAdministrativo,
} from '../../services/api/roteiroAdministrativoApi';
import type { Viagem } from '../../types/viagem';
import { BOTAO_GRANDE } from './comuns';
import { NavegacaoExterna } from './NavegacaoExterna';
import { useConfirmacaoAutomaticaParada } from './useConfirmacaoAutomaticaParada';

// Paradas da viagem administrativa em andamento, na área do motorista (SCRUM-286, APIs da 281, 285 e 288).
// - A próxima parada pendente tem navegação e as decisões: "Cheguei" (com a localização do aparelho, em duas
//   tentativas de 5 s e 15 s; sem localização, com a dispensa aprovada pelo gestor) e "Não passei" (com motivo).
// - Ação só com o roteiro confirmado pelo servidor: falha ao carregar bloqueia as ações até recarregar.
// - Uma trava cobre da captura do GPS até a resposta e a recarga: não há duas decisões ao mesmo tempo.
// - Uma decisão sem confirmação fica pendente, com a mesma chave e o mesmo conteúdo, presa à viagem, à
//   parada, à versão e à conta. Nada é anunciado como registrado sem um recibo coerente do servidor.
// - Ao voltar para o aplicativo (Waze, Maps), recuperar o foco ou a conexão, o roteiro é consultado de novo.
// - A confirmação automática depende da flag e da decisão canônica do servidor.

const LIMITE_MOTIVO = 500;

const ESTADO: Record<EstadoParadaAdm, { texto: string; tom: BadgeTone }> = {
  PENDENTE: { texto: 'Pendente', tom: 'neutral' },
  REALIZADA: { texto: 'Realizada', tom: 'success' },
  NAO_REALIZADA: { texto: 'Não realizada', tom: 'warning' },
};

export function paradasNoCartao(viagem: Pick<Viagem, 'tipo_operacao' | 'status'>): boolean {
  return (
    viagem.tipo_operacao === 'ADMINISTRATIVA' &&
    viagem.status === 'EM_ANDAMENTO' &&
    recursoAtivo('multiplasParadas')
  );
}

type Tentativa = {
  viagemId: number;
  contexto: string;
  paradaId: number;
  numero: number;
  versaoRoteiro: number;
  chave: string;
} & DecisaoParada;
type Aviso = { tom: 'success' | 'warning' | 'danger' | 'info'; texto: string } | null;
type Fase = 'ocioso' | 'gps' | 'enviando' | 'dispensa';

/** Falha de transporte, do servidor ou recibo incoerente: a decisão pode ou não ter sido gravada. */
const resultadoIncerto = (erro: unknown) =>
  !(erro instanceof ApiError) || erro.status === 0 || erro.status === 408 || erro.status >= 500;

export function ParadasDaViagem({ viagem }: { viagem: Viagem }) {
  const { usuario, versaoSessao } = useAuth();
  const filaOffline = useFilaOfflineOpcional();
  const grupoViagem = grupoCausalDaViagem('ADMINISTRATIVA', viagem.id);
  const contexto = JSON.stringify([
    usuario?.id ?? null,
    usuario?.perfil ?? null,
    versaoSessao,
    viagem.tipo_operacao,
    viagem.id,
    viagem.solicitacao_id,
  ]);
  const idTitulo = useId();
  const idMotivo = useId();
  const [contextoRenderizado, setContextoRenderizado] = useState(contexto);
  const [roteiro, setRoteiro] = useState<RoteiroAdministrativo | null>(null);
  /** O roteiro na tela é o que o servidor confirmou por último; sem isso, nenhuma decisão é oferecida. */
  const [confirmado, setConfirmado] = useState(false);
  const [carregando, setCarregando] = useState(true);
  const [erroCarga, setErroCarga] = useState<string | null>(null);
  const [desligado, setDesligado] = useState(false);
  const [fase, setFase] = useState<Fase>('ocioso');
  const [pendente, setPendente] = useState<Tentativa | null>(null);
  const [aviso, setAviso] = useState<Aviso>(null);
  const [pedindoMotivo, setPedindoMotivo] = useState(false);
  const [motivo, setMotivo] = useState('');
  const [semGps, setSemGps] = useState<{ paradaId: number; versao: number } | null>(null);
  const [dispensas, setDispensas] = useState<PedidoDispensaGps[] | null>(null);
  const [motivoDispensa, setMotivoDispensa] = useState('');
  const trava = useRef(false);
  const geracao = useRef(0);
  const carga = useRef<AbortController | null>(null);
  const contextoAtual = useRef(contexto);
  contextoAtual.current = contexto;
  const operacao = useRef<AbortController | null>(null);

  const perderAcesso = (erro: unknown) => {
    if (!(erro instanceof ApiError) || (erro.status !== 401 && erro.status !== 403)) return false;
    geracao.current += 1;
    carga.current?.abort();
    operacao.current?.abort();
    trava.current = false;
    setFase('ocioso');
    setCarregando(false);
    setRoteiro(null);
    setConfirmado(false);
    setPendente(null);
    setSemGps(null);
    setDispensas(null);
    setMotivo('');
    setMotivoDispensa('');
    setPedindoMotivo(false);
    setAviso(null);
    setErroCarga(mensagemDeErro(erro));
    return true;
  };

  /** Consulta o roteiro. Devolve se a lista na tela foi confirmada pelo servidor. */
  const carregar = useCallback(async (): Promise<boolean> => {
    carga.current?.abort();
    const controle = new AbortController();
    carga.current = controle;
    const minha = geracao.current;
    setCarregando(true);
    try {
      const atual = await roteiroAdministrativoApi.consultar(
        viagem.solicitacao_id,
        controle.signal,
      );
      if (
        controle.signal.aborted ||
        minha !== geracao.current ||
        contexto !== contextoAtual.current
      )
        return false;
      if (atual.viagemId !== viagem.id) {
        setConfirmado(false);
        setErroCarga('o roteiro devolvido não é desta viagem.');
        return false;
      }
      setRoteiro(atual);
      setConfirmado(true);
      setErroCarga(null);
      return true;
    } catch (erro) {
      if (
        controle.signal.aborted ||
        minha !== geracao.current ||
        contexto !== contextoAtual.current ||
        (erro instanceof ApiError && erro.codigo === CODIGO_CANCELADO)
      )
        return false;
      if (perderAcesso(erro)) return false;
      setConfirmado(false);
      if (erro instanceof ApiError && erro.status === 404 && erro.codigo === 'RECURSO_DESATIVADO')
        setDesligado(true);
      else setErroCarga(mensagemDeErro(erro));
      return false;
    } finally {
      if (minha === geracao.current && !controle.signal.aborted) setCarregando(false);
    }
  }, [viagem.id, viagem.solicitacao_id, contexto]);

  useEffect(() => {
    geracao.current += 1;
    setContextoRenderizado(contexto);
    setRoteiro(null);
    setConfirmado(false);
    setPendente(null);
    setAviso(null);
    setSemGps(null);
    setDispensas(null);
    setMotivo('');
    setMotivoDispensa('');
    setPedindoMotivo(false);
    setErroCarga(null);
    setDesligado(false);
    trava.current = false;
    setFase('ocioso');
    if (usuario) void carregar();
    // Volta do app de navegação, foco ou conexão: o roteiro pode ter mudado
    const revalidar = () => {
      if (usuario && document.visibilityState === 'visible' && !trava.current) void carregar();
    };
    document.addEventListener('visibilitychange', revalidar);
    window.addEventListener('focus', revalidar);
    window.addEventListener('online', revalidar);
    return () => {
      geracao.current += 1;
      carga.current?.abort();
      operacao.current?.abort();
      document.removeEventListener('visibilitychange', revalidar);
      window.removeEventListener('focus', revalidar);
      window.removeEventListener('online', revalidar);
    };
  }, [carregar]);

  useEffect(() => {
    if (!filaOffline) return;
    return filaOffline.aoSincronizarItem((evento) => {
      if (evento.tipo === 'DECIDIR_PARADA_ADM' && evento.grupoCausal === grupoViagem) {
        void carregar();
      }
    });
  }, [carregar, filaOffline, grupoViagem]);
  const paradas = roteiro?.paradas ?? [];
  const indiceProxima = paradas.findIndex((p) => p.estado === 'PENDENTE');
  const proxima: ParadaRoteiroAdm | undefined = paradas[indiceProxima];
  const pendenciaOfflineProxima = proxima
    ? filaOffline?.obterPendenciaPorChave(`PARADA:${viagem.id}:${proxima.id}`)
    : undefined;
  const decididas = paradas.filter((p) => p.estado !== 'PENDENTE').length;
  const ocupado = fase !== 'ocioso' || carregando;
  const podeAgir = Boolean(roteiro && confirmado && proxima && !pendente && !carregando);
  const automatica = useConfirmacaoAutomaticaParada({
    ativa:
      recursoAtivo('confirmacaoAutomatica') &&
      contexto === contextoRenderizado &&
      Boolean(
        usuario?.perfil === 'MOTORISTA_FROTA' &&
        viagem.tipo_operacao === 'ADMINISTRATIVA' &&
        confirmado &&
        proxima &&
        !pendente &&
        !pendenciaOfflineProxima &&
        !desligado &&
        viagem.status === 'EM_ANDAMENTO',
      ),
    contexto,
    viagemId: viagem.id,
    paradaId: proxima?.id ?? null,
    versao: roteiro?.versaoRoteiro ?? null,
    aoPerderAcesso: perderAcesso,
    aoAtualizar: (confirmadaAutomaticamente) => {
      if (confirmadaAutomaticamente) {
        setPendente(null);
        setAviso({
          tom: 'success',
          texto: 'Parada confirmada pelo servidor após avaliação automática.',
        });
      }
      void carregar();
    },
  });

  if (contexto !== contextoRenderizado) return null;
  if (desligado || (roteiro && confirmado && roteiro.paradas.length === 0)) return null;

  /** Executa uma ação com a trava; devolve false se outra ação está em curso ou a tela mudou. */
  async function comTrava(acao: (vale: () => boolean) => Promise<void>) {
    if (trava.current) return;
    trava.current = true;
    const minha = geracao.current;
    const controle = new AbortController();
    operacao.current = controle;
    const vale = () =>
      minha === geracao.current && contexto === contextoAtual.current && !controle.signal.aborted;
    try {
      await acao(vale);
    } finally {
      if (vale()) {
        operacao.current = null;
        trava.current = false;
        setFase('ocioso');
      }
    }
  }

  async function enviar(tentativa: Tentativa, vale: () => boolean) {
    // A tentativa só vale para a viagem e a conta em que nasceu
    if (!vale()) return;
    if (tentativa.viagemId !== viagem.id || tentativa.contexto !== contextoAtual.current) {
      setPendente(null);
      setAviso({
        tom: 'warning',
        texto: 'A decisão pendente era de outra viagem ou conta e foi descartada.',
      });
      return;
    }
    setFase('enviando');
    setAviso(null);
    const enfileirarParadaOffline = async (jaTransmitidoComIncerteza: boolean) => {
      if (!filaOffline?.ativo) return false;
      const chaveDedup = `PARADA:${viagem.id}:${tentativa.paradaId}`;
      const decisaoPayload: DecisaoParada =
        tentativa.decisao === 'REALIZADA'
          ? { decisao: 'REALIZADA', evidencia: tentativa.evidencia }
          : { decisao: 'NAO_REALIZADA', motivo: tentativa.motivo };
      await filaOffline.enfileirar({
        id: tentativa.chave,
        grupoCausal: grupoViagem,
        chaveDeduplicacao: chaveDedup,
        resumo: `Parada #${tentativa.numero} — Viagem #${viagem.id} (${tentativa.decisao === 'REALIZADA' ? 'Realizada' : 'Não realizada'})`,
        ocorridoEm:
          tentativa.decisao === 'REALIZADA' && tentativa.evidencia.origem === 'GPS'
            ? tentativa.evidencia.gps.capturadoEm
            : new Date().toISOString(),
        jaTransmitidoComIncerteza,
        payload: {
          tipo: 'DECIDIR_PARADA_ADM',
          dados: {
            viagemId: viagem.id,
            solicitacaoId: viagem.solicitacao_id,
            paradaId: tentativa.paradaId,
            numeroParada: tentativa.numero,
            versaoRoteiro: tentativa.versaoRoteiro,
            chaveIdempotencia: tentativa.chave,
            decisao: decisaoPayload,
          },
        },
      });
      setPendente(null);
      setPedindoMotivo(false);
      setMotivo('');
      setSemGps(null);
      setDispensas(null);
      setAviso({
        tom: 'warning',
        texto: `Parada ${tentativa.numero} salva na fila offline (ainda não confirmada pelo servidor). Ela será enviada automaticamente ao reconectar.`,
      });
      return true;
    };

    try {
      if (filaOffline?.ativo && typeof navigator !== 'undefined' && !navigator.onLine) {
        await enfileirarParadaOffline(false);
        return;
      }
      const recibo = await paradasAdministrativasApi.decidir(
        viagem.id,
        tentativa.paradaId,
        {
          versaoRoteiro: tentativa.versaoRoteiro,
          chaveIdempotencia: tentativa.chave,
          ...(tentativa.decisao === 'REALIZADA'
            ? { decisao: 'REALIZADA', evidencia: tentativa.evidencia }
            : { decisao: 'NAO_REALIZADA', motivo: tentativa.motivo }),
        },
        operacao.current?.signal,
      );
      if (!vale()) return;
      setPendente(null);
      setPedindoMotivo(false);
      setMotivo('');
      setSemGps(null);
      setDispensas(null);
      const origem = recibo.origemDecisao === 'AUTOMATICA' ? ' (confirmação automática)' : '';
      const base =
        tentativa.decisao === 'REALIZADA'
          ? `Parada ${tentativa.numero} registrada como realizada${origem}.`
          : `Parada ${tentativa.numero} registrada como não realizada${origem}.`;
      setAviso({ tom: 'success', texto: base });
      const atualizada = await carregar();
      if (vale() && !atualizada) {
        setAviso({
          tom: 'warning',
          texto: `${base} Não foi possível atualizar a lista: as próximas ações ficam bloqueadas até recarregar.`,
        });
      }
    } catch (erro) {
      if (!vale()) return;
      if (perderAcesso(erro)) return;
      if (filaOffline?.ativo && erro instanceof ApiError && erro.status === 0) {
        try {
          await enfileirarParadaOffline(true);
          return;
        } catch (erroFila) {
          setPendente(tentativa);
          setAviso({
            tom: 'warning',
            texto:
              erroFila instanceof Error
                ? erroFila.message
                : 'Sem confirmação do servidor: não foi possível salvar na fila offline.',
          });
          return;
        }
      }
      if (resultadoIncerto(erro)) {
        setPendente(tentativa);
        setAviso({
          tom: 'warning',
          texto:
            'Sem confirmação do servidor: a decisão ainda não aparece como registrada. Envie de novo quando houver conexão; o envio repete a mesma decisão.',
        });
        void carregar();
        return;
      }
      setPendente(null);
      const codigo = erro instanceof ApiError ? erro.codigo : undefined;
      const explicacao = (codigo && MENSAGENS_DECISAO_PARADA[codigo]) || mensagemDeErro(erro);
      if (erro instanceof ApiError && erro.status === 409) {
        const atualizada = await carregar();
        if (!vale()) return;
        setAviso({
          tom: 'danger',
          texto: atualizada
            ? `${explicacao} A lista foi atualizada.`
            : `${explicacao} Não foi possível atualizar a lista: recarregue antes de continuar.`,
        });
      } else {
        setAviso({ tom: 'danger', texto: explicacao });
      }
    }
  }

  const novaTentativa = (
    parada: ParadaRoteiroAdm,
    numero: number,
    versao: number,
    decisao: DecisaoParada,
  ): Tentativa => ({
    viagemId: viagem.id,
    contexto,
    paradaId: parada.id,
    numero,
    versaoRoteiro: versao,
    chave: crypto.randomUUID(),
    ...decisao,
  });

  const cheguei = () =>
    comTrava(async (vale) => {
      if (!roteiro || !proxima || !confirmado || pendente) return;
      const contextoCapturado = contexto;
      const alvo = { parada: proxima, numero: indiceProxima + 1, versao: roteiro.versaoRoteiro };
      setFase('gps');
      setAviso({ tom: 'info', texto: 'Obtendo a localização do aparelho…' });
      let gps;
      try {
        gps = await capturarPosicaoAtual();
      } catch (erro) {
        if (!vale()) return;
        setSemGps({ paradaId: alvo.parada.id, versao: alvo.versao });
        setDispensas(null);
        setAviso({
          tom: 'danger',
          texto: `${erro instanceof Error ? erro.message : 'Não foi possível obter a localização.'} Sem a localização, a chegada só é registrada com uma dispensa aprovada pelo gestor.`,
        });
        return;
      }
      if (!vale() || contextoCapturado !== contextoAtual.current) return;
      await enviar(
        novaTentativa(alvo.parada, alvo.numero, alvo.versao, {
          decisao: 'REALIZADA',
          evidencia: { origem: 'GPS', gps },
        }),
        vale,
      );
    });

  const naoPassei = () =>
    comTrava(async (vale) => {
      if (!roteiro || !proxima || !confirmado || pendente) return;
      const texto = motivo.trim();
      if (!texto) {
        setAviso({ tom: 'danger', texto: 'Explique por que a parada não foi feita.' });
        document.getElementById(idMotivo)?.focus();
        return;
      }
      await enviar(
        novaTentativa(proxima, indiceProxima + 1, roteiro.versaoRoteiro, {
          decisao: 'NAO_REALIZADA',
          motivo: texto,
        }),
        vale,
      );
    });

  const reenviar = () =>
    comTrava(async (vale) => {
      if (pendente && confirmado && !carregando) await enviar(pendente, vale);
    });

  const verificarDispensa = () =>
    comTrava(async (vale) => {
      if (!semGps) return;
      setFase('dispensa');
      try {
        const lista = await paradasAdministrativasApi.consultarDispensas(
          viagem.id,
          semGps.paradaId,
          semGps.versao,
          operacao.current?.signal,
        );
        if (!vale()) return;
        setDispensas(lista);
        if (!dispensaValida(lista)) {
          setAviso({
            tom: 'info',
            texto: lista.some((p) => p.status === 'PENDENTE')
              ? 'O pedido de dispensa ainda aguarda o gestor.'
              : 'Não há dispensa aprovada para esta parada.',
          });
        }
      } catch (erro) {
        if (vale() && !perderAcesso(erro))
          setAviso({
            tom: 'danger',
            texto: `Não foi possível consultar a dispensa: ${mensagemDeErro(erro)}`,
          });
      }
    });

  const pedirDispensa = () =>
    comTrava(async (vale) => {
      if (!semGps) return;
      const texto = motivoDispensa.trim();
      if (!texto) {
        setAviso({
          tom: 'danger',
          texto: 'Explique ao gestor por que a localização não funciona.',
        });
        return;
      }
      setFase('dispensa');
      try {
        await paradasAdministrativasApi.pedirDispensa(
          viagem.id,
          semGps.paradaId,
          semGps.versao,
          texto,
          operacao.current?.signal,
        );
        if (!vale()) return;
        setMotivoDispensa('');
        setAviso({
          tom: 'info',
          texto:
            'Pedido de dispensa enviado ao gestor. Depois da aprovação, toque em "Verificar dispensa".',
        });
      } catch (erro) {
        if (vale() && !perderAcesso(erro))
          setAviso({
            tom: 'danger',
            texto: `Não foi possível pedir a dispensa: ${mensagemDeErro(erro)}`,
          });
      }
    });

  const registrarComDispensa = () =>
    comTrava(async (vale) => {
      const valida = dispensas ? dispensaValida(dispensas) : null;
      if (!roteiro || !proxima || !confirmado || pendente || !semGps || !valida?.autorizacaoId)
        return;
      // A dispensa é da parada e versão consultadas; se a próxima parada mudou, não serve
      if (proxima.id !== semGps.paradaId || roteiro.versaoRoteiro !== semGps.versao) {
        setSemGps(null);
        setDispensas(null);
        setAviso({
          tom: 'warning',
          texto: 'O roteiro mudou depois da consulta da dispensa. Tente registrar de novo.',
        });
        return;
      }
      await enviar(
        novaTentativa(proxima, indiceProxima + 1, roteiro.versaoRoteiro, {
          decisao: 'REALIZADA',
          evidencia: { origem: 'DISPENSA', autorizacaoId: valida.autorizacaoId },
        }),
        vale,
      );
    });

  const dispensa = dispensas ? dispensaValida(dispensas) : null;
  const semGpsDaProxima = semGps !== null && proxima?.id === semGps.paradaId;

  return (
    <Card className="px-4 py-3">
      <section aria-labelledby={idTitulo} className="space-y-3">
        <div className="flex items-baseline justify-between gap-2">
          <h3 id={idTitulo} className="m-0 font-display text-base font-bold text-text">
            Paradas
          </h3>
          {roteiro && (
            <span className="text-sm text-neutral">
              {decididas} de {paradas.length} registradas
            </span>
          )}
        </div>

        {!roteiro && !erroCarga && (
          <p className="m-0 text-sm text-neutral">Carregando as paradas…</p>
        )}
        {erroCarga && (
          <Alert tone="warning">
            <span>
              Não foi possível carregar as paradas: {erroCarga}
              {roteiro
                ? ' A lista abaixo pode estar desatualizada; as ações ficam bloqueadas até recarregar.'
                : ''}
            </span>
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="mt-2"
              disabled={carregando}
              onClick={() => void carregar()}
            >
              Tentar novamente
            </Button>
          </Alert>
        )}

        {roteiro && (
          <ol className="m-0 list-none space-y-1.5 p-0">
            {paradas.map((p, i) => (
              <li
                key={p.id}
                className="flex items-start gap-2 text-sm"
                aria-current={p === proxima ? 'step' : undefined}
              >
                <span className="w-5 shrink-0 font-semibold text-text-strong">{i + 1}.</span>
                <span className="min-w-0 flex-1 wrap-anywhere text-text">
                  {p.endereco}
                  {p === proxima && (
                    <span className="ml-1 font-semibold text-primary">(próxima)</span>
                  )}
                  {p.estado !== 'PENDENTE' && (
                    <span className="block text-xs">
                      {p.origemDecisao === 'AUTOMATICA'
                        ? 'Decisão automática'
                        : p.origemDecisao === 'MANUAL'
                          ? 'Decisão manual'
                          : 'Origem não registrada'}
                    </span>
                  )}
                </span>
                <Badge tone={ESTADO[p.estado].tom}>{ESTADO[p.estado].texto}</Badge>
              </li>
            ))}
          </ol>
        )}

        {aviso && <Alert tone={aviso.tom}>{aviso.texto}</Alert>}
        {automatica.erro && <Alert tone="warning">{automatica.erro}</Alert>}
        {automatica.estado !== 'oculto' && proxima && (
          <Alert tone="info" title={`Confirme a passagem pela parada ${indiceProxima + 1}`}>
            {automatica.estado === 'apresentar'
              ? 'Registrando a solicitação de confirmação…'
              : 'Solicitação pendente. Você pode confirmar a chegada ou informar que não passou pela parada.'}
          </Alert>
        )}

        {pendenciaOfflineProxima && proxima && (
          <Alert tone="warning" title="Parada na fila offline">
            <div className="space-y-2">
              <p className="m-0">
                A decisão da parada {indiceProxima + 1} está salva na fila offline aguardando
                sincronização com o servidor.
              </p>
              {filaOffline && (
                <Button type="button" size="sm" variant="outline" onClick={filaOffline.abrirPainel}>
                  Ver fila offline
                </Button>
              )}
            </div>
          </Alert>
        )}

        {pendente && (
          <Button
            type="button"
            className={BOTAO_GRANDE}
            disabled={ocupado || !confirmado}
            onClick={() => void reenviar()}
          >
            {fase === 'enviando' ? 'Enviando…' : `Enviar de novo a parada ${pendente.numero}`}
          </Button>
        )}

        {podeAgir && proxima && !pendenciaOfflineProxima && (
          <div className="space-y-2">
            <NavegacaoExterna
              destino={{ endereco: proxima.endereco, coordenadas: proxima.coordenadas }}
              rotulo={`Parada ${indiceProxima + 1}`}
              className="flex-wrap"
            />
            {!pedindoMotivo ? (
              <>
                <Button
                  type="button"
                  className={BOTAO_GRANDE}
                  disabled={ocupado}
                  aria-busy={fase === 'gps' || fase === 'enviando'}
                  onClick={() => void cheguei()}
                >
                  <CheckCircle2 size={20} aria-hidden="true" />
                  {fase === 'gps'
                    ? 'Obtendo localização…'
                    : fase === 'enviando'
                      ? 'Registrando…'
                      : `Cheguei na parada ${indiceProxima + 1}`}
                </Button>
                {semGpsDaProxima && (
                  <div className="space-y-2 rounded-lg border border-border p-3">
                    <p className="m-0 text-sm font-semibold text-text">
                      Sem localização: dispensa do gestor
                    </p>
                    {dispensa ? (
                      <Button
                        type="button"
                        className="w-full"
                        disabled={ocupado}
                        onClick={() => void registrarComDispensa()}
                      >
                        Registrar chegada com a dispensa aprovada
                      </Button>
                    ) : (
                      <>
                        <Textarea
                          label="Motivo para o gestor"
                          value={motivoDispensa}
                          onChange={(e) => setMotivoDispensa(e.target.value)}
                          maxLength={LIMITE_MOTIVO}
                          rows={2}
                          disabled={ocupado}
                        />
                        <div className="flex flex-wrap gap-2">
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            disabled={ocupado}
                            onClick={() => void pedirDispensa()}
                          >
                            Pedir dispensa
                          </Button>
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            disabled={ocupado}
                            onClick={() => void verificarDispensa()}
                          >
                            Verificar dispensa
                          </Button>
                        </div>
                      </>
                    )}
                  </div>
                )}
                <Button
                  type="button"
                  variant="ghost"
                  className="w-full"
                  disabled={ocupado}
                  onClick={() => {
                    setPedindoMotivo(true);
                    setAviso(null);
                  }}
                >
                  <XCircle size={18} aria-hidden="true" /> Não passei por esta parada
                </Button>
              </>
            ) : (
              <div className="space-y-2">
                <Textarea
                  id={idMotivo}
                  label="Por que a parada não foi feita? *"
                  value={motivo}
                  onChange={(e) => setMotivo(e.target.value)}
                  maxLength={LIMITE_MOTIVO}
                  rows={2}
                  disabled={ocupado}
                  autoFocus
                />
                <div className="flex gap-2">
                  <Button
                    type="button"
                    variant="ghost"
                    className="flex-1"
                    disabled={ocupado}
                    onClick={() => {
                      setPedindoMotivo(false);
                      setAviso(null);
                    }}
                  >
                    Voltar
                  </Button>
                  <Button
                    type="button"
                    className="flex-1"
                    disabled={ocupado}
                    onClick={() => void naoPassei()}
                  >
                    {fase === 'enviando' ? 'Registrando…' : 'Registrar não realizada'}
                  </Button>
                </div>
              </div>
            )}
          </div>
        )}

        {roteiro && confirmado && !proxima && (
          <p className="m-0 flex items-center gap-1.5 text-sm text-success">
            <MapPin size={16} aria-hidden="true" /> Todas as paradas foram registradas. Siga para o
            destino final.
          </p>
        )}
      </section>
    </Card>
  );
}
