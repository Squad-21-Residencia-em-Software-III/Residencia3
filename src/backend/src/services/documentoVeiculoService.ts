import type { Knex } from 'knex';
import { db } from '../config/database';
import { hojeCivil } from '../constants/cnh';
import { PERFIS, type Perfil } from '../constants/perfis';
import { AppError } from '../errors/AppError';
import { DIAS_ALERTA_VENCIMENTO } from '../models/documentoModel';
import { auditoriaModel, MODULOS_AUDITORIA } from '../models/auditoriaModel';
import type { CriarDocumentoVeiculoInput, RenovarDocumentoVeiculoInput } from '../validators/documentoVeiculoSchemas';
import type { StatusVencimento } from './documentoService';

export interface DocumentoVeiculo {
  id: number;
  veiculo_id: number;
  tipo: string;
  // AAAA-MM-DD
  data_vencimento: string;
  dias_para_vencimento: number;
  status_vencimento: StatusVencimento;
}

export interface AutorDocumento {
  id: number;
  perfil: Perfil;
}

// O pg converte DATE em Date com fuso; a data sai do SQL já como texto civil.
// Montadas na hora (não na carga do módulo), para não depender do banco ao importar a rota.
const colunas = () => ['id', 'veiculo_id', 'tipo', db.raw(`to_char(data_vencimento, 'YYYY-MM-DD') AS data_vencimento`)];

function diasEntre(hoje: string, vencimento: string): number {
  return Math.round((Date.parse(`${vencimento}T00:00:00Z`) - Date.parse(`${hoje}T00:00:00Z`)) / 86_400_000);
}

function comSituacao(linha: Omit<DocumentoVeiculo, 'dias_para_vencimento' | 'status_vencimento'>, hoje: string): DocumentoVeiculo {
  const dias = diasEntre(hoje, linha.data_vencimento);
  const status: StatusVencimento = dias < 0 ? 'VENCIDO' : dias <= DIAS_ALERTA_VENCIMENTO ? 'PROXIMO_VENCIMENTO' : 'VALIDO';
  return { ...linha, dias_para_vencimento: dias, status_vencimento: status };
}

const normalizarTipo = (tipo: string) => tipo.replace(/\s+/g, ' ').trim();
const chaveDoTipo = (tipo: string) => normalizarTipo(tipo).toLocaleLowerCase('pt-BR');

function validarPerfilDocumentos(perfil: Perfil): void {
  if (perfil !== PERFIS.ADMINISTRADOR && perfil !== PERFIS.GESTOR_FROTA) {
    throw new AppError('Você não tem permissão para acessar este recurso', 403);
  }
}

function validarCompetenciaFrota(perfil: Perfil, tipoFrota: string): void {
  validarPerfilDocumentos(perfil);
  if (perfil === PERFIS.GESTOR_FROTA && tipoFrota !== 'ADMINISTRATIVA') {
    throw new AppError('Acesso não autorizado a veículo SVO', 403);
  }
}

// A trava no veículo serializa cadastros/renovações concorrentes e revalida a frota após conversão concorrente.
async function travarVeiculo(trx: Knex.Transaction, veiculoId: number) {
  const veiculo = await trx('veiculos').where({ id: veiculoId }).forUpdate().first('id', 'placa', 'tipo_frota');
  if (!veiculo) throw new AppError('Veículo não encontrado', 404);
  return veiculo as { id: number; placa: string; tipo_frota: string };
}

async function garantirTipoUnico(trx: Knex.Transaction, veiculoId: number, tipo: string, ignorarId?: number) {
  const existentes = await trx('documentos_veiculo').where({ veiculo_id: veiculoId }).select('id', 'tipo');
  const repetido = existentes.find((d) => d.id !== ignorarId && chaveDoTipo(d.tipo) === chaveDoTipo(tipo));
  if (repetido) {
    throw new AppError(`Este veículo já tem o documento "${repetido.tipo}". Renove o vencimento dele em vez de cadastrar outro.`, 409);
  }
}

export const documentoVeiculoService = {
  async listar(veiculoId: number, autor: Pick<AutorDocumento, 'perfil'>, agora: Date = new Date()): Promise<DocumentoVeiculo[]> {
    validarPerfilDocumentos(autor.perfil);
    const linhas = await db.transaction(async (trx) => {
      const veiculo = await trx('veiculos').where({ id: veiculoId }).forShare().first('id', 'tipo_frota');
      if (!veiculo) throw new AppError('Veículo não encontrado', 404);
      validarCompetenciaFrota(autor.perfil, veiculo.tipo_frota);

      const consulta = trx('documentos_veiculo as d')
        .join('veiculos as v', 'v.id', 'd.veiculo_id')
        .where('d.veiculo_id', veiculoId);
      if (autor.perfil === PERFIS.GESTOR_FROTA) {
        consulta.andWhere('v.tipo_frota', 'ADMINISTRATIVA');
      }

      return consulta
        .select([
          'd.id',
          'd.veiculo_id',
          'd.tipo',
          db.raw(`to_char(d.data_vencimento, 'YYYY-MM-DD') AS data_vencimento`),
        ])
        .orderBy('d.data_vencimento', 'asc')
        .orderBy('d.id', 'asc');
    });
    const hoje = hojeCivil(agora);
    return linhas.map((linha) => comSituacao(linha, hoje));
  },

  async criar(veiculoId: number, dados: CriarDocumentoVeiculoInput, autor: AutorDocumento): Promise<DocumentoVeiculo> {
    validarPerfilDocumentos(autor.perfil);
    const tipoNormalizado = normalizarTipo(dados.tipo);
    return db.transaction(async (trx) => {
      const veiculo = await travarVeiculo(trx, veiculoId);
      validarCompetenciaFrota(autor.perfil, veiculo.tipo_frota);
      await garantirTipoUnico(trx, veiculoId, tipoNormalizado);
      const [criado] = await trx('documentos_veiculo')
        .insert({ veiculo_id: veiculoId, tipo: tipoNormalizado, data_vencimento: dados.data_vencimento })
        .returning(colunas());
      await auditoriaModel.registrar({
        usuario_id: autor.id,
        acao: `CADASTROU_DOCUMENTO_VEICULO documento=${criado.id} veiculo=${veiculo.id} placa=${veiculo.placa} tipo="${tipoNormalizado}" vencimento=${dados.data_vencimento}`,
        modulo: MODULOS_AUDITORIA.VEICULOS,
      }, trx);
      return comSituacao(criado, hojeCivil());
    });
  },

  async renovar(veiculoId: number, id: number, dados: RenovarDocumentoVeiculoInput, autor: AutorDocumento): Promise<DocumentoVeiculo> {
    validarPerfilDocumentos(autor.perfil);
    return db.transaction(async (trx) => {
      const veiculo = await travarVeiculo(trx, veiculoId);
      validarCompetenciaFrota(autor.perfil, veiculo.tipo_frota);
      const atual = await trx('documentos_veiculo').where({ id, veiculo_id: veiculoId }).forUpdate()
        .first(colunas());
      if (!atual) throw new AppError('Documento não encontrado neste veículo', 404);
      const tipo = dados.tipo ? normalizarTipo(dados.tipo) : atual.tipo;
      if (dados.tipo) await garantirTipoUnico(trx, veiculoId, tipo, id);
      if (tipo === atual.tipo && dados.data_vencimento === atual.data_vencimento) {
        throw new AppError('Nada mudou: informe um novo vencimento ou tipo', 400);
      }
      const [renovado] = await trx('documentos_veiculo').where({ id })
        .update({ tipo, data_vencimento: dados.data_vencimento }).returning(colunas());
      // O vencimento anterior fica na auditoria (a tabela guarda só o vigente)
      await auditoriaModel.registrar({
        usuario_id: autor.id,
        acao: `RENOVOU_DOCUMENTO_VEICULO documento=${id} veiculo=${veiculo.id} placa=${veiculo.placa}` +
          ` tipo="${atual.tipo}"${tipo !== atual.tipo ? `->"${tipo}"` : ''} vencimento=${atual.data_vencimento}->${dados.data_vencimento}`,
        modulo: MODULOS_AUDITORIA.VEICULOS,
      }, trx);
      return comSituacao(renovado, hojeCivil());
    });
  },
};
