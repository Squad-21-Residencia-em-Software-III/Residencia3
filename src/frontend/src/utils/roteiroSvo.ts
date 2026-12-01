import { coordenadaMapaValida } from './geometriaRota';
import type { CoordenadaMapa, PontoRotaMapa } from '../types/mapa';

// Roteiro de um deslocamento SVO compartilhado (SCRUM-284). Cada ordem tem a coleta (local da ocorrência)
// e a entrega (destino próprio, que pode ser diferente entre ordens). O gestor define a sequência à mão,
// com uma regra fixa: a entrega de uma ordem só pode vir depois da coleta dela. Origem e destino final
// começam na sede do SVO quando o backend disponibiliza o endereço institucional.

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
  retornarOrigem?: boolean;
}

export interface OrdemParaRoteiro {
  ordemId: number;
  localOcorrencia: LocalSvo;
  destino?: LocalSvo;
}

const chaveEtapa = (tipo: TipoEtapaSvo, ordemId: number) => `${tipo.toLowerCase()}-${ordemId}`;

/** Roteiro inicial: sai da sede, coleta e entrega de cada ordem na ordem recebida, volta à sede. */
export function roteiroSvoInicial(ordens: OrdemParaRoteiro[], sede: LocalSvo | null): RoteiroSvo {
  const padrao = sede ?? { endereco: '', coordenadas: null };
  const copiar = ({ endereco, coordenadas }: LocalSvo): LocalSvo =>
    ({ endereco, coordenadas: coordenadas ? { ...coordenadas } : null });
  return {
    origem: copiar(padrao),
    etapas: ordens.flatMap((o) => [
      { ...copiar(o.localOcorrencia), chave: chaveEtapa('COLETA', o.ordemId), tipo: 'COLETA' as const, ordemId: o.ordemId },
      {
        ...copiar(o.destino ?? padrao),
        chave: chaveEtapa('ENTREGA', o.ordemId),
        tipo: 'ENTREGA' as const,
        ordemId: o.ordemId,
      },
    ]),
    destinoFinal: copiar(padrao),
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
  if (!Number.isInteger(indice) || (direcao !== -1 && direcao !== 1)) return roteiro;
  const etapa = etapas[indice];
  const vizinha = etapas[alvo];
  if (!etapa || !vizinha) return roteiro;
  const fixa = (e: EtapaSvo) => e.id !== undefined && realizadas.has(e.id);
  if (fixa(etapa) || fixa(vizinha)) return roteiro;
  const novas = [...etapas];
  [novas[indice], novas[alvo]] = [novas[alvo]!, novas[indice]!];
  if (!sequenciaValida(novas)) return roteiro;
  return { ...roteiro, etapas: novas };
}

export type ProblemaRoteiroSvo = { campo: string; mensagem: string };

export const rotuloEtapa = (etapa: Pick<EtapaSvo, 'tipo' | 'ordemId'>) =>
  `${etapa.tipo === 'COLETA' ? 'Coleta' : 'Entrega'} da ordem #${etapa.ordemId}`;

/** Avisos antes de enviar. O servidor continua decidindo. */
export function validarRoteiroSvo(roteiro: RoteiroSvo, ordensEsperadas?: ReadonlySet<number>): ProblemaRoteiroSvo[] {
  const problemas: ProblemaRoteiroSvo[] = [];
  const conferir = (local: LocalSvo, campo: string, nome: string) => {
    const texto = local.endereco.trim();
    if (!texto) problemas.push({ campo, mensagem: `Informe o endereço ${nome}.` });
    else if (texto.length > 255) problemas.push({ campo, mensagem: `O endereço ${nome} passa de 255 caracteres.` });
    if (local.coordenadas !== null && !coordenadaMapaValida(local.coordenadas)) {
      problemas.push({ campo, mensagem: 'Informe um par de coordenadas válido ou deixe-o vazio.' });
    }
  };
  conferir(roteiro.origem, 'origem', 'de origem');
  roteiro.etapas.forEach((e) => conferir(e, e.chave, `da ${rotuloEtapa(e).toLowerCase()}`));
  conferir(roteiro.destinoFinal, 'destinoFinal', 'do destino final');

  if (roteiro.etapas.length > 47) {
    problemas.push({ campo: 'etapas', mensagem: 'O roteiro aceita até 47 etapas.' });
  }
  const contagem = new Map<string, number>();
  roteiro.etapas.forEach((e) => contagem.set(chaveEtapa(e.tipo, e.ordemId), (contagem.get(chaveEtapa(e.tipo, e.ordemId)) ?? 0) + 1));
  const ordens = new Set(roteiro.etapas.map((e) => e.ordemId));
  if (ordens.size === 0) problemas.push({ campo: 'etapas', mensagem: 'Inclua pelo menos uma ordem.' });
  const chaves = new Set<string>();
  const ids = new Set<number>();
  for (const { chave, id, ordemId } of roteiro.etapas) {
    if (!chave.trim() || chaves.has(chave) || (id !== undefined && ids.has(id))) {
      problemas.push({ campo: 'etapas', mensagem: 'As etapas precisam ter identificadores únicos.' });
    }
    chaves.add(chave);
    if (id !== undefined) ids.add(id);
    if (!Number.isSafeInteger(ordemId) || ordemId < 1) {
      problemas.push({ campo: 'etapas', mensagem: 'Há uma etapa com identificador de ordem inválido.' });
    }
  }
  if (ordensEsperadas) {
    for (const ordem of ordens) {
      if (!ordensEsperadas.has(ordem)) problemas.push({ campo: 'etapas', mensagem: 'Há uma ordem fora do deslocamento.' });
    }
  }
  for (const ordemId of ordensEsperadas ? new Set([...ordensEsperadas, ...ordens]) : ordens) {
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

/** Campos editáveis aceitos pelo contrato estrito do backend. A sequência vem do array. */
export function serializarRoteiroSvo(roteiro: RoteiroSvo): RoteiroSvo {
  const local = ({ endereco, coordenadas }: LocalSvo): LocalSvo => ({ endereco: endereco.trim(), coordenadas });
  return {
    origem: local(roteiro.origem),
    destinoFinal: local(roteiro.destinoFinal),
    retornarOrigem: roteiro.retornarOrigem ?? false,
    etapas: roteiro.etapas.map(({ id, chave, tipo, ordemId, ...ponto }) => ({
      ...local(ponto), id, chave, tipo, ordemId,
    })),
  };
}

export function pontosVisuaisRoteiroSvo(roteiro: RoteiroSvo): PontoRotaMapa[] {
  return [
    { tipo: 'ORIGEM', rotulo: 'Saída', ...roteiro.origem },
    ...roteiro.etapas.map((etapa, i) => ({
      id: etapa.chave, tipo: 'PARADA' as const, ordem: i + 1, rotulo: rotuloEtapa(etapa),
      endereco: etapa.endereco, coordenadas: etapa.coordenadas,
    })),
    { tipo: 'DESTINO', rotulo: 'Destino final', ...roteiro.destinoFinal },
    ...(roteiro.retornarOrigem ? [{ tipo: 'RETORNO' as const, rotulo: 'Retorno à origem', ...roteiro.origem }] : []),
  ];
}
