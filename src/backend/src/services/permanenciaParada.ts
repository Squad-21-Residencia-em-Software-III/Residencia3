import { coordenadasSchema, type CoordenadasMapa } from '../validators/mapasSchemas';

export interface IdentidadeParadaPermanencia {
  viagemId: number;
  motoristaId: number;
  paradaId: number;
  versaoRoteiro: number;
}

export interface AmostraPermanencia extends IdentidadeParadaPermanencia {
  id?: number;
  geracao?: string | null;
  sequencia?: number | null;
  tipo: 'GPS_REAL' | 'ESTIMATIVA' | 'LACUNA';
  coordenadas: CoordenadasMapa | null;
  precisaoMetros: number | null;
  capturadoEm: number;
  recebidoEm: number;
}

export interface ParametrosPermanenciaParada {
  intervaloMaximoMs: number;
  precisaoMaximaMetros: number;
  // Janela máxima entre a última amostra contínua válida e o instante de confirmação ("agora").
  frescorMaximoMs?: number;
  // Tolerância conservadora para pequeno descompasso de relógio entre aparelho e servidor.
  toleranciaRelogioMs?: number;
}

const CINCO_MINUTOS_MS = 5 * 60_000;
const UM_MINUTO_MS = 60_000;
const RAIO_METROS = 100;
const TOLERANCIA_RELOGIO_PADRAO_MS = 5_000;
const rad = (graus: number) => graus * Math.PI / 180;

export function distanciaMetros(a: CoordenadasMapa, b: CoordenadasMapa): number {
  const seno = Math.sin(rad(b.latitude - a.latitude) / 2) ** 2 +
    Math.cos(rad(a.latitude)) * Math.cos(rad(b.latitude)) * Math.sin(rad(b.longitude - a.longitude) / 2) ** 2;
  return 2 * 6_371_000 * Math.asin(Math.sqrt(Math.max(0, Math.min(1, seno))));
}

function mesmaAmostra(a: AmostraPermanencia, b: AmostraPermanencia): boolean {
  return (
    a.tipo === b.tipo &&
    a.capturadoEm === b.capturadoEm &&
    a.precisaoMetros === b.precisaoMetros &&
    (a.coordenadas?.latitude ?? null) === (b.coordenadas?.latitude ?? null) &&
    (a.coordenadas?.longitude ?? null) === (b.coordenadas?.longitude ?? null)
  );
}

function identidadeCadeiaValida(ponto: AmostraPermanencia): { geracao: string; sequencia: number } | null {
  if (typeof ponto.geracao !== 'string') return null;
  const geracao = ponto.geracao.trim();
  if (geracao.length === 0) return null;
  if (
    typeof ponto.sequencia !== 'number' ||
    !Number.isSafeInteger(ponto.sequencia) ||
    ponto.sequencia <= 0
  ) {
    return null;
  }
  return { geracao, sequencia: ponto.sequencia };
}

/**
 * Avalia permanência automática exclusivamente para paradas administrativas (regra C03):
 * - Exige flag habilitada, operação ADMINISTRATIVA (nunca SVO), parada pendente e pedido sem resposta.
 * - Exige cumulativamente >= 5 min sem resposta ao pedido persistido E >= 1 min contínuo real dentro de 100 m
 *   mantido até a janela de frescor de `agora` (permanência antiga após saída ou lacuna nunca confirma).
 * - Exige continuidade verificável da cadeia de captura SCRUM-291 (mesma geração não vazia e sequências
 *   estritamente contíguas `n -> n + 1`, permitindo recomposição de lotes recebidos fora de ordem, mas
 *   reiniciando o segmento em troca de geração, sequência faltante, lacuna ou identidade ausente/incompatível).
 * - Deduplica reenvios idênticos pela identidade persistida (#258/#262) e rejeita conflito de conteúdo.
 */
export function avaliarPermanenciaParada(contexto: {
  habilitada: boolean;
  operacao: 'ADMINISTRATIVA' | 'SVO';
  parada: IdentidadeParadaPermanencia & { coordenadas: CoordenadasMapa; pendente: boolean };
  pedido: IdentidadeParadaPermanencia & { registradoEm: number; respondido: boolean };
  agora: number;
  amostras: readonly AmostraPermanencia[];
  parametros?: ParametrosPermanenciaParada;
}): AmostraPermanencia | null {
  const { operacao, parada, pedido, agora, parametros } = contexto;
  const mesmoVinculo = (item: IdentidadeParadaPermanencia) =>
    item.viagemId === parada.viagemId &&
    item.motoristaId === parada.motoristaId &&
    item.paradaId === parada.paradaId &&
    item.versaoRoteiro === parada.versaoRoteiro;

  if (
    !contexto.habilitada ||
    operacao !== 'ADMINISTRATIVA' ||
    !parada.pendente ||
    pedido.respondido ||
    !mesmoVinculo(pedido) ||
    !Number.isFinite(agora) ||
    !Number.isFinite(pedido.registradoEm) ||
    agora - pedido.registradoEm < CINCO_MINUTOS_MS ||
    !coordenadasSchema.safeParse(parada.coordenadas).success ||
    !parametros ||
    !Number.isFinite(parametros.precisaoMaximaMetros) ||
    parametros.precisaoMaximaMetros <= 0 ||
    !Number.isFinite(parametros.intervaloMaximoMs) ||
    parametros.intervaloMaximoMs <= 0 ||
    parametros.intervaloMaximoMs >= UM_MINUTO_MS
  ) {
    return null;
  }

  const toleranciaRelogioMs = parametros.toleranciaRelogioMs ?? TOLERANCIA_RELOGIO_PADRAO_MS;
  const frescorMaximoMs = parametros.frescorMaximoMs ?? parametros.intervaloMaximoMs;
  if (
    !Number.isFinite(toleranciaRelogioMs) ||
    toleranciaRelogioMs < 0 ||
    !Number.isFinite(frescorMaximoMs) ||
    frescorMaximoMs <= 0
  ) {
    return null;
  }

  // Filtra amostras do vínculo da operação e deduplica reenvios idênticos preservando detecção de conflito.
  const porChavePersistida = new Map<string, AmostraPermanencia>();
  const porTimestamp = new Map<number, AmostraPermanencia>();
  const ordenaveis: AmostraPermanencia[] = [];

  for (const ponto of contexto.amostras) {
    if (!mesmoVinculo(ponto)) continue;
    if (!Number.isFinite(ponto.capturadoEm) || !Number.isFinite(ponto.recebidoEm)) {
      return null;
    }
    const idCadeia = identidadeCadeiaValida(ponto);
    if (idCadeia) {
      const chave = `${idCadeia.geracao}:${idCadeia.sequencia}`;
      const existente = porChavePersistida.get(chave);
      if (existente) {
        if (!mesmaAmostra(existente, ponto)) return null;
        continue;
      }
      const normalizada: AmostraPermanencia = {
        ...ponto,
        geracao: idCadeia.geracao,
        sequencia: idCadeia.sequencia,
      };
      porChavePersistida.set(chave, normalizada);
      ordenaveis.push(normalizada);
    } else {
      const existente = porTimestamp.get(ponto.capturadoEm);
      if (existente) {
        if (mesmaAmostra(existente, ponto)) continue;
        // Mesmo timestamp com conteúdo divergente (ex.: LACUNA ou outra coordenada) -> conservador: rejeita.
        return null;
      }
      porTimestamp.set(ponto.capturadoEm, ponto);
      ordenaveis.push(ponto);
    }
  }

  ordenaveis.sort((a, b) =>
    a.capturadoEm - b.capturadoEm ||
    (a.geracao ?? '').localeCompare(b.geracao ?? '') ||
    (a.sequencia ?? 0) - (b.sequencia ?? 0) ||
    a.recebidoEm - b.recebidoEm ||
    (a.id ?? 0) - (b.id ?? 0),
  );

  let inicioSegmento: number | undefined;
  let ultimoValido: (AmostraPermanencia & { geracao: string; sequencia: number }) | undefined;
  let confirmacaoSegmentoAtual: AmostraPermanencia | null = null;

  for (const ponto of ordenaveis) {
    const { coordenadas, precisaoMetros, capturadoEm, recebidoEm } = ponto;

    // Amostra futura em relação ao relógio do servidor ou além da tolerância de relógio quebra a continuidade.
    if (recebidoEm > agora || capturadoEm > recebidoEm + toleranciaRelogioMs) {
      inicioSegmento = undefined;
      ultimoValido = undefined;
      confirmacaoSegmentoAtual = null;
      continue;
    }

    // Amostra anterior à abertura do pedido (além da tolerância) é ignorada sem quebrar o segmento futuro.
    if (capturadoEm < pedido.registradoEm - toleranciaRelogioMs) {
      continue;
    }

    // Qualquer LACUNA, ESTIMATIVA, identidade de cadeia ausente/incompatível, imprecisão ou saída do raio de 100 m
    // invalida qualquer segmento anterior.
    const idCadeia = identidadeCadeiaValida(ponto);
    const foraDoRaioOuInvalida =
      !idCadeia ||
      ponto.tipo !== 'GPS_REAL' ||
      !coordenadas ||
      !coordenadasSchema.safeParse(coordenadas).success ||
      precisaoMetros === null ||
      !Number.isFinite(precisaoMetros) ||
      precisaoMetros < 0 ||
      precisaoMetros > parametros.precisaoMaximaMetros ||
      distanciaMetros(coordenadas, parada.coordenadas) + precisaoMetros > RAIO_METROS;

    if (foraDoRaioOuInvalida) {
      inicioSegmento = undefined;
      ultimoValido = undefined;
      confirmacaoSegmentoAtual = null;
      continue;
    }

    // Contrato SCRUM-291: continuidade real exige mesma geração e sequências estritamente contíguas (n -> n + 1),
    // além de respeitar intervaloMaximoMs. Troca de geração ou sequência faltante reinicia o segmento.
    const cadeiaContinua =
      inicioSegmento !== undefined &&
      ultimoValido !== undefined &&
      ultimoValido.geracao === idCadeia.geracao &&
      idCadeia.sequencia === ultimoValido.sequencia + 1 &&
      capturadoEm - ultimoValido.capturadoEm <= parametros.intervaloMaximoMs;

    if (!cadeiaContinua) {
      inicioSegmento = capturadoEm;
      confirmacaoSegmentoAtual = null;
    }

    ultimoValido = { ...ponto, geracao: idCadeia.geracao, sequencia: idCadeia.sequencia };
    if (capturadoEm - inicioSegmento! >= UM_MINUTO_MS) {
      confirmacaoSegmentoAtual = ponto;
    }
  }

  // Exige evidência após o prazo: uma lacuna ainda em trânsito não torna suficiente o ponto anterior à suspensão.
  if (!confirmacaoSegmentoAtual ||
      confirmacaoSegmentoAtual.capturadoEm < pedido.registradoEm + CINCO_MINUTOS_MS ||
      agora - confirmacaoSegmentoAtual.capturadoEm > frescorMaximoMs) {
    return null;
  }

  return confirmacaoSegmentoAtual;
}
