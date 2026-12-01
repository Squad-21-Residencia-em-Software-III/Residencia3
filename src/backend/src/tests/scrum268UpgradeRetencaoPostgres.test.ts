import { randomBytes } from 'node:crypto';
import path from 'node:path';
import knex, { type Knex } from 'knex';
import { afterAll, describe, expect, it } from 'vitest';
import { carregarRecursosOperacionais } from '../config/recursosOperacionais';
import { executarRetencaoDadosFase3 } from '../services/retencaoDadosFase3';

const habilitado = process.env.SCRUM268_UPGRADE_POSTGRES_TESTS === '1';
const MIGRATION = '20261130160000_scrum_268_alteracoes_externas_svo.js';
const TABELA = 'solicitacoes_svo_alteracoes_externas';
const DADOS = 'solicitacoes_svo_dados_externos';
const CRED = 'solicitacoes_svo_credenciais_externas';
const sufixo = () => randomBytes(8).toString('hex');

describe.skipIf(!habilitado)('SCRUM-268: upgrade e retenção em PostgreSQL descartável exclusivo', () => {
  let admin: Knex | undefined, app: Knex | undefined, job: Knex | undefined;
  afterAll(async () => {
    await Promise.all([admin?.destroy(), app?.destroy(), job?.destroy()]);
  });

  it('aplica a migration sobre dados preexistentes e expurga somente o histórico elegível', async () => {
    if (process.env.POSTGRES_HOST !== '127.0.0.1' || process.env.POSTGRES_DB !== 'scrum268_upgrade_teste') {
      throw new Error('Use somente o banco descartável scrum268_upgrade_teste em 127.0.0.1.');
    }
    const conectar = (usuario: string | undefined, senha: string | undefined) => {
      if (!usuario || !senha) throw new Error('Credenciais locais de teste não configuradas.');
      return knex({ client: 'pg', connection: { host: '127.0.0.1', port: Number(process.env.POSTGRES_PORT), database: 'scrum268_upgrade_teste', user: usuario, password: senha, ssl: false }, pool: { min: 0, max: 2 } });
    };
    admin = conectar(process.env.POSTGRES_MIGRATION_USER, process.env.POSTGRES_MIGRATION_PASSWORD);
    app = conectar(process.env.POSTGRES_APP_USER, process.env.POSTGRES_APP_PASSWORD);
    job = conectar(process.env.POSTGRES_RETENCAO_FASE3_USER, process.env.POSTGRES_RETENCAO_FASE3_PASSWORD);
    const a = admin, p = app, j = job;
    const { rows: [identidade] } = await a.raw('SELECT current_database() AS banco');
    expect(identidade.banco).toBe('scrum268_upgrade_teste');
    const { rows: [identidadeApp] } = await p.raw('SELECT current_user AS papel');
    const { rows: [identidadeJob] } = await j.raw('SELECT current_user AS papel');
    expect(identidadeApp.papel).toBe(process.env.POSTGRES_APP_USER);
    expect(identidadeJob.papel).toBe(process.env.POSTGRES_RETENCAO_FASE3_USER);
    expect(identidadeJob.papel).not.toBe(identidadeApp.papel);
    // Recusa reutilizar um banco que já contenha fixtures ou histórico.
    expect(await a('solicitacoes_svo').select('id')).toHaveLength(0);
    expect(await a(TABELA).select('solicitacao_id')).toHaveLength(0);
    const migrations = { directory: path.resolve(process.cwd(), 'database/migrations'), name: MIGRATION };
    // Migrations posteriores independentes (ex.: SCRUM-288) podem estar instaladas.
    expect(await a('knex_migrations').where({ name: MIGRATION }).first('name')).toMatchObject({ name: MIGRATION });
    // Retira SOMENTE a migration aditiva neste banco exclusivo, antes de criar dados.
    await a.migrate.down(migrations);
    expect(await a.schema.hasTable(TABELA)).toBe(false);
    const [executor] = await a('usuarios').insert({ nome: 'Executor sintético 268', email: `${sufixo()}@testes.invalid`, senha: 'hash-local', perfil: 'ADMINISTRADOR', ativo: true, tipo_usuario: 'ADMINISTRADOR' }).returning('id');
    const { rows: [tempo] } = await a.raw("SELECT now() - interval '13 months' AS antiga, now() - interval '11 months' AS recente");
    const antiga: Date = tempo.antiga;
    const criar = async (encerramento: Date, preservar = false) => a.transaction(async trx => {
      const [s] = await trx('solicitacoes_svo').insert({ canal_origem: 'EXTERNA', protocolo: 'SVO-' + sufixo().toUpperCase(), local_ocorrencia: 'Endereço sintético', dados_solicitante: 'Solicitação externa', status: 'CONCLUIDA', destino: 'Destino sintético', destino_lat: 0, destino_lng: 0, criado_em: new Date(antiga.getTime() - 86400000) }).returning('id');
      await trx(DADOS).insert({ solicitacao_id: s.id, nome_solicitante: 'Nome sintético', telefone_solicitante: '79999990000', email_solicitante: 'teste@testes.invalid', cpf_solicitante: '52998224725', tipo_solicitante: 'PESSOA_FISICA', nome_falecido: 'Nome sintético', numero_imovel: '10', descricao_ocorrencia: 'Descrição sintética', data_hora_ocorrencia: antiga, ciencia_aviso_privacidade: true, versao_aviso_privacidade: 'teste-1', criado_em: new Date(antiga.getTime() - 86400000), analise_iniciada_em: antiga, analise_iniciada_por: executor.id, encerrado_operacional_em: encerramento, preservacao_legal: preservar, preservacao_motivo: preservar ? 'HOLD_SINTETICO' : null });
      await trx(CRED).insert({ solicitacao_id: s.id, segredo_digest: 'a'.repeat(64), chave_idempotencia_criacao: 'teste-' + sufixo(), payload_criacao_digest: 'b'.repeat(64) });
      return s.id as number;
    });
    const elegivel = await criar(antiga), protegido = await criar(antiga, true), recente = await criar(tempo.recente);
    const ids = [elegivel, protegido, recente];
    const fotografia = () => Promise.all([
      a('solicitacoes_svo').whereIn('id', ids).orderBy('id'),
      a(DADOS).whereIn('solicitacao_id', ids).orderBy('solicitacao_id'),
      a(CRED).whereIn('solicitacao_id', ids).orderBy('solicitacao_id'),
    ]);
    const antes = await fotografia();
    await a.migrate.up(migrations);
    expect(await fotografia()).toEqual(antes);
    expect(await p(TABELA).select('solicitacao_id')).toHaveLength(0);
    // Simula históricos previamente registrados por uma correção, sem PII no histórico.
    for (const id of ids) {
      await p.transaction(async trx => {
        await trx(DADOS).where({ solicitacao_id: id }).update({ versao_dados: 2 });
        await trx(TABELA).insert({ solicitacao_id: id, chave_digest: 'c'.repeat(64), payload_digest: 'd'.repeat(64), tipo: 'CORRECAO', versao_anterior: 1, versao_resultante: 2, versao_politica: 1, campos_alterados: ['telefone_solicitante'] });
      });
    }
    await expect(p(TABELA).where({ solicitacao_id: elegivel }).update({ versao_politica: 2 })).rejects.toMatchObject({ code: '42501' });
    await expect(p(TABELA).where({ solicitacao_id: elegivel }).delete()).rejects.toMatchObject({ code: '42501' });
    await expect(p.raw(`TRUNCATE ${TABELA}`)).rejects.toMatchObject({ code: '42501' });
    await a('retencao_fase3.autorizacoes').insert({ login: process.env.POSTGRES_RETENCAO_FASE3_USER, executor_id: executor.id, politica: 'externa', autorizada_ate: a.raw("now() + interval '1 hour'") });
    const rodadaAnterior = process.env.RETENCAO_DIARIO_RODADA;
    const rodada = '268';
    await a.raw('SELECT retencao_fase3.abrir_diario(?, NULL, true)', [rodada]);
    process.env.RETENCAO_DIARIO_RODADA = rodada;
    try {
      const flags = { ...carregarRecursosOperacionais({}).flags, retencaoExterna: true };
      const resultado = await executarRetencaoDadosFase3(j, { politica: 'externa', aplicar: true, limite: 10, lotes: 1, motivo: 'TESTE_SINTETICO', executorId: executor.id }, flags);
      expect(resultado.lotes.reduce((total, lote) => total + lote.tratados, 0)).toBe(1);
      expect(await p(TABELA).orderBy('solicitacao_id').pluck('solicitacao_id')).toEqual([protegido, recente]);
      expect(await p(CRED).where({ solicitacao_id: elegivel })).toHaveLength(0);
      expect(await p(DADOS).where({ solicitacao_id: elegivel }).first()).toMatchObject({ nome_solicitante: null, expurgado_por: executor.id });
      expect(await p('solicitacoes_svo').where({ id: elegivel }).first()).toMatchObject({ status: 'CONCLUIDA', local_ocorrencia: 'Endereço removido' });
    } finally {
      if (rodadaAnterior === undefined) delete process.env.RETENCAO_DIARIO_RODADA;
      else process.env.RETENCAO_DIARIO_RODADA = rodadaAnterior;
      await a.raw('SELECT retencao_fase3.fechar_diario(?)', [rodada]);
    }
  }, 120_000);
});
