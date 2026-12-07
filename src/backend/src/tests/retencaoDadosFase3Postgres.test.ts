import { randomBytes, randomUUID } from 'node:crypto';
import knex, { type Knex } from 'knex';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { carregarRecursosOperacionais } from '../config/recursosOperacionais';
import { consultarEstadoHistoricoGps } from '../services/estadoHistoricoGps';
import { executarRetencaoDadosFase3 } from '../services/retencaoDadosFase3';

const habilitado = process.env.RETENCAO_FASE3_POSTGRES_TESTS === '1';
const sufixo = () => randomBytes(4).toString('hex');
const conexao = (usuario: string, senha: string) => knex({
  client: 'pg',
  connection: { host: '127.0.0.1', port: Number(process.env.POSTGRES_PORT),
    database: process.env.POSTGRES_DB, user: usuario, password: senha },
});
const flags = { ...carregarRecursosOperacionais({}).flags, retencaoGpsCheckpoints: true, retencaoExterna: true,
  retencaoGpsIntermediarios: true };
const opcoes = { politica: 'gps_checkpoints' as const, limite: 1, lotes: 10, motivo: 'TESTE_SINTETICO', aplicar: false };

describe.skipIf(!habilitado)('Retenção fase 3 em PostgreSQL descartável', () => {
  let schema: Knex, app: Knex, job: Knex;
  let executorId: number, outroId: number, veiculoSvo: number, motoristaSvo: number;
  let antiga: Date, recente: Date, fronteira: Date;

  beforeAll(async () => {
    if (process.env.POSTGRES_HOST !== '127.0.0.1'
      || !['fsph_pr260', 'fsph_comp_256_257_259'].includes(process.env.POSTGRES_DB ?? '')) {
      throw new Error('Execute exclusivamente em PostgreSQL descartável.');
    }
    schema = conexao(process.env.POSTGRES_MIGRATION_USER!, process.env.POSTGRES_MIGRATION_PASSWORD!);
    app = conexao(process.env.POSTGRES_APP_USER!, process.env.POSTGRES_APP_PASSWORD!);
    job = conexao(process.env.POSTGRES_RETENCAO_FASE3_USER!, process.env.POSTGRES_RETENCAO_FASE3_PASSWORD!);
    await schema.raw("SELECT retencao_fase3.abrir_diario('295', NULL, true)");
    process.env.RETENCAO_DIARIO_RODADA = '295';
    const { rows: [tempo] } = await schema.raw(`
      SELECT now() - interval '13 months' AS antiga, now() - interval '11 months' AS recente,
             ((now() AT TIME ZONE 'UTC' - interval '12 months') AT TIME ZONE 'UTC') AS fronteira
    `);
    ({ antiga, recente, fronteira } = tempo);
    const usuario = (perfil: string, ativo = true) => schema('usuarios').insert({
      nome: 'Usuário sintético', email: sufixo() + '@testes.invalid', senha: 'hash-local',
      perfil, ativo, tipo_usuario: perfil.startsWith('MOTORISTA_') ? 'MOTORISTA' : perfil,
    }).returning('id');
    [executorId, outroId] = (await Promise.all([usuario('ADMINISTRADOR'), usuario('ADMINISTRADOR', false)]))
      .map(([u]) => u.id) as [number, number];
    await schema('retencao_fase3.responsaveis_preservacao').insert({
      login: process.env.POSTGRES_MIGRATION_USER, administrador_id: executorId,
    });
    const [condutor] = await usuario('MOTORISTA_SVO');
    const [m] = await schema('motoristas').insert({
      usuario_id: condutor!.id, numero_cnh: sufixo(), categoria_cnh: 'B', validade_cnh: '2099-01-01',
      tipo_motorista: 'SVO', status: 'DISPONIVEL',
    }).returning('id');
    const [v] = await schema('veiculos').insert({
      placa: sufixo().slice(0, 7), modelo: 'Teste sintético', tipo_frota: 'SVO',
      capacidade_maxima: 3, lotacao_cabine: 3, km_atual: 1000, status: 'DISPONIVEL',
    }).returning('id');
    motoristaSvo = m.id;
    veiculoSvo = v.id;
    await schema('retencao_fase3.autorizacoes').insert([executorId, outroId].flatMap((id) =>
      ['externa', 'gps_checkpoints', 'gps_intermediarios'].map((politica) => ({
        login: process.env.POSTGRES_RETENCAO_FASE3_USER, executor_id: id, politica,
        autorizada_ate: schema.raw("now() + interval '1 hour'"),
      })),
    ));
  });

  afterAll(async () => {
    delete process.env.RETENCAO_DIARIO_RODADA;
    await Promise.all([schema?.destroy(), app?.destroy(), job?.destroy()]);
  });

  async function deslocamento(conclusao: Date | null) {
    const [d] = await schema('deslocamentos_svo').insert({
      veiculo_id: veiculoSvo, motorista_id: motoristaSvo, data_hora_saida: antiga, km_inicial: 1000,
      iniciado_por: executorId, status: conclusao ? 'CONCLUIDO' : 'EM_CURSO',
      data_hora_conclusao: conclusao, km_final: conclusao ? 1020 : null, finalizado_por: conclusao ? executorId : null,
    }).returning('id');
    return d.id as number;
  }

  async function checkpoint(alvo: { viagem_frota_id: number } | { deslocamento_svo_id: number },
    etapa: string, preservar = false) {
    const [c] = await schema('checkpoints_gps').insert({
      operacao: 'viagem_frota_id' in alvo ? 'ADMINISTRATIVA' : 'SVO', ...alvo,
      etapa, origem: 'REGISTRO_ADMINISTRATIVO', autor_id: executorId, motivo: 'Registro sintético',
      capturado_em: antiga, preservacao_legal: preservar,
    }).returning('id');
    return c.id as number;
  }

  it('distingue conclusão real, limites calendários, revisão e preservação, e restringe a mutação ao executor', async () => {
    const [s] = await schema('solicitacoes_viagem').insert({
      origem: 'Sede', destino: 'Destino sintético', finalidade: 'Teste', data_saida_desejada: antiga, status: 'CONCLUIDA',
    }).returning('id');
    const [v] = await schema('viagens_frota').insert({
      solicitacao_id: s.id, veiculo_id: veiculoSvo, motorista_id: motoristaSvo, status: 'CONCLUIDA',
      data_hora_efetiva_saida: antiga, data_hora_efetiva_chegada: fronteira, km_inicial: 1000, km_final: 1020,
    }).returning('id');
    const retornoPendente = await deslocamento(null);
    const recenteId = await deslocamento(recente);
    const encerradoId = await deslocamento(antiga);
    const adm = await checkpoint({ viagem_frota_id: v.id }, 'FINAL');
    const chaveRecibo = randomUUID();
    await app('recibos_marcos_gps').insert({
      autor_id: executorId, chave: chaveRecibo, sessao: randomUUID(), motorista_id: motoristaSvo,
      escopo: 'ADMINISTRATIVA:FINALIZAR:' + v.id, hash_conteudo: Buffer.alloc(32, 0xc), checkpoint_id: adm,
    });
    const ativo = await checkpoint({ deslocamento_svo_id: retornoPendente }, 'FINAL');
    const novo = await checkpoint({ deslocamento_svo_id: recenteId }, 'FINAL');
    const antigo = await checkpoint({ deslocamento_svo_id: encerradoId }, 'FINAL');
    const hold = await checkpoint({ deslocamento_svo_id: encerradoId }, 'SAIDA', true);
    const holdRecente = await checkpoint({ deslocamento_svo_id: recenteId }, 'SAIDA', true);
    // Simula revisão já pendente em um checkpoint histórico. A operação não cria casos novos desse tipo.
    const revisao = await checkpoint({ viagem_frota_id: v.id }, 'SAIDA');
    await schema.transaction(async (trx) => {
      await trx.raw('ALTER TABLE checkpoints_gps DISABLE TRIGGER trg_proteger_revisao_checkpoint_gps');
      await trx('checkpoints_gps').where({ id: revisao }).update({ revisao_pendente: true });
      await trx.raw('ALTER TABLE checkpoints_gps ENABLE TRIGGER trg_proteger_revisao_checkpoint_gps');
    });
    await expect(schema.raw("SELECT retencao_fase3.preservar('CHECKPOINT', ?, false, ?, 'LIBERACAO_FORMAL')",
      [revisao, executorId])).rejects.toThrow();
    // A conclusão da revisão não apaga a trava que exige liberação nominal.
    await schema.transaction(async (trx) => {
      await trx.raw('ALTER TABLE checkpoints_gps DISABLE TRIGGER trg_proteger_revisao_checkpoint_gps');
      await trx('checkpoints_gps').where({ id: revisao }).update({ revisao_pendente: false });
      await trx.raw('ALTER TABLE checkpoints_gps ENABLE TRIGGER trg_proteger_revisao_checkpoint_gps');
    });
    await expect(app('checkpoints_gps').where({ id: hold }).update({ preservacao_legal: false }))
      .rejects.toMatchObject({ code: '42501' });
    for (const papel of [app, job]) {
      await expect(papel('checkpoints_gps').where({ id: adm }).del()).rejects.toMatchObject({ code: '42501' });
    }
    const simulado = await executarRetencaoDadosFase3(app, opcoes, flags);
    expect(simulado.lotes.map((l) => l.elegiveis)).toEqual([1, 1]);
    expect(simulado.lotes[0]).toMatchObject({ bloqueadosPreservacao: 1, bloqueadosRevisao: 1 });
    const aplicar = { ...opcoes, aplicar: true, executorId, limite: 10 };
    for (const papel of [app, schema]) {
      await expect(executarRetencaoDadosFase3(papel, aplicar, flags)).rejects.toMatchObject({ code: '42501' });
    }
    await expect(executarRetencaoDadosFase3(job, { ...aplicar, executorId: outroId }, flags))
      .rejects.toMatchObject({ code: '42501' });

    await schema.raw("ALTER TABLE auditorias ADD CONSTRAINT teste_retencao_rollback CHECK (acao NOT LIKE 'RETENCAO_GPS_CHECKPOINTS%') NOT VALID");
    try {
      await expect(executarRetencaoDadosFase3(job, aplicar, flags)).rejects.toMatchObject({ code: '23514' });
      expect(await app('checkpoints_gps').whereIn('id', [adm, antigo]).select('id')).toHaveLength(2);
      expect(await app('recibos_marcos_gps').where({ chave: chaveRecibo }).first('checkpoint_id'))
        .toEqual({ checkpoint_id: adm });
      expect(await schema('retencao_fase3.descartes').where({ politica: 'gps_checkpoints' })).toHaveLength(0);
    } finally {
      await schema.raw('ALTER TABLE auditorias DROP CONSTRAINT teste_retencao_rollback');
    }

    const concorrente = await schema.transaction();
    await concorrente('checkpoints_gps').where({ id: antigo }).update({ preservacao_legal: true });
    const executando = executarRetencaoDadosFase3(job, aplicar, flags);
    await concorrente.commit();
    expect((await executando).lotes[0]?.tratados).toBe(1);
    expect(await app('recibos_marcos_gps').where({ chave: chaveRecibo }).first('checkpoint_id'))
      .toEqual({ checkpoint_id: null });
    expect(await app('checkpoints_gps').orderBy('id').pluck('id')).toEqual([ativo, novo, antigo, hold, holdRecente, revisao]);
    expect((await executarRetencaoDadosFase3(job, aplicar, flags)).lotes[0]?.tratados).toBe(0);
    expect(await app('viagens_frota').where({ id: v.id }).first('status')).toEqual({ status: 'CONCLUIDA' });
    expect(await app('auditorias').whereLike('acao', 'RETENCAO_GPS_CHECKPOINTS%')).toHaveLength(1);

    const encerradoOutro = await deslocamento(antiga);
    const removidoSvo = await checkpoint({ deslocamento_svo_id: encerradoOutro }, 'FINAL');
    expect((await executarRetencaoDadosFase3(job, aplicar, flags)).lotes[0]?.tratados).toBe(1);
    expect(await app('checkpoints_gps').where({ id: removidoSvo }).first()).toBeUndefined();

    const [lote] = await schema('lotes_percurso_gps').insert({
      viagem_frota_id: v.id, chave: randomUUID(), hash_conteudo: Buffer.alloc(32, 0xc), motorista_id: executorId,
    }).returning('id');
    await schema('pontos_percurso_gps').insert({
      operacao: 'ADMINISTRATIVA', viagem_frota_id: v.id, capturado_em: antiga,
      latitude: 0, longitude: 0, precisao_metros: 10, lote_id: lote.id, geracao: randomUUID(), sequencia: 1,
    });
    expect((await executarRetencaoDadosFase3(app, { ...opcoes, politica: 'gps_intermediarios' }, flags)).lotes)
      .toMatchObject([{ inventariados: 1, elegiveis: 0, tratados: 0 }]);
  });

  it('expurga pontos aos 90 dias sem perder lacunas, checkpoints ou deduplicação do lote', async () => {
    const politica = 'gps_intermediarios' as const;
    const { rows: [tempo] } = await schema.raw(`SELECT now() - interval '91 days' AS vencido,
      now() - interval '89 days' AS dentro`);
    const vencido = await deslocamento(tempo.vencido);
    const dentro = await deslocamento(tempo.dentro);
    const gps = await checkpoint({ deslocamento_svo_id: vencido }, 'FINAL');
    async function inserir(id: number) {
      const [lote] = await schema('lotes_percurso_gps').insert({
        deslocamento_svo_id: id, chave: randomUUID(), motorista_id: executorId, hash_conteudo: Buffer.alloc(32, 1),
      }).returning('id');
      const amostra = { deslocamento_svo_id: id, operacao: 'SVO',
        lote_id: lote.id, geracao: randomUUID(), capturado_em: antiga };
      const [ponto] = await schema('pontos_percurso_gps').insert({
        ...amostra, sequencia: 1, latitude: 0, longitude: 0, precisao_metros: 10,
      }).returning('id');
      return { amostra, ponto };
    }
    const { amostra, ponto } = await inserir(vencido);
    const { ponto: aindaRetido } = await inserir(dentro);
    await schema('pontos_percurso_gps').insert({
      ...amostra, sequencia: 2, tipo: 'LACUNA', lacuna_fim_em: antiga,
      lacuna_inicio_em: new Date(antiga.getTime() - 1000), lacuna_motivo: 'SINAL_PERDIDO',
    });
    await schema.transaction(async (trx) => {
      for (const [delta, situacao] of [[1, null], [0, 'elegivel'], [-1, 'elegivel']] as const) {
        await trx('deslocamentos_svo').where({ id: vencido }).update({
          data_hora_conclusao: trx.raw("CURRENT_TIMESTAMP - interval '2160 hours' + ? * interval '1 microsecond'", [delta]),
        });
        await expect(trx('retencao_fase3_intermediarios').where({ id: ponto.id }).first('situacao'))
          .resolves.toEqual({ situacao });
      }
    });
    await schema.raw("SELECT retencao_fase3.preservar('SVO', ?, true, ?, 'INVESTIGACAO')", [vencido, executorId]);
    const aplicar = { ...opcoes, politica, aplicar: true, executorId };
    expect((await executarRetencaoDadosFase3(job, aplicar, flags)).lotes[0]?.tratados).toBe(0);
    await schema.raw("SELECT retencao_fase3.preservar('SVO', ?, false, ?, 'LIBERACAO_FORMAL')", [vencido, executorId]);
    const simulacao = await executarRetencaoDadosFase3(job, { ...aplicar, aplicar: false }, flags, true);
    expect(simulacao.lotes[0]).toMatchObject({ elegiveis: 1, tratados: 0 });
    expect(await app('pontos_percurso_gps').where({ id: ponto.id }).first('id')).toBeDefined();

    const concorrentes = await Promise.all([
      executarRetencaoDadosFase3(job, aplicar, flags), executarRetencaoDadosFase3(job, aplicar, flags),
    ]);
    expect(concorrentes.flatMap((r) => r.lotes).reduce((n, l) => n + l.tratados, 0)).toBe(1);
    expect(await app('pontos_percurso_gps').where({ id: aindaRetido.id }).first('id')).toBeDefined();
    expect(await app('lotes_percurso_gps').where({ id: amostra.lote_id }).first('chave')).toBeDefined();
    expect(await app('checkpoints_gps').where({ id: gps }).first('id')).toBeDefined();
    await expect(app('pontos_percurso_gps').insert({
      ...amostra, sequencia: 3, latitude: 0, longitude: 0, precisao_metros: 10,
    })).rejects.toMatchObject({ code: '23514' });
    expect(await consultarEstadoHistoricoGps(app, 'SVO', vencido)).toMatchObject({
      pontos: { estado: 'DESCARTADO_RETENCAO', disponiveis: 0 },
      checkpoints: { estado: 'DISPONIVEL', disponiveis: 1 },
      lacunasRegistradas: 1,
      permiteEstimativaDeLacuna: false,
    });
    await schema('retencao_fase3.autorizacoes').where({ executor_id: executorId, politica })
      .update({ autorizada_ate: antiga });
    await expect(executarRetencaoDadosFase3(job, aplicar, flags)).rejects.toMatchObject({ code: '42501' });
    await schema('retencao_fase3.autorizacoes').where({ executor_id: executorId, politica }).del();
    await expect(executarRetencaoDadosFase3(job, aplicar, flags)).rejects.toMatchObject({ code: '42501' });
  });

  it('veda acesso direto à base e bloqueia uma rodada sem cobertura', async () => {
    await expect(job.raw("SELECT retencao_fase3.aplicar_base('externa', ?, 'TESTE_SINTETICO', 1)", [executorId]))
      .rejects.toMatchObject({ code: '42501' });
    await expect(job.raw("SELECT retencao_fase3.aplicar('externa', ?, 'TESTE_SINTETICO', 1)", [executorId]))
      .rejects.toMatchObject({ code: '42501' });
    await expect(job.raw('SELECT retencao_fase3.exportar_diario()')).rejects.toMatchObject({ code: '42501' });
  });

  async function externo(encerramento: Date, preservar = false, cnpj?: string) {
    return schema.transaction(async (trx) => {
      const [s] = await trx('solicitacoes_svo').insert({
        canal_origem: 'EXTERNA', protocolo: 'SVO-' + sufixo().toUpperCase(),
        local_ocorrencia: 'Endereço sintético', dados_solicitante: 'Solicitação externa', status: 'CONCLUIDA',
        destino: 'Destino sintético', destino_lat: 0, destino_lng: 0, criado_em: new Date(antiga.getTime() - 86400000),
      }).returning('id');
      await trx('solicitacoes_svo_dados_externos').insert({
        solicitacao_id: s.id, nome_solicitante: 'Nome sintético', telefone_solicitante: '79999990000',
        email_solicitante: 'teste@testes.invalid',
        cpf_solicitante: cnpj ? null : '52998224725',
        cnpj_solicitante: cnpj ?? null,
        tipo_solicitante: cnpj ? 'INSTITUICAO' : 'PESSOA_FISICA',
        nome_instituicao: cnpj ? 'Hospital Sintético Retenção' : null,
        nome_falecido: 'Nome sintético', numero_imovel: '10',
        descricao_ocorrencia: 'Descrição sintética', data_hora_ocorrencia: antiga,
        ciencia_aviso_privacidade: true, versao_aviso_privacidade: 'teste-1',
        criado_em: new Date(antiga.getTime() - 86400000),
        analise_iniciada_em: antiga, analise_iniciada_por: executorId,
        encerrado_operacional_em: encerramento, preservacao_legal: preservar,
        preservacao_motivo: preservar ? 'HOLD_SINTETICO' : null,
      });
      await trx('solicitacoes_svo_credenciais_externas').insert({
        solicitacao_id: s.id, segredo_digest: 'a'.repeat(64),
        chave_idempotencia_criacao: 'teste-' + sufixo(), payload_criacao_digest: 'b'.repeat(64),
      });
      return s.id as number;
    });
  }

  it('remove cópias cadastrais (CPF e CNPJ) e credenciais externas após o prazo e preserva dados em hold', async () => {
    const elegivel = await externo(antiga);
    const elegivelCnpj = await externo(antiga, false, '00ABC123000186');
    const cedo = await externo(recente);
    const protegido = await externo(antiga, true);
    const protegidoRecente = await externo(recente, true);
    await expect(schema('solicitacoes_svo_dados_externos').where({ solicitacao_id: cedo })
      .update({ retencao_ate: antiga })).rejects.toMatchObject({ code: '23514' });
    const resultado = await executarRetencaoDadosFase3(app, { ...opcoes, politica: 'externa', limite: 10 }, flags);
    expect(resultado.lotes).toMatchObject([{ elegiveis: 2, bloqueadosPreservacao: 1 }]);
    expect((await executarRetencaoDadosFase3(job, { ...opcoes, politica: 'externa', aplicar: true, executorId, limite: 10 }, flags))
      .lotes.reduce((total, l) => total + l.tratados, 0)).toBe(2);
    expect(await app('solicitacoes_svo').where({ id: elegivel }).first()).toMatchObject({
      local_ocorrencia: 'Endereço removido', destino: null, destino_lat: null, destino_lng: null, status: 'CONCLUIDA',
    });
    expect(await app('solicitacoes_svo_dados_externos').where({ solicitacao_id: elegivel }).first())
      .toMatchObject({
        nome_solicitante: null,
        cpf_solicitante: null,
        cnpj_solicitante: null,
        analise_iniciada_em: null,
        analise_iniciada_por: null,
        expurgado_por: executorId,
      });
    expect(await app('solicitacoes_svo_dados_externos').where({ solicitacao_id: elegivelCnpj }).first())
      .toMatchObject({
        nome_solicitante: null,
        nome_instituicao: null,
        cpf_solicitante: null,
        cnpj_solicitante: null,
        expurgado_por: executorId,
      });
    expect(await app('solicitacoes_svo_credenciais_externas').orderBy('solicitacao_id').pluck('solicitacao_id'))
      .toEqual([cedo, protegido, protegidoRecente]);
    expect(await app('auditorias').whereLike('acao', 'RETENCAO_EXTERNA_SVO%')).toHaveLength(1);
  });

  it(
    'descarta locais e mantém etapas realizadas e versões históricas do #259', async () => {
      const solicitacaoId = await externo(antiga);
      const d = await deslocamento(antiga);
      const [ordem] = await schema('ordens_svo').insert({
        solicitacao_id: solicitacaoId, status: 'CONCLUIDA', veiculo_id: veiculoSvo, motorista_id: motoristaSvo,
        data_hora_chamado: antiga, data_hora_saida: antiga, data_hora_conclusao: antiga, km_inicial: 1000, km_final: 1010,
      }).returning('id');
      await schema('deslocamentos_svo_ordens').insert({
        deslocamento_svo_id: d, ordem_svo_id: ordem.id, vinculado_por: executorId,
      });
      const outraSolicitacao = await externo(antiga, true);
      const [outraOrdem] = await schema('ordens_svo').insert({
        solicitacao_id: outraSolicitacao, status: 'CONCLUIDA', veiculo_id: veiculoSvo, motorista_id: motoristaSvo,
        data_hora_chamado: antiga, data_hora_saida: antiga, data_hora_conclusao: antiga, km_inicial: 1010, km_final: 1020,
      }).returning('id');
      await schema('deslocamentos_svo_ordens').insert({
        deslocamento_svo_id: d, ordem_svo_id: outraOrdem.id, vinculado_por: executorId,
      });
      await schema('auditorias').insert({
        usuario_id: executorId, modulo: 'SOLICITACOES_SVO',
        acao: 'RECUSOU_SOLICITACAO_SVO id=' + solicitacaoId + ' motivo="Dado sintético de auditoria"',
      });
      await schema.transaction(async (trx) => {
        await trx('deslocamentos_svo_roteiros').insert({
          deslocamento_id: d, versao: 1, origem_endereco: 'Sede sintética', destino_final_endereco: 'Sede sintética',
          atualizado_por: executorId, origem_lat: 0, origem_lng: 0, destino_final_lat: 0, destino_final_lng: 0,
          geometria_roteiro: '?ABC', distancia_estimada_metros: 800, metodo_calculo_distancia: 'OSRM',
        });
        await trx('deslocamentos_svo_roteiro_versoes').insert({
          deslocamento_id: d, versao: 1, autor_id: executorId, justificativa: 'Versão sintética',
          snapshot: { geometria: '?ABC', roteiro: { etapas: [{ ordemId: ordem.id, endereco: 'Endereço sintético', sequencia: 1 }] } },
        });
        await trx('deslocamentos_svo_roteiro_etapas').insert({
          deslocamento_id: d, ordem_id: ordem.id, tipo: 'COLETA', sequencia: 1,
          endereco: 'Endereço sintético', latitude: 0, longitude: 0, realizada_em: antiga, realizada_por: executorId,
        });
      });
      const opcoesExternas = { ...opcoes, politica: 'externa' as const };
      expect((await executarRetencaoDadosFase3(job, {
        ...opcoesExternas, aplicar: true, executorId,
      }, flags)).lotes[0]?.tratados).toBe(1);
      expect(await app('retencao_fase3_externa_estado').where({ id: solicitacaoId }).first())
        .toMatchObject({ estado_descarte: 'DESCARTADO_PARCIAL' });
      expect(await app('deslocamentos_svo_roteiro_etapas').where({ deslocamento_id: d }).first())
        .toMatchObject({ endereco: 'Local descartado conforme retenção', latitude: null });
      expect(await app('deslocamentos_svo_roteiros').where({ deslocamento_id: d }).first())
        .toMatchObject({ geometria_roteiro: '?ABC', local_descartado_em: null });
      await schema.raw("SELECT retencao_fase3.preservar('EXTERNA', ?, false, ?, 'LIBERACAO_FORMAL')",
        [outraSolicitacao, executorId]);
      const execucao = await executarRetencaoDadosFase3(job, { ...opcoesExternas, aplicar: true, executorId }, flags);
      expect(execucao.lotes.reduce((n, lote) => n + lote.tratados, 0)).toBe(2);
      expect(await app('retencao_fase3_externa_estado').where({ id: solicitacaoId }).first())
        .toMatchObject({ estado_descarte: 'DESCARTADO_RETENCAO' });
      expect(await app('auditorias').whereLike('acao', 'RECUSOU_SOLICITACAO_SVO id=' + solicitacaoId + ' %')
        .first('acao')).toMatchObject({ acao: expect.stringContaining('motivo_descartado_retencao=true') });
      expect(await app('solicitacoes_svo_dados_externos').where({ solicitacao_id: solicitacaoId }).first())
        .toMatchObject({ expurgado_em: expect.any(Date) });
      const versao = await app('deslocamentos_svo_roteiro_versoes').where({ deslocamento_id: d }).first();
      expect(versao).toMatchObject({ versao: 1, snapshot: { estadoLocal: 'DESCARTADO_RETENCAO',
        roteiro: { etapas: [{ ordemId: ordem.id, sequencia: 1, estadoLocal: 'DESCARTADO_RETENCAO' }] } } });
      expect(JSON.stringify(versao)).not.toContain('Endereço sintético');
      expect(await app('deslocamentos_svo_roteiros').where({ deslocamento_id: d }).first())
        .toMatchObject({ local_descartado_em: expect.any(Date), geometria_roteiro: null, distancia_estimada_metros: null });
      expect(await app('deslocamentos_svo_roteiro_etapas').where({ deslocamento_id: d }).first())
        .toMatchObject({ ordem_id: ordem.id, sequencia: 1, realizada_em: antiga, latitude: null, longitude: null });
      await expect(app('deslocamentos_svo_roteiro_versoes').where({ deslocamento_id: d })
        .update({ snapshot: {} })).rejects.toMatchObject({ code: '42501' });
    },
  );
  it('remove cópia histórica da solicitação externa sem apagar a etapa interna ou o roteiro comum', async () => {
    const alvo = await externo(antiga);
    const outroPrazo = await externo(recente);
    const [interna] = await schema('solicitacoes_svo').insert({
      local_ocorrencia: 'Local administrativo', dados_solicitante: 'Registro interno sintético',
      registrante_id: executorId, status: 'CONCLUIDA',
    }).returning('id');
    const d = await deslocamento(antiga);
    const [ordemExterna, ordemInterna, ordemRecente] = await schema('ordens_svo').insert([alvo, interna.id, outroPrazo].map((id) => ({
      solicitacao_id: id, status: 'CONCLUIDA', veiculo_id: veiculoSvo, motorista_id: motoristaSvo,
      data_hora_chamado: antiga, data_hora_saida: antiga, data_hora_conclusao: antiga, km_inicial: 1000, km_final: 1020,
    }))).returning('id');
    await schema('deslocamentos_svo_ordens').insert([ordemExterna, ordemInterna, ordemRecente].map(({ id }) => ({
      deslocamento_svo_id: d, ordem_svo_id: id, vinculado_por: executorId,
    })));
    const filtro = { deslocamento_id: d };
    const endereco = 'Local administrativo';
    await schema.transaction(async (trx) => {
      await trx('deslocamentos_svo_roteiros').insert({
        ...filtro, versao: 1, origem_endereco: endereco, destino_final_endereco: 'Destino comum',
        atualizado_por: executorId,
      });
      await trx('deslocamentos_svo_roteiro_versoes').insert({
        ...filtro, versao: 1, autor_id: executorId, justificativa: 'Versão antiga',
        snapshot: { roteiro: { etapas: [
          { ordemId: ordemExterna.id, sequencia: 1, endereco: 'Local externo antigo', coordenadas: { latitude: 0, longitude: 0 } },
          { ordemId: ordemInterna.id, sequencia: 2, endereco },
        ] } },
      });
      await trx('deslocamentos_svo_roteiro_etapas').insert({
        ...filtro, ordem_id: ordemInterna.id, tipo: 'COLETA', sequencia: 2, endereco,
      });
    });
    const aplicar = { ...opcoes, politica: 'externa' as const, aplicar: true, executorId };
    await schema.raw("ALTER TABLE auditorias ADD CONSTRAINT teste_saneamento_rollback CHECK (acao NOT LIKE 'RETENCAO_EXTERNA_SVO%') NOT VALID");
    try {
      await expect(executarRetencaoDadosFase3(job, aplicar, flags)).rejects.toMatchObject({ code: '23514' });
      expect(await app('solicitacoes_svo_dados_externos').where({ solicitacao_id: alvo }).first('expurgado_em'))
        .toEqual({ expurgado_em: null });
      expect(JSON.stringify(await app('deslocamentos_svo_roteiro_versoes').where(filtro).first()))
        .toContain('Local externo antigo');
    } finally {
      await schema.raw('ALTER TABLE auditorias DROP CONSTRAINT teste_saneamento_rollback');
    }

    expect((await executarRetencaoDadosFase3(job, aplicar, flags)).lotes[0]?.tratados).toBe(1);
    expect((await executarRetencaoDadosFase3(job, aplicar, flags)).lotes[0]?.tratados).toBe(0);
    expect(await app('retencao_fase3_externa_estado').where({ id: alvo }).first('estado_descarte'))
      .toEqual({ estado_descarte: 'DESCARTADO_PARCIAL' });
    expect(await app('deslocamentos_svo_roteiro_etapas').where(filtro).first('endereco')).toEqual({ endereco });
    expect(await app('deslocamentos_svo_roteiro_versoes').where(filtro).first('snapshot')).toEqual({
      snapshot: { roteiro: { etapas: [
        { ordemId: ordemExterna.id, sequencia: 1, endereco: 'Local descartado conforme retenção', estadoLocal: 'DESCARTADO_RETENCAO' },
        { ordemId: ordemInterna.id, sequencia: 2, endereco },
      ] } },
    });
    expect(await app('solicitacoes_svo_dados_externos').where({ solicitacao_id: outroPrazo }).first('expurgado_em'))
      .toEqual({ expurgado_em: null });
    await expect(app('deslocamentos_svo_roteiro_etapas').insert({
      ...filtro, ordem_id: ordemExterna.id, tipo: 'COLETA', sequencia: 1, endereco: 'Local reintroduzido',
    })).rejects.toMatchObject({ code: '23514' });
  });

});
