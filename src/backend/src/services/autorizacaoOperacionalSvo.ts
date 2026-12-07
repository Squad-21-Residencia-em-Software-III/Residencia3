import type { Knex } from 'knex';
import { AppError } from '../errors/AppError';
import type { TipoOperacao } from '../validators/viagemSchemas';

// Invariante operacional SVO (D36): apenas o motorista SVO cadastrado e designado na coleta
// pode operar fisicamente saída, chegada e encerramento, independentemente do nome da classe.
export async function garantirMotoristaSvoResponsavel(
  trx: Knex.Transaction,
  usuarioId: number,
  motoristaId: number | null | undefined,
): Promise<void> {
  if (!motoristaId) {
    throw new AppError('Apenas o motorista SVO responsável pode operar a coleta', 403);
  }
  const motorista = await trx('motoristas')
    .where({ id: motoristaId, usuario_id: usuarioId, tipo_motorista: 'SVO' })
    .first('id');
  if (!motorista) {
    throw new AppError('Apenas o motorista SVO responsável pode operar a coleta', 403);
  }
}

// Mantém assinatura de compatibilidade sem depender de perfil fixo (a verificação ocorre por
// capacidade SVO/VINCULADO na rota e por vínculo de motorista SVO na transação).
export function garantirPerfilOperacional(_tipo: TipoOperacao, _autor: { id?: number }): void {
  // Delegado à avaliação de capacidade na rota e a garantirMotoristaSvoResponsavel na transação.
}
