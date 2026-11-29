import type { CoordenadaMapa } from '../types/mapa';

// Roteiro de um deslocamento SVO compartilhado (SCRUM-284). Cada ordem tem a coleta (local da ocorrência)
// e a entrega (destino próprio, que pode ser diferente entre ordens). O gestor define a sequência à mão,
// com uma regra fixa: a entrega de uma ordem só pode vir depois da coleta dela. Origem e destino final
// começam na sede do SVO e podem ser trocados. O formato de envio depende da SCRUM-283.

export type TipoEtapaSvo = 'COLETA' | 'ENTREGA';

export interface LocalSvo {
  endereco: string;
  coordenadas: CoordenadaMapa | null;
}

export interface EtapaSvo extends LocalSvo {
  /** Chave da tela, estável ao reordenar. */
  chave: string;
  tipo: TipoEtapaSvo;
  ordemId: number;
  /** Id da etapa já salva, quando o roteiro existe no servidor. */
  id?: number;
}

export interface RoteiroSvo {
  origem: LocalSvo;
  etapas: EtapaSvo[];
  destinoFinal: LocalSvo;
}

export interface OrdemParaRoteiro {
  ordemId: number;
  localOcorrencia: LocalSvo;
  destino?: LocalSvo;
}

const chaveEtapa = (tipo: TipoEtapaSvo, ordemId: number) => `${tipo.toLowerCase()}-${ordemId}`;

/** Roteiro inicial: sai da sede, coleta e entrega de cada ordem na ordem recebida, volta à sede. */
export function roteiroSvoInicial(ordens: OrdemParaRoteiro[], sede: LocalSvo): RoteiroSvo {
  return {
    origem: { ...sede },
    etapas: ordens.flatMap((o) => [
      { ...o.localOcorrencia, chave: chaveEtapa('COLETA', o.ordemId), tipo: 'COLETA' as const, ordemId: o.ordemId },
      {
        ...(o.destino ?? { endereco: '', coordenadas: null }),
        chave: chaveEtapa('ENTREGA', o.ordemId),
        tipo: 'ENTREGA' as const,
        ordemId: o.ordemId,
      },
    ]),
    destinoFinal: { ...sede },
  };
}

/** A sequência respeita "coleta antes da entrega" para todas as ordens? */
export function sequenciaValida(etapas: EtapaSvo[]): boolean {
  const coletadas = new Set<number>();
  for (const etapa of etapas) {
    if (etapa.tipo === 'COLETA') coletadas.add(etapa.ordemId);
    else if (!coletadas.has(etapa.ordemId)) return false;
  }
  return true;
}

/**
 * Troca a etapa com a vizinha. Recusa se uma das duas já foi realizada ou se a troca colocaria
 * uma entrega antes da coleta da mesma ordem.
 */
export function moverEtapa(
  roteiro: RoteiroSvo,
  indice: number,
  direcao: -1 | 1,
  realizadas: ReadonlySet<number> = new Set(),
): RoteiroSvo {
  const alvo = indice + direcao;
  const { etapas } = roteiro;
  if (alvo < 0 || alvo >= etapas.length) return roteiro;
  const fixa = (e: EtapaSvo) => e.id !== undefined && realizadas.has(e.id);
  if (fixa(etapas[indice]!) || fixa(etapas[alvo]!)) return roteiro;
  const novas = [...etapas];
  [novas[indice], novas[alvo]] = [novas[alvo]!, novas[indice]!];
  if (!sequenciaValida(novas)) return roteiro;
  return { ...roteiro, etapas: novas };
}

export type ProblemaRoteiroSvo = { campo: string; mensagem: string };

export const rotuloEtapa = (etapa: Pick<EtapaSvo, 'tipo' | 'ordemId'>) =>
  `${etapa.tipo === 'COLETA' ? 'Coleta' : 'Entrega'} da ordem #${etapa.ordemId}`;

/** Avisos antes de enviar. O servidor continua decidindo. */
export function validarRoteiroSvo(roteiro: RoteiroSvo): ProblemaRoteiroSvo[] {
  const problemas: ProblemaRoteiroSvo[] = [];
  const conferir = (local: LocalSvo, campo: string, nome: string) => {
    const texto = local.endereco.trim();
    if (!texto) problemas.push({ campo, mensagem: `Informe o endereço ${nome}.` });
    else if (texto.length > 255) problemas.push({ campo, mensagem: `O endereço ${nome} passa de 255 caracteres.` });
  };
  conferir(roteiro.origem, 'origem', 'de origem');
  roteiro.etapas.forEach((e) => conferir(e, e.chave, `da ${rotuloEtapa(e).toLowerCase()}`));
  conferir(roteiro.destinoFinal, 'destinoFinal', 'do destino final');

  const contagem = new Map<string, number>();
  roteiro.etapas.forEach((e) => contagem.set(chaveEtapa(e.tipo, e.ordemId), (contagem.get(chaveEtapa(e.tipo, e.ordemId)) ?? 0) + 1));
  const ordens = new Set(roteiro.etapas.map((e) => e.ordemId));
  for (const ordemId of ordens) {
    if (contagem.get(chaveEtapa('COLETA', ordemId)) !== 1 || contagem.get(chaveEtapa('ENTREGA', ordemId)) !== 1) {
      problemas.push({ campo: 'etapas', mensagem: `A ordem #${ordemId} precisa de uma coleta e uma entrega.` });
    }
  }
  if (!sequenciaValida(roteiro.etapas)) {
    problemas.push({ campo: 'etapas', mensagem: 'Cada entrega precisa vir depois da coleta da mesma ordem.' });
  }
  return problemas;
}

/** Pontos na ordem do percurso, com `null` onde falta coordenada. */
export function pontosDoRoteiroSvo(roteiro: RoteiroSvo): (CoordenadaMapa | null)[] {
  return [roteiro.origem, ...roteiro.etapas, roteiro.destinoFinal].map((l) => l.coordenadas ?? null);
}
