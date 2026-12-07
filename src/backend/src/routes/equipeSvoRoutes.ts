import { Router } from 'express';
import { equipeSvoController } from '../controllers/equipeSvoController';
import { gestaoEquipesSvoController } from '../controllers/gestaoEquipesSvoController';
import { integrantesSvoController } from '../controllers/integrantesSvoController';
import { autenticar } from '../middlewares/autenticar';
import { exigirCapacidade } from '../middlewares/exigirCapacidade';

export const equipeSvoRoutes = Router();

// Cada ação das equipes e integrantes SVO exige a capacidade efetiva da classe (SCRUM-418)
equipeSvoRoutes.use(autenticar);

equipeSvoRoutes.get('/disponibilidade', exigirCapacidade('equipes_svo.consultar_disponibilidade'), equipeSvoController.consultarDisponibilidade);
equipeSvoRoutes.get('/', exigirCapacidade('equipes_svo.consultar'), gestaoEquipesSvoController.listar);
equipeSvoRoutes.post('/', exigirCapacidade('equipes_svo.criar'), gestaoEquipesSvoController.criar);
equipeSvoRoutes.get('/integrantes', exigirCapacidade('equipes_svo.consultar_integrantes'), integrantesSvoController.listar);
equipeSvoRoutes.post('/integrantes', exigirCapacidade('equipes_svo.criar_integrante'), integrantesSvoController.criar);
equipeSvoRoutes.patch('/integrantes/:id', exigirCapacidade('equipes_svo.editar_integrante'), integrantesSvoController.atualizar);
equipeSvoRoutes.get('/:id/integrantes/disponibilidade', exigirCapacidade('equipes_svo.consultar_integrantes_disponiveis'), integrantesSvoController.disponibilidade);
equipeSvoRoutes.get('/:id/integrantes', exigirCapacidade('equipes_svo.consultar_integrantes'), integrantesSvoController.listarEquipe);
equipeSvoRoutes.put('/:id/integrantes/:usuarioId', exigirCapacidade('equipes_svo.vincular_integrante'), integrantesSvoController.vincular);
equipeSvoRoutes.delete('/:id/integrantes/:usuarioId', exigirCapacidade('equipes_svo.desvincular_integrante'), integrantesSvoController.desvincular);
equipeSvoRoutes.get('/:id', exigirCapacidade('equipes_svo.consultar'), gestaoEquipesSvoController.buscar);
equipeSvoRoutes.patch('/:id', exigirCapacidade('equipes_svo.editar'), gestaoEquipesSvoController.atualizar);
