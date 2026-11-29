import { AppError } from '../errors/AppError';
import {
  atualizacaoRoteiroSvoSchema,
  roteiroSvoSchema,
  type AtualizacaoRoteiroSvoInput,
  type EtapaSvoInput,
  type RoteiroSvoInput,
} from '../validators/roteiroSvoSchemas';

export interface EtapaSvoVigente extends EtapaSvoInput {
  id: number;
  realizadaEm: Date | string | null;
}

export function validarRoteiroSvo(entrada: unknown): RoteiroSvoInput {
  return roteiroSvoSchema.parse(entrada);
}

export function validarAtualizacaoRoteiroSvo(
  entrada: unknown,
  vigente: { versao: number; etapas: readonly EtapaSvoVigente[] }
): AtualizacaoRoteiroSvoInput {
  const atualizacao = atualizacaoRoteiroSvoSchema.parse(entrada);

  if (atualizacao.versao !== vigente.versao) {
    throw new AppError(
      'A versão do roteiro SVO foi alterada por outro operador.',
      409,
      'ROTEIRO_SVO_DESATUALIZADO'
    );
  }

  for (const [indice, etapa] of vigente.etapas.entries()) {
    if (!etapa.realizadaEm) continue;
    const proposta = atualizacao.roteiro.etapas[indice];
    if (
      proposta?.id !== etapa.id ||
      proposta.ordemId !== etapa.ordemId ||
      proposta.tipo !== etapa.tipo ||
      proposta.endereco !== etapa.endereco ||
      (proposta.coordenadas?.latitude ?? null) !== (etapa.coordenadas?.latitude ?? null) ||
      (proposta.coordenadas?.longitude ?? null) !== (etapa.coordenadas?.longitude ?? null)
    ) {
      throw new AppError(
        'Etapa SVO já realizada deve permanecer na posição e local registrados.',
        409,
        'ETAPA_SVO_REALIZADA'
      );
    }
  }

  return atualizacao;
}

/**
 * Integrante SVO visualiza estritamente os locais das ordens em que esta designado (SCRUM-283 / SCRUM-284).
 */
export function filtrarRoteiroParaIntegrante(
  roteiro: RoteiroSvoInput,
  ordensDesignadasIds: ReadonlySet<number>
): { etapas: EtapaSvoInput[] } {
  return {
    etapas: roteiro.etapas.filter((etapa) => ordensDesignadasIds.has(etapa.ordemId)),
  };
}
