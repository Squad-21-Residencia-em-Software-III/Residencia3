import { request } from './http';
import type {
  CapacidadeDelegavel,
  CatalogoRBAC,
  ClasseAcessoDetalhe,
  ConcessaoInput,
  EstadoClasseAcesso,
  ImpactoClasseAcesso,
  ListaClassesAcesso,
  ResultadoAtribuicaoClasse,
  ResultadoAtualizacaoClasse,
  ResultadoDuplicacaoClasse,
} from '../../types/classesAcesso';

export interface ListarClassesAcessoFiltros {
  pagina?: number;
  limite?: number;
  busca?: string;
  estado?: EstadoClasseAcesso;
}

export const classesAcessoApi = {
  catalogo: (signal?: AbortSignal) =>
    request<CatalogoRBAC>('GET', '/classes-acesso/catalogo', { signal }),

  listar: (filtros: ListarClassesAcessoFiltros = {}, signal?: AbortSignal) =>
    request<ListaClassesAcesso>('GET', '/classes-acesso', {
      query: {
        pagina: filtros.pagina,
        limite: filtros.limite,
        busca: filtros.busca,
        estado: filtros.estado,
      },
      signal,
    }),

  buscar: (id: number, signal?: AbortSignal) =>
    request<{ classe: ClasseAcessoDetalhe }>('GET', `/classes-acesso/${id}`, { signal }),

  impacto: (id: number, pagina = 1, limite = 20, signal?: AbortSignal) =>
    request<ImpactoClasseAcesso>('GET', `/classes-acesso/${id}/impacto`, {
      query: { pagina, limite },
      signal,
    }),

  criar: (dados: { nome: string; descricao?: string; concessoes?: ConcessaoInput[] }) =>
    request<{ classe: ClasseAcessoDetalhe }>('POST', '/classes-acesso', { body: dados }),

  duplicar: (id: number, dados: { nome: string; descricao?: string }) =>
    request<ResultadoDuplicacaoClasse>('POST', `/classes-acesso/${id}/duplicar`, { body: dados }),

  atualizar: (
    id: number,
    dados: {
      nome?: string;
      descricao?: string;
      concessoes?: ConcessaoInput[];
      versaoEsperada?: number;
    },
  ) => request<ResultadoAtualizacaoClasse>('PATCH', `/classes-acesso/${id}`, { body: dados }),

  alterarEstado: (id: number, estado: EstadoClasseAcesso) =>
    request<{ classe: ClasseAcessoDetalhe }>('PATCH', `/classes-acesso/${id}/estado`, {
      body: { estado },
    }),

  definirDelegacao: (
    id: number,
    dados: { capacidades: CapacidadeDelegavel[]; versaoEsperada: number },
  ) =>
    request<ResultadoAtualizacaoClasse>('PUT', `/classes-acesso/${id}/delegacao`, {
      body: dados,
    }),

  atribuir: (usuarioId: number, perfilAcessoId: number) =>
    request<ResultadoAtribuicaoClasse>('PATCH', `/classes-acesso/usuarios/${usuarioId}/classe`, {
      body: { perfil_acesso_id: perfilAcessoId },
    }),
};
