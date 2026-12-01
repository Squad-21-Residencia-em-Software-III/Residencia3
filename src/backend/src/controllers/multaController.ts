import type { Request, Response } from 'express';
import { usuarioAutenticado } from '../middlewares/autenticar';
import { multaService } from '../services/multaService';
<<<<<<< HEAD
import {
  criarMultaSchema,
  atualizarMultaSchema,
  consultaCandidatosSchema,
  decidirVinculoSchema,
} from '../validators/multaSchemas';
=======
import { INTEIRO_MAXIMO_MULTA, criarMultaSchema, atualizarMultaSchema } from '../validators/multaSchemas';
>>>>>>> origin/develop
import { AppError } from '../errors/AppError';
import { INTEIRO_MAXIMO_MULTA } from '../validators/multaSchemas';

export const multaController = {
  async listar(req: Request, res: Response): Promise<void> {
    res.json(await multaService.listar(usuarioAutenticado(req).perfil));
  },

  async criar(req: Request, res: Response): Promise<void> {
    const autor = usuarioAutenticado(req);

<<<<<<< HEAD
    const multa = await multaService.criar(dados, autor.id, autor.perfil);
=======
    const multa = await multaService.criar(criarMultaSchema.parse(req.body), autor.id, autor.perfil);
>>>>>>> origin/develop

    res.status(201).location(`/api/multas/${multa.id}`).json(multa);
  },

  /** Sugestão somente leitura: candidatos pelo veículo e horário da infração. */
  async candidatosMotorista(req: Request, res: Response): Promise<void> {
    const consulta = consultaCandidatosSchema.parse(req.query);
    const autor = usuarioAutenticado(req);

    res.json(await multaService.sugerirMotoristas(consulta, autor.id, autor.perfil));
  },

  async decidirVinculo(req: Request, res: Response): Promise<void> {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0 || id > INTEIRO_MAXIMO_MULTA) {
      throw new AppError('ID da multa inválido', 400);
    }

    const dados = decidirVinculoSchema.parse(req.body);
    const autor = usuarioAutenticado(req);

    res.json(await multaService.decidirVinculo(id, dados, autor.id, autor.perfil));
  },

  async historicoVinculo(req: Request, res: Response): Promise<void> {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0 || id > INTEIRO_MAXIMO_MULTA) {
      throw new AppError('ID da multa inválido', 400);
    }

    const autor = usuarioAutenticado(req);
    res.json(await multaService.listarHistoricoVinculo(id, autor.id, autor.perfil));
  },

  async atualizar(req: Request, res: Response): Promise<void> {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0 || id > INTEIRO_MAXIMO_MULTA) {
      throw new AppError('ID da multa inválido', 400);
    }

    const autor = usuarioAutenticado(req);

<<<<<<< HEAD
    const multa = await multaService.atualizar(id, dados, autor.id, autor.perfil);
=======
    const multa = await multaService.atualizar(id, atualizarMultaSchema.parse(req.body), autor.id, autor.perfil);
>>>>>>> origin/develop
    res.json(multa);
  },

  async excluir(req: Request, res: Response): Promise<void> {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0 || id > INTEIRO_MAXIMO_MULTA) {
      throw new AppError('ID da multa inválido', 400);
    }

    const autor = usuarioAutenticado(req);
    await multaService.excluir(id, autor.id, autor.perfil);
    res.status(204).send();
  },
};
