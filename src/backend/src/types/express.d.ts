import type { Usuario } from '../models/usuarioModel';
import type { AutorizacaoRequisicao } from '../middlewares/exigirCapacidade';

declare global {
  namespace Express {
    interface Request {
      usuario?: Usuario;
      autorizacao?: AutorizacaoRequisicao;
    }
  }
}

export {};
