import { hojeCivil } from '../constants/cnh';
import { PERFIS, type Perfil } from '../constants/perfis';
import {
  documentoModel,
  type PaginaVencimentos,
  type StatusVencimento,
  type TipoFrota,
} from '../models/documentoModel';

export type { StatusVencimento };
export type DocumentoComAlerta = PaginaVencimentos['itens'][number];

/**
 * SCRUM-403: cada gestor vê só os documentos da própria operação, como nas listas de veículos e
 * motoristas. O Gestor de Frota fica na administrativa; o Administrador vê as duas.
 */
export function frotasDoPerfil(perfil: Perfil): TipoFrota[] {
  if (perfil === PERFIS.GESTOR_FROTA) return ['ADMINISTRATIVA'];
  if (perfil === PERFIS.GESTOR_SVO) return ['SVO'];
  if (perfil === PERFIS.ADMINISTRADOR) return ['ADMINISTRATIVA', 'SVO'];
  return [];
}

export interface FiltrosVencimentos {
  situacao?: StatusVencimento | 'ALERTAS';
  pagina?: number;
  limite?: number;
}

export const documentoService = {
  async listarVencimentos(
    autor: { perfil: Perfil },
    filtros: FiltrosVencimentos = {},
    agora: Date = new Date()
  ): Promise<PaginaVencimentos> {
    // Dia civil em Brasília, o mesmo da lista de motoristas e das operações
    return documentoModel.listarVencimentos({
      hoje: hojeCivil(agora),
      frotas: frotasDoPerfil(autor.perfil),
      ...filtros,
    });
  },
};
