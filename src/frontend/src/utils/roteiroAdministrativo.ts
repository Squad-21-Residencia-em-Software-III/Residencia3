import type { CoordenadaMapa } from '../types/mapa';

// Roteiro administrativo com várias paradas (SCRUM-282). Mesmo formato do `roteiroAdministrativoSchema` da
// SCRUM-281 (#240): origem, destino, até 8 paradas em ordem manual (Q13 e Q14) e retorno opcional (Q15).
// O horário é da viagem inteira (Q18) e fica nos campos que o formulário já tem.

export const MAXIMO_PARADAS = 8;

export interface LocalRoteiro {
  endereco: string;
  coordenadas: CoordenadaMapa | null;
}

export interface ParadaRoteiro extends LocalRoteiro {
  /** Chave da tela, estável ao reordenar. */
  chave: string;
  /** Id da parada já salva (revisão de roteiro). */
  id?: number;
}

export interface RoteiroEditavel {
  origem: LocalRoteiro;
  destino: LocalRoteiro;
  paradas: ParadaRoteiro[];
  retornarOrigem: boolean;
}

export const localVazio = (): LocalRoteiro => ({ endereco: '', coordenadas: null });

export const roteiroVazio = (): RoteiroEditavel => ({
  origem: localVazio(),
  destino: localVazio(),
  paradas: [],
  retornarOrigem: false,
});

let sequencia = 0;
export const novaParada = (): ParadaRoteiro => ({ ...localVazio(), chave: `parada-${Date.now()}-${(sequencia += 1)}` });

/** Troca a parada de lugar com a vizinha; preserva a posição de toda parada decidida (Q17). */
export function moverParada(
  roteiro: RoteiroEditavel,
  indice: number,
  direcao: -1 | 1,
  bloqueadas: ReadonlySet<number> = new Set(),
): RoteiroEditavel {
  const alvo = indice + direcao;
  const { paradas } = roteiro;
  const atual = paradas[indice];
  const vizinha = paradas[alvo];
  if (!atual || !vizinha || paradaDecidida(atual, bloqueadas) || paradaDecidida(vizinha, bloqueadas)) {
    return roteiro;
  }
  const novas = [...paradas];
  [novas[indice], novas[alvo]] = [novas[alvo]!, novas[indice]!];
  return { ...roteiro, paradas: novas };
}

export function paradaDecidida(parada: ParadaRoteiro, decididas: ReadonlySet<number>): boolean {
  return parada.id !== undefined && decididas.has(parada.id);
}

/** Remover uma anterior também mudaria a posição histórica de uma parada decidida. */
export function podeRemoverParada(paradas: ParadaRoteiro[], indice: number, decididas: ReadonlySet<number>): boolean {
  return Boolean(paradas[indice]) && !paradas.slice(indice).some((parada) => paradaDecidida(parada, decididas));
}

export type ProblemaRoteiro = { campo: string; mensagem: string };

/** Mesmas regras de entrada da SCRUM-281, para avisar antes de enviar. O servidor continua decidindo. */
export function validarRoteiro(roteiro: RoteiroEditavel): ProblemaRoteiro[] {
  const problemas: ProblemaRoteiro[] = [];
  const conferir = (local: LocalRoteiro, campo: string, nome: string) => {
    const texto = local.endereco.trim();
    if (!texto) problemas.push({ campo, mensagem: `Informe o endereço ${nome}.` });
    else if (texto.length > 255) problemas.push({ campo, mensagem: `O endereço ${nome} passa de 255 caracteres.` });
  };
  conferir(roteiro.origem, 'origem', 'de origem');
  roteiro.paradas.forEach((p, i) => conferir(p, `parada-${p.chave}`, `da parada ${i + 1}`));
  conferir(roteiro.destino, 'destino', 'de destino');
  if (roteiro.paradas.length > MAXIMO_PARADAS) {
    problemas.push({ campo: 'paradas', mensagem: `São no máximo ${MAXIMO_PARADAS} paradas, além da origem e do destino.` });
  }
  return problemas;
}

/** Pontos na ordem do percurso (origem, paradas, destino), com `null` onde falta coordenada. */
export function pontosDoRoteiro(roteiro: RoteiroEditavel): (CoordenadaMapa | null)[] {
  return [roteiro.origem, ...roteiro.paradas, roteiro.destino].map((l) => l.coordenadas ?? null);
}

/** Corpo para a SCRUM-281: sem as chaves da tela, endereço sem espaços nas pontas. */
export function roteiroParaEnvio(roteiro: RoteiroEditavel, inicioPrevisto: string, fimPrevisto: string) {
  const local = ({ endereco, coordenadas }: LocalRoteiro) => ({ endereco: endereco.trim(), coordenadas });
  return {
    origem: local(roteiro.origem),
    destino: local(roteiro.destino),
    paradas: roteiro.paradas.map((p) => ({ ...local(p), ...(p.id !== undefined ? { id: p.id } : {}) })),
    retornarOrigem: roteiro.retornarOrigem,
    inicioPrevisto,
    fimPrevisto,
  };
}
