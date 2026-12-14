import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { evidenciaGeograficaSchema, EvidenciaGeografica } from '../validators/historicoGeograficoSchemas';
import { geometriaPolyline5Compativel, polyline5Valida } from './mapasProvedores';

const MAXIMO_PONTOS_CHAMADA = 50;
const MAXIMO_CHAMADAS_CONSULTA = 8;
const MAXIMO_PRECISAO_METROS = 150;
const CONFIANCA_MINIMA = 0.7;
const LIMITE_RESPOSTA_BYTES = 384 * 1024;
type EvidenciaGeograficaEntrada = z.input<typeof evidenciaGeograficaSchema>;

export type TrechoRodoviarioHistorico = {
  id: string;
  classificacao: 'RECONSTRUIDO' | 'ESTIMADO';
  origemEstimativa: 'AMOSTRAS_DENSAS' | 'EVIDENCIAS_ESPARSAS' | 'LACUNA';
  metodo: 'OSRM_MATCH' | 'OSRM_ROUTE';
  inicioEm: string;
  fimEm: string;
  distanciaMetros: number;
  confianca: number | null;
  geometria: string;
};

export type EstadoReconstrucaoHistorica =
  | 'DESATIVADO'
  | 'RETENCAO'
  | 'CONTINUIDADE_INDETERMINADA'
  | 'SEM_EVIDENCIAS'
  | 'SEM_CORRESPONDENCIA'
  | 'PARCIAL'
  | 'DISPONIVEL';

export interface ConfiguracaoRoteamentoHistorico {
  ativo: boolean;
  baseUrl: string | null;
  timeoutMs: number;
  http?: typeof fetch;
}

export interface ResultadoRoteamentoHistorico {
  estado: EstadoReconstrucaoHistorica;
  trechos: TrechoRodoviarioHistorico[];
}

type Ponto = {
  id: string;
  coordenadas: { latitude: number; longitude: number };
  horario: string;
  instante: number;
  precisaoMetros: number | null;
  baixaPrecisao: boolean;
  tipo: EvidenciaGeografica['tipo'];
};

const coordenadaValida = (p: Ponto['coordenadas']) =>
  Number.isFinite(p.latitude) && Math.abs(p.latitude) <= 90 &&
  Number.isFinite(p.longitude) && Math.abs(p.longitude) <= 180;

const geometriaRotaSchema = z.object({
  code: z.string(),
  routes: z.array(z.object({
    distance: z.number().finite().nonnegative(),
    geometry: z.string().min(4).max(256 * 1024).refine(polyline5Valida),
  })).optional(),
});

const geometriaMatchSchema = z.object({
  code: z.string(),
  matchings: z.array(z.object({
    confidence: z.number().finite().min(0).max(1),
    distance: z.number().finite().nonnegative(),
    geometry: z.string().min(4).max(256 * 1024).refine(polyline5Valida),
  })).optional(),
  tracepoints: z.array(z.union([
    z.object({ matchings_index: z.number().int().nonnegative() }), z.null(),
  ])).optional(),
});

function dividirEmPartes(pontos: Ponto[]): Ponto[][] {
  const partes: Ponto[][] = [];
  for (let inicio = 0; inicio < pontos.length - 1; inicio += MAXIMO_PONTOS_CHAMADA - 1) {
    partes.push(pontos.slice(inicio, inicio + MAXIMO_PONTOS_CHAMADA));
  }
  return partes;
}

function sequenciasContinuas(
  evidencias: EvidenciaGeograficaEntrada[],
  intervaloMaximoMs: number,
  permiteEstimativaDeLacuna: boolean,
): { grupos: Ponto[][]; lacunasEstimaveis: [Ponto, Ponto][] } {
  const eventos = evidencias.map((evidencia, indice) => {
    const horario = evidencia.tipo === 'LACUNA'
      ? evidencia.lacunaInicioEm
      : evidencia.capturadoEm ?? evidencia.ocorridoEm;
    return { evidencia, indice, horario: horario ?? '', instante: Date.parse(horario ?? '') };
  }).sort((a, b) => {
    const aValido = Number.isFinite(a.instante);
    const bValido = Number.isFinite(b.instante);
    if (aValido && bValido && a.instante !== b.instante) return a.instante - b.instante;
    if (aValido !== bValido) return aValido ? -1 : 1;
    return a.indice - b.indice;
  });

  const grupos: Ponto[][] = [];
  const lacunasEstimaveis: [Ponto, Ponto][] = [];
  let grupo: Ponto[] = [];
  let ultimo: Ponto | null = null;
  let origemLacuna: Ponto | null = null;
  let haLacuna = false;
  const fechar = () => {
    if (grupo.length >= 2) grupos.push(grupo);
    grupo = [];
  };

  for (const { evidencia, horario, instante } of eventos) {
    if (evidencia.tipo === 'LACUNA') {
      fechar();
      origemLacuna ??= ultimo;
      haLacuna = true;
      continue;
    }
    const elegivel = (evidencia.tipo === 'PONTO_PERIODICO' ||
      (evidencia.tipo === 'CHECKPOINT' && evidencia.origem === 'GPS')) &&
      evidencia.coordenadas !== null && Number.isFinite(instante) && coordenadaValida(evidencia.coordenadas);
    if (!elegivel || evidencia.coordenadas === null || evidencia.baixaPrecisao ||
        (evidencia.precisaoMetros !== null && evidencia.precisaoMetros > MAXIMO_PRECISAO_METROS)) {
      fechar();
      origemLacuna ??= ultimo;
      haLacuna = true;
      continue;
    }

    const atual: Ponto = {
      id: evidencia.id,
      coordenadas: evidencia.coordenadas,
      horario,
      instante,
      precisaoMetros: evidencia.precisaoMetros ?? null,
      baixaPrecisao: Boolean(evidencia.baixaPrecisao),
      tipo: evidencia.tipo,
    };
    const intervalo = ultimo ? atual.instante - ultimo.instante : null;
    if (ultimo && !haLacuna && (intervalo === null || intervalo <= 0 || intervalo > intervaloMaximoMs)) {
      fechar();
      if (intervalo !== null && intervalo > intervaloMaximoMs) {
        origemLacuna = ultimo;
        haLacuna = true;
      } else {
        origemLacuna = null;
        haLacuna = true;
      }
    }
    if (haLacuna) {
      const mesmaCoordenada =
        origemLacuna !== null &&
        origemLacuna.coordenadas.latitude === atual.coordenadas.latitude &&
        origemLacuna.coordenadas.longitude === atual.coordenadas.longitude;
      if (permiteEstimativaDeLacuna && origemLacuna && origemLacuna.id !== atual.id && !mesmaCoordenada) {
        lacunasEstimaveis.push([origemLacuna, atual]);
      }
      grupo = [atual];
      origemLacuna = null;
      haLacuna = false;
    } else if (!grupo.length) {
      grupo = [atual];
    } else {
      const anterior = grupo[grupo.length - 1]!;
      if (anterior.coordenadas.latitude === atual.coordenadas.latitude &&
          anterior.coordenadas.longitude === atual.coordenadas.longitude) {
        grupo[grupo.length - 1] = atual;
      } else {
        grupo.push(atual);
      }
    }
    ultimo = atual;
  }
  fechar();
  return { grupos, lacunasEstimaveis };
}

export function criarRoteadorHistoricoGps(config: ConfiguracaoRoteamentoHistorico) {
  const http = config.http ?? ((...args: Parameters<typeof fetch>) => fetch(...args));
  let chamadasRecentes: number[] = [];

  function urlDoProvedor(servico: 'route' | 'match', pontos: Ponto[]): URL {
    const base = new URL(config.baseUrl!);
    base.pathname = `${base.pathname.replace(/\/$/, '')}/${servico}/v1/driving/` +
      pontos.map((p) => `${p.coordenadas.longitude},${p.coordenadas.latitude}`).join(';');
    base.search = new URLSearchParams({ overview: 'full', geometries: 'polyline', steps: 'false' }).toString();
    if (servico === 'match') {
      base.searchParams.set('timestamps', pontos.map((p) => String(Math.floor(p.instante / 1000))).join(';'));
      base.searchParams.set('radiuses', pontos.map((p) => String(Math.max(5, p.precisaoMetros ?? 30))).join(';'));
    }
    return base;
  }

  async function consultar(
    url: URL,
    signal: AbortSignal,
    limiteMs: number,
    orcamento: { chamadas: number },
  ): Promise<unknown> {
    const agora = Date.now();
    chamadasRecentes = chamadasRecentes.filter((chamada) => chamada > agora - 60_000);
    if (orcamento.chamadas >= MAXIMO_CHAMADAS_CONSULTA || chamadasRecentes.length >= 30 || limiteMs <= 0) {
      throw new Error('limite de roteamento histórico');
    }
    orcamento.chamadas++;
    chamadasRecentes.push(agora);
    const prazo = AbortSignal.timeout(Math.min(config.timeoutMs, limiteMs));
    const sinal = AbortSignal.any([signal, prazo]);
    const resposta = await http(url, {
      signal: sinal,
      redirect: 'error',
      headers: { Accept: 'application/json', 'User-Agent': 'FSPH-em-Movimento/1.0' },
    });
    if (!resposta.ok || !resposta.headers.get('content-type')?.toLowerCase().includes('application/json')) {
      await resposta.body?.cancel().catch(() => {});
      throw new Error('resposta indisponível do roteador histórico');
    }
    const declarado = Number(resposta.headers.get('content-length'));
    if (Number.isFinite(declarado) && declarado > LIMITE_RESPOSTA_BYTES) {
      await resposta.body?.cancel().catch(() => {});
      throw new Error('resposta grande do roteador histórico');
    }
    const leitor = resposta.body?.getReader();
    if (!leitor) throw new Error('resposta sem corpo do roteador histórico');
    let tamanho = 0;
    let texto = '';
    const decoder = new TextDecoder('utf-8', { fatal: true });
    try {
      while (true) {
        sinal.throwIfAborted();
        const { value, done } = await leitor.read();
        if (done) break;
        tamanho += value.byteLength;
        if (tamanho > LIMITE_RESPOSTA_BYTES) throw new Error('resposta grande do roteador histórico');
        texto += decoder.decode(value, { stream: true });
      }
      sinal.throwIfAborted();
      return JSON.parse(texto + decoder.decode()) as unknown;
    } catch (erro) {
      await leitor.cancel().catch(() => {});
      throw erro;
    } finally {
      leitor.releaseLock();
    }
  }

  async function reconstruir(
    evidencias: EvidenciaGeograficaEntrada[],
    opcoes: { permiteEstimativaDeLacuna: boolean; intervaloMaximoMs?: number; signal?: AbortSignal },
  ): Promise<ResultadoRoteamentoHistorico> {
    if (!config.ativo || !config.baseUrl) return { estado: 'DESATIVADO', trechos: [] };
    if (!opcoes.permiteEstimativaDeLacuna) return { estado: 'RETENCAO', trechos: [] };
    if (opcoes.intervaloMaximoMs === undefined || !Number.isFinite(opcoes.intervaloMaximoMs) || opcoes.intervaloMaximoMs <= 0) {
      const temEvidenciaGps = evidencias.some((evidencia) =>
        evidencia.tipo === 'PONTO_PERIODICO' || (evidencia.tipo === 'CHECKPOINT' && evidencia.origem === 'GPS'));
      return { estado: temEvidenciaGps ? 'CONTINUIDADE_INDETERMINADA' : 'SEM_EVIDENCIAS', trechos: [] };
    }
    const { grupos, lacunasEstimaveis } = sequenciasContinuas(
      evidencias, opcoes.intervaloMaximoMs, opcoes.permiteEstimativaDeLacuna,
    );
    if (!grupos.length && !lacunasEstimaveis.length) return { estado: 'SEM_EVIDENCIAS', trechos: [] };
    const signal = opcoes.signal ?? new AbortController().signal;
    const limiteConsulta = Date.now() + config.timeoutMs;
    const orcamento = { chamadas: 0 };
    const trechos: TrechoRodoviarioHistorico[] = [];
    let falhas = false;
    let parcial = false;
    const incluir = (trecho: Omit<TrechoRodoviarioHistorico, 'id'>, pontos: Ponto[]) => {
      const identidade = [trecho.metodo, trecho.origemEstimativa, ...pontos.flatMap((ponto) => [ponto.id, ponto.horario])].join('\0');
      const id = `gps-${createHash('sha256').update(identidade).digest('hex').slice(0, 32)}`;
      trechos.push({ ...trecho, id });
    };

    const consultarRota = async (pontos: Ponto[], origemEstimativa: 'EVIDENCIAS_ESPARSAS' | 'LACUNA') => {
      try {
        const dados = geometriaRotaSchema.safeParse(await consultar(
          urlDoProvedor('route', pontos), signal, limiteConsulta - Date.now(), orcamento,
        ));
        if (!dados.success || dados.data.code !== 'Ok' || dados.data.routes?.length !== 1) {
          falhas = true;
          return;
        }
        const rota = dados.data.routes[0]!;
        if (!geometriaPolyline5Compativel(
          rota.geometry,
          pontos.map((ponto) => ponto.coordenadas),
          rota.distance,
          pontos.map((ponto) => ponto.precisaoMetros),
        )) {
          falhas = true;
          return;
        }
        incluir({
          classificacao: 'ESTIMADO', origemEstimativa, metodo: 'OSRM_ROUTE',
          inicioEm: pontos[0]!.horario, fimEm: pontos[pontos.length - 1]!.horario,
          distanciaMetros: Math.round(rota.distance), confianca: null, geometria: rota.geometry,
        }, pontos);
      } catch (erro) {
        if (signal.aborted) throw erro;
        falhas = true;
      }
    };

    for (const grupo of grupos) {
      for (const parte of dividirEmPartes(grupo)) {
        signal.throwIfAborted();
        const denso = parte.length >= 3 && parte.filter((p) => p.tipo === 'PONTO_PERIODICO').length >= 3 &&
          parte.every((p) => p.precisaoMetros !== null && !p.baixaPrecisao) &&
          parte.every((p, i) => i === 0 || Math.floor(p.instante / 1000) > Math.floor(parte[i - 1]!.instante / 1000));
        if (!denso) {
          await consultarRota(parte, 'EVIDENCIAS_ESPARSAS');
          continue;
        }
        try {
          const dados = geometriaMatchSchema.safeParse(await consultar(
            urlDoProvedor('match', parte), signal, limiteConsulta - Date.now(), orcamento,
          ));
          if (!dados.success || dados.data.code !== 'Ok' || !dados.data.matchings || !dados.data.tracepoints ||
              dados.data.tracepoints.length !== parte.length) {
            falhas = true;
            continue;
          }
          const atribuicoes = new Map<number, number[]>();
          dados.data.tracepoints.forEach((ponto, indice) => {
            if (!ponto) { parcial = true; return; }
            const indices = atribuicoes.get(ponto.matchings_index) ?? [];
            indices.push(indice);
            atribuicoes.set(ponto.matchings_index, indices);
          });
          for (const [indice, amostras] of atribuicoes) {
            const correspondencia = dados.data.matchings[indice];
            if (!correspondencia || amostras.length < 2 || amostras.at(-1)! - amostras[0]! + 1 !== amostras.length ||
                correspondencia.confidence < CONFIANCA_MINIMA) {
              parcial = true;
              continue;
            }
            const pontosAssociados = parte.slice(amostras[0]!, amostras.at(-1)! + 1);
            if (!geometriaPolyline5Compativel(
              correspondencia.geometry,
              pontosAssociados.map((ponto) => ponto.coordenadas),
              correspondencia.distance,
              pontosAssociados.map((ponto) => ponto.precisaoMetros),
            )) {
              parcial = true;
              continue;
            }
            incluir({
              classificacao: 'RECONSTRUIDO', origemEstimativa: 'AMOSTRAS_DENSAS', metodo: 'OSRM_MATCH',
              inicioEm: parte[amostras[0]!]!.horario, fimEm: parte[amostras.at(-1)!]!.horario,
              distanciaMetros: Math.round(correspondencia.distance), confianca: correspondencia.confidence,
              geometria: correspondencia.geometry,
            }, pontosAssociados);
          }
          if (atribuicoes.size === 0) falhas = true;
        } catch (erro) {
          if (signal.aborted) throw erro;
          falhas = true;
        }
      }
    }
    for (const [origem, destino] of lacunasEstimaveis) {
      signal.throwIfAborted();
      await consultarRota([origem, destino], 'LACUNA');
    }
    const estado = trechos.length === 0
      ? (falhas || parcial ? 'SEM_CORRESPONDENCIA' : 'SEM_EVIDENCIAS')
      : (falhas || parcial ? 'PARCIAL' : 'DISPONIVEL');
    return { estado, trechos };
  }

  return { reconstruir };
}
