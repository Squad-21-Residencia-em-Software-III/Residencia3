/**
 * Espelha a tabela `usuarios` do banco (migrations 20261014000001_create_initial_schema.js,
 * 20261014200000_regras_usuarios.js e 20261015000000_integridade_usuarios.js).
 * Não adicionar campos que não existam na modelagem oficial.
 */

export const PERFIS = {
  ADMINISTRADOR: 'ADMINISTRADOR',
  SOLICITANTE: 'SOLICITANTE',
  GESTOR_FROTA: 'GESTOR_FROTA',
  GESTOR_SVO: 'GESTOR_SVO',
  MOTORISTA_FROTA: 'MOTORISTA_FROTA',
  MOTORISTA_SVO: 'MOTORISTA_SVO',
  INTEGRANTE_SVO: 'INTEGRANTE_SVO',
  PERSONALIZADO: 'PERSONALIZADO',
} as const;

export type PerfilLegado =
  | 'ADMINISTRADOR'
  | 'SOLICITANTE'
  | 'GESTOR_FROTA'
  | 'GESTOR_SVO'
  | 'MOTORISTA_FROTA'
  | 'MOTORISTA_SVO'
  | 'INTEGRANTE_SVO';

export type Perfil = (typeof PERFIS)[keyof typeof PERFIS];

export const LISTA_PERFIS: PerfilLegado[] = [
  PERFIS.ADMINISTRADOR,
  PERFIS.SOLICITANTE,
  PERFIS.GESTOR_FROTA,
  PERFIS.GESTOR_SVO,
  PERFIS.MOTORISTA_FROTA,
  PERFIS.MOTORISTA_SVO,
  PERFIS.INTEGRANTE_SVO,
];

export type TipoUsuario =
  | 'ADMINISTRADOR'
  | 'SOLICITANTE'
  | 'GESTOR_FROTA'
  | 'GESTOR_SVO'
  | 'MOTORISTA'
  | 'INTEGRANTE_SVO'
  | 'PERSONALIZADO';

export const LABELS_PERFIS: Record<Perfil, string> = {
  ADMINISTRADOR: 'Administrador',
  SOLICITANTE: 'Solicitante',
  GESTOR_FROTA: 'Gestor de Frota',
  GESTOR_SVO: 'Gestor SVO',
  MOTORISTA_FROTA: 'Motorista Frota',
  MOTORISTA_SVO: 'Motorista SVO',
  INTEGRANTE_SVO: 'Integrante SVO',
  PERSONALIZADO: 'Classe personalizada',
};

export const DESCRICAO_PERFIS: Record<Perfil, string> = {
  ADMINISTRADOR: 'Gerenciamento do sistema, usuários, permissões e configurações gerais.',
  SOLICITANTE: 'Criação de solicitações de viagens institucionais e consulta do status.',
  GESTOR_FROTA: 'Painéis, relatórios, cadastros de veículos e agendamento de viagens da Frota.',
  GESTOR_SVO: 'Registro e triagem das solicitações e geração de ordens de serviço do SVO.',
  MOTORISTA_FROTA: 'Registro de viagens, abastecimentos e consulta dos veículos vinculados.',
  MOTORISTA_SVO: 'Visualização das ordens alocadas e atualização do andamento no SVO.',
  INTEGRANTE_SVO: 'Consulta das coletas designadas individualmente.',
  PERSONALIZADO: 'Permissões definidas dinamicamente pela classe de usuário vinculada.',
};

/**
 * Regra do banco (chk_usuarios_tipo_usuario):
 * MOTORISTA_FROTA e MOTORISTA_SVO geram tipo 'MOTORISTA'; demais geram o próprio perfil.
 */
export function tipoUsuarioDoPerfil(perfil: Perfil): TipoUsuario {
  return perfil === PERFIS.MOTORISTA_FROTA || perfil === PERFIS.MOTORISTA_SVO
    ? 'MOTORISTA'
    : (perfil as TipoUsuario);
}

export interface Usuario {
  id: number;
  nome: string; // varchar(255), notNullable
  email: string; // varchar(255), notNullable, unique (lower)
  tipo_usuario: TipoUsuario; // varchar(50), notNullable
  perfil: Perfil; // varchar(50), notNullable
  perfil_acesso_id?: number;
  classe_nome?: string | null;
  ativo: boolean; // boolean, notNullable
  removido_em?: string | null;
  removido_por?: number | null;
  motivo_remocao?: string | null;
}

export function nomeClasseDoUsuario(
  usuario: Pick<Usuario, 'perfil' | 'classe_nome'> | null | undefined,
): string {
  if (!usuario) return '';
  return usuario.classe_nome?.trim() || LABELS_PERFIS[usuario.perfil] || usuario.perfil;
}

export type EstrategiaRemocaoUsuario =
  | 'AUTOMATICA'
  | 'EXCLUSAO_FISICA'
  | 'ARQUIVAMENTO_DEFINITIVO';

export interface ElegibilidadeRemocaoUsuario {
  usuario_id: number;
  pode_remover: boolean;
  estrategia_permitida: 'EXCLUSAO_FISICA' | 'ARQUIVAMENTO_DEFINITIVO' | 'BLOQUEADO';
  bloqueios: Array<{ codigo: string; mensagem: string }>;
  dependencias_historicas: Array<{ categoria: string; quantidade: number; descricao: string }>;
  possui_assinaturas_push: number;
}

export interface ResultadoRemocaoUsuario {
  id: number;
  estrategia: 'EXCLUSAO_FISICA' | 'ARQUIVAMENTO_DEFINITIVO';
  removido_em: string;
  sessoes_revogadas: true;
  push_removidos: number;
}

export interface NovoUsuarioInput {
  nome: string;
  email: string;
  senha: string;
  perfil?: Perfil;
  perfil_acesso_id?: number;
}

export interface AtualizarUsuarioInput {
  nome?: string;
  email?: string;
  perfil?: Perfil;
  perfil_acesso_id?: number;
  ativo?: boolean;
}
