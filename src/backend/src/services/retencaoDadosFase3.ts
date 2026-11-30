import type { Knex } from 'knex';
import { env } from '../config/env';
import type { FlagsOperacionais } from '../config/recursosOperacionais';

export type PoliticaRetencaoFase3 = 'externa' | 'gps_checkpoints' | 'gps_intermediarios';

export interface ArgumentosRetencaoFase3 {
  politica: PoliticaRetencaoFase3;
  aplicar: boolean;
  limite: number;
  lotes: number;
  motivo: string;
  executorId?: number;
}

export interface ResultadoLoteRetencao {
  politica: PoliticaRetencaoFase3;
  modo: 'simulacao' | 'aplicacao';
  elegiveis: number;
  tratados: number;
  bloqueadosPreservacao?: number;
  bloqueadosRevisao?: number;
  bloqueadosCopias?: number;
  inventariados?: number;
}


const FLAG_POR_POLITICA: Record<PoliticaRetencaoFase3, keyof FlagsOperacionais> = {
  externa: 'retencaoExterna',
  gps_checkpoints: 'retencaoGpsCheckpoints',
  gps_intermediarios: 'retencaoGpsIntermediarios',
};

const MOTIVO_REGEX = /^[A-Z][A-Z0-9_]{4,99}$/;

export function lerArgumentosRetencaoDados(argv: readonly string[]): ArgumentosRetencaoFase3 {
  let politica: PoliticaRetencaoFase3 = 'externa';
  let aplicar = false;
  let limite = 100;
  let lotes = 1;
  let motivo: string | undefined;
  let executorId: number | undefined;

  for (const arg of argv) {
    if (arg === '--aplicar') {
      aplicar = true;
    } else if (arg.startsWith('--politica=')) {
      const val = arg.slice('--politica='.length);
      if (val !== 'externa' && val !== 'gps_checkpoints' && val !== 'gps_intermediarios') {
        throw new Error('Política inválida. Use externa, gps_checkpoints ou gps_intermediarios.');
      }
      politica = val;
    } else if (arg.startsWith('--limite=')) {
      limite = Number(arg.slice('--limite='.length));
      if (!Number.isInteger(limite) || limite < 1 || limite > 500) {
        throw new Error('--limite deve ser um inteiro entre 1 e 500.');
      }
    } else if (arg.startsWith('--lotes=')) {
      lotes = Number(arg.slice('--lotes='.length));
      if (!Number.isInteger(lotes) || lotes < 1 || lotes > 50) {
        throw new Error('--lotes deve ser um inteiro entre 1 e 50.');
      }
    } else if (arg.startsWith('--motivo=')) {
      motivo = arg.slice('--motivo='.length).trim();
      if (!MOTIVO_REGEX.test(motivo)) {
        throw new Error('--motivo deve seguir o padrão categorizado ^[A-Z][A-Z0-9_]{4,99}$.');
      }
    } else if (arg.startsWith('--executor-id=')) {
      executorId = Number(arg.slice('--executor-id='.length));
      if (!Number.isInteger(executorId) || executorId <= 0) {
        throw new Error('--executor-id deve ser um inteiro positivo.');
      }
    } else {
      throw new Error('Argumento não reconhecido ou não permitido.');
    }
  }

  return { politica, aplicar, limite, lotes, motivo: motivo ?? (politica === 'gps_intermediarios'
    ? 'RETENCAO_GPS_90_DIAS' : 'RETENCAO_12_MESES'), executorId };
}

function garantirPoliticaAutorizadaParaAplicacao(
  politica: PoliticaRetencaoFase3,
  flags: FlagsOperacionais
): void {
  const flag = FLAG_POR_POLITICA[politica];
  if (!flags[flag]) {
    throw new Error(
      `Retenção "${politica}" bloqueada: ative a flag operacional e as três autorizações obrigatórias (inventário, simulação e autorização formal) antes de usar --aplicar.`
    );
  }
}

async function simular(db: Knex, opcoes: ArgumentosRetencaoFase3, credencialDedicada: boolean): Promise<ResultadoLoteRetencao[]> {
  const base = { politica: opcoes.politica, modo: 'simulacao' as const, tratados: 0 };
  const tabela = {
    externa: 'retencao_fase3_externa_inventario',
    gps_checkpoints: 'retencao_fase3_checkpoints',
    gps_intermediarios: 'retencao_fase3_intermediarios',
  }[opcoes.politica];
  const { rows: [contagem] } = await db.raw<
    { rows: Array<{ total: string; elegiveis: string; preservacao: string; revisao: string; copias: string }> }
  >(credencialDedicada ? 'SELECT * FROM retencao_fase3.simular(?)' : `
    SELECT count(*) AS total, count(*) FILTER (WHERE situacao = 'elegivel') AS elegiveis,
           count(*) FILTER (WHERE situacao = 'preservacao') AS preservacao,
           count(*) FILTER (WHERE situacao = 'revisao') AS revisao,
           count(*) FILTER (WHERE situacao = 'copias') AS copias
    FROM public.??
  `, [credencialDedicada ? opcoes.politica : tabela]);
  // Uma leitura consistente basta para distribuir a contagem sem reler registros entre lotes.
  let restantes = Number(contagem!.elegiveis);
  const resultados: ResultadoLoteRetencao[] = [];
  do {
    const elegiveis = Math.min(restantes, opcoes.limite);
    resultados.push({ ...base, elegiveis });
    restantes -= elegiveis;
  } while (restantes > 0 && resultados.length < opcoes.lotes);
  Object.assign(resultados[0]!, {
    inventariados: Number(contagem!.total),
    bloqueadosPreservacao: Number(contagem!.preservacao),
    bloqueadosRevisao: Number(contagem!.revisao),
    bloqueadosCopias: Number(contagem!.copias),
  });
  return resultados;
}

export async function executarRetencaoDadosFase3(
  db: Knex,
  opcoes: ArgumentosRetencaoFase3,
  flags: FlagsOperacionais = env.recursosOperacionais.flags,
  credencialDedicada = false,
): Promise<{ lotes: ResultadoLoteRetencao[] }> {
  if (!opcoes.aplicar) return { lotes: await simular(db, opcoes, credencialDedicada) };

  garantirPoliticaAutorizadaParaAplicacao(opcoes.politica, flags);
  if (!Number.isInteger(opcoes.executorId) || !opcoes.executorId || opcoes.executorId <= 0) {
    throw new Error('A aplicação da retenção exige --executor-id válido para auditoria.');
  }

  const executorId = opcoes.executorId;
  const lotes: ResultadoLoteRetencao[] = [];
  for (let i = 0; i < opcoes.lotes; i += 1) {
    // Cada chamada é atômica, com autorização, travas, revalidação, mutação e auditoria no banco.
    const aplicar = (conexao: Knex) => conexao.raw<{ rows: Array<{ tratados: number }> }>(
      'SELECT retencao_fase3.aplicar(?, ?, ?, ?) AS tratados',
      [opcoes.politica, executorId, opcoes.motivo, opcoes.limite],
    );
    const rodada = process.env.RETENCAO_DIARIO_RODADA;
    const { rows: [resultado] } = rodada ? await db.transaction(async (trx) => {
      await trx.raw("SELECT set_config('retencao_fase3.rodada', ?, true)", [rodada]);
      return aplicar(trx);
    }) : await aplicar(db);
    const tratados = resultado!.tratados;
    lotes.push({ politica: opcoes.politica, modo: 'aplicacao', elegiveis: tratados, tratados });
    if (tratados < opcoes.limite) break;
  }
  return { lotes };
}
