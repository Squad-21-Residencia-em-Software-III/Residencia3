/// <reference lib="webworker" />
/// <reference types="vite/client" />

import { CacheableResponsePlugin } from 'workbox-cacheable-response';
import { ExpirationPlugin } from 'workbox-expiration';
import { cleanupOutdatedCaches, createHandlerBoundToURL, precacheAndRoute } from 'workbox-precaching';
import type { PrecacheEntry } from 'workbox-precaching';
import { NavigationRoute, registerRoute } from 'workbox-routing';
import { CacheFirst, NetworkOnly, StaleWhileRevalidate } from 'workbox-strategies';
import {
  CACHE_MAPA_ESTILOS,
  CACHE_MAPA_RECURSOS,
  ORCAMENTO_CACHE_MAPAS,
  ehRequisicaoEstiloMapa,
  ehRequisicaoRecursoMapa,
} from './sw/cacheMapasSw';
import {
  extrairPayloadPush,
  atrasoRetryAfter,
  interpretarDisponibilidadePush,
  lerReferenciaPush,
  processarPushComDisponibilidade,
  tratarCliqueNotificacao,
  tratarEventoPush,
  tratarMensagemSw,
} from './sw/logicaPushSw';
import { comTravaDeApresentacao, lerEstadoPush, registrarRecebimento, resetarBadgePush } from './sw/estadoPush';
import { limparAppBadge } from './utils/appBadging';
import { interpretarSuspensao, suspenderBarreira } from './sw/barreiraPush';

declare let self: ServiceWorkerGlobalScope & {
  __WB_MANIFEST: Array<PrecacheEntry | string>;
};

// Limpa caches legados da fase generateSW sem quebrar PWAs já instalados.
cleanupOutdatedCaches();
precacheAndRoute(self.__WB_MANIFEST);

// App Shell SPA para navegação, excluindo explicitamente qualquer rota `/api/*`.
registerRoute(
  new NavigationRoute(createHandlerBoundToURL('/index.html'), {
    denylist: [/^\/api\//],
  }),
);

// Segurança / LGPD: nunca armazenar respostas autenticadas da API em cache.
registerRoute(({ url }) => url.pathname.startsWith('/api/'), new NetworkOnly());
registerRoute(
  ({ url, sameOrigin }) => sameOrigin && url.pathname.startsWith('/api/solicitacoes-svo/externas/'),
  new NetworkOnly(),
  'POST',
);

// Fontes Google (mesma política de cache da Fase 1).
registerRoute(
  ({ url }) => url.origin === 'https://fonts.googleapis.com',
  new CacheFirst({
    cacheName: 'google-fonts-stylesheets',
    plugins: [
      new ExpirationPlugin({ maxEntries: 10, maxAgeSeconds: 60 * 60 * 24 * 365 }),
      new CacheableResponsePlugin({ statuses: [0, 200] }),
    ],
  }),
);

registerRoute(
  ({ url }) => url.origin === 'https://fonts.gstatic.com',
  new CacheFirst({
    cacheName: 'google-fonts-webfonts',
    plugins: [
      new ExpirationPlugin({ maxEntries: 30, maxAgeSeconds: 60 * 60 * 24 * 365 }),
      new CacheableResponsePlugin({ statuses: [0, 200] }),
    ],
  }),
);

// Cartografia gratuita OpenFreeMap (orçamento conjunto de 250 entradas / 7 dias).
// Nunca inclui `/api/*` nem origens de terceiros fora de `https://tiles.openfreemap.org`.
registerRoute(
  ({ url, request }) => ehRequisicaoEstiloMapa(url, request.method),
  new StaleWhileRevalidate({
    cacheName: CACHE_MAPA_ESTILOS,
    plugins: [
      new ExpirationPlugin({
        maxEntries: ORCAMENTO_CACHE_MAPAS.maxEntradasEstilo,
        maxAgeSeconds: ORCAMENTO_CACHE_MAPAS.maxIdadeSegundos,
        purgeOnQuotaError: ORCAMENTO_CACHE_MAPAS.limparAoExcederCota,
      }),
      new CacheableResponsePlugin({ statuses: [0, 200] }),
    ],
  }),
);

registerRoute(
  ({ url, request }) => ehRequisicaoRecursoMapa(url, request.method),
  new CacheFirst({
    cacheName: CACHE_MAPA_RECURSOS,
    plugins: [
      new ExpirationPlugin({
        maxEntries: ORCAMENTO_CACHE_MAPAS.maxEntradasRecursos,
        maxAgeSeconds: ORCAMENTO_CACHE_MAPAS.maxIdadeSegundos,
        purgeOnQuotaError: ORCAMENTO_CACHE_MAPAS.limparAoExcederCota,
      }),
      new CacheableResponsePlugin({ statuses: [0, 200] }),
    ],
  }),
);


// O cliente Workbox só pede esta transição após confirmação explícita.
self.addEventListener('message', (event) => {
  const cliente = event.source;
  if (!cliente || !('url' in cliente) || new URL(cliente.url).origin !== self.location.origin) return;
  const suspensao = interpretarSuspensao(event.data);
  if (suspensao) {
    // A própria aba pode fechar antes da gravação. O SW mantém sua própria
    // barreira em memória e tenta persistir o mesmo pedido, sem depender dela.
    event.waitUntil((async () => {
      await suspenderBarreira(suspensao, true);
      await comTravaDeApresentacao(async () => {
        const atual = await lerEstadoPush();
        if (!atual?.vinculo || atual.encerramento) await limparApresentacao();
      });
    })().catch(() => undefined));
    return;
  }
  tratarMensagemSw(event.data, () => event.waitUntil(self.skipWaiting()));
});

self.addEventListener('pushsubscriptionchange', (event) => {
  event.waitUntil((async () => {
    const abas = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const aba of abas) {
      try {
        if (new URL(aba.url).origin === self.location.origin) {
          aba.postMessage({ type: 'PUSH_SUBSCRIPTION_CHANGED' });
        }
      } catch { /* A reconciliação ao abrir/retomar a aplicação continua disponível. */ }
    }
  })().catch(() => undefined));
});

const flagPushNoBuild = import.meta.env.VITE_WEB_PUSH_ATIVO;
const PUSH_NO_BUILD =
  flagPushNoBuild === undefined || flagPushNoBuild === '' ? true : flagPushNoBuild === 'true';

async function limparApresentacao() {
  await limparAppBadge();
  (await self.registration.getNotifications()).forEach((aviso) => aviso.close());
  await resetarBadgePush();
}

self.addEventListener('activate', (event) => {
  if (!PUSH_NO_BUILD) event.waitUntil(comTravaDeApresentacao(limparApresentacao));
});

async function pushDisponivel(timeoutMs: number): Promise<{ status: 'ativo' | 'desativado' | 'desconhecido'; tentarNovamenteEmMs?: number }> {
  if (!PUSH_NO_BUILD) return { status: interpretarDisponibilidadePush(false) };
  try {
    const api = import.meta.env.VITE_API_URL ?? '/api';
    const resposta = await fetch(new URL(api + '/notificacoes/push-disponivel', self.location.origin), {
      cache: 'no-store', credentials: 'omit', signal: AbortSignal.timeout(timeoutMs),
    });
    if (resposta.status === 429) {
      return { status: 'desconhecido', tentarNovamenteEmMs: atrasoRetryAfter(resposta.headers.get('Retry-After')) };
    }
    if (!resposta.ok) return { status: interpretarDisponibilidadePush(true, { ok: false }) };
    return { status: interpretarDisponibilidadePush(true, { ok: true, corpo: await resposta.json() }) };
  } catch {
    return { status: interpretarDisponibilidadePush(true) };
  }
}

self.addEventListener('push', (event) => {
  const payload = extrairPayloadPush(event.data?.text());
  event.waitUntil((async () => {
    if (!payload.vinculo) return;
    await processarPushComDisponibilidade(pushDisponivel, async () => comTravaDeApresentacao(async () => {
      const atual = await lerEstadoPush();
      if (!atual || atual.encerramento || atual.vinculo !== payload.vinculo) return;
      const id = payload.notificacao_id;
      if (id !== null && atual.recentes.includes(id)) return;
      const nav = self.navigator as WorkerNavigator & { setAppBadge?: () => Promise<void> };
      const vinculoContinua = async () => {
        const novo = await lerEstadoPush();
        return novo?.geracao === atual.geracao && novo.vinculo === atual.vinculo && !novo.encerramento;
      };
      await tratarEventoPush(payload, {
        origem: self.location.origin,
        listarJanelas: () => self.clients.matchAll({ type: 'window', includeUncontrolled: true }),
        confirmarToast: async (janela, mensagem) => {
          if (!(await vinculoContinua())) return false;
          return new Promise((resolve) => {
          const canal = new MessageChannel();
          const concluir = (recebido: boolean) => {
            clearTimeout(limite);
            canal.port1.close();
            resolve(recebido);
          };
          const limite = setTimeout(() => concluir(false), 1_000);
          canal.port1.onmessage = (evento) => concluir(evento.data === true);
          try {
            janela.postMessage(mensagem, { transfer: [canal.port2] });
          } catch {
            concluir(false);
          }
          });
        },
        exibirNotificacao: async (titulo, opcoes) => {
          if (await vinculoContinua()) await self.registration.showNotification(titulo, opcoes);
        },
        definirBadgeGenerico: typeof nav.setAppBadge === 'function'
          ? async () => { if (await vinculoContinua()) await nav.setAppBadge!(); }
          : undefined,
      });
      if (id !== null) await registrarRecebimento(atual.geracao, id);
    }).then(() => undefined), async () => {
      await comTravaDeApresentacao(limparApresentacao);
    });
  })());
});

self.addEventListener('notificationclick', (event) => {
  event.waitUntil((async () => {
    const referencia = lerReferenciaPush(event.notification.data);
    const atual = await lerEstadoPush();
    if (referencia && (!atual || atual.encerramento || atual.vinculo !== referencia.vinculo)) {
      event.notification.close();
      return;
    }
    await tratarCliqueNotificacao(referencia, {
      origem: self.location.origin,
      fecharNotificacao: () => event.notification.close(),
      listarJanelas: () => self.clients.matchAll({ type: 'window', includeUncontrolled: true }),
      abrirJanela: (url) => self.clients.openWindow(url),
    });
  })());
});
