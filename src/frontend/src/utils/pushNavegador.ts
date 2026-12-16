import type { AssinaturaPush } from '../services/api/notificacoesPushApi';

const ESPERA_SERVICE_WORKER_MS = 8000;

/**
 * Pode ligar os alertas. No iPhone/iPad fora do aplicativo instalado, `PushManager` e `Notification` nem
 * existem. Sem Web Locks (navegadores antigos), duas abas não teriam proteção uma da outra.
 */
export function suportaPush(): boolean {
  return 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window && 'locks' in navigator;
}

/** `ready` nunca responde quando não há service worker (ex.: desenvolvimento), por isso o limite. */
async function registroPronto(): Promise<ServiceWorkerRegistration> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limite = new Promise<never>((_, rejeitar) => {
    timer = setTimeout(
      () => rejeitar(new Error('O aplicativo ainda está sendo preparado. Recarregue a página e tente de novo.')),
      ESPERA_SERVICE_WORKER_MS,
    );
  });
  try {
    return await Promise.race([navigator.serviceWorker.ready, limite]);
  } finally {
    clearTimeout(timer);
  }
}

export async function assinaturaDoAparelho(): Promise<PushSubscription | null> {
  // Sem exigir Web Locks: serve também para encerrar o que já exista
  if (!('serviceWorker' in navigator)) return null;
  const registro = await navigator.serviceWorker.getRegistration();
  return (await registro?.pushManager?.getSubscription()) ?? null;
}

/** Chave VAPID pública (base64url) no formato que o navegador pede. */
export function chaveEmBytes(chave: string): Uint8Array<ArrayBuffer> {
  const base64 = chave.replace(/-/g, '+').replace(/_/g, '/');
  const texto = atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, '='));
  return Uint8Array.from(texto, (caractere) => caractere.charCodeAt(0));
}

/** Por padrão encerra a assinatura anterior; a recuperação só reutiliza após consentimento local da conta. */
export async function criarAssinatura(chavePublica: string, reutilizarSeExistir = false): Promise<PushSubscription> {
  const { pushManager } = await registroPronto();
  const anterior = await pushManager.getSubscription();
  if (anterior && reutilizarSeExistir) return anterior;
  if (anterior && !(await encerrarAssinatura(anterior))) {
    throw new Error('Não foi possível encerrar a assinatura anterior deste aparelho. Tente de novo.');
  }
  return pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: chaveEmBytes(chavePublica) });
}

/**
 * Encerra no navegador só a assinatura informada: em alguns navegadores, um objeto antigo encerraria a nova.
 * Responde se ela deixou de valer, porque `unsubscribe()` pode responder `false` sem dar erro.
 */
export async function encerrarAssinatura(esperada: PushSubscription | string): Promise<boolean> {
  const atual = await assinaturaDoAparelho();
  const corresponde = (assinatura: PushSubscription | null) =>
    typeof esperada === 'string' ? assinatura?.endpoint === esperada : mesmaAssinatura(assinatura, esperada);
  if (!atual || !corresponde(atual)) return true;
  if (await atual.unsubscribe()) return true;
  return !corresponde(await assinaturaDoAparelho());
}

export function mesmaAssinatura(atual: PushSubscription | null, esperada: PushSubscription | AssinaturaPush): boolean {
  if (!atual || atual.endpoint !== esperada.endpoint) return false;
  const chaves = atual.toJSON?.().keys;
  const anteriores = 'keys' in esperada ? esperada.keys : esperada.toJSON?.().keys;
  return chaves?.p256dh === anteriores?.p256dh && chaves?.auth === anteriores?.auth;
}

export function dadosDaAssinatura(assinatura: PushSubscription): AssinaturaPush {
  const { endpoint, keys } = assinatura.toJSON();
  if (!endpoint || !keys?.p256dh || !keys.auth) {
    throw new Error('O navegador não concluiu a ativação dos alertas. Tente de novo.');
  }
  return { endpoint, keys: { p256dh: keys.p256dh, auth: keys.auth } };
}
