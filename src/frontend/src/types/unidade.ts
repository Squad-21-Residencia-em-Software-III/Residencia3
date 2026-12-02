/**
 * Unidades e associação de gestores (BL15).
 * Espelha o backend: models/unidadeModel.ts e constants/unidades.ts.
 */
import { PERFIS, type Perfil } from './usuario';

export type NomeUnidade = 'SVO' | 'HEMOSE' | 'LACEN';

export type TipoUnidade = 'SVO' | 'ADMINISTRATIVA';

export const LABELS_TIPO_UNIDADE: Record<TipoUnidade, string> = {
  SVO: 'SVO',
  ADMINISTRATIVA: 'Administrativa',
};

/** Perfis que podem ser associados a cada unidade (o backend recusa os demais com 400). */
export const PERFIS_GESTORES_POR_UNIDADE: Record<NomeUnidade, Perfil[]> = {
  SVO: [PERFIS.GESTOR_FROTA, PERFIS.GESTOR_SVO],
  HEMOSE: [PERFIS.GESTOR_FROTA],
  LACEN: [PERFIS.GESTOR_FROTA],
};

/** Todos os perfis que podem gerir alguma unidade. */
export const PERFIS_CANDIDATOS_GESTOR: Perfil[] = Array.from(
  new Set(Object.values(PERFIS_GESTORES_POR_UNIDADE).flat()),
);

export interface GestorAssociado {
  id: number;
  nome: string;
  email: string;
  ativo: boolean;
}

/** Retorno de GET /unidades (opções para a solicitação de viagem). */
export interface Unidade {
  id: number;
  nome: NomeUnidade;
  tipo: TipoUnidade;
}

/**
 * Localização institucional da unidade (SCRUM-278/279, somente ADMIN).
 * `endereco`, `latitude` e `longitude` podem ser nulos enquanto a localização oficial não foi cadastrada.
 * `versao` (= `versao_localizacao`) é a versão otimista: deve voltar como `versao_esperada` no PATCH.
 */
export interface LocalizacaoUnidade {
  id: number;
  nome: NomeUnidade;
  tipo: TipoUnidade;
  endereco: string | null;
  latitude: number | null;
  longitude: number | null;
  versao_localizacao: number;
  versao: number;
}

/** Corpo do PATCH /unidades/:id/localizacao. Latitude e longitude andam juntas; envie ao menos um campo. */
export interface AtualizarLocalizacaoUnidade {
  endereco?: string | null;
  latitude?: number | null;
  longitude?: number | null;
  versao_esperada: number;
}

/** Código de negócio do 409 quando outra pessoa alterou a localização antes. */
export const CODIGO_CONFLITO_VERSAO_LOCALIZACAO = 'CONFLITO_VERSAO_LOCALIZACAO';

/** Retorno de GET /unidades/gestores e do POST de associação. Lista vazia = unidade sem gestor. */
export interface UnidadeComGestores extends Unidade {
  gestores: GestorAssociado[];
}
