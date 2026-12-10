import {
  lerEstadoPush, lerConsentimentoPush, prepararEstadoPush, registrarVinculo, salvarConsentimentoPush,
  suspenderApresentacao,
} from '../sw/estadoPush';
import { useEffect } from 'react';
import { recursoAtivo } from '../config/recursosBackend';
import { ApiError, tokenStorage } from '../services/api/http';
import { notificacoesPushApi } from '../services/api/notificacoesPushApi';
import { cumprirEncerramento, marcarEncerramento } from '../utils/encerramentoPush';
import { comLimite, emSequencia, sinalDaSessao } from '../utils/operacoesPush';
import {
  assinaturaDoAparelho, criarAssinatura, dadosDaAssinatura, encerrarAssinatura, suportaPush,
} from '../utils/pushNavegador';

const ESPERA_INICIAL_MS = 5_000;
const ESPERA_MAXIMA_MS = 5 * 60_000;

/**
 * Mantém os alertas do aparelho só com quem está na conta: cumpre o encerramento que falhou ao sair e, ao
 * entrar, encerra a assinatura deixada por outra conta (ex.: sessão que expirou sem sair). O que não der certo
 * é tentado de novo quando a conexão volta, quando a tela reaparece ou depois de um tempo, até resolver.
 */
export function useVinculoPush(usuarioId: number | undefined) {
  useEffect(() => {

    let ativo = true;
    let rodando = false;
    let resolvido = false;
    let tentativas = 0;
    let recuperacaoTentada = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const sinal = sinalDaSessao();
    const valeAinda = () => ativo && !sinal.aborted;
    const avisarAbas = (mensagem: string) => {
      window.dispatchEvent(new CustomEvent('fsph-push-change', { detail: mensagem }));
      if (typeof BroadcastChannel === 'undefined') return;
      const canal = new BroadcastChannel('fsph_push');
      canal.postMessage(mensagem);
      canal.close();
    };

    const recuperarAssinatura = async () => {
      recuperacaoTentada = true;
      if (!suportaPush()) return;
      const consentimento = await lerConsentimentoPush();
      if (!consentimento || consentimento.usuarioId !== usuarioId || !consentimento.ativo || !valeAinda()) return;
      if (typeof Notification === 'undefined' || Notification.permission !== 'granted') {
        await salvarConsentimentoPush(usuarioId!, false);
        avisarAbas('mudou');
        return;
      }

      // A assinatura pode ter sido perdida pelo navegador. Nova geração invalida
      // mensagens atrasadas antes de criar outro endpoint para esta conta.
      await suspenderApresentacao(false);
      const estado = await prepararEstadoPush();
      if (!estado || !valeAinda()) throw new Error('Não foi possível preparar a recuperação dos alertas.');
      const { publicKey } = await comLimite(sinal, (s) => notificacoesPushApi.chavePublica(s));
      const assinatura = await criarAssinatura(publicKey, true);
      const token = tokenStorage.get();
      try {
        const dados = dadosDaAssinatura(assinatura);
        if (!valeAinda()) throw new Error('A sessão mudou durante a recuperação dos alertas.');
        await comLimite(sinal, (s) => notificacoesPushApi.assinar(dados, s));
        const { ativa, vinculo } = await comLimite(sinal, (s) => notificacoesPushApi.situacao(assinatura.endpoint, s));
        if (!valeAinda() || !ativa || !vinculo) throw new Error('O servidor não confirmou a assinatura recuperada.');
        if (!(await registrarVinculo(estado.geracao, vinculo, sinal))) {
          throw new Error('Não foi possível confirmar o vínculo local dos alertas.');
        }
        if (!(await salvarConsentimentoPush(usuarioId!, true, estado.geracao, sinal)) && navigator.locks && globalThis.indexedDB) {
          throw new Error('Não foi possível salvar a autorização dos alertas neste aparelho.');
        }
        avisarAbas('mudou');
      } catch (erro) {
        const recusada = erro instanceof ApiError && erro.status >= 400 && erro.status < 500;
        if (token && !recusada) {
          await comLimite(null, (s) => notificacoesPushApi.cancelar(assinatura.endpoint, { token, signal: s })).catch(() => undefined);
        }
        await suspenderApresentacao(false);
        await encerrarAssinatura(assinatura.endpoint).catch(() => false);
        throw erro;
      }
    };

    const suspenderAssinaturaAtual = async (endpoint: string) => {
      await suspenderApresentacao(false);
      const [servidor, aparelho] = await Promise.allSettled([
        comLimite(sinal, (s) => notificacoesPushApi.cancelar(endpoint, { signal: s })),
        encerrarAssinatura(endpoint),
      ]);
      if (aparelho.status === 'rejected' || !aparelho.value) {
        if (servidor.status === 'rejected') throw servidor.reason;
      }
    };

    const conferir = async () => {
      if (!valeAinda()) return;
      if (!(await cumprirEncerramento())) throw new Error('Encerramento pendente.');
      if (usuarioId === undefined || !recursoAtivo('webPush')) return;
      const estado = await prepararEstadoPush();
      const assinatura = await assinaturaDoAparelho();
      const consentimento = await lerConsentimentoPush();
      const desativada = consentimento?.ativo === false &&
        (consentimento.usuarioId === null || consentimento.usuarioId === usuarioId);
      if (desativada) {
        if (assinatura) await suspenderAssinaturaAtual(assinatura.endpoint);
        return;
      }
      if (!assinatura) {
        if (consentimento?.usuarioId === usuarioId && consentimento.ativo) await recuperarAssinatura();
        return;
      }
      const { ativa, vinculo } = await comLimite(sinal, (s) => notificacoesPushApi.situacao(assinatura.endpoint, s));
      if (!valeAinda()) return;
      if (ativa) {
        if (!(await registrarVinculo(estado?.geracao, vinculo, sinal)) && navigator.locks && globalThis.indexedDB) {
          throw new Error('Não foi possível confirmar o vínculo local.');
        }
        if (Notification.permission === 'granted' && !(await salvarConsentimentoPush(usuarioId, true, estado?.geracao, sinal)) &&
            navigator.locks && globalThis.indexedDB) {
          throw new Error('Não foi possível salvar a autorização dos alertas neste aparelho.');
        }
      } else {
        await comLimite(null, () => suspenderApresentacao(false)).catch(() => undefined);
        if (!(await encerrarAssinatura(assinatura.endpoint))) throw new Error('A assinatura continua no navegador.');
        if (consentimento?.usuarioId === usuarioId && consentimento.ativo) await recuperarAssinatura();
      }
    };

    const tentar = async () => {
      if (rodando || resolvido || !ativo) return;
      rodando = true;
      recuperacaoTentada = false;
      clearTimeout(timer);
      try {
        // Na fila: no meio de uma ativação, a assinatura ainda não está no servidor e pareceria de outra conta
        await emSequencia(conferir);
        resolvido = true;
        tentativas = 0;
      } catch {
        if (valeAinda()) {
          if (recuperacaoTentada) avisarAbas('recuperacao-falhou');
          timer = setTimeout(() => void tentar(), Math.min(ESPERA_MAXIMA_MS, ESPERA_INICIAL_MS * 2 ** tentativas));
          tentativas += 1;
        }
      } finally {
        rodando = false;
      }
    };

    const revalidar = async () => {
      if (resolvido && usuarioId !== undefined && recursoAtivo('webPush') && navigator.locks && globalThis.indexedDB) {
        const [estado, assinatura] = await Promise.all([lerEstadoPush(), assinaturaDoAparelho().catch(() => null)]);
        if (!valeAinda()) return;
        if (!estado?.vinculo || !assinatura) resolvido = false;
      }
      void tentar();
    };
    const aoReaparecer = () => {
      if (document.visibilityState === 'visible') void revalidar();
    };
    const aoConectar = () => void revalidar();
    const aoFocar = () => void revalidar();
    const aoMudarControlador = () => void revalidar();
    const aoReceberMensagemSw = (evento: MessageEvent) => {
      if ((evento.data as { type?: unknown } | null)?.type === 'PUSH_SUBSCRIPTION_CHANGED') void revalidar();
    };
    let permissao: PermissionStatus | undefined;
    const aoMudarPermissao = () => void revalidar();
    if (navigator.permissions?.query) {
      void navigator.permissions.query({ name: 'notifications' } as PermissionDescriptor)
        .then((estadoPermissao) => {
          if (!ativo) return;
          permissao = estadoPermissao;
          permissao.addEventListener('change', aoMudarPermissao);
        })
        .catch(() => undefined);
    }
    const canal = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel('fsph_push');
    if (canal) canal.onmessage = () => void revalidar();
    window.addEventListener('online', aoConectar);
    window.addEventListener('focus', aoFocar);
    document.addEventListener('visibilitychange', aoReaparecer);
    navigator.serviceWorker?.addEventListener?.('controllerchange', aoMudarControlador);
    navigator.serviceWorker?.addEventListener?.('message', aoReceberMensagemSw);
    void tentar();
    return () => {
      ativo = false;
      clearTimeout(timer);
      window.removeEventListener('online', aoConectar);
      window.removeEventListener('focus', aoFocar);
      document.removeEventListener('visibilitychange', aoReaparecer);
      navigator.serviceWorker?.removeEventListener?.('controllerchange', aoMudarControlador);
      navigator.serviceWorker?.removeEventListener?.('message', aoReceberMensagemSw);
      permissao?.removeEventListener('change', aoMudarPermissao);
      canal?.close();
    };
  }, [usuarioId]);
}

/**
 * Sair da conta encerra os alertas só neste aparelho. Chamar antes de limpar o token: ele é usado para
 * cancelar no servidor. A saída aguarda só a marca local. Se o navegador falhar, fica marcado e `useVinculoPush`
 * tenta de novo; se o servidor falhar, o back descarta no próximo envio (404/410).
 */
export function encerrarPushAoSair(token: string | null): Promise<void> {
  marcarEncerramento();
  const suspensao = suspenderApresentacao(true);
  emSequencia(async () => {
    await comLimite(null, () => suspensao).catch(() => undefined);
    const assinatura = await assinaturaDoAparelho();
    if (assinatura && token) {
      const { endpoint } = assinatura;
      comLimite(null, (signal) => notificacoesPushApi.cancelar(endpoint, { token, signal })).catch(() => undefined);
    }
    await cumprirEncerramento();
  }).catch(() => undefined);
  return suspensao;
}

