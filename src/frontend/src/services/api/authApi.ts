import type { AutorizacaoEfetiva } from '../../types/classesAcesso';
import type { Usuario } from '../../types/usuario';
import { request, tokenStorage } from './http';

export interface ResultadoLogin {
  token: string;
  tipo: 'Bearer';
  expiraEm: string;
  sessaoExpiraEm?: string;
  versaoAutorizacao?: number;
  usuario: Usuario;
}

export interface UsuarioComCapacidades extends Usuario {
  /**
   * Capacidade efetiva calculada no servidor (`GET /api/auth/me`):
   * `true` para ADMINISTRADOR e GESTOR_SVO com associação ativa à unidade SVO; `false` para os demais.
   * Validada defensivamente em runtime na guarda `RotaPortalSvo`.
   */
  pode_registrar_svo_interno: boolean;
}

export const authApi = {
  login: (email: string, senha: string, signal?: AbortSignal) =>
    request<ResultadoLogin>('POST', '/auth/login', {
      body: { email, senha },
      semAutenticacao: true,
      signal,
    }),

  /** Usa o cookie HttpOnly de refresh para emitir novo access token em memória. */
  refresh: (signal?: AbortSignal) =>
    request<ResultadoLogin>('POST', '/auth/refresh', { semAutenticacao: true, signal }),

  /** Solicita ao servidor a remoção do cookie HttpOnly de sessão. */
  logout: (signal?: AbortSignal) =>
    request<void>('POST', '/auth/logout', { semAutenticacao: true, signal }),

  me: (signal?: AbortSignal) => request<UsuarioComCapacidades>('GET', '/auth/me', { signal }),

  autorizacao: (signal?: AbortSignal) =>
    request<AutorizacaoEfetiva>('GET', '/auth/autorizacao', { signal }),

  /** A troca invalida as outras sessões; a atual recebe um access token novo. */
  alterarSenha: async (senhaAtual: string, novaSenha: string) => {
    const sessao = await request<ResultadoLogin>('PATCH', '/auth/senha', {
      body: { senhaAtual, novaSenha },
    });
    if (sessao?.token) tokenStorage.set(sessao.token, sessao.usuario, sessao.versaoAutorizacao);
    return sessao;
  },
};
