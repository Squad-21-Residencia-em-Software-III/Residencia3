import {
  lerEstadoPush, lerConsentimentoPush, lerRecuperacaoPush, prepararEstadoPush, registrarRecuperacaoPush,
  registrarVinculo, salvarConsentimentoPush, suspenderApresentacao,
} from '../sw/estadoPush';
import { useCallback, useEffect, useRef, useState } from 'react';
import { mensagemDeErro, tokenStorage } from '../services/api/http';
import { notificacoesPushApi } from '../services/api/notificacoesPushApi';
import { cumprirEncerramento } from '../utils/encerramentoPush';
import { comLimite, emSequencia, sinalDaSessao } from '../utils/operacoesPush';
import {
  assinaturaDoAparelho,
  criarAssinatura,
  dadosDaAssinatura,
  encerrarAssinatura,
  mesmaAssinatura,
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

/** O que ficou marcado ao sair de uma conta vem antes de conferir ou ligar. */
async function cumprirEncerramentoAnterior() {
  if (!(await cumprirEncerramento())) {
    throw new Error('Não foi possível encerrar os alertas anteriores deste aparelho. Tente de novo.');
  }
}

/** Alertas neste aparelho: confere, liga e desliga a assinatura do usuário logado. */
export function useAssinaturaPush({ usuarioId, versaoSessao = 0, online, permissao, solicitarPermissao }: OpcoesAssinaturaPush) {
  const [situacao, setSituacao] = useState<SituacaoPush>('verificando');
  const [consentiu, setConsentiu] = useState(false);
  const [prazo, setPrazo] = useState<number | null>(null);
  const montado = useRef(false);
  const permissaoAtual = useRef(permissao);
  permissaoAtual.current = permissao;
  const [ocupado, setOcupado] = useState(false);
  const [erroConferencia, setErroConferencia] = useState<string | null>(null);
  const [erroAcao, setErroAcao] = useState<string | null>(null);
  const emAndamento = useRef<{ usuarioId: number | undefined; versaoSessao: number } | null>(null);
  const ultimaVerificacao = useRef(0);
  const usuarioAtual = useRef(usuarioId);
  const versaoSessaoAtual = useRef(versaoSessao);
  const geracaoAcao = useRef(0);
  const acaoManual = useRef<number | null>(null);
  const controleAtual = useRef<AbortController | null>(null);
  const revalidarDepois = useRef(false);
  const verificarAtual = useRef<() => Promise<void>>(async () => undefined);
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
      if (!mesmaSessao() || !montado.current) return;
      if (nova !== 'verificando') setPrazo(null);
      setSituacao(nova);
      setErroConferencia(mensagem);
    };
    const finalizarVerificacao = () => {
      if (emAndamento.current === contextoVerificacao) emAndamento.current = null;
      liberarControle();
      if (montado.current && revalidarDepois.current) {
        revalidarDepois.current = false;
        queueMicrotask(() => void verificarAtual.current());
      }
    };

    try {
      if (usuarioId !== undefined) {
        const [consentimento, recuperacao] = await Promise.all([lerConsentimentoPush(), lerRecuperacaoPush(usuarioId)]);
        if (!mesmaSessao() || !montado.current) { finalizarVerificacao(); return; }
        const autorizado = consentimento?.usuarioId === usuarioId && consentimento.ativo;
        setConsentiu(autorizado);
        const recusou = consentimento?.ativo === false &&
          (consentimento.usuarioId === null || consentimento.usuarioId === usuarioId);
        if (recusou && recuperacao?.status !== 'recuperando') {
          concluir('inativa');
          // O encerramento global continua na fila mesmo se esta tela for fechada.
          finalizarVerificacao();
          return;
        }
        if (suportaPush() && permissao === 'granted' &&
            (autorizado || recuperacao?.status === 'recuperando') &&
            (recuperacao?.status === 'verificando' || recuperacao?.status === 'recuperando')) {
          const limite = recuperacao.atualizadoEm + 30_000;
          if (Date.now() < limite) {
            setPrazo(limite);
            concluir('verificando');
          } else {
            concluir('inativa', ERRO_RECUPERACAO);
          }
          finalizarVerificacao();
          return;
        }
      }
    } catch (erro) {
      concluir('falha', mensagemDeErro(erro));
      finalizarVerificacao();
      return;
    }
    if (!suportaPush()) {
      concluir('indisponivel');
      finalizarVerificacao();
      return;
    }
    if (permissaoAtual.current === 'denied' || Notification.permission === 'denied') {
      concluir('bloqueada');
      finalizarVerificacao();
      return;
    }
    if (permissaoAtual.current !== 'granted' && Notification.permission !== 'granted') {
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
        if (!online) return concluir('inativa');
        const assinatura = await assinaturaDoAparelho();
        if (!mesmaSessao()) return;
        if (!assinatura) {
          if (consentimento?.usuarioId === usuarioId && consentimento.ativo) {
            const recuperacao = await lerRecuperacaoPush(usuarioId);
            if (!mesmaSessao()) return;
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
        const dados = dadosDaAssinatura(assinatura);
        const { ativa, vinculo, chavesCorrespondem } = await comLimite(sinal, (s) => notificacoesPushApi.situacao(dados.endpoint, s, dados.keys));
        const atual = await assinaturaDoAparelho();
        if (!mesmaSessao()) return;
        if (Notification.permission !== 'granted') return concluir('bloqueada');
        if (!mesmaAssinatura(atual, dados) || chavesCorrespondem === false) {
          return concluir('inativa', ERRO_RECUPERACAO);
        }
        if (ativa && !(await registrarVinculo(estado?.geracao, vinculo, sinal))) {
          throw new Error('Não foi possível confirmar o vínculo local dos alertas.');
        }
        if (ativa && !(await salvarConsentimentoPush(usuarioId, true, estado?.geracao, sinal)) && navigator.locks && globalThis.indexedDB) {
          throw new Error('Não foi possível salvar a autorização dos alertas neste aparelho.');
        }
        const final = await lerEstadoPush();
        if (ativa && final?.geracao === estado?.geracao && final?.vinculo === vinculo &&
            final?.consentimento?.usuarioId === usuarioId && final.consentimento?.ativo && Notification.permission === 'granted') {
          setConsentiu(true);
          concluir('ativa');
        } else {
          concluir('inativa');
        }
      });
    } catch (e) {
      concluir('falha', mensagemDeErro(e));
    } finally {
      finalizarVerificacao();
    }
  }, [online, permissao, usuarioId, versaoSessao]);
  useEffect(() => {
    montado.current = true;
    return () => {
      montado.current = false;
      if (acaoManual.current === null) controleAtual.current?.abort();
    };
  }, []);
  useEffect(() => {
    verificarAtual.current = verificar;
  }, [verificar]);

  useEffect(() => {
    if (prazo === null) return;
    const reavaliar = () => {
      if (Date.now() >= prazo) {
        setPrazo(null);
        setSituacao('inativa');
        setErroConferencia(ERRO_RECUPERACAO);
        void verificarAtual.current();
      }
    };
    const timer = setTimeout(reavaliar, Math.max(0, prazo - Date.now()));
    document.addEventListener('visibilitychange', reavaliar);
    window.addEventListener('focus', reavaliar);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', reavaliar);
      window.removeEventListener('focus', reavaliar);
    };
  }, [prazo, usuarioId, versaoSessao, permissao]);

  // Outra conta no mesmo aparelho: o que está na tela era da conta anterior
  useEffect(() => {
    ultimaVerificacao.current += 1;
    geracaoAcao.current += 1;
    acaoManual.current = null;
    emAndamento.current = null;
    setSituacao('verificando');
    setOcupado(false);
    setConsentiu(false);
    setPrazo(null);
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
    void verificar();
  }, [usuarioId, online, verificar]);

  // Ligou ou desligou em outra aba: esta acompanha
  useEffect(() => {
    if (typeof BroadcastChannel === 'undefined') return;
    const aberto = new BroadcastChannel(CANAL_PUSH);
    aberto.onmessage = (evento) => {
      if (evento?.data === 'estado-recuperacao') {
        void verificarAtual.current();
      } else if (evento?.data === 'mudou' || evento?.data === undefined) {
        void verificarAtual.current();
      }
    };
    return () => {
      aberto.close();
    };
  }, []);

  useEffect(() => {
    const aoMudarPush = (evento: Event) => {
      const detalhe = (evento as CustomEvent<unknown>).detail;
      if (detalhe === 'estado-recuperacao') void verificarAtual.current();
      else if (detalhe === 'mudou') void verificarAtual.current();
    };
    window.addEventListener('fsph-push-change', aoMudarPush);
    return () => window.removeEventListener('fsph-push-change', aoMudarPush);
  }, []);

  const executar = async (acao: (
    conferirSessao: () => void, sinal: AbortSignal, mesmaSessao: () => boolean,
  ) => Promise<SituacaoPush>) => {
    if (acaoManual.current !== null) return;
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
    acaoManual.current = idAcao;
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
          if (!(await registrarRecuperacaoPush(dono, 'ativa', { sinal, reconciliado: true }))) {
            if (montado.current) revalidarDepois.current = true;
            return;
          }
        }
        if (!mesmaSessao()) return;
        if (montado.current) {
          setConsentiu(nova === 'ativa');
          setPrazo(null);
          setSituacao(nova);
        }
        avisarAbasPush('mudou');
      }
    } catch (e) {
      if (mesmaSessao() && montado.current) setErroAcao(mensagemDeErro(e));
    } finally {
      liberarControle();
      if (acaoManual.current === idAcao) acaoManual.current = null;
      if (geracaoAcao.current === idAcao) {
        if (emAndamento.current === contextoAcao) emAndamento.current = null;
        if (montado.current) setOcupado(false);
        if (montado.current && revalidarDepois.current) {
          revalidarDepois.current = false;
          void verificarAtual.current();
        }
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
        const consentimento = await lerConsentimentoPush();
        conferirSessao();
        if (existente && consentimento?.ativo !== false) {
          const dados = dadosDaAssinatura(existente);
          let status = await comLimite(sinal, (s) => notificacoesPushApi.situacao(dados.endpoint, s, dados.keys));
          if (status.ativa && status.chavesCorrespondem === false) {
            conferirSessao();
            await suspenderApresentacao(false);
            const esperado = status.vinculo;
            if (!esperado) throw new Error('O servidor não confirmou o vínculo anterior.');
            if (!mesmaAssinatura(await assinaturaDoAparelho(), dados)) throw new Error(ERRO_RECUPERACAO);
            conferirSessao();
            await comLimite(sinal, (s) => notificacoesPushApi.assinar(dados, s, esperado));
            status = await comLimite(sinal, (s) => notificacoesPushApi.situacao(dados.endpoint, s, dados.keys));
          }
          const atual = await assinaturaDoAparelho();
          conferirSessao();
          if (status.ativa) {
            if (!mesmaAssinatura(atual, dados) || status.chavesCorrespondem === false) throw new Error(ERRO_RECUPERACAO);
            const estado = await prepararEstadoPush();
            const { vinculo } = status;
            if (!(await registrarVinculo(estado?.geracao, vinculo, sinal))) throw new Error('Vínculo local não confirmado.');
            if (!(await salvarConsentimentoPush(usuarioId, true, estado?.geracao, sinal, true))) {
              throw new Error('Não foi possível salvar a autorização dos alertas neste aparelho.');
            }
            return 'ativa';
          }
        }
        const { publicKey } = await comLimite(sinal, (s) => notificacoesPushApi.chavePublica(s));
        conferirSessao();
        const token = tokenStorage.get();
        const assinatura = await criarAssinatura(publicKey);
        let vinculoConfirmado: string | undefined;
        try {
          const dados = dadosDaAssinatura(assinatura);
          conferirSessao();
          await comLimite(sinal, (s) => notificacoesPushApi.assinar(dados, s, null));
          conferirSessao();
          const { ativa, vinculo, chavesCorrespondem } = await comLimite(sinal, (s) => notificacoesPushApi.situacao(dados.endpoint, s, dados.keys));
          if (!ativa || chavesCorrespondem === false || !mesmaAssinatura(await assinaturaDoAparelho(), dados)) throw new Error(ERRO_RECUPERACAO);
          conferirSessao();
          vinculoConfirmado = vinculo;
          if (!(await registrarVinculo(estado.geracao, vinculo, sinal))) throw new Error('Vínculo local não confirmado.');
          if (!(await salvarConsentimentoPush(usuarioId, true, estado.geracao, sinal, true))) {
            throw new Error('Não foi possível salvar a autorização dos alertas neste aparelho.');
          }
          conferirSessao();
        } catch (e) {
          // Sem prova da geração remota, um DELETE pelo endpoint poderia atingir uma renovação.
          await suspenderApresentacao(false);
          await encerrarAssinatura(assinatura).catch(() => false);
          if (token && vinculoConfirmado) {
            await comLimite(null, (signal) => notificacoesPushApi.cancelar(assinatura.endpoint, {
              token, signal, vinculo: vinculoConfirmado,
            })).catch(() => undefined);
          }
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
    executar(async (conferirSessao, sinal) => {
      conferirSessao();
      if (usuarioId === undefined) throw new Error('Entre na sua conta para desligar os alertas.');
      const token = tokenStorage.get();
      const [anterior, assinatura] = await Promise.all([lerEstadoPush(), assinaturaDoAparelho()]);
      conferirSessao();
      const consentimentoSalvo = await salvarConsentimentoPush(usuarioId, false, undefined, sinal);
      if (!consentimentoSalvo) throw new Error('Não foi possível salvar a desativação neste aparelho.');
      if (montado.current) {
        setConsentiu(false);
        setSituacao('inativa');
        setPrazo(null);
      }
      avisarAbasPush('estado-recuperacao');
      return emSequencia<SituacaoPush>(async () => {
        const consentimento = await lerConsentimentoPush();
        if (consentimento?.usuarioId !== usuarioId || consentimento.ativo) return 'inativa';
        await suspenderApresentacao(false);
        if (!assinatura) {
          if (!online && montado.current) setErroAcao('Alertas suspensos neste aparelho. O encerramento no servidor não foi confirmado.');
          return 'inativa';
        }
        const encerrada = await encerrarAssinatura(assinatura).catch(() => false);
        if (online && token && anterior?.vinculo) {
          const cancelada = await comLimite(null, (signal) => notificacoesPushApi.cancelar(assinatura.endpoint, {
            token, signal, vinculo: anterior.vinculo!,
          })).then(() => true, () => false);
          if (cancelada && encerrada) return 'inativa';
        }
        if (montado.current) setErroAcao('Alertas suspensos neste aparelho. O encerramento no servidor não foi confirmado.');
        return 'inativa';
      });
    });

  return { situacao, consentiu, ocupado, erro: erroAcao ?? erroConferencia, verificar, ligar, desligar };
}
