import type { Request, Response } from 'express';
import { env } from '../config/env';
import { pontoForaDoRetanguloDeSergipe } from '../config/areaCoberturaSvo';
import { AppError } from '../errors/AppError';
import { unidadeModel } from '../models/unidadeModel';
import { criarMapasService, type EnderecoMapa } from '../services/mapasService';
import {
  buscarCepPublicoSchema, buscarMapaSchema, coordenadasSchema, reversoMapaSchema, reversoPublicoSchema, rotaMapaSchema, validarConsultaMapa,
} from '../validators/mapasSchemas';

const service = criarMapasService({
  ...env.mapas,
  consultarUnidade: async (unidade, sinal): Promise<EnderecoMapa | null> => {
    sinal.throwIfAborted();
    try {
      const registro = await unidadeModel.buscarLocalizacaoPorNome(unidade);
      if (!registro) return null;
      const par = coordenadasSchema.safeParse({ latitude: registro.latitude, longitude: registro.longitude });
      const coordenadas = par.success ? par.data : null;
      // Endereço salvo sem coordenadas continua útil: o cliente preenche o texto e deixa o ponto para ajuste manual.
      if (!coordenadas && !registro.endereco) return null;

      return {
        fonte: 'unidade',
        logradouro: registro.endereco,
        numero: null,
        bairro: null,
        municipio: null,
        estado: null,
        cep: null,
        coordenadas,
        foraDeSergipe: coordenadas && pontoForaDoRetanguloDeSergipe(coordenadas.latitude, coordenadas.longitude) ? true : null,
      };
    } catch {
      sinal.throwIfAborted();
      throw new AppError('Localização da unidade indisponível. Informe o endereço manualmente.', 503, 'MAPAS_UNIDADE_INDISPONIVEL');
    }
  },
});

async function responderMapa<T>(
  res: Response, consultar: (contexto: { sinal: AbortSignal; prazoMs: number }) => Promise<T>,
): Promise<void> {
  if (res.headersSent || res.destroyed) return;
  const controle = new AbortController();
  const abortar = () => controle.abort();
  res.once('close', abortar);
  res.once('finish', abortar);
  const prazoGlobal = res.locals.prazoRequisicaoMs as number | undefined;
  const prazoMs = prazoGlobal === undefined ? env.mapas.orcamentoMs : Math.max(0, prazoGlobal - Date.now() - 500);
  try {
    const resultado = await consultar({ sinal: controle.signal, prazoMs });
    if (!controle.signal.aborted) res.json(resultado);
  } catch (erro) {
    if (!controle.signal.aborted) throw erro;
  } finally {
    res.off('close', abortar);
    res.off('finish', abortar);
  }
}

export const mapasController = {
  buscarCepPublico: (req: Request, res: Response) =>
    responderMapa(res, (contexto) => service.buscar({
      ...validarConsultaMapa(buscarCepPublicoSchema, req.query), operacao: 'SVO',
    }, contexto)),
  reversoPublico: (req: Request, res: Response) =>
    responderMapa(res, (contexto) => service.reverso({
      ...validarConsultaMapa(reversoPublicoSchema, req.query), operacao: 'SVO',
    }, contexto)),
  buscar: (req: Request, res: Response) =>
    responderMapa(res, (contexto) => service.buscar(validarConsultaMapa(buscarMapaSchema, req.query), contexto)),
  reverso: (req: Request, res: Response) =>
    responderMapa(res, (contexto) => service.reverso(validarConsultaMapa(reversoMapaSchema, req.query), contexto)),
  rota: (req: Request, res: Response) =>
    responderMapa(res, (contexto) => service.rota(validarConsultaMapa(rotaMapaSchema, req.query), contexto)),
};
