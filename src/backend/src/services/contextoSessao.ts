import { AsyncLocalStorage } from 'node:async_hooks';
import type { Usuario } from '../models/usuarioModel';

export interface ContextoSessaoAutenticada {
  usuarioId: number;
  versaoSessao: number;
  versaoAutorizacao?: number;
  sessaoExp: number;
}

interface EstadoContextoAutorizacao {
  http?: boolean;
  sessao?: ContextoSessaoAutenticada;
  autenticacaoSimulada?: boolean;
}

const SIMBOLO_SESSAO = Symbol('contextoSessaoAutenticada');
const armazenamento = new AsyncLocalStorage<EstadoContextoAutorizacao>();

export function anexarContextoSessao<T extends Usuario>(
  usuario: T,
  contexto: ContextoSessaoAutenticada,
): T {
  Object.defineProperty(usuario, SIMBOLO_SESSAO, {
    value: Object.freeze({ ...contexto }),
    enumerable: true,
    configurable: false,
    writable: false,
  });
  return usuario;
}

export function lerContextoSessao(usuario: unknown): ContextoSessaoAutenticada | undefined {
  if (!usuario || typeof usuario !== 'object') return undefined;
  return (usuario as Record<symbol, ContextoSessaoAutenticada | undefined>)[SIMBOLO_SESSAO];
}

export function executarEmContextoHttp<T>(fn: () => T): T {
  return armazenamento.run({ http: true }, fn);
}

export function executarComSessaoAutenticada<T>(
  sessao: ContextoSessaoAutenticada | undefined,
  fn: () => T,
): T {
  const atual = armazenamento.getStore();
  return armazenamento.run(
    sessao
      ? { http: atual?.http ?? true, sessao }
      : { http: atual?.http ?? true, autenticacaoSimulada: true },
    fn,
  );
}

export function executarComSessaoTerceiro<T>(
  sessao: ContextoSessaoAutenticada,
  fn: () => T,
): T {
  const atual = armazenamento.getStore();
  return armazenamento.run({ http: atual?.http ?? false, sessao }, fn);
}

export function obterEstadoContextoSessao(): EstadoContextoAutorizacao | undefined {
  return armazenamento.getStore();
}
