import { createHash } from 'node:crypto';
import { z } from 'zod';
import { AppError } from '../errors/AppError';
import {
  buscarMapaSchema, coordenadasSchema, reversoMapaSchema, rotaMapaSchema,
  unidadeMapaSchema, type CoordenadasMapa, type UnidadeMapa,
} from '../validators/mapasSchemas';
import { CacheMapas } from './mapasCache';
import { criarProvedoresMapa, FalhaProvedor, geometriaPolyline5Compativel, type RegistrarMetricaMapa, type RecursosProvedoresMapa } from './mapasProvedores';

type Operacao = 'buscar' | 'reverso' | 'rota';
type Photon = Awaited<ReturnType<RecursosProvedoresMapa['texto']>>;

export interface EnderecoMapa {
  fonte: 'viaCEP' | 'photon' | 'unidade';
  logradouro: string | null;
  numero: string | null;
  bairro: string | null;
  municipio: string | null;
  estado: string | null;
  cep: string | null;
  coordenadas: CoordenadasMapa | null;
  foraDeSergipe: boolean | null;
}

export interface BuscaMapa {
  resultados: EnderecoMapa[];
  degradado: boolean;
}

export type RotaMapa =
  | { aproximada: false; metodo: 'OSRM'; distanciaMetros: number; duracaoSegundos?: number; geometria: string; formatoGeometria: 'polyline5' }
  | { aproximada: true; metodo: 'HAVERSINE_APROXIMADO'; distanciaMetros: number; geometria: null; formatoGeometria: null };

type Resposta = BuscaMapa | RotaMapa;
type Solicitante = { sinal: AbortSignal; prazoMs: number };
type ConsultaEmCurso = { controle: AbortController; clientes: number; tarefa: Promise<Resposta> };

interface ConfiguracaoMapa {
  entradas: number;
  orcamentoMs: number;
  osrmBaseUrl?: string;
  http?: typeof fetch;
  agora?: () => number;
  registrar?: RegistrarMetricaMapa;
  consultarUnidade?: (unidade: UnidadeMapa, sinal: AbortSignal) => Promise<EnderecoMapa | null>;
}

function foraDeSergipe(estado: string | null): boolean | null {
  return estado === null ? null : !['se', 'br-se', 'sergipe'].includes(estado.trim().toLowerCase());
}

function normalizarPhoton(conteudo: Photon): EnderecoMapa[] {
  return conteudo.features.filter(({ properties }) => properties.countrycode === 'BR').map(({ properties, geometry }) => {
    const [longitude, latitude] = geometry.coordinates;
    const estado = properties.state || null;
    const nomeDaRegiao = ['city', 'state', 'country', 'county', 'district', 'locality'].includes(properties.type ?? '');
    return {
      fonte: 'photon',
      logradouro: properties.street || (nomeDaRegiao ? null : properties.name) || null,
      numero: properties.housenumber || null,
      bairro: properties.district || properties.locality || null,
      municipio: properties.city || (properties.type === 'city' ? properties.name : null) || null, estado,
      cep: properties.postcode || null,
      coordenadas: { latitude, longitude },
      foraDeSergipe: foraDeSergipe(estado),
    };
  });
}

const paraRad = (graus: number) => graus * Math.PI / 180;
function distanciaAproximada(pontos: CoordenadasMapa[]): number {
  let metros = 0;
  for (const [indice, ponto] of pontos.entries()) {
    const anterior = pontos[indice - 1];
    if (!anterior) continue;
    const lat1 = paraRad(anterior.latitude);
    const lat2 = paraRad(ponto.latitude);
    const seno = Math.sin((lat2 - lat1) / 2) ** 2 +
      Math.cos(lat1) * Math.cos(lat2) * Math.sin(paraRad(ponto.longitude - anterior.longitude) / 2) ** 2;
    metros += 2 * 6371000 * Math.asin(Math.sqrt(Math.min(1, Math.max(0, seno))));
  }
  return Math.round(metros * 1.3);
}

function aguardar<T>(tarefa: Promise<T>, sinal: AbortSignal): Promise<T> {
  let abortar: () => void;
  return new Promise<T>((resolve, reject) => {
    abortar = () => reject(sinal.reason);
    sinal.addEventListener('abort', abortar, { once: true });
    if (sinal.aborted) abortar();
    void tarefa.then(resolve, reject);
  }).finally(() => {
    sinal.removeEventListener('abort', abortar);
  });
}

export function criarMapasService(config: ConfiguracaoMapa) {
  const agora = config.agora ?? Date.now;
  const registrar = config.registrar ?? ((metrica) => console.log(JSON.stringify({
    timestamp: new Date().toISOString(), level: 'INFO', ...metrica,
  })));
  const provedores = criarProvedoresMapa(config.http ?? ((...args) => fetch(...args)), registrar, config.osrmBaseUrl);
  const cache = new CacheMapas<Resposta>(config.entradas, agora);
  const emCurso = new Map<string, ConsultaEmCurso>();
  let ativas = 0;

  function reservarConsulta(): void {
    if (ativas >= 8) throw new AppError('Consultas a mapas temporariamente ocupadas.', 503, 'MAPAS_OCUPADOS');
    ativas++;
  }

  async function comCache<T extends Resposta>(operacao: Operacao, parametros: unknown, solicitante: Solicitante,
    consultar: (sinal: AbortSignal) => Promise<T>): Promise<T> {
    solicitante.sinal.throwIfAborted();
    const prazoMs = Math.min(solicitante.prazoMs, config.orcamentoMs);
    if (prazoMs <= 0) throw new AppError('Tempo insuficiente para consultar mapas.', 503, 'MAPAS_ORCAMENTO');
    const chave = createHash('sha256').update(JSON.stringify([operacao, parametros])).digest('base64url');
    const emCache = cache.obter(chave);
    if (emCache) {
      registrar({ evento: 'mapas_cache', operacao, resultado: 'hit' });
      return emCache as T;
    }

    let consulta = emCurso.get(chave);
    if (consulta) {
      registrar({ evento: 'mapas_cache', operacao, resultado: 'deduplicado' });
    } else {
      reservarConsulta();
      registrar({ evento: 'mapas_cache', operacao, resultado: 'miss' });
      const controle = new AbortController();
      const prazo = AbortSignal.timeout(prazoMs);
      const sinal = AbortSignal.any([prazo, controle.signal]);
      const tarefa = consultar(sinal).then((valor) => {
        controle.signal.throwIfAborted();
        const reutilizavel = 'resultados' in valor
          ? !valor.degradado && valor.resultados.length > 0 && valor.resultados.every((item) => item.coordenadas !== null)
          : !valor.aproximada;
        if (reutilizavel && cache.guardar(chave, valor) > 0) {
          registrar({ evento: 'mapas_cache', operacao, resultado: 'eviccao' });
        }
        return valor;
      }).finally(() => {
        ativas--;
        if (prazo.aborted) registrar({ evento: 'mapas_orcamento', operacao });
        if (emCurso.get(chave)?.controle === controle) emCurso.delete(chave);
      });
      consulta = { controle, clientes: 0, tarefa };
      emCurso.set(chave, consulta);
    }

    const compartilhada = consulta;
    const sinalCliente = AbortSignal.any([solicitante.sinal, AbortSignal.timeout(solicitante.prazoMs + 100)]);
    const liberar = () => {
      compartilhada.clientes--;
      if (compartilhada.clientes === 0 && emCurso.get(chave) === compartilhada) {
        emCurso.delete(chave);
        compartilhada.controle.abort();
      }
    };
    try {
      compartilhada.clientes++;
      return await aguardar(compartilhada.tarefa, sinalCliente) as T;
    } catch (erro) {
      if (sinalCliente.aborted && !solicitante.sinal.aborted) {
        throw new AppError('Tempo insuficiente para consultar mapas.', 503, 'MAPAS_ORCAMENTO');
      }
      throw erro;
    } finally {
      liberar();
    }
  }

  async function buscar(query: z.infer<typeof buscarMapaSchema>, solicitante: Solicitante): Promise<BuscaMapa> {
    const alias = unidadeMapaSchema.safeParse(query.unidade ?? query.q?.toUpperCase());
    if (alias.success) {
      solicitante.sinal.throwIfAborted();
      const prazoMs = Math.min(solicitante.prazoMs, config.orcamentoMs);
      if (prazoMs <= 0) throw new AppError('Tempo insuficiente para consultar mapas.', 503, 'MAPAS_ORCAMENTO');
      const consultarUnidade = config.consultarUnidade;
      if (!consultarUnidade) return { resultados: [], degradado: false };

      const prazo = AbortSignal.timeout(prazoMs);
      const sinal = AbortSignal.any([solicitante.sinal, prazo]);
      reservarConsulta();
      // Cada requisição lê seu próprio estado confirmado, inclusive quando outra leitura ainda está em curso.
      const tarefa = Promise.resolve().then(() => consultarUnidade(alias.data, sinal)).finally(() => {
        ativas--;
        if (prazo.aborted) registrar({ evento: 'mapas_orcamento', operacao: 'buscar' });
      });
      try {
        const unidade = await aguardar(tarefa, sinal);
        return {
          resultados: unidade ? [{ ...unidade, coordenadas: unidade.coordenadas !== null && !coordenadasSchema.safeParse(unidade.coordenadas).success ? null : unidade.coordenadas }] : [],
          degradado: false,
        };
      } catch (erro) {
        if (prazo.aborted && !solicitante.sinal.aborted) {
          throw new AppError('Tempo insuficiente para consultar mapas.', 503, 'MAPAS_ORCAMENTO');
        }
        throw erro;
      }
    }
    return comCache('buscar', [query.cep, query.q?.toLocaleLowerCase('pt-BR')], solicitante, async (sinal) => {
      let enderecoSemCoordenadas: EnderecoMapa | undefined;
      try {
        if (!query.cep) {
          return { resultados: normalizarPhoton(await provedores.texto(query.q!, sinal)), degradado: false };
        }
        const endereco = await provedores.viaCep(query.cep, sinal);
        if ('erro' in endereco) return { resultados: [], degradado: false };
        const estado = endereco.estado || endereco.uf;
        enderecoSemCoordenadas = {
          fonte: 'viaCEP', logradouro: endereco.logradouro || null, numero: null, bairro: endereco.bairro || null,
          municipio: endereco.localidade, estado, cep: endereco.cep, coordenadas: null, foraDeSergipe: foraDeSergipe(estado),
        };
        const estruturado = normalizarPhoton(await provedores.estruturado(endereco, sinal));
        if (estruturado.length > 0) return { resultados: estruturado, degradado: false };
        const resultados = normalizarPhoton(await provedores.texto(
          [endereco.logradouro, endereco.bairro, endereco.localidade, estado, endereco.cep].filter(Boolean).join(', '), sinal,
        ));
        if (resultados.length > 0) return { resultados, degradado: false };
      } catch (erro) {
        if (!(erro instanceof FalhaProvedor)) throw erro;
      }
      return { resultados: enderecoSemCoordenadas ? [enderecoSemCoordenadas] : [], degradado: true };
    });
  }

  async function reverso(query: z.infer<typeof reversoMapaSchema>, solicitante: Solicitante): Promise<BuscaMapa> {
    const coordenadas = { latitude: query.lat, longitude: query.lon };
    return comCache('reverso', coordenadas, solicitante, async (sinal) => {
      try {
        const resultados = normalizarPhoton(await provedores.reverso(coordenadas, sinal));
        return { resultados, degradado: false };
      } catch (erro) {
        if (!(erro instanceof FalhaProvedor)) throw erro;
        throw new AppError('Consulta reversa indisponível. Informe o endereço manualmente.', 503, 'MAPAS_REVERSO_INDISPONIVEL');
      }
    });
  }

  async function rota(query: z.infer<typeof rotaMapaSchema>, solicitante: Solicitante): Promise<RotaMapa> {
    const faltantes = query.pontos.flatMap((ponto, indice) => ponto === null ? [indice] : []);
    if (faltantes.length > 0) {
      throw new AppError('A rota completa exige coordenadas de todos os pontos.', 422, 'ROTA_SEM_COORDENADAS', { metodo: 'INDISPONIVEL', pontos: faltantes });
    }
    const pontos = query.pontos.filter((ponto) => ponto !== null);
    if (query.retornarOrigem) pontos.push(pontos[0]!);
    return comCache('rota', pontos, solicitante, async (sinal) => {
      let resposta: Awaited<ReturnType<typeof provedores.rota>>;
      try {
        resposta = await provedores.rota(pontos, sinal);
      } catch (erro) {
        if (!(erro instanceof FalhaProvedor)) throw erro;
        return { aproximada: true, metodo: 'HAVERSINE_APROXIMADO', distanciaMetros: distanciaAproximada(pontos), geometria: null, formatoGeometria: null };
      }

      if (resposta.code === 'TooBig') {
        throw new AppError('O provedor não comporta a sequência pedida.', 422, 'ROTA_LIMITE_PROVEDOR', { metodo: 'INDISPONIVEL' });
      }
      if (resposta.code !== 'Ok') {
        throw new AppError('Não foi encontrada rota rodoviária para os pontos informados.', 422, 'ROTA_INDISPONIVEL', { metodo: 'INDISPONIVEL' });
      }
      const rota = resposta.routes[0]!;
      if (!geometriaPolyline5Compativel(rota.geometry, pontos, rota.distance)) {
        return {
          aproximada: true,
          metodo: 'HAVERSINE_APROXIMADO',
          distanciaMetros: distanciaAproximada(pontos),
          geometria: null,
          formatoGeometria: null,
        };
      }
      return {
        aproximada: false, metodo: 'OSRM', distanciaMetros: Math.round(rota.distance),
        ...(rota.duration === undefined ? {} : { duracaoSegundos: Math.round(rota.duration) }),
        geometria: rota.geometry, formatoGeometria: 'polyline5',
      };
    });
  }

  return { buscar, reverso, rota };
}
