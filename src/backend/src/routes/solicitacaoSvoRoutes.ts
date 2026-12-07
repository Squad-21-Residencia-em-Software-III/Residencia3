import { Router } from 'express';
import { triagemExternaSvoService, verificacaoTriagemSchema } from '../services/triagemExternaSvoService';
import { idParamSchema } from '../validators/comuns';
import { tokenDaRequisicao, usuarioAutenticado } from '../middlewares/autenticar';
import { cancelamentoExternoSvoController } from '../controllers/cancelamentoExternoSvoController';
import { acompanhamentoExternoSvoController } from '../controllers/acompanhamentoExternoSvoController';
import { solicitacaoSvoController } from '../controllers/solicitacaoSvoController';
import { autenticar } from '../middlewares/autenticar';
import { exigirCapacidade } from '../middlewares/exigirCapacidade';
import { acompanhamentoExternoSvoRoutes } from './acompanhamentoExternoSvoRoutes';

export const solicitacaoSvoRoutes = Router();

// Rotas publicas do portal SVO para acompanhamento externo por credencial secreta (SCRUM-266).
// Montadas antes de autenticar e antes de /:id para nunca colidir com rotas internas nem exigir JWT.
solicitacaoSvoRoutes.use('/externas', acompanhamentoExternoSvoRoutes);

// Registro e triagem das solicitações da população (RF19/RF20) com autorização por capacidade (SCRUM-418)
solicitacaoSvoRoutes.use(autenticar);

solicitacaoSvoRoutes.get('/', exigirCapacidade('solicitacoes_svo.consultar'), solicitacaoSvoController.listar);
solicitacaoSvoRoutes.get('/:id', exigirCapacidade('solicitacoes_svo.consultar'), solicitacaoSvoController.buscarPorId);
solicitacaoSvoRoutes.get('/:id/detalhes-externos', exigirCapacidade('solicitacoes_svo.consultar_mascarado'), async (req, res) => {
  res.set('Cache-Control', 'private, no-store').set('Pragma', 'no-cache');
  const { id } = idParamSchema.parse(req.params);
  res.json(await triagemExternaSvoService.detalhes(id, { ...usuarioAutenticado(req), tokenOperacional: tokenDaRequisicao(req) }));
});
solicitacaoSvoRoutes.post(
  '/:id/detalhes-externos/revelar',
  exigirCapacidade('solicitacoes_svo.revelar_documento', 'solicitacoes_svo.revelar_saude'),
  async (req, res) => {
    res.set('Cache-Control', 'private, no-store').set('Pragma', 'no-cache');
    const { id } = idParamSchema.parse(req.params);
    res.json(
      await triagemExternaSvoService.revelarDadosProtegidos(
        id,
        req.body ?? {},
        { ...usuarioAutenticado(req), tokenOperacional: tokenDaRequisicao(req) },
      ),
    );
  },
);
solicitacaoSvoRoutes.post(
  '/:id/verificacao-autenticidade',
  exigirCapacidade('solicitacoes_svo.verificar_autenticidade'),
  async (req, res) => {
    const { id } = idParamSchema.parse(req.params);
    const { versao } = verificacaoTriagemSchema.parse(req.body);
    res.json(await triagemExternaSvoService.registrarVerificacao(id, versao, { ...usuarioAutenticado(req), tokenOperacional: tokenDaRequisicao(req) }));
  },
);
solicitacaoSvoRoutes.patch(
  '/:id/local-triagem',
  exigirCapacidade('solicitacoes_svo.corrigir_local'),
  async (req, res) => {
    const { id } = idParamSchema.parse(req.params);
    res.json(await triagemExternaSvoService.corrigirLocal(id, req.body, { ...usuarioAutenticado(req), tokenOperacional: tokenDaRequisicao(req) }));
  },
);
solicitacaoSvoRoutes.post('/', exigirCapacidade('solicitacoes_svo.criar'), solicitacaoSvoController.registrar);
// Início verificável de análise na triagem de solicitação externa (SCRUM-266 / SCRUM-270)
solicitacaoSvoRoutes.patch('/:id/iniciar-analise', exigirCapacidade('solicitacoes_svo.iniciar_analise'), solicitacaoSvoController.iniciarAnalise);
// Confirmação e geração da ordem de coleta (BL27 / RF20, RF21)
solicitacaoSvoRoutes.patch('/:id/confirmar', exigirCapacidade('solicitacoes_svo.confirmar'), solicitacaoSvoController.confirmar);
// Recusa da solicitação em triagem com justificativa obrigatória (RF20)
solicitacaoSvoRoutes.patch('/:id/recusar', exigirCapacidade('solicitacoes_svo.recusar'), solicitacaoSvoController.recusar);
// Exclusão lógica de solicitação SVO interna elegível sem perda de auditoria (SCRUM-317)
solicitacaoSvoRoutes.delete('/:id', exigirCapacidade('solicitacoes_svo.excluir'), solicitacaoSvoController.excluir);
solicitacaoSvoRoutes.patch(
  '/:id/pedido-cancelamento/decidir',
  exigirCapacidade('solicitacoes_svo.decidir_cancelamento'),
  cancelamentoExternoSvoController.decidir,
);
// Revogação explícita da credencial externa de acompanhamento (SCRUM-266)
solicitacaoSvoRoutes.post(
  '/:id/credencial-externa/revogar',
  exigirCapacidade('solicitacoes_svo.revogar_credencial'),
  acompanhamentoExternoSvoController.revogarCredencial,
);
// Emissão assistida de código de recuperação de acesso com verificação de identidade (SCRUM-322)
solicitacaoSvoRoutes.post(
  '/:id/recuperacao-acesso/emitir',
  exigirCapacidade('solicitacoes_svo.emitir_recuperacao_acesso'),
  acompanhamentoExternoSvoController.emitirRecuperacaoAcesso,
);
