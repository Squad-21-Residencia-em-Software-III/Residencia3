import { FORMATOS_EXPORTACAO, LIMITE_LINHAS_EXPORTACAO, LIMITE_LINHAS_PDF } from '../constants/relatorios';
import type { FormatoExportacao, TipoRelatorio } from '../constants/relatorios';
import type { Knex } from 'knex';
import { AppError } from '../errors/AppError';
import { gerarCsv } from '../exportadores/csvExportador';
import { hojeNoFusoLocal } from '../exportadores/formatacao';
import { gerarPdf } from '../exportadores/pdfExportador';
import type { ColunaTabela, ContextoExportacao, TabelaExportavel } from '../exportadores/tipos';
import { gerarXlsx } from '../exportadores/xlsxExportador';
import { auditoriaModel, MODULOS_AUDITORIA } from '../models/auditoriaModel';
import { relatorioModel, type LinhaRelatorio, type TipoFrota } from '../models/relatorioModel';
import type { PeriodoRelatorio } from '../validators/relatorioSchemas';
import { permiteCapacidade, type AutorizacaoAtual } from './autorizacaoService';

interface DefinicaoRelatorio {
  titulo: string;
  descricao: string;
  colunas: ColunaTabela[];
  // Colunas que cabem na página do PDF (CSV e XLSX sempre levam todas)
  colunasPdf?: string[];
  nota?: (frotas: TipoFrota[]) => string;
  buscar: (periodo: PeriodoRelatorio, frotas: TipoFrota[], limite: number, trx: Knex.Transaction) => Promise<LinhaRelatorio[]>;
}

export interface RelatorioDisponivel {
  tipo: TipoRelatorio;
  titulo: string;
  descricao: string;
  formatos: readonly FormatoExportacao[];
}

export interface ArquivoExportado {
  nomeArquivo: string;
  contentType: string;
  conteudo: Buffer;
}

function frotasDaAcao(ator: AutorizacaoAtual, codigo: string): TipoFrota[] {
  const frota = { ADM: 'ADMINISTRATIVA', SVO: 'SVO' } as const;
  return (['ADM', 'SVO'] as const)
    .filter((operacao) => permiteCapacidade(ator, codigo, { operacao }))
    .map((operacao) => frota[operacao]);
}

function notaDeFrota(frotas: TipoFrota[]): string {
  if (frotas.length === 2) return 'Escopo: frota administrativa e SVO';
  return frotas.includes('SVO') ? 'Escopo: frota SVO' : 'Escopo: frota administrativa';
}

const DEFINICOES: Record<TipoRelatorio, DefinicaoRelatorio> = {
  viagens: {
    titulo: 'Viagens',
    descricao:
      'Viagens administrativas e ordens de coleta SVO no período. O Gestor de Frota recebe apenas as administrativas.',
    colunas: [
      { chave: 'id', titulo: 'ID', tipo: 'inteiro' },
      { chave: 'tipo_operacao', titulo: 'Tipo', tipo: 'texto' },
      { chave: 'status', titulo: 'Status', tipo: 'texto' },
      { chave: 'origem', titulo: 'Origem', tipo: 'texto' },
      { chave: 'destino', titulo: 'Destino', tipo: 'texto' },
      { chave: 'finalidade', titulo: 'Finalidade', tipo: 'texto' },
      { chave: 'solicitante_nome', titulo: 'Solicitante', tipo: 'texto' },
      { chave: 'veiculo_placa', titulo: 'Placa', tipo: 'texto' },
      { chave: 'veiculo_modelo', titulo: 'Veículo', tipo: 'texto' },
      { chave: 'motorista_nome', titulo: 'Motorista', tipo: 'texto' },
      { chave: 'inicio_previsto', titulo: 'Início previsto', tipo: 'data_hora' },
      { chave: 'fim_previsto', titulo: 'Fim previsto', tipo: 'data_hora' },
      { chave: 'data_hora_efetiva_saida', titulo: 'Saída efetiva', tipo: 'data_hora' },
      { chave: 'data_hora_efetiva_chegada', titulo: 'Chegada efetiva', tipo: 'data_hora' },
      { chave: 'km_inicial', titulo: 'Km inicial', tipo: 'inteiro' },
      { chave: 'km_final', titulo: 'Km final', tipo: 'inteiro' },
    ],
    colunasPdf: [
      'id',
      'tipo_operacao',
      'status',
      'origem',
      'destino',
      'veiculo_placa',
      'motorista_nome',
      'inicio_previsto',
      'data_hora_efetiva_saida',
      'data_hora_efetiva_chegada',
      'km_inicial',
      'km_final',
    ],
    nota: (frotas) => {
      if (frotas.length === 2) return 'Escopo: viagens administrativas e ordens de coleta SVO';
      return frotas.includes('SVO') ? 'Escopo: ordens de coleta SVO' : 'Escopo: viagens administrativas';
    },
    buscar: (periodo, frotas, limite, trx) => relatorioModel.viagens(frotas, periodo, limite, trx),
  },

  abastecimentos: {
    titulo: 'Abastecimentos',
    descricao:
      'Abastecimentos no período, com litros, valor total e preço por litro. O Gestor de Frota recebe apenas os da frota administrativa.',
    colunas: [
      { chave: 'id', titulo: 'ID', tipo: 'inteiro' },
      { chave: 'data_abastecimento', titulo: 'Data', tipo: 'data' },
      { chave: 'veiculo_placa', titulo: 'Placa', tipo: 'texto' },
      { chave: 'veiculo_modelo', titulo: 'Veículo', tipo: 'texto' },
      { chave: 'motorista_nome', titulo: 'Motorista', tipo: 'texto' },
      { chave: 'fornecedor_nome', titulo: 'Fornecedor', tipo: 'texto' },
      { chave: 'posto_combustivel', titulo: 'Posto', tipo: 'texto' },
      { chave: 'quilometragem', titulo: 'Quilometragem', tipo: 'inteiro' },
      { chave: 'litros', titulo: 'Litros', tipo: 'decimal' },
      { chave: 'valor_total', titulo: 'Valor total (R$)', tipo: 'decimal' },
      { chave: 'preco_por_litro', titulo: 'Preço por litro (R$)', tipo: 'decimal' },
    ],
    nota: notaDeFrota,
    buscar: (periodo, frotas, limite, trx) => relatorioModel.abastecimentos(periodo, limite, frotas, trx),
  },

  manutencoes: {
    titulo: 'Manutenções',
    descricao:
      'Manutenções preventivas e corretivas no período, com fornecedor e custo. O Gestor de Frota recebe apenas as da frota administrativa.',
    colunas: [
      { chave: 'id', titulo: 'ID', tipo: 'inteiro' },
      { chave: 'data_manutencao', titulo: 'Data', tipo: 'data' },
      { chave: 'veiculo_placa', titulo: 'Placa', tipo: 'texto' },
      { chave: 'veiculo_modelo', titulo: 'Veículo', tipo: 'texto' },
      { chave: 'tipo_manutencao', titulo: 'Tipo', tipo: 'texto' },
      { chave: 'fornecedor_nome', titulo: 'Fornecedor', tipo: 'texto' },
      { chave: 'descricao', titulo: 'Descrição', tipo: 'texto' },
      { chave: 'custo', titulo: 'Custo (R$)', tipo: 'decimal' },
      { chave: 'status', titulo: 'Status', tipo: 'texto' },
    ],
    nota: notaDeFrota,
    buscar: (periodo, frotas, limite, trx) => relatorioModel.manutencoes(periodo, limite, frotas, trx),
  },

  multas: {
    titulo: 'Multas',
    descricao:
      'Multas de trânsito com data da infração no período, valor, pontos e situação do pagamento. O Gestor de Frota recebe apenas as da frota administrativa.',
    colunas: [
      { chave: 'id', titulo: 'ID', tipo: 'inteiro' },
      { chave: 'data_infracao', titulo: 'Data da infração', tipo: 'data_hora' },
      { chave: 'veiculo_placa', titulo: 'Placa', tipo: 'texto' },
      { chave: 'veiculo_modelo', titulo: 'Veículo', tipo: 'texto' },
      { chave: 'motorista_nome', titulo: 'Motorista', tipo: 'texto' },
      { chave: 'id_infracao', titulo: 'Código da infração', tipo: 'texto' },
      { chave: 'orgao_autuador', titulo: 'Órgão autuador', tipo: 'texto' },
      { chave: 'descricao', titulo: 'Descrição', tipo: 'texto' },
      { chave: 'pontos', titulo: 'Pontos', tipo: 'inteiro' },
      { chave: 'valor', titulo: 'Valor (R$)', tipo: 'decimal' },
      { chave: 'data_vencimento', titulo: 'Vencimento', tipo: 'data' },
      { chave: 'status_pagamento', titulo: 'Pagamento', tipo: 'texto' },
    ],
    nota: notaDeFrota,
    buscar: (periodo, frotas, limite, trx) => relatorioModel.multas(periodo, limite, frotas, trx),
  },
};

interface SaidaDoFormato {
  extensao: string;
  contentType: string;
  // Teto de linhas do formato e orientação dada quando ele é ultrapassado
  limiteLinhas: number;
  sugestaoAoExceder?: string;
  gerar: (tabela: TabelaExportavel, contexto: ContextoExportacao) => Buffer;
}

const FORMATOS: Record<FormatoExportacao, SaidaDoFormato> = {
  csv: {
    extensao: 'csv',
    contentType: 'text/csv; charset=utf-8',
    limiteLinhas: LIMITE_LINHAS_EXPORTACAO,
    gerar: (tabela) => gerarCsv(tabela),
  },
  xlsx: {
    extensao: 'xlsx',
    contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    limiteLinhas: LIMITE_LINHAS_EXPORTACAO,
    gerar: (tabela) => gerarXlsx(tabela),
  },
  pdf: {
    extensao: 'pdf',
    contentType: 'application/pdf',
    limiteLinhas: LIMITE_LINHAS_PDF,
    sugestaoAoExceder: ' ou exporte em CSV ou XLSX',
    gerar: gerarPdf,
  },
};

export const relatorioService = {
  listarDisponiveis(ator: AutorizacaoAtual): RelatorioDisponivel[] {
    const frotasDoCatalogo = frotasDaAcao(ator, 'relatorios.consultar');
    if (!frotasDoCatalogo.length) {
      throw new AppError('Você não tem permissão para acessar os relatórios', 403);
    }

    return (Object.keys(DEFINICOES) as TipoRelatorio[])
      .filter((tipo) => frotasDaAcao(ator, 'relatorios.exportar_' + tipo).some((frota) => frotasDoCatalogo.includes(frota)))
      .map((tipo) => ({
        tipo,
        titulo: DEFINICOES[tipo].titulo,
        descricao: DEFINICOES[tipo].descricao,
        formatos: FORMATOS_EXPORTACAO,
      }));
  },

  // Dados independentes de formato: o PDF reutiliza esta mesma tabela
  async gerar(
    tipo: TipoRelatorio,
    periodo: PeriodoRelatorio,
    ator: AutorizacaoAtual,
    trx: Knex.Transaction,
    { limite = LIMITE_LINHAS_EXPORTACAO, sugestao = '' }: { limite?: number; sugestao?: string } = {},
  ): Promise<TabelaExportavel> {
    const frotas = frotasDaAcao(ator, 'relatorios.exportar_' + tipo);
    if (!frotas.length) {
      throw new AppError('Você não tem permissão para acessar os relatórios', 403);
    }

    const definicao = DEFINICOES[tipo];
    // Uma linha além do limite basta para saber que o resultado foi truncado
    const linhas = await definicao.buscar(periodo, frotas, limite + 1, trx);

    if (linhas.length > limite) {
      throw new AppError(`O relatório excede ${limite} linhas. Reduza o período e tente novamente${sugestao}`, 422);
    }

    const nota = definicao.nota?.(frotas);

    return {
      titulo: definicao.titulo,
      colunas: definicao.colunas,
      linhas,
      ...(definicao.colunasPdf ? { colunasPdf: definicao.colunasPdf } : {}),
      ...(nota ? { notas: [nota] } : {}),
    };
  },

  async exportar(
    tipo: TipoRelatorio,
    formato: FormatoExportacao,
    periodo: PeriodoRelatorio,
    ator: AutorizacaoAtual,
    trx: Knex.Transaction,
  ): Promise<ArquivoExportado> {
    const saida = FORMATOS[formato];
    const tabela = await relatorioService.gerar(tipo, periodo, ator, trx, {
      limite: saida.limiteLinhas,
      sugestao: saida.sugestaoAoExceder,
    });
    const conteudo = saida.gerar(tabela, { periodo, geradoEm: new Date() });

    await auditoriaModel.registrar({
      usuario_id: ator.id,
      acao:
        `EXPORTOU_RELATORIO tipo=${tipo} formato=${formato} linhas=${tabela.linhas.length}` +
        ` inicio=${periodo.inicio ?? '-'} fim=${periodo.fim ?? '-'}`,
      modulo: MODULOS_AUDITORIA.RELATORIOS,
    }, trx);

    return {
      nomeArquivo: `relatorio-${tipo}-${hojeNoFusoLocal()}.${saida.extensao}`,
      contentType: saida.contentType,
      conteudo,
    };
  },
};

