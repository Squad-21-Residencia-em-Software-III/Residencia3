
import { Router } from 'express';
import { abastecimentoController } from '../controllers/abastecimentoController';
import { autenticar } from '../middlewares/autenticar';
import { autorizar } from '../middlewares/autorizar';
import { PERFIS } from '../constants/perfis';
import { restringirFrotaAdministrativa } from '../middlewares/restringirFrotaAdministrativa';

export const abastecimentoRoutes = Router();

abastecimentoRoutes.use(autenticar);

abastecimentoRoutes.post(
  '/',
  autorizar(
    PERFIS.ADMINISTRADOR,
    PERFIS.GESTOR_FROTA,
    PERFIS.MOTORISTA_FROTA,
    PERFIS.MOTORISTA_SVO
  ),
  restringirFrotaAdministrativa('veiculo-body'), abastecimentoController.criar
);

// SCRUM-404: histórico consolidado e paginado (o motorista informa o veículo vinculado)
abastecimentoRoutes.get(
  '/',
  autorizar(
    PERFIS.ADMINISTRADOR,
    PERFIS.GESTOR_FROTA,
    PERFIS.MOTORISTA_FROTA,
    PERFIS.MOTORISTA_SVO
  ),
  restringirFrotaAdministrativa('veiculo-query'), abastecimentoController.listar
);

// Edição e exclusão lógica: Administrador, Gestor de Frota (frota administrativa) e o motorista
// que registrou, enquanto o veículo estiver vinculado a ele (regra conferida no serviço)
abastecimentoRoutes.patch(
  '/:id',
  autorizar(
    PERFIS.ADMINISTRADOR,
    PERFIS.GESTOR_FROTA,
    PERFIS.MOTORISTA_FROTA,
    PERFIS.MOTORISTA_SVO
  ),
  restringirFrotaAdministrativa('abastecimento'), abastecimentoController.atualizar
);

abastecimentoRoutes.delete(
  '/:id',
  autorizar(
    PERFIS.ADMINISTRADOR,
    PERFIS.GESTOR_FROTA,
    PERFIS.MOTORISTA_FROTA,
    PERFIS.MOTORISTA_SVO
  ),
  restringirFrotaAdministrativa('abastecimento'), abastecimentoController.excluir
);

abastecimentoRoutes.get(
  '/veiculo/:veiculoId',
  autorizar(
    PERFIS.ADMINISTRADOR,
    PERFIS.GESTOR_FROTA,
    PERFIS.MOTORISTA_FROTA,
    PERFIS.MOTORISTA_SVO
  ),
  restringirFrotaAdministrativa('veiculo-param'), abastecimentoController.listarPorVeiculo
);
