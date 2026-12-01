import type { ResumoConferenciaCnh } from './conferenciaCnh';

/**
 * Espelha a tabela `motoristas` do banco (migration 20261014000001_create_initial_schema.js).
 * `nome` NÃO é coluna de `motoristas`: vem de `usuarios.nome` via `usuario_id`.
 */
export type TipoMotorista = 'FROTA' | 'SVO';
// Status controlado pelo backend (viagemService): DESIGNADO ao criar viagem, EM_VIAGEM ao iniciar.
export type StatusMotorista = 'DISPONIVEL' | 'DESIGNADO' | 'EM_VIAGEM' | 'AFASTADO' | 'INATIVO';

/**
 * Situação cadastral da CNH calculada no backend (SCRUM-309): é indicação pelo cadastro, no dia civil
 * de Brasília, sem conferência com o órgão de trânsito.
 */
export type SituacaoCnh = 'VALIDA' | 'A_VENCER' | 'VENCIDA' | 'INCOMPLETA';
export type PendenciaCadastroCnh = 'NUMERO' | 'CATEGORIA' | 'VALIDADE';

export interface IndicacaoCnh {
  situacao: SituacaoCnh;
  /** Ausente apenas em respostas antigas do backend. */
  impedido_por_validade?: boolean;
  validade: string | null;
  dias_para_vencimento: number | null;
  pendencias: PendenciaCadastroCnh[];
  referencia: string;
  fonte: 'CADASTRO';
  conferencia: 'NAO_REALIZADA';
}

/** Campos comuns à lista e ao próprio perfil, sem a CNH. */
export interface MotoristaBase {
  id: number;
  usuario_id: number;
  nome: string; // vem de usuarios.nome (join)
  categoria_cnh: string; // varchar(5)
  validade_cnh: string; // date (AAAA-MM-DD)
  tipo_motorista: TipoMotorista; // varchar(20)
  status: StatusMotorista; // padrão no banco: DISPONIVEL
  /** Ausente em respostas antigas: a tela mostra "situação indisponível" em vez de inferir. */
  situacao_cnh?: IndicacaoCnh;
}

/** Item de `GET /motoristas`: a CNH vem só com os 4 dígitos finais (SCRUM-308). */
export interface Motorista extends MotoristaBase {
  impedimento_cnh_no_periodo?: string | null;
  cnh_final: string;
  /**
   * Conferência que prevalece (SCRUM-310). Ausente com a conferência desativada, fora do escopo do usuário
   * ou com o resumo indisponível no servidor.
   */
  conferencia_cnh?: ResumoConferenciaCnh;
}

/** Identificação usada pelo condutor no abastecimento. */
export type MotoristaIdentificacao = Pick<MotoristaBase, 'id' | 'nome'>;

export interface MotoristaGravado extends MotoristaBase {
  cnh_vencida: boolean;
}

/** GET /motoristas/:id, disponível no formulário autorizado. */
export interface MotoristaDetalhe extends MotoristaGravado {
  numero_cnh: string;
  versao_cnh: string;
}

/** `GET /motoristas/usuarios-elegiveis`: usuários motoristas ainda sem registro. */
export interface UsuarioElegivel {
  id: number;
  nome: string;
  perfil: 'MOTORISTA_FROTA' | 'MOTORISTA_SVO';
}

export interface CriarMotoristaInput {
  usuario_id: number;
  numero_cnh: string;
  categoria_cnh: string;
  validade_cnh: string;
}

export type AtualizarMotoristaInput = Partial<Omit<CriarMotoristaInput, 'usuario_id'>>;
