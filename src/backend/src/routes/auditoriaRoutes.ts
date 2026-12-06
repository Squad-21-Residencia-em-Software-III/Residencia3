
import { Router } from 'express';
import { auditoriaController } from '../controllers/auditoriaController';

export const auditoriaRoutes = Router();

auditoriaRoutes.get('/', auditoriaController.listar);
