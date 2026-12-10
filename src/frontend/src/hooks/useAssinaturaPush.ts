import {
  lerConsentimentoPush, lerRecuperacaoPush, prepararEstadoPush, registrarRecuperacaoPush,
  registrarVinculo, salvarConsentimentoPush, suspenderApresentacao,
} from '../sw/estadoPush';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, mensagemDeErro, tokenStorage } from '../services/api/http';
import { notificacoesPushApi } from '../services/api/notificacoesPushApi';
import { cumprirEncerramento } from '../utils/encerramentoPush';
import { comLimite, emSequencia, sinalDaSessao } from '../utils/operacoesPush';
import {
  assinaturaDoAparelho,
  criarAssinatura,
  dadosDaAssinatura,
  encerrarAssinatura,
  suportaPush,
} from '../utils/pushNavegador';
import type { EstadoPermissao } from './usePermissoesDispositivo';

const CANAL_PUSH = 'fsph_push';
const ERRO_RECUPERACAO = 'A assinatura deste aparelho foi perdida. Toque em “Ligar alertas” para autorizar uma nova assinatura.';

function avisarAbasPush(mensagem: 'mudou' | 'estado-recuperacao') {
  window.dispatchEvent(new CustomEvent('fsph-push-change', { detail: mensagem }));
  if (typeof BroadcastChannel === 'undefined') return;
  const canal = new BroadcastChannel(CANAL_PUSH);
  canal.postMessage(mensagem);
  canal.close();
}

export type SituacaoPush = 'verificando' | 'indisponivel' | 'bloqueada' | 'inativa' | 'ativa' | 'falha';

interface OpcoesAssinaturaPush {
  usuarioId: number | undefined;
  versaoSessao?: number;
  online: boolean;
  permissao: EstadoPermissao;
  /** Precisa ser chamada direto do toque: alguns navegadores recusam o pedido depois de uma espera. */
  solicitarPermissao: () => Promise<EstadoPermissao>;
}

/** Desfaz a ativação que não terminou. O servidor pode ter registrado mesmo sem a resposta ter chegado. */
async function desfazerAtivacao(
  endpoint: string, token: string | null, erro: unknown,
) {
  const recusada = erro instanceof ApiError && erro.status >= 400 && erro.status < 500;
  if (token && !recusada) {
    // Compensa o próprio endpoint com o token capturado no começo da ação.
    // Não consulta nem altera o token da sessão que estiver ativa agora.
    void comLimite(null, (signal) => notificacoesPushApi.cancelar(endpoint, { token, signal })).catch(() => undefined);
  }
  // A limpeza local é segura mesmo após a sessão mudar: só remove o endpoint
  // criado por esta ação e encerrarAssinatura confere o endpoint atual.
  await encerrarAssinatura(endpoint).catch(() => false);
}

/** O que ficou marcado ao sair de uma conta vem antes de conferir ou ligar. */
async function cumprirEncerramentoAnterior() {
  if (!(await cumprirEncerramento())) {
    throw new Error('Não foi possível encerrar os alertas anteriores deste aparelho. Tente de novo.');
  }
}

/** Alertas neste aparelho: confere, liga e desliga a assinatura do usuário logado. */
export function useAssinaturaPush({ usuarioId, versaoSessao = 0, online, permissao, solicitarPermissao }: OpcoesAssinaturaPush) {
  const [situacao, setSituacao] = useState<SituacaoPush>('verificando');
  const [ocupado, setOcupado] = useState(false);
  const [erroConferencia, setErroConferencia] = useState<string | null>(null);
  const [erroAcao, setErroAcao] = useState<string | null>(null);
  const emAndamento = useRef<{ usuarioId: number | undefined; versaoSessao: number } | null>(null);
  const ultimaVerificacao = useRef(0);
  const usuarioAtual = useRef(usuarioId);
  const versaoSessaoAtual = useRef(versaoSessao);
  const geracaoAcao = useRef(0);
  const controleAtual = useRef<AbortController | null>(null);
  const revalidarDepois = useRef(false);
  const canal = useRef<BroadcastChannel | null>(null);
  const verificarAtual = useRef<() => Promise<void>>(async () => undefined);
  const sincronizarAtual = useRef<() => Promise<void>>(async () => undefined);
  usuarioAtual.current = usuarioId;
  versaoSessaoAtual.current = versaoSessao;

  const verificar = useCallback(async () => {
    const andamentoAtual = emAndamento.current;
    if (andamentoAtual && andamentoAtual.usuarioId === usuarioId && andamentoAtual.versaoSessao === versaoSessao) {
      revalidarDepois.current = true;
      return;
    }
    const verificacao = ++ultimaVerificacao.current;
    const contextoVerificacao = { usuarioId, versaoSessao };
    emAndamento.current = contextoVerificacao;
    const sinalSessao = sinalDaSessao();
    const controle = new AbortController();
    const abortar = () => controle.abort();
    if (sinalSessao.aborted) abortar();
    else sinalSessao.addEventListener('abort', abortar, { once: true });
    controleAtual.current?.abort();
    controleAtual.current = controle;
    const sinal = controle.signal;
    const liberarControle = () => {
      sinalSessao.removeEventListener('abort', abortar);
      if (controleAtual.current === controle) controleAtual.current = null;
    };
    const mesmaSessao = () => verificacao === ultimaVerificacao.current && !sinal.aborted &&
      usuarioAtual.current === usuarioId && versaoSessaoAtual.current === versaoSessao;
    const concluir = (nova: SituacaoPush, mensagem: string | null = null) => {
      if (!mesmaSessao()) return;
      setSituacao(nova);
      setErroConferencia(mensagem);
    };
    const finalizarVerificacao = () => {
      if (emAndamento.current === contextoVerificacao) emAndamento.current = null;
      liberarControle();
      if (revalidarDepois.current) {
        revalidarDepois.current = false;
        queueMicrotask(() => void verificarAtual.current());
      }
    };

    if (!suportaPush()) {
      concluir('indisponivel');
      finalizarVerificacao();
      return;
    }
    if (permissao === 'denied') {
      concluir('bloqueada');
      finalizarVerificacao();
      return;
    }
    if (permissao !== 'granted') {
      concluir('inativa');
      finalizarVerificacao();
      return;
    }
    try {
      await emSequencia(async () => {
        if (!mesmaSessao()) return;
        await cumprirEncerramentoAnterior();
        if (!mesmaSessao()) return;
        if (usuarioId === undefined) return concluir('inativa');
        const consentimento = await lerConsentimentoPush();
        if (!mesmaSessao()) return;
        const desativado = consentimento?.ativo === false &&
          (consentimento.usuarioId === null || consentimento.usuarioId === usuarioId);
        if (desativado) return concluir('inativa');
        if (consentimento?.ativo && consentimento.usuarioId !== usuarioId) {
          await suspenderApresentacao(false);
          if (mesmaSessao()) return concluir('inativa');
          return;
        }
        const recuperacao = usuarioId === undefined ? null : await lerRecuperacaoPush(usuarioId);
        if (!mesmaSessao()) return;
        if ((recuperacao?.status === 'verificando' || recuperacao?.status === 'recuperando') &&
            Date.now() - recuperacao.atualizadoEm < 30_000) return concluir('verificando');
        const assinatura = await assinaturaDoAparelho();
        if (!mesmaSessao()) return;
        if (!assinatura) {
          if (consentimento?.usuarioId === usuarioId && consentimento.ativo) {
            const recuperacao = await lerRecuperacaoPush(usuarioId);
            if (!mesmaSessao()) return;
            if (recuperacao?.status === 'recuperando' && Date.now() - recuperacao.atualizadoEm < 30_000) {
              return concluir('verificando');
            }
            if (recuperacao?.status === 'verificando' || recuperacao?.status === 'recuperando') {
              return concluir('inativa', 'A tentativa automática foi interrompida. Toque em “Ligar alertas” para tentar novamente.');
            }
            return concluir('inativa', recuperacao?.status === 'requer-interacao'
              ? ERRO_RECUPERACAO
              : 'A assinatura ainda não foi recuperada. Você pode aguardar a nova tentativa ou tocar em “Ligar alertas”.');
          }
          return concluir('inativa');
        }
        const estado = await prepararEstadoPush();
        if (!mesmaSessao()) return;
        const { ativa, vinculo } = await comLimite(sinal, (s) => notificacoesPushApi.situacao(assinatura.endpoint, s));
        if (!mesmaSessao()) return;
        if (ativa && !(await registrarVinculo(estado?.geracao, vinculo, sinal))) {
          throw new Error('Não foi possível confirmar o vínculo local dos alertas.');
        }
        if (ativa && !(await salvarConsentimentoPush(usuarioId, true, estado?.geracao, sinal)) && navigator.locks && globalThis.indexedDB) {
          throw new Error('Não foi possível salvar a autorização dos alertas neste aparelho.');
        }
        if (ativa) await registrarRecuperacaoPush(usuarioId, 'ativa', { sinal, reconciliado: true });
        concluir(ativa ? 'ativa' : 'inativa');
      });
    } catch (e) {
      concluir('falha', mensagemDeErro(e));
    } finally {
      finalizarVerificacao();
    }
  }, [permissao, usuarioId, versaoSessao]);
  const sincronizarRecuperacao = useCallback(async () => {
    if (usuarioId === undefined) return;
    if (emAndamento.current !== null) {
      revalidarDepois.current = true;
      return;
    }
    const sinal = sinalDaSessao();
    const dono = { usuarioId, versaoSessao };
    const estado = await lerRecuperacaoPush(usuarioId).catch(() => null);
    if (sinal.aborted || usuarioAtual.current !== dono.usuarioId || versaoSessaoAtual.current !== dono.versaoSessao ||
        emAndamento.current !== null) return;
    if (!estado) return;
    if (estado.status === 'ativa') {
      setSituacao('ativa');
      setErroConferencia(null);
    } else if (estado.status === 'bloqueada') {
      setSituacao('bloqueada');
      setErroConferencia(null);
    } else if (estado.status === 'incompativel') {
      setSituacao('indisponivel');
      setErroConferencia(null);
    } else if (estado.status === 'verificando' || estado.status === 'recuperando') {
      if (Date.now() - estado.atualizadoEm < 30_000) {
        setSituacao('verificando');
        setErroConferencia(null);
      } else {
        setSituacao('inativa');
        setErroConferencia('A tentativa automática foi interrompida. Toque em “Ligar alertas” para tentar novamente.');
      }
    } else if (estado.status === 'requer-interacao' || estado.status === 'aguardando-retry' || estado.status === 'falha') {
      setSituacao('inativa');
      setErroConferencia(estado.status === 'requer-interacao'
        ? ERRO_RECUPERACAO
        : 'A assinatura ainda não foi recuperada. Você pode aguardar a nova tentativa ou tocar em “Ligar alertas”.');
    } else {
      setSituacao('inativa');
      setErroConferencia(null);
    }
  }, [usuarioId, versaoSessao]);
  useEffect(() => {
    verificarAtual.current = verificar;
  }, [verificar]);
  useEffect(() => {
    sincronizarAtual.current = sincronizarRecuperacao;
  }, [sincronizarRecuperacao]);

  // Outra conta no mesmo aparelho: o que está na tela era da conta anterior
  useEffect(() => {
    ultimaVerificacao.current += 1;
    geracaoAcao.current += 1;
    emAndamento.current = null;
    setSituacao('verificando');
    setOcupado(false);
    setErroConferencia(null);
    setErroAcao(null);
    return () => {
      // Fechar a tela não encerra uma ação válida da sessão atual. Troca de
      // conta/versão, por outro lado, invalida e aborta imediatamente.
      if (usuarioAtual.current !== usuarioId || versaoSessaoAtual.current !== versaoSessao) {
        ultimaVerificacao.current += 1;
        controleAtual.current?.abort();
      }
    };
  }, [usuarioId, versaoSessao]);

  useEffect(() => {
    if (online) void verificar();
  }, [usuarioId, online, verificar]);

  // Ligou ou desligou em outra aba: esta acompanha
  useEffect(() => {
    if (typeof BroadcastChannel === 'undefined') return;
    const aberto = new BroadcastChannel(CANAL_PUSH);
    canal.current = aberto;
    aberto.onmessage = (evento) => {
      if (evento?.data === 'estado-recuperacao') {
        void sincronizarAtual.current();
      } else if (evento?.data === 'mudou' || evento?.data === undefined) {
        void verificarAtual.current();
      }
    };
    return () => {
      canal.current = null;
      aberto.close();
    };
  }, []);

  useEffect(() => {
    const aoMudarPush = (evento: Event) => {
      const detalhe = (evento as CustomEvent<unknown>).detail;
      if (detalhe === 'estado-recuperacao') void sincronizarAtual.current();
      else if (detalhe === 'mudou') void verificarAtual.current();
    };
    window.addEventListener('fsph-push-change', aoMudarPush);
    return () => window.removeEventListener('fsph-push-change', aoMudarPush);
  }, []);

  const executar = async (acao: (
    conferirSessao: () => void, sinal: AbortSignal, mesmaSessao: () => boolean,
  ) => Promise<SituacaoPush>) => {
    if (ocupado) return;
    if (emAndamento.current !== null) {
      const verificacaoDaSessaoAtual = emAndamento.current.usuarioId === usuarioId &&
        emAndamento.current.versaoSessao === versaoSessao;
      if (!verificacaoDaSessaoAtual) return;
      // Um toque explícito tem precedência sobre a verificação passiva que
      // começou ao abrir a tela ou ao voltar do navegador.
      ultimaVerificacao.current += 1;
      controleAtual.current?.abort();
      emAndamento.current = null;
    }
    const dono = usuarioId;
    const versaoDona = versaoSessao;
    const sinalSessao = sinalDaSessao();
    const controle = new AbortController();
    const abortar = () => controle.abort();
    if (sinalSessao.aborted) abortar();
    else sinalSessao.addEventListener('abort', abortar, { once: true });
    controleAtual.current?.abort();
    controleAtual.current = controle;
    const sinal = controle.signal;
    const liberarControle = () => {
      sinalSessao.removeEventListener('abort', abortar);
      if (controleAtual.current === controle) controleAtual.current = null;
    };
    const idAcao = ++geracaoAcao.current;
    const mesmaSessao = () => !sinal.aborted && usuarioAtual.current === dono && versaoSessaoAtual.current === versaoDona &&
      geracaoAcao.current === idAcao;
    const conferirSessao = () => {
      if (!mesmaSessao()) throw new Error('A sessão mudou durante a operação.');
    };
    const contextoAcao = { usuarioId: dono, versaoSessao: versaoDona };
    emAndamento.current = contextoAcao;
    ultimaVerificacao.current += 1;
    setOcupado(true);
    setErroAcao(null);
    try {
      const nova = await acao(conferirSessao, sinal, mesmaSessao);
      if (mesmaSessao()) {
        if (nova === 'ativa' && dono !== undefined) {
          await registrarRecuperacaoPush(dono, 'ativa', { sinal, reconciliado: true });
        }
        if (!mesmaSessao()) return;
        setSituacao(nova);
        avisarAbasPush('mudou');
      }
    } catch (e) {
      if (mesmaSessao()) setErroAcao(mensagemDeErro(e));
    } finally {
      liberarControle();
      if (geracaoAcao.current === idAcao) {
        if (emAndamento.current === contextoAcao) emAndamento.current = null;
        setOcupado(false);
      }
      // A conta mudou durante a ação: confere de novo, já como a conta atual
      if (usuarioAtual.current !== dono) void verificarAtual.current();
    }
  };

  const ligar = () =>
    executar(async (conferirSessao, sinal, mesmaSessao) => {
      // Fora da fila: o pedido do navegador pode ficar aberto por muito tempo
      const resposta = await solicitarPermissao();
      if (resposta === 'denied') return 'bloqueada';
      if (resposta === 'unsupported') return 'indisponivel';
      if (resposta !== 'granted') {
        setErroAcao('Os alertas não foram ligados, porque o pedido do navegador foi fechado sem resposta.');
        return 'inativa';
      }

      const avisarRecuperacao = () => {
        avisarAbasPush('estado-recuperacao');
      };
      if (usuarioId !== undefined) {
        await registrarRecuperacaoPush(usuarioId, 'recuperando', { sinal, manual: true });
        avisarRecuperacao();
      }

      return emSequencia<SituacaoPush>(async () => {
        conferirSessao();
        if (usuarioId === undefined) throw new Error('Entre na sua conta para ligar os alertas.');
        await cumprirEncerramentoAnterior();
        const estado = await prepararEstadoPush();
        if (!estado) throw new Error('Armazenamento seguro de alertas indisponível. Tente novamente.');
        // Outra aba pode ter acabado de ligar: não troca a assinatura que já vale
        const existente = await assinaturaDoAparelho();
        if (existente) {
          const { ativa, vinculo } = await comLimite(sinal, (s) => notificacoesPushApi.situacao(existente.endpoint, s));
          if (ativa) {
            if (!(await registrarVinculo(estado.geracao, vinculo, sinal))) throw new Error('Vínculo local não confirmado.');
            if (!(await salvarConsentimentoPush(usuarioId, true, estado.geracao, sinal))) {
              throw new Error('Não foi possível salvar a autorização dos alertas neste aparelho.');
            }
            return 'ativa';
          }
        }
        const { publicKey } = await comLimite(sinal, (s) => notificacoesPushApi.chavePublica(s));
        conferirSessao();
        const token = tokenStorage.get();
        const assinatura = await criarAssinatura(publicKey);
        try {
          const dados = dadosDaAssinatura(assinatura);
          conferirSessao();
          await comLimite(sinal, (s) => notificacoesPushApi.assinar(dados, s));
          conferirSessao();
          const { vinculo } = await comLimite(sinal, (s) => notificacoesPushApi.situacao(assinatura.endpoint, s));
          if (!(await registrarVinculo(estado.geracao, vinculo, sinal))) throw new Error('Vínculo local não confirmado.');
          if (!(await salvarConsentimentoPush(usuarioId, true, estado.geracao, sinal))) {
            throw new Error('Não foi possível salvar a autorização dos alertas neste aparelho.');
          }
          conferirSessao();
        } catch (e) {
          // Sem o registro no servidor, ou com outra sessão, o aparelho não pode ficar assinado
          await desfazerAtivacao(assinatura.endpoint, token, e);
          void suspenderApresentacao(false).catch(() => undefined);
          throw e;
        }
        return 'ativa';
      }).catch(async (erro) => {
        if (mesmaSessao() && usuarioId !== undefined) {
          await registrarRecuperacaoPush(usuarioId, 'falha', { sinal, manual: true });
          avisarRecuperacao();
        }
        throw erro;
      });
    });

  const desligar = () =>
    executar(async (conferirSessao, sinal) =>
      emSequencia<SituacaoPush>(async () => {
        conferirSessao();
        if (usuarioId === undefined) throw new Error('Entre na sua conta para desligar os alertas.');
        const consentimentoSalvo = await salvarConsentimentoPush(usuarioId, false);
        if (!consentimentoSalvo) await suspenderApresentacao(true);
        await suspenderApresentacao(false);
        const assinatura = await assinaturaDoAparelho();
        if (!assinatura) {
          if (!consentimentoSalvo) await cumprirEncerramento();
          return 'inativa';
        }
        const { endpoint } = assinatura;
        const [noServidor, noAparelho] = await Promise.allSettled([
          comLimite(sinal, (signal) => notificacoesPushApi.cancelar(endpoint, { signal })),
          encerrarAssinatura(endpoint),
        ]);
        // Um dos dois já basta para os alertas pararem de chegar
        const encerradaNoAparelho = noAparelho.status === 'fulfilled' && noAparelho.value;
        if (noServidor.status === 'rejected' && !encerradaNoAparelho) throw noServidor.reason;
        if (!consentimentoSalvo) await cumprirEncerramento();
        return 'inativa';
      }),
    );

  return { situacao, ocupado, erro: erroAcao ?? erroConferencia, verificar, ligar, desligar };
}

