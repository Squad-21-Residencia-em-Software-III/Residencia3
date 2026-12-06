import { Router } from 'express';
import { PERFIS } from '../constants/perfis';
import { usuarioController } from '../controllers/usuarioController';
import { autenticar } from '../middlewares/autenticar';
import { autorizar } from '../middlewares/autorizar';

export const usuarioRoutes = Router();

usuarioRoutes.use(autenticar, autorizar(PERFIS.ADMINISTRADOR));

usuarioRoutes.get('/perfis', usuarioController.listarPerfis);
usuarioRoutes.get('/', usuarioController.listar);
usuarioRoutes.post('/', usuarioController.criar);
usuarioRoutes.get('/:id', usuarioController.buscarPorId);
usuarioRoutes.get('/:id/elegibilidade-remocao', usuarioController.avaliarElegibilidadeRemocao);
usuarioRoutes.patch('/:id', usuarioController.atualizar);
usuarioRoutes.patch('/:id/senha', usuarioController.redefinirSenha);
usuarioRoutes.delete('/:id', usuarioController.remover);
