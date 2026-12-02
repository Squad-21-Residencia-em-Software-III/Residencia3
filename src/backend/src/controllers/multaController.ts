import type { Request, Response } from 'express';
import { usuarioAutenticado } from '../middlewares/autenticar';
import { multaService } from '../services/multaService';
import {
  INTEIRO_MAXIMO_MULTA,
  criarMultaSchema,
  atualizarMultaSchema,
  consultaCandidatosSchema,
  decidirVinculoSchema,
  filtrosMultasSchema,
  registrarConferenciaSchema,
  cursorConferenciasSchema,
} from '../validators/multaSchemas';
import { AppError } from '../errors/AppError';

function idDaMulta(req: Request): number {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0 || id > INTEIRO_MAXIMO_MULTA) {
    throw new AppError('ID da multa inválido', 400);
  }
  return id;
}

export const multaController = {
  async listar(req: Request, res: Response): Promise<void> {

    const filtros = filtrosMultasSchema.parse(req.query);
    const autor = usuarioAutenticado(req);
    res.json(await multaService.listar(autor.id, autor.perfil, filtros));
  },

  /** Contagens do escopo e dos filtros, para a tela não depender do limite da listagem. */
  async resumo(req: Request, res: Response): Promise<void> {
    const filtros = filtrosMultasSchema.parse(req.query);
    const autor = usuarioAutenticado(req);
    res.json(await multaService.resumo(autor.id, autor.perfil, filtros));
  },

  fontesConferencia(req: Request, res: Response): void {
    res.json(multaService.fontesConferencia(usuarioAutenticado(req).perfil));
  },

  async listarConferencias(req: Request, res: Response): Promise<void> {
    const id = idDaMulta(req);
    const autor = usuarioAutenticado(req);
    const cursor = Object.keys(req.query).length ? cursorConferenciasSchema.parse(req.query) : undefined;
    res.json(cursor ? await multaService.listarConferencias(id, autor.id, autor.perfil, cursor) : await multaService.listarConferencias(id, autor.id, autor.perfil));
  },

  async registrarConferencia(req: Request, res: Response): Promise<void> {
    const id = idDaMulta(req);
    const dados = registrarConferenciaSchema.parse(req.body);
    const autor = usuarioAutenticado(req);
    res.status(201).json(await multaService.registrarConferencia(id, dados, autor.id, autor.perfil));
  },

  async buscarPorId(req: Request, res: Response): Promise<void> {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0 || id > INTEIRO_MAXIMO_MULTA) {
      throw new AppError('ID da multa inválido', 400);
    }
    const autor = usuarioAutenticado(req);
    res.json(await multaService.buscarPorId(id, autor.id, autor.perfil));

  },

  async criar(req: Request, res: Response): Promise<void> {
    const autor = usuarioAutenticado(req);

    const multa = await multaService.criar(criarMultaSchema.parse(req.body), autor.id, autor.perfil);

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

    const multa = await multaService.atualizar(id, atualizarMultaSchema.parse(req.body), autor.id, autor.perfil);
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
