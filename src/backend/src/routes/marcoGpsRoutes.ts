import type { Request, Router } from 'express';
import { z } from 'zod';
import { tokenDaRequisicao, usuarioAutenticado } from '../middlewares/autenticar';
import { exigirCapacidade } from '../middlewares/exigirCapacidade';
import { idParamSchema } from '../validators/comuns';
import { aprovarDispensaGpsSchema, decisaoGpsSchema, excecaoGpsService, pedidoDispensaGpsSchema } from '../services/excecaoGpsService';
import {
  avaliarPermanenciaParadaBodySchema,
  solicitarConfirmacaoParadaBodySchema,
  paradaAdministrativaService,
} from '../services/paradaAdministrativaService';
import { revisaoEmergenciaGpsService } from '../services/revisaoEmergenciaGpsService';
import { viagemService } from '../services/viagemService';

function autor(req: Request) {
  return { ...usuarioAutenticado(req), tokenOperacional: tokenDaRequisicao(req) };
}

const consultaEmergencias = z.strictObject({ apos: z.coerce.number().int().min(0).max(2_147_483_647).default(0) });

export function registrarRotasGps(router: Router) {
  router.get('/gps/politica/:tipo/:id', exigirCapacidade('gps.consultar_politica'), async (req, res) => {
    const { id, tipo } = idParamSchema.extend({ tipo: z.enum(['ADMINISTRATIVA', 'SVO']) }).parse(req.params);
    res.json(await viagemService.consultarPoliticaGps(tipo, id, autor(req)));
  });
  router.post('/gps/dispensas', exigirCapacidade('gps.solicitar_dispensa'), async (req, res) => {
    res.status(201).json(await excecaoGpsService.solicitar(pedidoDispensaGpsSchema.parse(req.body), autor(req)));
  });
  router.post('/gps/dispensas/consultar', exigirCapacidade('gps.consultar_dispensa'), async (req, res) => {
    const { marco } = pedidoDispensaGpsSchema.pick({ marco: true }).parse(req.body);
    res.json(await excecaoGpsService.consultar(marco, autor(req)));
  });
  router.patch('/gps/dispensas/:id', exigirCapacidade('gps.decidir_dispensa'), async (req, res) => {
    const { id } = idParamSchema.parse(req.params);
    res.json(await excecaoGpsService.decidir(id, aprovarDispensaGpsSchema.parse(req.body), autor(req)));
  });
  router.patch('/gps/dispensas/:id/revogar', exigirCapacidade('gps.revogar_dispensa'), async (req, res) => {
    const { id } = idParamSchema.parse(req.params);
    const { justificativa } = decisaoGpsSchema.pick({ justificativa: true }).parse(req.body);
    res.json(await excecaoGpsService.revogar(id, justificativa, autor(req)));
  });
  router.get('/gps/emergencias', exigirCapacidade('gps.consultar_emergencias'), async (req, res) => {
    const { apos } = consultaEmergencias.parse(req.query);
    res.json(await revisaoEmergenciaGpsService.pendentes(autor(req), apos));
  });
  router.patch('/gps/emergencias/:id', exigirCapacidade('gps.decidir_emergencia'), async (req, res) => {
    const { id } = idParamSchema.parse(req.params);
    const { decisao, justificativa } = decisaoGpsSchema.parse(req.body);
    res.json(await revisaoEmergenciaGpsService.decidir(id, decisao, justificativa, autor(req)));
  });

  // Decisões manuais e permanência automática nas paradas administrativas (SCRUM-285)
  const paradaParams = idParamSchema.extend({ paradaId: z.coerce.number().int().positive().max(2_147_483_647) });
  router.get('/administrativas/:id/paradas/:paradaId/proximidade', exigirCapacidade('paradas_adm.consultar_proximidade'), async (req, res) => {
    const { id, paradaId } = paradaParams.parse(req.params);
    res.set('Cache-Control', 'private, no-store').json(await paradaAdministrativaService.consultarProximidade(id, paradaId, autor(req)));
  });
  router.post('/administrativas/:id/paradas/:paradaId/solicitar-confirmacao', exigirCapacidade('paradas_adm.solicitar_confirmacao'), async (req, res) => {
    const { id, paradaId } = paradaParams.parse(req.params);
    const { versaoRoteiro } = solicitarConfirmacaoParadaBodySchema.parse(req.body ?? {});
    res.status(201).json(await paradaAdministrativaService.solicitarConfirmacao(id, paradaId, autor(req), versaoRoteiro));
  });
  router.post('/administrativas/:id/paradas/:paradaId/decidir', exigirCapacidade('paradas_adm.decidir_confirmacao'), async (req, res) => {
    const { id, paradaId } = paradaParams.parse(req.params);
    res.json(await paradaAdministrativaService.decidirManual(id, paradaId, req.body, autor(req)));
  });
  router.post('/administrativas/:id/paradas/:paradaId/avaliar-permanencia', exigirCapacidade('paradas_adm.avaliar_permanencia'), async (req, res) => {
    const { id, paradaId } = paradaParams.parse(req.params);
    // Rejeita qualquer parâmetro operacional enviado pelo cliente; limites vêm apenas da configuração do servidor (C03).
    avaliarPermanenciaParadaBodySchema.parse(req.body ?? {});
    res.json(await paradaAdministrativaService.avaliarEConfirmarPermanencia(id, paradaId, autor(req)));
  });
}
