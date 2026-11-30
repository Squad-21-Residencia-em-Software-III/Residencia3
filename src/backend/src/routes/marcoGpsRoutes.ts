import type { Request, RequestHandler, Router } from 'express';
import { z } from 'zod';
import { tokenDaRequisicao, usuarioAutenticado } from '../middlewares/autenticar';
import { idParamSchema } from '../validators/comuns';
import { aprovarDispensaGpsSchema, decisaoGpsSchema, excecaoGpsService, pedidoDispensaGpsSchema } from '../services/excecaoGpsService';
import { marcoGpsSchema } from '../services/checkpointGps';
import { revisaoEmergenciaGpsService } from '../services/revisaoEmergenciaGpsService';
import { viagemService } from '../services/viagemService';


function autor(req: Request) {
  return { ...usuarioAutenticado(req), tokenOperacional: tokenDaRequisicao(req) };
}

const paradaParams = idParamSchema.extend({ paradaId: z.coerce.number().int().min(1).max(2_147_483_647) });
const consultaEmergencias = z.strictObject({ apos: z.coerce.number().int().min(0).max(2_147_483_647).default(0) });

export function registrarRotasGps(router: Router, operadores: RequestHandler,
  gestores: RequestHandler) {
  router.get('/gps/politica/:tipo/:id', operadores, async (req, res) => {
    const { id, tipo } = idParamSchema.extend({ tipo: z.enum(['ADMINISTRATIVA', 'SVO']) }).parse(req.params);
    res.json(await viagemService.consultarPoliticaGps(tipo, id, autor(req)));
  });
  router.post('/gps/dispensas', operadores, async (req, res) => {
    res.status(201).json(await excecaoGpsService.solicitar(pedidoDispensaGpsSchema.parse(req.body), autor(req)));
  });
  router.post('/gps/dispensas/consultar', operadores, async (req, res) => {
    const { marco } = pedidoDispensaGpsSchema.pick({ marco: true }).parse(req.body);
    res.json(await excecaoGpsService.consultar(marco, autor(req)));
  });
  router.patch('/gps/dispensas/:id', gestores, async (req, res) => {
    const { id } = idParamSchema.parse(req.params);
    res.json(await excecaoGpsService.decidir(id, aprovarDispensaGpsSchema.parse(req.body), autor(req)));
  });
  router.patch('/gps/dispensas/:id/revogar', gestores, async (req, res) => {
    const { id } = idParamSchema.parse(req.params);
    const { justificativa } = decisaoGpsSchema.pick({ justificativa: true }).parse(req.body);
    res.json(await excecaoGpsService.revogar(id, justificativa, autor(req)));
  });
  router.get('/gps/emergencias', gestores, async (req, res) => {
    const { apos } = consultaEmergencias.parse(req.query);
    res.json(await revisaoEmergenciaGpsService.pendentes(autor(req), apos));
  });
  router.patch('/gps/emergencias/:id', gestores, async (req, res) => {
    const { id } = idParamSchema.parse(req.params);
    const { decisao, justificativa } = decisaoGpsSchema.parse(req.body);
    res.json(await revisaoEmergenciaGpsService.decidir(id, decisao, justificativa, autor(req)));
  });
  router.post('/administrativas/:id/paradas/:paradaId/checkpoint', operadores, async (req, res) => {
    const { id, paradaId } = paradaParams.parse(req.params);
    const { marco_gps } = z.strictObject({ marco_gps: marcoGpsSchema }).parse(req.body);
    res.json(await viagemService.registrarCheckpointParada(id, paradaId, autor(req), marco_gps));
  });
}
