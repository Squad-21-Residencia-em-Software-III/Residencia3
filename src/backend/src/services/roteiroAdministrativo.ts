import { z } from 'zod';
import { AppError } from '../errors/AppError';
import {
  arredondarCoordenada,
  coordenadasSchema,
  MAXIMO_PARADAS_ADM,
  type CoordenadasMapa,
} from '../validators/mapasSchemas';
import type { criarMapasService, RotaMapa } from './mapasService';

export function normalizarEnderecoRoteiro(endereco: string): string {
  return endereco.trim();
}

export function normalizarCoordenadasRoteiro(coordenadas?: CoordenadasMapa | null): CoordenadasMapa | null {
  if (!coordenadas) return null;
  return {
    latitude: arredondarCoordenada(coordenadas.latitude),
    longitude: arredondarCoordenada(coordenadas.longitude),
  };
}

function coordenadasIguais(a?: CoordenadasMapa | null, b?: CoordenadasMapa | null): boolean {
  const ca = normalizarCoordenadasRoteiro(a);
  const cb = normalizarCoordenadasRoteiro(b);
  if (ca === null && cb === null) return true;
  if (ca === null || cb === null) return false;
  return ca.latitude === cb.latitude && ca.longitude === cb.longitude;
}

const coordenadasCanonicasSchema = coordenadasSchema.transform((coords) => ({
  latitude: arredondarCoordenada(coords.latitude),
  longitude: arredondarCoordenada(coords.longitude),
}));

const local = z.strictObject({
  endereco: z.string().trim().min(1).max(255),
  coordenadas: coordenadasCanonicasSchema.nullish(),
});

const roteiro = z.strictObject({
  origem: local,
  destino: local,
  paradas: z.array(local.extend({ id: z.number().int().positive().max(2_147_483_647).optional() })).max(MAXIMO_PARADAS_ADM),
  retornarOrigem: z.boolean(),
  inicioPrevisto: z.iso.datetime({ offset: true }),
  fimPrevisto: z.iso.datetime({ offset: true }),
});

export const roteiroAdministrativoSchema = roteiro.superRefine((dados, ctx) => {
  if (Date.parse(dados.fimPrevisto) <= Date.parse(dados.inicioPrevisto)) {
    ctx.addIssue({ code: 'custom', path: ['fimPrevisto'], message: 'O término deve ser posterior ao início.' });
  }
  const ids = dados.paradas.flatMap(({ id }) => id === undefined ? [] : [id]);
  if (new Set(ids).size !== ids.length) {
    ctx.addIssue({ code: 'custom', path: ['paradas'], message: 'Uma parada existente só pode aparecer uma vez.' });
  }
});

export type RoteiroAdministrativo = z.infer<typeof roteiroAdministrativoSchema>;
export type ResultadoCalculoRoteiroAdministrativo =
  | RotaMapa
  | { metodo: 'INDISPONIVEL'; motivo: 'SEM_COORDENADAS' | 'SEM_ROTA' };

type CalcularMapa = ReturnType<typeof criarMapasService>['rota'];

export async function calcularRoteiroAdministrativo(
  dados: RoteiroAdministrativo,
  calcular: CalcularMapa,
  contexto: Parameters<CalcularMapa>[1],
): Promise<ResultadoCalculoRoteiroAdministrativo> {
  const pontos = [dados.origem, ...dados.paradas, dados.destino].map((ponto) =>
    normalizarCoordenadasRoteiro(ponto.coordenadas)
  );
  if (pontos.some((ponto) => ponto === null)) {
    return { metodo: 'INDISPONIVEL', motivo: 'SEM_COORDENADAS' };
  }
  try {
    return await calcular({ pontos, operacao: 'ADM', retornarOrigem: dados.retornarOrigem }, contexto);
  } catch (erro) {
    if (
      erro instanceof AppError &&
      (erro.statusCode === 503 ||
        erro.codigo === 'ROTA_INDISPONIVEL' ||
        erro.codigo === 'ROTA_LIMITE_PROVEDOR')
    ) {
      return { metodo: 'INDISPONIVEL', motivo: 'SEM_ROTA' };
    }
    throw erro;
  }
}

export const revisaoRoteiroAdministrativoSchema = z.strictObject({
  versaoRoteiro: z.number().int().nonnegative().max(2_147_483_646),
  justificativa: z.string().trim().min(1).max(500),
  roteiro: roteiroAdministrativoSchema,
});

export type RevisaoRoteiroAdministrativo = z.infer<typeof revisaoRoteiroAdministrativoSchema>;

export type LocalVigente = {
  endereco: string;
  coordenadas?: CoordenadasMapa | null;
};

export type ParadaVigente = LocalVigente & {
  id: number;
  estado: 'PENDENTE' | 'REALIZADA' | 'NAO_REALIZADA';
};

function instanteParaMs(valor?: string | Date | null): number | null {
  if (valor === undefined || valor === null) return null;
  const ms = typeof valor === 'string' ? Date.parse(valor) : valor.getTime();
  return Number.isFinite(ms) ? ms : null;
}

export function validarRevisaoRoteiroAdministrativo(
  entrada: unknown,
  vigente: {
    versao: number;
    paradas: readonly ParadaVigente[];
    origem?: LocalVigente;
    inicioPrevisto?: string | Date | null;
    fimPrevisto?: string | Date | null;
    finsPrevistosAceitos?: readonly (string | Date)[];
    emExecucao?: boolean;
  },
): RevisaoRoteiroAdministrativo {
  const revisao = revisaoRoteiroAdministrativoSchema.parse(entrada);
  if (revisao.versaoRoteiro !== vigente.versao) {
    throw new AppError('A versão do roteiro foi alterada.', 409, 'ROTEIRO_DESATUALIZADO');
  }
  const ids = new Set(vigente.paradas.map(({ id }) => id));
  if (revisao.roteiro.paradas.some(({ id }) => id !== undefined && !ids.has(id))) {
    throw new AppError('Parada não pertence ao roteiro vigente.', 422, 'ROTEIRO_PARADA_INDEVIDA');
  }

  let possuiParadaDecidida = false;
  for (const [i, parada] of vigente.paradas.entries()) {
    if (parada.estado === 'PENDENTE') continue;
    possuiParadaDecidida = true;
    const proposta = revisao.roteiro.paradas[i];
    if (
      proposta?.id !== parada.id ||
      normalizarEnderecoRoteiro(proposta.endereco) !== normalizarEnderecoRoteiro(parada.endereco) ||
      !coordenadasIguais(proposta.coordenadas, parada.coordenadas)
    ) {
      throw new AppError('Parada decidida deve permanecer na posição e local registrados.', 409, 'ROTEIRO_PARADA_DECIDIDA');
    }
  }

  const inicioVigenteMs = instanteParaMs(vigente.inicioPrevisto);
  const inicioPropostoMs = Date.parse(revisao.roteiro.inicioPrevisto);

  if (vigente.emExecucao || possuiParadaDecidida) {
    if (
      vigente.origem &&
      (normalizarEnderecoRoteiro(revisao.roteiro.origem.endereco) !== normalizarEnderecoRoteiro(vigente.origem.endereco) ||
        !coordenadasIguais(revisao.roteiro.origem.coordenadas, vigente.origem.coordenadas))
    ) {
      throw new AppError(
        'A origem registrada não pode ser alterada após o início ou decisão de paradas.',
        409,
        'ROTEIRO_ORIGEM_CONSOLIDADA',
      );
    }
    if (inicioVigenteMs !== null && inicioPropostoMs !== inicioVigenteMs) {
      throw new AppError(
        'O início previsto original não pode ser alterado durante a execução ou após decisão de paradas.',
        409,
        'ROTEIRO_INICIO_CONSOLIDADO',
      );
    }
  }

  // A revisão do roteiro é exclusivamente geográfica; mudanças de horário seguem o fluxo A6 (reprogramação).
  if (inicioVigenteMs !== null && inicioPropostoMs !== inicioVigenteMs) {
    throw new AppError(
      'A revisão do roteiro não altera o período planejado da viagem. Para mudar horários, utilize a reprogramação da viagem (A6).',
      409,
      'ROTEIRO_PERIODO_REQUER_REPROGRAMACAO',
    );
  }

  const finsAceitosMs = [
    ...(vigente.fimPrevisto !== undefined && vigente.fimPrevisto !== null ? [vigente.fimPrevisto] : []),
    ...(vigente.finsPrevistosAceitos ?? []),
  ]
    .map((valor) => instanteParaMs(valor))
    .filter((ms): ms is number => ms !== null);

  if (finsAceitosMs.length > 0) {
    const fimPropostoMs = Date.parse(revisao.roteiro.fimPrevisto);
    if (!finsAceitosMs.includes(fimPropostoMs)) {
      throw new AppError(
        'A revisão do roteiro não altera o período planejado da viagem. Para mudar horários, utilize a reprogramação da viagem (A6).',
        409,
        'ROTEIRO_PERIODO_REQUER_REPROGRAMACAO',
      );
    }
  }

  return revisao;
}
