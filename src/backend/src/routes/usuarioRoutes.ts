import { Router } from 'express';
import { usuarioController } from '../controllers/usuarioController';
import { autenticar } from '../middlewares/autenticar';
import { exigirCapacidade } from '../middlewares/exigirCapacidade';

export const usuarioRoutes = Router();

usuarioRoutes.use(autenticar);

usuarioRoutes.get('/perfis', exigirCapacidade('usuarios.consultar', 'usuarios.criar', 'usuarios.editar'), usuarioController.listarPerfis);
usuarioRoutes.get('/', usuarioController.listar);
usuarioRoutes.post('/', exigirCapacidade('usuarios.criar'), usuarioController.criar);
usuarioRoutes.get('/:id', usuarioController.buscarPorId);
usuarioRoutes.get('/:id/elegibilidade-remocao', exigirCapacidade('usuarios.remover'), usuarioController.avaliarElegibilidadeRemocao);
usuarioRoutes.patch('/:id', exigirCapacidade('usuarios.editar', 'usuarios.alterar_atividade'), usuarioController.atualizar);
usuarioRoutes.patch('/:id/senha', exigirCapacidade('usuarios.redefinir_senha'), usuarioController.redefinirSenha);
usuarioRoutes.delete('/:id', exigirCapacidade('usuarios.remover'), usuarioController.remover);
