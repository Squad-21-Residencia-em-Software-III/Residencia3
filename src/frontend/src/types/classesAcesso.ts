export type OperacaoRBAC = 'ADM' | 'SVO' | 'GLOBAL';
export type AlcanceRBAC = 'OPERACAO' | 'PROPRIO' | 'VINCULADO' | 'UNIDADES' | 'GLOBAL';
export type EstadoClasseAcesso = 'ATIVO' | 'DESATIVADO' | 'ARQUIVADO';

export type CapacidadeDelegavel =
  | 'classes.consultar_catalogo'
  | 'classes.consultar'
  | 'classes.criar'
  | 'classes.duplicar'
  | 'classes.editar'
  | 'classes.arquivar'
  | 'classes.atribuir';

export interface ConcessaoInput {
  codigo: string;
  operacao: OperacaoRBAC;
  alcance: AlcanceRBAC;
}

export interface ConcessaoClasse extends ConcessaoInput {
  sensivel: boolean;
  reservada: boolean;
  bloqueada: boolean;
  aviso?: string;
}

export interface EscopoCatalogo {
  operacao: OperacaoRBAC;
  alcance: AlcanceRBAC;
  elegivel: boolean;
  motivo?: string;
}

export interface PermissaoCatalogo {
  codigo: string;
  modulo: string;
  nome: string;
  descricao: string;
  sensivel: boolean;
  reservada: boolean;
  bloqueada: boolean;
  aviso?: string;
  escopos: EscopoCatalogo[];
  disponivelParaOAtor?: boolean;
  motivo_indisponibilidade?: string;
  delegavelPeloAdministradorOriginal?: boolean;
}

export interface CatalogoRBAC {
  permissoes: PermissaoCatalogo[];
}

export interface AcoesClasseAcesso {
  consultar: boolean;
  editar: boolean;
  renomear: boolean;
  duplicar: boolean;
  arquivar: boolean;
  atribuir: boolean;
  administrar_delegacao: boolean;
}

export interface ClasseAcessoResumo {
  id: number;
  codigo_legado: string | null;
  nome: string;
  estado: EstadoClasseAcesso;
  protegida: boolean;
  personalizada: boolean;
  versao_permissoes?: number;
  criado_em?: string;
  atualizado_em?: string;
  usuarios_vinculados?: number;
  concessoes_visiveis: boolean;
  acoes: AcoesClasseAcesso;
}

export interface ClasseAcessoDetalhe {
  id: number;
  codigo_legado: string | null;
  nome: string;
  descricao: string;
  estado: EstadoClasseAcesso;
  protegida: boolean;
  personalizada: boolean;
  versao_permissoes: number;
  criado_em: string;
  atualizado_em: string;
  usuarios_vinculados: number;
  concessoes: ConcessaoClasse[];
}

export interface PaginacaoPadrao {
  pagina: number;
  limite: number;
  total: number;
  totalPaginas: number;
}

export interface ListaClassesAcesso {
  dados: ClasseAcessoResumo[];
  paginacao: PaginacaoPadrao;
}

export interface UsuarioVinculadoClasse {
  id: number;
  nome: string;
  email: string;
  ativo: boolean;
  removido_em: string | null;
}

export interface ImpactoClasseAcesso {
  classe: { id: number; nome: string; estado: EstadoClasseAcesso };
  usuarios: UsuarioVinculadoClasse[];
  paginacao: PaginacaoPadrao;
}

export interface CapacidadeOmitida {
  codigo: string;
  operacao: OperacaoRBAC;
  alcance: AlcanceRBAC;
  motivo: string;
}

export interface ResultadoDuplicacaoClasse {
  classe: ClasseAcessoDetalhe;
  capacidades_omitidas: CapacidadeOmitida[];
}

export interface ResultadoAtualizacaoClasse {
  classe: ClasseAcessoDetalhe;
  sessoes_revogadas: number;
}

export interface ResultadoAtribuicaoClasse {
  usuario: {
    id: number;
    nome: string;
    perfil: string;
    perfil_acesso_id: number;
    versao_autorizacao: number;
  };
  classe: { id: number; nome: string };
}

export interface AutorizacaoCapacidade {
  codigo: string;
  modulo: string;
  operacao: OperacaoRBAC;
  alcance: AlcanceRBAC;
  reservada: boolean;
}

export interface AutorizacaoCondicionada extends AutorizacaoCapacidade {
  motivo: string;
}

export interface AutorizacaoEfetiva {
  modo: string;
  versao_autorizacao: number;
  classe: {
    id: number;
    nome: string;
    codigo_legado: string | null;
    versao_permissoes: number;
    protegida: boolean;
  };
  operacoes: OperacaoRBAC[];
  associado_svo: boolean;
  capacidades: AutorizacaoCapacidade[];
  condicionadas: AutorizacaoCondicionada[];
}
