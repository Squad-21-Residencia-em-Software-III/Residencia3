import {
  intencaoPushVigente, lerEstadoPush, lerConsentimentoPush, lerIntencaoPush, lerRecuperacaoPush,
  prepararEstadoPush, registrarIntencaoPush, registrarRecuperacaoPush, registrarVinculo, suspenderApresentacao,
} from '../sw/estadoPush';
import type { IdentidadeIntencaoPush } from '../sw/estadoPush';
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
const ERRO_API_PUSH_DESATUALIZADA = 'O servidor não confirmou as chaves atuais da assinatura. Atualize o backend antes de ativar o frontend.';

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

    let intencaoVerificacao: IdentidadeIntencaoPush | undefined;
    let autorizadaParaConferir = usuarioId === undefined;
    try {
      if (usuarioId !== undefined) {
        const [consentimento, recuperacao, intencao] = await Promise.all([
          lerConsentimentoPush(), lerRecuperacaoPush(usuarioId), lerIntencaoPush(),
        ]);
        intencaoVerificacao = intencao;
        if (!mesmaSessao() || !montado.current) { finalizarVerificacao(); return; }
        const autorizado = consentimento?.usuarioId === usuarioId && consentimento.ativo &&
          intencao.ativo && intencao.usuarioId === usuarioId;
        const tentativaManualVigente = intencao.ativo && intencao.usuarioId === usuarioId &&
          recuperacao?.status === 'recuperando';
        autorizadaParaConferir = autorizado || tentativaManualVigente;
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
    if (usuarioId !== undefined && !autorizadaParaConferir) {
      concluir('inativa');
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
        if (!intencaoVerificacao || !(await intencaoPushVigente(intencaoVerificacao))) return concluir('inativa');
        await cumprirEncerramentoAnterior();
        if (!mesmaSessao() || !(await intencaoPushVigente(intencaoVerificacao))) return concluir('inativa');
        if (usuarioId === undefined) return concluir('inativa');
        const consentimento = await lerConsentimentoPush();
        if (!mesmaSessao() || !(await intencaoPushVigente(intencaoVerificacao))) return concluir('inativa');
        const desativado = consentimento?.ativo === false &&
          (consentimento.usuarioId === null || consentimento.usuarioId === usuarioId);
        if (desativado) return concluir('inativa');
        if (consentimento?.ativo && consentimento.usuarioId !== usuarioId) {
          await suspenderApresentacao(false, intencaoVerificacao);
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
        const estado = await prepararEstadoPush(intencaoVerificacao);
        if (!mesmaSessao()) return;
        const dados = dadosDaAssinatura(assinatura);
        const { ativa, vinculo, chavesCorrespondem } = await comLimite(sinal, (s) => notificacoesPushApi.situacao(dados.endpoint, s, dados.keys));
        const atual = await assinaturaDoAparelho();
        if (!mesmaSessao()) return;
        if (Notification.permission !== 'granted') return concluir('bloqueada');
        if (!mesmaAssinatura(atual, dados) || chavesCorrespondem === false) {
          await suspenderApresentacao(false, intencaoVerificacao);
          if (!mesmaSessao() || !(await intencaoPushVigente(intencaoVerificacao))) {
            finalizarVerificacao();
            return;
          }
          return concluir('inativa', ERRO_RECUPERACAO);
        }
        if (ativa && chavesCorrespondem !== true) {
          await suspenderApresentacao(false, intencaoVerificacao);
          if (!mesmaSessao() || !(await intencaoPushVigente(intencaoVerificacao))) {
            finalizarVerificacao();
            return;
          }
          return concluir('inativa', ERRO_API_PUSH_DESATUALIZADA);
        }
        if (ativa && !(await registrarVinculo(usuarioId, estado?.geracao, vinculo, sinal, intencaoVerificacao))) {
          throw new Error('Não foi possível confirmar o vínculo local dos alertas.');
        }
        const final = await lerEstadoPush();
        if (ativa && final?.geracao === estado?.geracao && final?.vinculo === vinculo &&
            final?.consentimento?.usuarioId === usuarioId && final.consentimento?.ativo &&
            final.intencao?.revisao === intencaoVerificacao.revisao && Notification.permission === 'granted') {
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
    registrarIntencao: (intencao: IdentidadeIntencaoPush) => void,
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
    let intencaoAcao: IdentidadeIntencaoPush | undefined;
    const capturarIntencao = (intencao: IdentidadeIntencaoPush) => { intencaoAcao = intencao; };
    emAndamento.current = contextoAcao;
    ultimaVerificacao.current += 1;
    setOcupado(true);
    setErroAcao(null);
    try {
      const nova = await acao(conferirSessao, sinal, mesmaSessao, capturarIntencao);
      if (mesmaSessao()) {
        if (nova === 'ativa' && dono !== undefined) {
          if (!(await registrarRecuperacaoPush(dono, 'ativa', { sinal, intencao: intencaoAcao, reconciliado: true }))) {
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
    executar(async (conferirSessao, sinal, mesmaSessao, capturarIntencao) => {
      if (usuarioId === undefined) throw new Error('Entre na sua conta para ligar os alertas.');
      // Registra a intenção primeiro, mas inicia o prompt no mesmo turno do
      // clique para preservar a ativação transitória exigida pelo navegador.
      const intencaoPendente = registrarIntencaoPush(usuarioId, true);
      let permissaoPendente: Promise<EstadoPermissao>;
      try { permissaoPendente = solicitarPermissao(); }
      catch (erro) { await intencaoPendente; throw erro; }
      const [registrada, resposta] = await Promise.all([intencaoPendente, permissaoPendente]);
      const intencao = registrada.identidade;
      capturarIntencao(intencao);
      if (!(await intencaoPushVigente(intencao))) return 'inativa';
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
        await registrarRecuperacaoPush(usuarioId, 'recuperando', { sinal, intencao, tentativaExplicita: true });
        avisarRecuperacao();
      }

      return emSequencia<SituacaoPush>(async () => {
        conferirSessao();
        if (!(await intencaoPushVigente(intencao))) return 'inativa';
        await cumprirEncerramentoAnterior();
        if (!(await intencaoPushVigente(intencao))) return 'inativa';
        const token = tokenStorage.get();
        const cancelarVinculoConfirmado = async (endpoint: string, vinculo: string | undefined) => {
          if (!token || !vinculo) return;
          await comLimite(null, (signal) => notificacoesPushApi.cancelar(endpoint, { token, signal, vinculo })).catch(() => undefined);
        };
        const estado = await prepararEstadoPush(intencao);
        if (!estado) throw new Error('Armazenamento seguro de alertas indisponível. Tente novamente.');
        // Outra aba pode ter acabado de ligar: não troca a assinatura que já vale
        const existente = await assinaturaDoAparelho();
        const consentimento = await lerConsentimentoPush();
        conferirSessao();
        if (existente && consentimento?.ativo !== false) {
          const dados = dadosDaAssinatura(existente);
          let status = await comLimite(sinal, (s) => notificacoesPushApi.situacao(dados.endpoint, s, dados.keys));
          let renovouVinculo = false;
          if (status.ativa && status.chavesCorrespondem !== true && status.chavesCorrespondem !== false) {
            await suspenderApresentacao(false, intencao);
            throw new Error(ERRO_API_PUSH_DESATUALIZADA);
          }
          if (status.ativa && status.chavesCorrespondem === false) {
            conferirSessao();
            if (!(await intencaoPushVigente(intencao))) return 'inativa';
            await suspenderApresentacao(false, intencao);
            const esperado = status.vinculo;
            if (!esperado) throw new Error('O servidor não confirmou o vínculo anterior.');
            if (!mesmaAssinatura(await assinaturaDoAparelho(), dados)) throw new Error(ERRO_RECUPERACAO);
            conferirSessao();
            if (!(await intencaoPushVigente(intencao))) return 'inativa';
            await comLimite(sinal, (s) => notificacoesPushApi.assinar(dados, s, esperado));
            renovouVinculo = true;
            status = await comLimite(sinal, (s) => notificacoesPushApi.situacao(dados.endpoint, s, dados.keys));
            if (!(await intencaoPushVigente(intencao))) {
              if (renovouVinculo && status.ativa && typeof status.chavesCorrespondem === 'boolean') {
                await cancelarVinculoConfirmado(dados.endpoint, status.vinculo);
              }
              return 'inativa';
            }
          }
          const atual = await assinaturaDoAparelho();
          conferirSessao();
          if (status.ativa) {
            if (!mesmaAssinatura(atual, dados) || status.chavesCorrespondem === false) throw new Error(ERRO_RECUPERACAO);
            if (status.chavesCorrespondem !== true) throw new Error(ERRO_API_PUSH_DESATUALIZADA);
            if (!(await intencaoPushVigente(intencao))) return 'inativa';
            const estado = await prepararEstadoPush(intencao);
            const { vinculo } = status;
            const registrado = await registrarVinculo(usuarioId, estado?.geracao, vinculo, sinal, intencao, true);
            if (!registrado && !(await intencaoPushVigente(intencao))) {
              if (renovouVinculo) await cancelarVinculoConfirmado(dados.endpoint, vinculo);
              return 'inativa';
            }
            if (!registrado) {
              throw new Error('Vínculo local não confirmado.');
            }
            return 'ativa';
          }
        }
        if (!(await intencaoPushVigente(intencao))) return 'inativa';
        const { publicKey } = await comLimite(sinal, (s) => notificacoesPushApi.chavePublica(s));
        conferirSessao();
        const assinatura = await criarAssinatura(publicKey);
        let vinculoConfirmado: string | undefined;
        try {
          const dados = dadosDaAssinatura(assinatura);
          conferirSessao();
          if (!(await intencaoPushVigente(intencao))) throw new Error('A intenção de ativação foi substituída.');
          await comLimite(sinal, (s) => notificacoesPushApi.assinar(dados, s, null));
          conferirSessao();
          const { ativa, vinculo, chavesCorrespondem } = await comLimite(sinal, (s) => notificacoesPushApi.situacao(dados.endpoint, s, dados.keys));
          if (!ativa || chavesCorrespondem === false || !mesmaAssinatura(await assinaturaDoAparelho(), dados)) throw new Error(ERRO_RECUPERACAO);
          if (chavesCorrespondem !== true) throw new Error(ERRO_API_PUSH_DESATUALIZADA);
          conferirSessao();
          vinculoConfirmado = vinculo;
          if (!(await registrarVinculo(usuarioId, estado.geracao, vinculo, sinal, intencao, true))) {
            throw new Error('Vínculo local não confirmado.');
          }
          conferirSessao();
        } catch (e) {
          // Sem prova da geração remota, um DELETE pelo endpoint poderia atingir uma renovação.
          await suspenderApresentacao(false, intencao);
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
          await registrarRecuperacaoPush(usuarioId, 'falha', { sinal, intencao, tentativaExplicita: true });
          avisarRecuperacao();
        }
        throw erro;
      });
    });

  const desligar = () =>
    executar(async (conferirSessao, sinal, _mesmaSessao, capturarIntencao) => {
      conferirSessao();
      if (usuarioId === undefined) throw new Error('Entre na sua conta para desligar os alertas.');
      const token = tokenStorage.get();
      const registrada = await registrarIntencaoPush(usuarioId, false);
      const intencao = registrada.identidade;
      capturarIntencao(intencao);
      if (sinal.aborted) return 'inativa';
      const suspensao = suspenderApresentacao(false, intencao);
      if (montado.current) {
        setConsentiu(false);
        setSituacao('inativa');
        setPrazo(null);
      }
      avisarAbasPush('estado-recuperacao');
      const assinatura = await assinaturaDoAparelho();
      conferirSessao();
      return emSequencia<SituacaoPush>(async () => {
        await suspensao;
        if (!(await intencaoPushVigente(intencao))) return 'inativa';
        if (!assinatura) {
          if (!online && montado.current) setErroAcao('Alertas suspensos neste aparelho. O encerramento no servidor não foi confirmado.');
          return 'inativa';
        }
        const encerrada = await encerrarAssinatura(assinatura).catch(() => false);
        if (online && token && registrada.vinculoAnterior) {
          const cancelada = await comLimite(null, (signal) => notificacoesPushApi.cancelar(assinatura.endpoint, {
            token, signal, vinculo: registrada.vinculoAnterior!,
          })).then(() => true, () => false);
          if (cancelada && encerrada) return 'inativa';
        }
        if (montado.current) setErroAcao('Alertas suspensos neste aparelho. O encerramento no servidor não foi confirmado.');
        return 'inativa';
      });
    });

  return { situacao, consentiu, ocupado, erro: erroAcao ?? erroConferencia, verificar, ligar, desligar };
}
