import { Router } from 'express';
import { PERFIS } from '../constants/perfis';
import { usuarioController } from '../controllers/usuarioController';
import { autenticar } from '../middlewares/autenticar';
import { autorizar } from '../middlewares/autorizar';

export const usuarioRoutes = Router();

usuarioRoutes.use(autenticar);

const administracaoLegada = autorizar(PERFIS.ADMINISTRADOR);

usuarioRoutes.get('/perfis', administracaoLegada, usuarioController.listarPerfis);
usuarioRoutes.get('/', usuarioController.listar);
usuarioRoutes.post('/', administracaoLegada, usuarioController.criar);
usuarioRoutes.get('/:id', usuarioController.buscarPorId);
usuarioRoutes.get('/:id/elegibilidade-remocao', administracaoLegada, usuarioController.avaliarElegibilidadeRemocao);
usuarioRoutes.patch('/:id', administracaoLegada, usuarioController.atualizar);
usuarioRoutes.patch('/:id/senha', administracaoLegada, usuarioController.redefinirSenha);
usuarioRoutes.delete('/:id', administracaoLegada, usuarioController.remover);
