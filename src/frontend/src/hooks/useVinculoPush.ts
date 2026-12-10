import {
  lerVinculoParaEncerramento, lerConsentimentoPush, lerRecuperacaoPush, prepararEstadoPush, registrarRecuperacaoPush,
  intencaoPushVigente, lerIntencaoPush, registrarVinculo, suspenderApresentacao,
} from '../sw/estadoPush';
import type { IdentidadeIntencaoPush } from '../sw/estadoPush';
import { useEffect } from 'react';
import { recursoAtivo } from '../config/recursosBackend';
import { ApiError, tokenStorage } from '../services/api/http';
import { notificacoesPushApi } from '../services/api/notificacoesPushApi';
import { cumprirEncerramento, marcarEncerramento } from '../utils/encerramentoPush';
import { comLimite, emSequencia, sinalDaSessao } from '../utils/operacoesPush';
import {
  assinaturaDoAparelho, criarAssinatura, dadosDaAssinatura, encerrarAssinatura, mesmaAssinatura, suportaPush,
} from '../utils/pushNavegador';
import type { StatusRecuperacaoPush } from '../sw/estadoPush';

const ESPERA_INICIAL_MS = 5_000;
const ESPERA_MAXIMA_MS = 5 * 60_000;
const INTERVALO_MINIMO_REVALIDACAO_MS = 60_000;
const ERRO_API_PUSH_DESATUALIZADA = 'O servidor não confirmou as chaves atuais da assinatura. Atualize o backend antes de ativar o frontend.';

function falhaTemporaria(erro: unknown): boolean {
  if (erro instanceof ApiError) return erro.codigo === 'PUSH_VINCULO_ALTERADO' || erro.status === 0 || erro.status === 429 || erro.status >= 500;
  if (erro instanceof TypeError) return true;
  if (erro instanceof DOMException) return ['NetworkError', 'TimeoutError', 'AbortError', 'UnknownError'].includes(erro.name);
  return erro instanceof Error && (
    ['Encerramento pendente.', 'A assinatura continua no navegador.'].includes(erro.message) ||
    /demorou a responder|tempo esgotado|timeout/i.test(erro.message)
  );
}

function requerInteracao(erro: unknown): boolean {
  return erro instanceof DOMException && ['NotAllowedError', 'InvalidStateError'].includes(erro.name);
}

/**
 * Mantém os alertas do aparelho só com quem está na conta: cumpre o encerramento que falhou ao sair e, ao
 * entrar, encerra a assinatura deixada por outra conta (ex.: sessão que expirou sem sair). O que não der certo
 * é tentado de novo quando a conexão volta, quando a tela reaparece ou depois de um tempo, até resolver.
 */
export function useVinculoPush(usuarioId: number | undefined, versaoSessao = 0) {
  useEffect(() => {
    let ativo = true;
    let rodando = false;
    let reconciliarDepois = false;
    let tentativas = 0;
    let ultimaConferenciaLocal: number | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const sinalSessao = sinalDaSessao();
    const controleSessao = new AbortController();
    const abortarControle = () => controleSessao.abort();
    if (sinalSessao.aborted) abortarControle();
    else sinalSessao.addEventListener('abort', abortarControle, { once: true });
    const sinal = controleSessao.signal;
    const valeAinda = () => ativo && !sinal.aborted;
    const avisarAbas = (mensagem: string) => {
      window.dispatchEvent(new CustomEvent('fsph-push-change', { detail: mensagem }));
      if (typeof BroadcastChannel === 'undefined') return;
      const canal = new BroadcastChannel('fsph_push');
      canal.postMessage(mensagem);
      canal.close();
    };
    const registrarEstado = async (
      status: StatusRecuperacaoPush,
      opcoes: { reconciliado?: boolean; tentarNovamenteEm?: number } = {},
      intencao?: IdentidadeIntencaoPush,
    ) => {
      if (usuarioId === undefined) return;
      if (await registrarRecuperacaoPush(usuarioId, status, { ...opcoes, intencao, sinal })) avisarAbas('estado-recuperacao');
    };
    const cancelarVinculoConfirmado = async (endpoint: string, token: string | null, vinculo: string | undefined) => {
      if (!token || !vinculo) return;
      await comLimite(null, (signal) => notificacoesPushApi.cancelar(endpoint, { token, signal, vinculo })).catch(() => undefined);
    };

    const recuperarAssinatura = async (intencao: IdentidadeIntencaoPush): Promise<StatusRecuperacaoPush> => {
      await registrarEstado('recuperando', {}, intencao);
      if (!suportaPush()) return 'incompativel';
      const consentimento = await lerConsentimentoPush();
      if (!consentimento || consentimento.usuarioId !== usuarioId || !consentimento.ativo || !valeAinda() ||
          !(await intencaoPushVigente(intencao))) return 'inativa';
      if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return 'bloqueada';
      const token = tokenStorage.get();

      // A assinatura pode ter sido perdida pelo navegador. Nova geração invalida
      // mensagens atrasadas antes de criar outro endpoint para esta conta.
      await suspenderApresentacao(false, intencao);
      const estado = await prepararEstadoPush(intencao);
      if (!estado || !valeAinda()) throw new Error('Não foi possível preparar a recuperação dos alertas.');
      const { publicKey } = await comLimite(sinal, (s) => notificacoesPushApi.chavePublica(s));
      if (!valeAinda()) throw new Error('A sessão mudou durante a recuperação dos alertas.');
      const assinatura = await criarAssinatura(publicKey, true);
      const dados = dadosDaAssinatura(assinatura);
      let vinculoConfirmado: string | undefined;
      const compensarAssinaturaObsoleta = async () => {
        if (!valeAinda()) return;
        await encerrarAssinatura(assinatura).catch(() => false);
        await cancelarVinculoConfirmado(dados.endpoint, token, vinculoConfirmado);
      };
      try {
        const antesDoRegistro = await assinaturaDoAparelho();
        if (!valeAinda()) throw new Error('A sessão mudou durante a recuperação dos alertas.');
        if (!mesmaAssinatura(antesDoRegistro, dados)) {
          await suspenderApresentacao(false, intencao);
          reconciliarDepois = true;
          return 'verificando';
        }
        const autorizacao = await lerConsentimentoPush();
        if (!autorizacao?.ativo || autorizacao.usuarioId !== usuarioId || !(await intencaoPushVigente(intencao))) return 'inativa';
        if (!valeAinda()) throw new Error('A sessão mudou durante a recuperação dos alertas.');
        if (!(await intencaoPushVigente(intencao))) return 'inativa';
        await comLimite(sinal, (s) => notificacoesPushApi.assinar(dados, s, null));
        if (!valeAinda()) throw new Error('A sessão mudou durante a recuperação dos alertas.');
        const { ativa, vinculo, chavesCorrespondem } = await comLimite(sinal, (s) => notificacoesPushApi.situacao(dados.endpoint, s, dados.keys));
        if (ativa && typeof chavesCorrespondem === 'boolean') vinculoConfirmado = vinculo;
        if (!valeAinda() || !ativa || !vinculo || chavesCorrespondem === false) throw new Error('O servidor não confirmou a assinatura recuperada.');
        if (chavesCorrespondem !== true) throw new Error(ERRO_API_PUSH_DESATUALIZADA);
        const depoisDaConsulta = await assinaturaDoAparelho();
        if (!valeAinda()) throw new Error('A sessão mudou durante a recuperação dos alertas.');
        if (!mesmaAssinatura(depoisDaConsulta, dados)) {
          await suspenderApresentacao(false, intencao);
          reconciliarDepois = true;
          return 'verificando';
        }
        if (!(await intencaoPushVigente(intencao))) {
          await compensarAssinaturaObsoleta();
          return 'inativa';
        }
        const registrada = await registrarVinculo(usuarioId!, estado.geracao, vinculo, sinal, intencao);
        if (!registrada && !(await intencaoPushVigente(intencao))) {
          await compensarAssinaturaObsoleta();
          return 'inativa';
        }
        if (!registrada) {
          throw new Error('Não foi possível confirmar o vínculo local dos alertas.');
        }
        return 'ativa';
      } catch (erro) {
        // A resposta do subscribe pode se perder. Sem prova da geração, nunca cancelar por endpoint.
        if (valeAinda() && !(await intencaoPushVigente(intencao))) await compensarAssinaturaObsoleta();
        if (valeAinda()) {
          await suspenderApresentacao(false, intencao);
        }
        throw erro;
      }
    };

    const suspenderAssinaturaAtual = async (assinatura: PushSubscription, intencao: IdentidadeIntencaoPush) => {
      await suspenderApresentacao(false, intencao);
      if (!valeAinda()) return;
      if (!(await encerrarAssinatura(assinatura).catch(() => false))) {
        throw new Error('A assinatura continua no navegador.');
      }
    };

    const conferir = async (intencao: IdentidadeIntencaoPush): Promise<StatusRecuperacaoPush> => {
      if (!valeAinda()) return 'inativa';
      if (!(await cumprirEncerramento())) throw new Error('Encerramento pendente.');
      if (!valeAinda()) return 'inativa';
      if (usuarioId === undefined) return 'inativa';
      if (!recursoAtivo('webPush')) return 'incompativel';
      if (!(await intencaoPushVigente(intencao)) || !intencao.ativo) return 'inativa';
      const consentimento = await lerConsentimentoPush();
      if (!valeAinda()) return 'inativa';
      const recusouParaEstaConta = consentimento?.ativo === false &&
        (consentimento.usuarioId === null || consentimento.usuarioId === usuarioId);
      if (recusouParaEstaConta) return 'inativa';
      const consentimentoVigente = intencao.usuarioId === usuarioId &&
        consentimento?.usuarioId === usuarioId && consentimento.ativo;
      const token = tokenStorage.get();
      let estado = consentimentoVigente ? await prepararEstadoPush(intencao) : null;
      const assinatura = await assinaturaDoAparelho();
      if (!valeAinda() || !(await intencaoPushVigente(intencao))) return 'inativa';
      if (!assinatura) {
        if (!consentimentoVigente) return 'inativa';
        if (!suportaPush()) return 'incompativel';
        return recuperarAssinatura(intencao);
      }
      const dados = dadosDaAssinatura(assinatura);
      let status = await comLimite(sinal, (s) => notificacoesPushApi.situacao(assinatura.endpoint, s, dados.keys));
      if (!valeAinda()) return 'inativa';
      if (status.ativa && status.chavesCorrespondem !== true && status.chavesCorrespondem !== false) {
        await suspenderApresentacao(false, intencao);
        throw new Error(ERRO_API_PUSH_DESATUALIZADA);
      }
      const confirmarAssinaturaAtual = async () => {
        const atual = await assinaturaDoAparelho();
        if (!valeAinda()) return false;
        if (mesmaAssinatura(atual, dados)) return true;
        await suspenderApresentacao(false, intencao);
        reconciliarDepois = true;
        return false;
      };
      if (!(await confirmarAssinaturaAtual())) return 'verificando';
      let renovouVinculo = false;
      if (status.ativa && status.chavesCorrespondem === false) {
        if (!consentimentoVigente || Notification.permission !== 'granted') {
          await suspenderAssinaturaAtual(assinatura, intencao);
          return 'inativa';
        }
        await suspenderApresentacao(false, intencao);
        estado = await prepararEstadoPush(intencao);
        const autorizacao = await lerConsentimentoPush();
        if (Notification.permission !== 'granted') return 'bloqueada';
        if (!valeAinda() || !autorizacao?.ativo || autorizacao.usuarioId !== usuarioId) return 'inativa';
        const esperado = status.vinculo;
        if (!esperado) throw new Error('O servidor não confirmou o vínculo anterior.');
        if (!(await confirmarAssinaturaAtual())) return 'verificando';
        if (!(await intencaoPushVigente(intencao))) return 'inativa';
        await comLimite(sinal, (s) => notificacoesPushApi.assinar(dados, s, esperado));
        renovouVinculo = true;
        status = await comLimite(sinal, (s) => notificacoesPushApi.situacao(dados.endpoint, s, dados.keys));
        if (!(await intencaoPushVigente(intencao))) {
          if (renovouVinculo && status.ativa && typeof status.chavesCorrespondem === 'boolean') {
            await cancelarVinculoConfirmado(dados.endpoint, token, status.vinculo);
          }
          return 'inativa';
        }
        if (!status.ativa || status.chavesCorrespondem === false) throw new Error('O servidor não confirmou as chaves atuais.');
        if (status.chavesCorrespondem !== true) throw new Error(ERRO_API_PUSH_DESATUALIZADA);
        if (!(await confirmarAssinaturaAtual())) return 'verificando';
      }
      if (status.ativa) {
        if (status.chavesCorrespondem !== true) throw new Error(ERRO_API_PUSH_DESATUALIZADA);
        // A consulta autenticada pode reconhecer assinatura anterior, mas
        // consentimento ausente não vira opt-in durante reconciliação passiva.
        if (!consentimentoVigente) return 'inativa';
        const { vinculo } = status;
        if (typeof Notification !== 'undefined' && Notification.permission !== 'granted') {
          await suspenderApresentacao(false, intencao);
          return 'bloqueada';
        }
        if (!(await intencaoPushVigente(intencao))) return 'inativa';
        const registrada = await registrarVinculo(usuarioId, estado?.geracao, vinculo, sinal, intencao);
        if (!registrada && !(await intencaoPushVigente(intencao))) {
          if (renovouVinculo) await cancelarVinculoConfirmado(dados.endpoint, token, vinculo);
          return 'inativa';
        }
        if (!registrada && navigator.locks && globalThis.indexedDB) {
          throw new Error('Não foi possível confirmar o vínculo local.');
        }
        if (!(await confirmarAssinaturaAtual())) return 'verificando';
        if (!(await confirmarAssinaturaAtual())) return 'verificando';
        return 'ativa';
      } else {
        await suspenderApresentacao(false, intencao);
        if (!valeAinda()) return 'inativa';
        let encerrada = false;
        try { encerrada = await encerrarAssinatura(assinatura); }
        catch { throw new Error('A assinatura continua no navegador.'); }
        if (!encerrada) throw new Error('A assinatura continua no navegador.');
        if (consentimentoVigente) return recuperarAssinatura(intencao);
        return 'inativa';
      }
    };

    const tentar = async (imediato = false) => {
      if (!valeAinda()) return;
      if (rodando) {
        if (imediato) reconciliarDepois = true;
        return;
      }
      if (!imediato && ultimaConferenciaLocal !== undefined &&
          Date.now() - ultimaConferenciaLocal < INTERVALO_MINIMO_REVALIDACAO_MS) return;
      clearTimeout(timer);
      rodando = true;
      let intencaoDaTentativa: IdentidadeIntencaoPush | undefined;
      try {
        const resultado = await emSequencia(async () => {
          if (!valeAinda()) return null;
          const intencao = await lerIntencaoPush();
          intencaoDaTentativa = intencao;
          if (!imediato && usuarioId !== undefined) {
            const ultima = await lerRecuperacaoPush(usuarioId);
            if (ultima?.reconciliadoEm && Date.now() - ultima.reconciliadoEm < INTERVALO_MINIMO_REVALIDACAO_MS) {
              ultimaConferenciaLocal = ultima.reconciliadoEm;
              return null;
            }
          }
          await registrarEstado('verificando', {}, intencao);
          const status = await conferir(intencao);
          if (!valeAinda()) return null;
          await registrarEstado(status, {
            reconciliado: status === 'ativa' || status === 'inativa' || status === 'bloqueada' || status === 'incompativel',
          }, intencao);
          return status;
        });
        if (!valeAinda()) return;
        if (resultado === null) return;
        ultimaConferenciaLocal = Date.now();
        tentativas = 0;
      } catch (erro) {
        if (valeAinda() && intencaoDaTentativa && await intencaoPushVigente(intencaoDaTentativa)) {
          const atraso = Math.min(ESPERA_MAXIMA_MS, ESPERA_INICIAL_MS * 2 ** tentativas);
          const transitoria = falhaTemporaria(erro);
          const interacao = requerInteracao(erro) ||
            (erro instanceof ApiError && [401, 403, 409, 422].includes(erro.status));
          await registrarEstado(transitoria ? 'aguardando-retry' : interacao ? 'requer-interacao' : 'falha', {
            tentarNovamenteEm: transitoria ? Date.now() + atraso : undefined,
          }, intencaoDaTentativa);
          if (transitoria && await intencaoPushVigente(intencaoDaTentativa)) {
            timer = setTimeout(() => void tentar(true), atraso);
            tentativas += 1;
          }
          avisarAbas('estado-recuperacao');
        }
      } finally {
        rodando = false;
        if (reconciliarDepois && valeAinda()) {
          reconciliarDepois = false;
          timer = setTimeout(() => void tentar(true), 0);
        }
      }
    };

    const aoReaparecer = () => { if (document.visibilityState === 'visible') void tentar(); };
    const aoConectar = () => void tentar();
    const aoFocar = () => void tentar();
    const aoMudarControlador = () => void tentar(true);
    const aoReceberMensagemSw = (evento: MessageEvent) => {
      if ((evento.data as { type?: unknown } | null)?.type === 'PUSH_SUBSCRIPTION_CHANGED') void tentar(true);
    };
    let permissao: PermissionStatus | undefined;
    const aoMudarPermissao = () => void tentar(true);
    if (navigator.permissions?.query) {
      void Promise.resolve()
        .then(() => navigator.permissions?.query({ name: 'notifications' } as PermissionDescriptor))
        .then((estadoPermissao) => {
          if (!ativo || !estadoPermissao) return;
          permissao = estadoPermissao;
          permissao.addEventListener('change', aoMudarPermissao);
        })
        .catch(() => undefined);
    }
    const canal = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel('fsph_push');
    if (canal) canal.onmessage = (evento) => {
      if (evento.data === 'mudou') void tentar(true);
    };
    const aoMudarPush = (evento: Event) => {
      if ((evento as CustomEvent<unknown>).detail === 'mudou' || (evento as CustomEvent<unknown>).detail === 'reconciliar') {
        void tentar(true);
      }
    };
    window.addEventListener('fsph-push-change', aoMudarPush);
    window.addEventListener('online', aoConectar);
    window.addEventListener('focus', aoFocar);
    document.addEventListener('visibilitychange', aoReaparecer);
    navigator.serviceWorker?.addEventListener?.('controllerchange', aoMudarControlador);
    navigator.serviceWorker?.addEventListener?.('message', aoReceberMensagemSw);
    void tentar(true);
    return () => {
      ativo = false;
      controleSessao.abort();
      sinalSessao.removeEventListener('abort', abortarControle);
      clearTimeout(timer);
      window.removeEventListener('online', aoConectar);
      window.removeEventListener('focus', aoFocar);
      document.removeEventListener('visibilitychange', aoReaparecer);
      navigator.serviceWorker?.removeEventListener?.('controllerchange', aoMudarControlador);
      navigator.serviceWorker?.removeEventListener?.('message', aoReceberMensagemSw);
      window.removeEventListener('fsph-push-change', aoMudarPush);
      permissao?.removeEventListener('change', aoMudarPermissao);
      canal?.close();
    };
  }, [usuarioId, versaoSessao]);
}

/**
 * Sair da conta encerra os alertas só neste aparelho. Chamar antes de limpar o token: ele é usado para
 * cancelar no servidor. A saída aguarda só a marca local. Se o navegador falhar, fica marcado e `useVinculoPush`
 * tenta de novo; se o servidor falhar, o back descarta no próximo envio (404/410).
 */
export function encerrarPushAoSair(token: string | null): Promise<void> {
  marcarEncerramento();
  const anterior = lerVinculoParaEncerramento().catch(() => null);
  const suspensao = suspenderApresentacao(true).then(() => undefined);
  emSequencia(async () => {
    await comLimite(null, () => suspensao).catch(() => undefined);
    const assinatura = await assinaturaDoAparelho();
    const vinculo = await anterior;
    await cumprirEncerramento();
    if (assinatura && token && vinculo) {
      await comLimite(null, (signal) => notificacoesPushApi.cancelar(assinatura.endpoint, { token, signal, vinculo })).catch(() => undefined);
    }
  }).catch(() => undefined);
  return suspensao;
}
