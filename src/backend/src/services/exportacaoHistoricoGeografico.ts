import type { Knex } from 'knex';
import type { z } from 'zod';
import { db } from '../config/database';
import { LIMITE_LINHAS_EXPORTACAO } from '../constants/relatorios';
import { AppError } from '../errors/AppError';
import { carregarAutorizacao, concessaoDaOperacao, operacaoDaFrota } from './autorizacaoService';
import { gerarCsv } from '../exportadores/csvExportador';
import { auditoriaModel, MODULOS_AUDITORIA } from '../models/auditoriaModel';
import {
  estadoEvidenciasSchema,
  evidenciaGeograficaSchema,
  referenciaHistoricoSchema,
  type AutorHistorico,
  type EstadoEvidenciasHistorico,
  type ReferenciaHistorico,
} from '../validators/historicoGeograficoSchemas';

// A leitura SQL deve aplicar usuário ativo, vínculo atual por registro/unidade,
// encerramento efetivo e retenção nesta mesma transação.
export type ResultadoLeituraExportacao = {
  estadoEvidencias: EstadoEvidenciasHistorico;
  evidencias: z.input<typeof evidenciaGeograficaSchema>[];
};

export type LerEvidenciasExportaveis = (
  trx: Knex.Transaction,
  autor: AutorHistorico,
  referencia: ReferenciaHistorico,
  limite: number,
) => Promise<ResultadoLeituraExportacao | undefined>;

const colunas = [
  { chave: 'id', titulo: 'Identidade', tipo: 'texto' },
  { chave: 'tipo', titulo: 'Tipo', tipo: 'texto' },
  { chave: 'marco', titulo: 'Marco', tipo: 'texto' },
  { chave: 'origem', titulo: 'Origem', tipo: 'texto' },
  { chave: 'versaoRoteiro', titulo: 'Versão do roteiro', tipo: 'inteiro' },
  { chave: 'paradaId', titulo: 'Parada ID', tipo: 'inteiro' },
  { chave: 'ordemSvoId', titulo: 'Ordem SVO ID', tipo: 'inteiro' },
  { chave: 'baixaPrecisao', titulo: 'Baixa precisão', tipo: 'texto' },
  { chave: 'ocorridoEm', titulo: 'Ocorrido em (ISO 8601)', tipo: 'texto' },
  { chave: 'capturadoEm', titulo: 'Capturado em (ISO 8601)', tipo: 'texto' },
  { chave: 'recebidoEm', titulo: 'Recebido em (ISO 8601)', tipo: 'texto' },
  { chave: 'lacunaInicioEm', titulo: 'Início da lacuna (ISO 8601)', tipo: 'texto' },
  { chave: 'lacunaFimEm', titulo: 'Fim da lacuna (ISO 8601)', tipo: 'texto' },
  { chave: 'lacunaMotivo', titulo: 'Motivo da lacuna', tipo: 'texto' },
  { chave: 'latitude', titulo: 'Latitude', tipo: 'decimal', casasDecimais: 6 },
  { chave: 'longitude', titulo: 'Longitude', tipo: 'decimal', casasDecimais: 6 },
  { chave: 'precisaoMetros', titulo: 'Precisão (m)', tipo: 'decimal' },
] as const;

function validarEstadoExportavel(estado: EstadoEvidenciasHistorico): void {
  if (estado === 'DESCARTADO') {
    throw new AppError(
      'As evidências geográficas desta operação foram descartadas pela política de retenção.',
      410,
      'HISTORICO_EVIDENCIAS_DESCARTADAS',
    );
  }
  if (estado === 'INDISPONIVEL') {
    throw new AppError(
      'As evidências geográficas desta operação estão indisponíveis no momento.',
      503,
      'HISTORICO_EVIDENCIAS_INDISPONIVEIS',
    );
  }
  if (estado === 'SEM_DADOS') {
    throw new AppError(
      'Não há evidências geográficas disponíveis para exportação nesta operação.',
      409,
      'HISTORICO_SEM_EVIDENCIAS',
    );
  }
}

export async function exportarEvidenciasGeograficas(
  entrada: unknown,
  autor: AutorHistorico,
  lerEvidenciasExportaveis: LerEvidenciasExportaveis,
) {
  const referencia = referenciaHistoricoSchema.parse(entrada);
  const operacao = operacaoDaFrota(referencia.operacao);
  const ator = await carregarAutorizacao(autor.id, db).catch(() => null);
  if (!ator || !operacao || !concessaoDaOperacao(ator, 'historico_gps.exportar', operacao)) {
    throw new AppError('Perfil sem permissão para exportar evidências.', 403, 'HISTORICO_EXPORTACAO_NEGADA');
  }
  // Leitura autorizada, validação e auditoria ocorrem atomicamente na transação;
  // a serialização CSV roda fora da transação para liberar locks FOR SHARE de imediato.
  const linhas = await db.transaction(async (trx) => {
    const leitura = await lerEvidenciasExportaveis(trx, autor, referencia, LIMITE_LINHAS_EXPORTACAO + 1);
    if (leitura === undefined) throw new AppError('Histórico geográfico não encontrado.', 404);
    const estado = estadoEvidenciasSchema.safeParse(leitura.estadoEvidencias);
    if (!estado.success || !Array.isArray(leitura.evidencias)) {
      throw new AppError(
        'Dados internos do histórico geográfico inconsistentes.',
        500,
        'HISTORICO_DADOS_INCONSISTENTES',
      );
    }
    validarEstadoExportavel(estado.data);

    if (leitura.evidencias.length > LIMITE_LINHAS_EXPORTACAO) {
      throw new AppError(
        'O histórico excede o limite de linhas da exportação.',
        422,
        'HISTORICO_EXPORTACAO_LIMITE_EXCEDIDO',
      );
    }

    const normalizadas = leitura.evidencias.map((ponto) => {
      const analisado = evidenciaGeograficaSchema.safeParse(ponto);
      if (!analisado.success) {
        throw new AppError(
          'Dados internos do histórico geográfico inconsistentes.',
          500,
          'HISTORICO_DADOS_INCONSISTENTES',
        );
      }
      const { coordenadas, baixaPrecisao, ...dados } = analisado.data;
      return {
        ...dados,
        baixaPrecisao: dados.tipo === 'LACUNA' ? null : baixaPrecisao ? 'SIM' : 'NAO',
        latitude: coordenadas?.latitude ?? null,
        longitude: coordenadas?.longitude ?? null,
      };
    });

    await auditoriaModel.registrar(
      {
        usuario_id: autor.id,
        acao: `EXPORTOU_HISTORICO_GEOGRAFICO operacao=${referencia.operacao} registro=${referencia.id} linhas=${normalizadas.length}`,
        modulo: MODULOS_AUDITORIA.RELATORIOS,
      },
      trx,
    );

    return normalizadas;
  });

  const conteudo = gerarCsv({ titulo: 'Evidências geográficas', colunas: [...colunas], linhas });
  return {
    nomeArquivo: `historico-${referencia.operacao.toLowerCase()}-${referencia.id}.csv`,
    contentType: 'text/csv; charset=utf-8',
    conteudo,
  };
}
