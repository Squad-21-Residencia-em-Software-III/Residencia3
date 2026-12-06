import { request } from './http';
import type {
  AtualizarUsuarioInput,
  ElegibilidadeRemocaoUsuario,
  EstrategiaRemocaoUsuario,
  NovoUsuarioInput,
  Perfil,
  ResultadoRemocaoUsuario,
  Usuario,
} from '../../types/usuario';

export interface ListarUsuariosFiltros {
  pagina?: number;
  limite?: number;
  busca?: string;
  perfil?: Perfil;
  ativo?: boolean;
  somente_removidos?: boolean;
}

export interface UsuariosPaginados {
  dados: Usuario[];
  paginacao: {
    pagina: number;
    limite: number;
    total: number;
    totalPaginas: number;
  };
}

export interface PerfilDescricao {
  perfil: Perfil;
  descricao: string;
}

export const usuariosApi = {
  listar: (filtros: ListarUsuariosFiltros = {}) =>
    request<UsuariosPaginados>('GET', '/usuarios', {
      query: {
        pagina: filtros.pagina,
        limite: filtros.limite,
        busca: filtros.busca,
        perfil: filtros.perfil,
        ativo: filtros.ativo !== undefined ? String(filtros.ativo) : undefined,
        somente_removidos:
          filtros.somente_removidos !== undefined ? String(filtros.somente_removidos) : undefined,
      },
    }),

  buscarPorId: (id: number) => request<Usuario>('GET', `/usuarios/${id}`),

  criar: (dados: NovoUsuarioInput) =>
    request<Usuario>('POST', '/usuarios', { body: dados }),

  atualizar: (id: number, dados: AtualizarUsuarioInput) =>
    request<Usuario>('PATCH', `/usuarios/${id}`, { body: dados }),

  redefinirSenha: (id: number, senha: string) =>
    request<void>('PATCH', `/usuarios/${id}/senha`, { body: { senha } }),

  avaliarElegibilidadeRemocao: (id: number) =>
    request<ElegibilidadeRemocaoUsuario>('GET', `/usuarios/${id}/elegibilidade-remocao`),

  remover: (id: number, dados: { motivo: string; estrategia?: EstrategiaRemocaoUsuario }) =>
    request<ResultadoRemocaoUsuario>('DELETE', `/usuarios/${id}`, { body: dados }),

  listarPerfis: () => request<PerfilDescricao[]>('GET', '/usuarios/perfis'),
};

