/**
 * Espelha a tabela `abastecimentos` do banco
 * (migration 20261014000001_create_initial_schema.js).
 * Não adicionar à persistência colunas que não existam na modelagem oficial.
 */

export interface Abastecimento {
  id: number;
  veiculo_id: number; // FK veiculos.id
  motorista_id: number; // FK motoristas.id
  fornecedor_id?: number | null; // FK fornecedores.id
  data_abastecimento: string; // date (ex: 2026-10-22)
  quilometragem: number; // integer
  litros: number; // decimal(10,2)
  valor_total: number; // decimal(10,2)
  posto_combustivel?: string | null; // varchar(150)

  // Campos calculados / joins de exibição para a interface (Figma)
  veiculo_placa?: string;
  veiculo_modelo?: string;
  veiculo_tipo_frota?: 'ADMINISTRATIVA' | 'SVO';
  motorista_nome?: string | null;
  valor_litro?: number; // valor_total / litros
  preco_por_litro?: number; // computado pela API REST (valor_total / litros)
  consumo_kml?: number; // km rodados / litros
  status?: 'CONFIRMADO' | 'PENDENTE';
  /** Calculado pela API para quem consulta: pode editar/excluir este registro. */
  pode_alterar?: boolean;
  pode_editar?: boolean;
  pode_excluir?: boolean;
}

/** Colunas que a API de abastecimentos sabe ordenar (sempre no servidor). */
export type ColunaOrdenacaoAbastecimento =
  | 'codigo'
  | 'data'
  | 'veiculo'
  | 'condutor'
  | 'litros'
  | 'valor_total'
  | 'posto';

/** Corpo de PATCH /abastecimentos/:id. O veículo não é editável. */
export interface AtualizarAbastecimentoInput {
  motorista_id?: number;
  data_abastecimento?: string;
  quilometragem?: number;
  litros?: number;
  valor_total?: number;
  posto_combustivel?: string;
}

export interface NovoAbastecimentoInput {
  veiculo_id: number;
  motorista_id: number;
  fornecedor_id?: number | null;
  data_abastecimento: string;
  quilometragem: number;
  litros: number;
  valor_total: number;
  posto_combustivel?: string;
}
