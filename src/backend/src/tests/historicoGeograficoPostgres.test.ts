import { randomBytes, randomUUID } from 'node:crypto';
import jwt from 'jsonwebtoken';
import knex, { type Knex } from 'knex';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { app } from '../app';
import { db } from '../config/database';
import { env } from '../config/env';
import { carregarRecursosOperacionais } from '../config/recursosOperacionais';
import { PERFIS, type Perfil } from '../constants/perfis';
import { executarRetencaoDadosFase3 } from '../services/retencaoDadosFase3';
import { detalheHistoricoSchema } from '../validators/historicoGeograficoSchemas';

const habilitado = process.env.HISTORICO_GEO_POSTGRES_TESTS === '1';
const sufixo = () => randomBytes(4).toString('hex');

const conexao = (usuario: string, senha: string) =>
  knex({
    client: 'pg',
    connection: {
      host: '127.0.0.1',
      port: Number(process.env.POSTGRES_PORT || 5432),
      database: process.env.POSTGRES_DB,
      user: usuario,
      password: senha,
    },
  });

const flagsRetencao = {
  ...carregarRecursosOperacionais({}).flags,
  retencaoGpsCheckpoints: true,
  retencaoGpsIntermediarios: true,
};

function emitirToken(usuario: { id: number; perfil: string; versao_sessao: number }) {
  return (
    'Bearer ' +
    jwt.sign(
      {
        typ: 'access',
        sid: randomUUID(),
        perfil: usuario.perfil,
        sv: usuario.versao_sessao,
        sessao_exp: Math.floor(Date.now() / 1000) + 3600,
      },
      env.jwtSecret,
      {
        algorithm: 'HS256',
        issuer: 'fsph-frotas-api',
        audience: 'fsph-frotas-web',
        subject: String(usuario.id),
        expiresIn: 1800,
      },
    )
  );
}

describe.skipIf(!habilitado)('Histórico geográfico (SCRUM-293) HTTP + PostgreSQL restrito', () => {
  let schema: Knex;
  let job: Knex;
  let unidadeAdmA: number;
  let unidadeAdmB: number;
  let unidadeSvo: number;
  let admin: { id: number; token: string };
  let gestorA: { id: number; token: string };
  let gestorB: { id: number; token: string };
  let gestorSvo: { id: number; token: string };
  let gestorSvoSemVinculo: { id: number; token: string };
  let solicitante: { id: number; token: string };
  let integranteSvo: { id: number; token: string };
  let motFrota1: { usuarioId: number; motoristaId: number; token: string };
  let motFrota2: { usuarioId: number; motoristaId: number; token: string };
  let motSvo1: { usuarioId: number; motoristaId: number; token: string };
  let motSvo2: { usuarioId: number; motoristaId: number; token: string };
  let veiculoAdmId: number;
  let veiculoSvoId: number;

  async function criarUsuario(perfil: Perfil, nome = `QA ${perfil}`) {
    const [u] = await schema('usuarios')
      .insert({
        nome,
        email: `${sufixo()}@testes.invalid`,
        senha: 'hash-local',
        perfil,
        ativo: true,
        tipo_usuario: perfil.startsWith('MOTORISTA_') ? 'MOTORISTA' : perfil,
      })
      .returning<{ id: number; perfil: string; versao_sessao: number }[]>('*');
    return { id: u!.id, token: emitirToken(u!) };
  }

  async function criarMotorista(perfil: 'MOTORISTA_FROTA' | 'MOTORISTA_SVO', nome: string) {
    const u = await criarUsuario(perfil, nome);
    const [m] = await schema('motoristas')
      .insert({
        usuario_id: u.id,
        numero_cnh: sufixo(),
        categoria_cnh: 'B',
        validade_cnh: '2099-01-01',
        tipo_motorista: perfil === 'MOTORISTA_FROTA' ? 'FROTA' : 'SVO',
        status: 'DISPONIVEL',
      })
      .returning<{ id: number }[]>('id');
    return { usuarioId: u.id, motoristaId: m!.id, token: u.token };
  }

  beforeAll(async () => {
    if (process.env.POSTGRES_HOST !== '127.0.0.1' || process.env.POSTGRES_DB !== 'frotas_pr243') {
      throw new Error('Execute exclusivamente no banco descartável frotas_pr243.');
    }
    const { rows: [papel] } = await db.raw('SELECT current_user AS nome');
    expect(papel.nome).toBe(process.env.POSTGRES_APP_USER);

    schema = conexao(process.env.POSTGRES_USER!, process.env.POSTGRES_PASSWORD!);
    job = conexao(process.env.POSTGRES_RETENCAO_FASE3_USER!, process.env.POSTGRES_RETENCAO_FASE3_PASSWORD!);

    const uHemose = await schema('unidades').where({ nome: 'HEMOSE' }).first('id');
    const uLacen = await schema('unidades').where({ nome: 'LACEN' }).first('id');
    const uSvo = await schema('unidades').where({ nome: 'SVO' }).first('id');
    expect(uHemose?.id && uLacen?.id && uSvo?.id).toBeTruthy();
    unidadeAdmA = uHemose.id;
    unidadeAdmB = uLacen.id;
    unidadeSvo = uSvo.id;

    [admin, gestorA, gestorB, gestorSvo, gestorSvoSemVinculo, solicitante, integranteSvo] =
      await Promise.all([
        criarUsuario(PERFIS.ADMINISTRADOR, 'Admin QA'),
        criarUsuario(PERFIS.GESTOR_FROTA, 'Gestor A'),
        criarUsuario(PERFIS.GESTOR_FROTA, 'Gestor B'),
        criarUsuario(PERFIS.GESTOR_SVO, 'Gestor SVO'),
        criarUsuario(PERFIS.GESTOR_SVO, 'Gestor SVO Sem Unidade'),
        criarUsuario(PERFIS.SOLICITANTE, 'Solicitante PII Confidencial'),
        criarUsuario(PERFIS.INTEGRANTE_SVO, 'Integrante SVO'),
      ]);

    await schema('gestores_unidades').insert([
      { usuario_id: gestorA.id, unidade_id: unidadeAdmA },
      { usuario_id: gestorB.id, unidade_id: unidadeAdmB },
      { usuario_id: gestorSvo.id, unidade_id: unidadeSvo },
    ]);

    [motFrota1, motFrota2, motSvo1, motSvo2] = await Promise.all([
      criarMotorista(PERFIS.MOTORISTA_FROTA, 'Motorista Frota Um PII'),
      criarMotorista(PERFIS.MOTORISTA_FROTA, 'Motorista Frota Dois'),
      criarMotorista(PERFIS.MOTORISTA_SVO, 'Motorista SVO Um PII'),
      criarMotorista(PERFIS.MOTORISTA_SVO, 'Motorista SVO Dois'),
    ]);

    const [vAdm] = await schema('veiculos')
      .insert({
        placa: ('A' + sufixo()).slice(0, 7).toUpperCase(),
        modelo: 'Strada ADM',
        tipo_frota: 'ADMINISTRATIVA',
        capacidade_maxima: 4,
        lotacao_cabine: 2,
        km_atual: 1000,
        status: 'DISPONIVEL',
      })
      .returning('id');
    const [vSvo] = await schema('veiculos')
      .insert({
        placa: ('S' + sufixo()).slice(0, 7).toUpperCase(),
        modelo: 'Rabecao SVO',
        tipo_frota: 'SVO',
        capacidade_maxima: 4,
        lotacao_cabine: 3,
        km_atual: 2000,
        status: 'DISPONIVEL',
      })
      .returning('id');
    veiculoAdmId = vAdm.id;
    veiculoSvoId = vSvo.id;

    // Provisiona janela diária e autorizações de retenção para testes reais de expurgo SCRUM-295.
    await schema.raw("SELECT retencao_fase3.abrir_diario('293', NULL, true)");
    process.env.RETENCAO_DIARIO_RODADA = '293';
    await schema('retencao_fase3.autorizacoes').insert(
      ['gps_checkpoints', 'gps_intermediarios'].map((politica) => ({
        login: process.env.POSTGRES_RETENCAO_FASE3_USER,
        executor_id: admin.id,
        politica,
        autorizada_ate: schema.raw("now() + interval '1 hour'"),
      })),
    );
  });

  afterAll(async () => {
    delete process.env.RETENCAO_DIARIO_RODADA;
    await Promise.all([schema?.destroy(), job?.destroy(), db.destroy()]);
  });

  it('valida matriz de perfis, IDs coincidentes ADM/SVO, paginação com empate, CSV sem PII, auditoria e revogação', async () => {
    const t0Iso = '2026-11-20T10:00:00.123456Z';
    const t0 = new Date(t0Iso);
    const t1 = new Date('2026-11-20T10:05:00.000000Z');
    const t2 = new Date('2026-11-20T10:10:00.000000Z');
    const t3 = new Date('2026-11-20T10:15:00.000000Z');
    const t4 = new Date('2026-11-20T10:20:00.000000Z');

    // 1. Cria viagem ADM #1 com 2 versões de roteiro, parada decidida, checkpoints (GPS + REGISTRO_ADM), pontos e lacuna.
    const [solAdm] = await schema('solicitacoes_viagem')
      .insert({
        solicitante_id: solicitante.id,
        unidade_id: unidadeAdmA,
        origem: 'Sede FSPH',
        origem_lat: -10.911111,
        origem_lng: -37.051111,
        destino: 'Hemose Aracaju',
        destino_lat: -10.922222,
        destino_lng: -37.062222,
        finalidade: 'Transporte de insumos',
        data_saida_desejada: t0,
        status: 'CONCLUIDA',
      })
      .returning('id');

    let parada1Id!: number;
    let parada2Id!: number;
    await schema.transaction(async (trx) => {
      const [p1, p2] = await trx('solicitacoes_viagem_paradas')
        .insert([
          {
            solicitacao_id: solAdm.id,
            ordem: 1,
            endereco: 'Lacen Central',
            latitude: -10.915555,
            longitude: -37.055555,
            estado: 'PENDENTE',
          },
          {
            solicitacao_id: solAdm.id,
            ordem: 2,
            endereco: 'Unidade Fechada Teste',
            latitude: -10.918888,
            longitude: -37.058888,
            estado: 'PENDENTE',
          },
        ])
        .returning('id');
      parada1Id = p1.id;
      parada2Id = p2.id;
      await trx('solicitacoes_viagem_roteiro_versoes').insert({
        solicitacao_id: solAdm.id,
        versao: 1,
        justificativa: 'Roteiro inicial confidencial',
        autor_id: gestorA.id,
        retornar_origem: false,
        origem: 'Sede FSPH',
        origem_lat: -10.911111,
        origem_lng: -37.051111,
        destino: 'Hemose Aracaju',
        destino_lat: -10.922222,
        destino_lng: -37.062222,
        distancia_estimada_metros: 5200,
        metodo_calculo_distancia: 'OSRM',
        geometria_roteiro: '?ABC?DEF',
        snapshot_paradas: '[]',
      });
    });

    const [viagemAdm] = await schema('viagens_frota')
      .insert({
        solicitacao_id: solAdm.id,
        veiculo_id: veiculoAdmId,
        motorista_id: motFrota1.motoristaId,
        status: 'EM_ANDAMENTO',
        data_hora_efetiva_saida: t0,
        km_inicial: 1000,
        versao_roteiro_aprovada: 1,
      })
      .returning('id');
    await schema('viagens_frota').where({ id: viagemAdm.id }).update({ versao_roteiro_inicio: 1 });

    // Checkpoint SAIDA na versão 1 com timestamp t0Iso (empate exato de microssegundos com ponto periódico!)
    await schema('checkpoints_gps').insert({
      operacao: 'ADMINISTRATIVA',
      viagem_frota_id: viagemAdm.id,
      versao_roteiro: 1,
      etapa: 'SAIDA',
      origem: 'GPS',
      latitude: -10.912345,
      longitude: -37.054321,
      precisao_metros: 18.5,
      autor_id: motFrota1.usuarioId,
      capturado_em: t0Iso,
    });

    // Revisão v2 em execução + parada 1 REALIZADA e parada 2 NAO_REALIZADA (não pode ganhar realizadaEm!)
    await schema.transaction(async (trx) => {
      await trx('solicitacoes_viagem_paradas').where({ id: parada1Id }).update({
        estado: 'REALIZADA',
        decidido_em: t1,
        decidido_por: motFrota1.usuarioId,
        justificativa_decisao: 'Justificativa privada da parada',
      });
      await trx('solicitacoes_viagem_paradas').where({ id: parada2Id }).update({
        estado: 'NAO_REALIZADA',
        decidido_em: t2,
        decidido_por: motFrota1.usuarioId,
        justificativa_decisao: 'Unidade fechada no horário',
      });
      await trx('solicitacoes_viagem_roteiro_versoes').insert({
        solicitacao_id: solAdm.id,
        versao: 2,
        justificativa: 'Revisão em execução',
        autor_id: gestorA.id,
        retornar_origem: true,
        origem: 'Sede FSPH',
        origem_lat: -10.911111,
        origem_lng: -37.051111,
        destino: 'Hemose Aracaju',
        destino_lat: -10.922222,
        destino_lng: -37.062222,
        distancia_estimada_metros: 6100,
        metodo_calculo_distancia: 'HAVERSINE_APROXIMADO',
        geometria_roteiro: null,
        viagem_frota_id: viagemAdm.id,
        snapshot_paradas: '[]',
      });
    });

    // Checkpoint PARADA (GPS) + FINAL (REGISTRO_ADMINISTRATIVO sem coordenadas) na v2
    await schema('checkpoints_gps').insert([
      {
        operacao: 'ADMINISTRATIVA',
        viagem_frota_id: viagemAdm.id,
        parada_id: parada1Id,
        versao_roteiro: 2,
        etapa: 'PARADA',
        origem: 'GPS',
        latitude: -10.915555,
        longitude: -37.055555,
        precisao_metros: 200,
        autor_id: motFrota1.usuarioId,
        capturado_em: t1,
      },
      {
        operacao: 'ADMINISTRATIVA',
        viagem_frota_id: viagemAdm.id,
        versao_roteiro: 2,
        etapa: 'FINAL',
        origem: 'REGISTRO_ADMINISTRATIVO',
        motivo: 'Motivo interno privado do gestor',
        autor_id: admin.id,
        ocorrido_em: t4,
      },
    ]);

    const [loteAdm] = await schema('lotes_percurso_gps')
      .insert({
        viagem_frota_id: viagemAdm.id,
        chave: randomUUID(),
        motorista_id: motFrota1.usuarioId,
        hash_conteudo: Buffer.alloc(32, 0xa),
      })
      .returning('id');
    const geracaoAdm = randomUUID();
    await schema('pontos_percurso_gps').insert([
      // Mesmo timestamp exato (com microssegundos) que o checkpoint SAIDA -> testa empate!
      {
        operacao: 'ADMINISTRATIVA',
        viagem_frota_id: viagemAdm.id,
        tipo: 'PONTO',
        latitude: -10.913001,
        longitude: -37.054999,
        precisao_metros: 15,
        capturado_em: t0Iso,
        lote_id: loteAdm.id,
        geracao: geracaoAdm,
        sequencia: 1,
      },
      {
        operacao: 'ADMINISTRATIVA',
        viagem_frota_id: viagemAdm.id,
        tipo: 'LACUNA',
        capturado_em: t3,
        lacuna_inicio_em: t2,
        lacuna_fim_em: t3,
        lacuna_motivo: 'SINAL_PERDIDO',
        lote_id: loteAdm.id,
        geracao: geracaoAdm,
        sequencia: 2,
      },
    ]);

    await schema('viagens_frota').where({ id: viagemAdm.id }).update({
      status: 'CONCLUIDA',
      data_hora_efetiva_chegada: t4,
      km_final: 1012,
    });

    // 2. Cria ordem SVO #1 (mesmo ID numérico de viagemAdm!) + deslocamento físico SVO #1 encerrado.
    const [solSvo] = await schema('solicitacoes_svo')
      .insert({
        registrante_id: gestorSvo.id,
        dados_solicitante: 'Solicitante SVO PII',
        local_ocorrencia: 'Rua Coleta SVO',
        status: 'CONCLUIDA',
        confirmado_por: gestorSvo.id,
        confirmado_em: t0,
      })
      .returning('id');
    const [ordemSvo] = await schema('ordens_svo')
      .insert({
        solicitacao_id: solSvo.id,
        status: 'CONCLUIDA',
        veiculo_id: veiculoSvoId,
        motorista_id: motSvo1.motoristaId,
        data_hora_chamado: t0,
        data_hora_saida: t0,
        data_hora_conclusao: t4,
        km_inicial: 2000,
        km_final: 2025,
      })
      .returning('id');
    const [deslocSvo] = await schema('deslocamentos_svo')
      .insert({
        veiculo_id: veiculoSvoId,
        motorista_id: motSvo1.motoristaId,
        status: 'CONCLUIDO',
        data_hora_saida: t0,
        data_hora_conclusao: t4,
        km_inicial: 2000,
        km_final: 2025,
        iniciado_por: motSvo1.usuarioId,
        finalizado_por: motSvo1.usuarioId,
      })
      .returning('id');
    await schema('deslocamentos_svo_ordens').insert({
      deslocamento_svo_id: deslocSvo.id,
      ordem_svo_id: ordemSvo.id,
      vinculado_por: gestorSvo.id,
    });
    await schema.transaction(async (trx) => {
      await trx('deslocamentos_svo_roteiros').insert({
        deslocamento_id: deslocSvo.id,
        versao: 1,
        origem_endereco: 'Sede SVO',
        origem_lat: -10.9,
        origem_lng: -37.05,
        destino_final_endereco: 'Sede SVO',
        destino_final_lat: -10.9,
        destino_final_lng: -37.05,
        retornar_origem: true,
        distancia_estimada_metros: 4200,
        metodo_calculo_distancia: 'OSRM',
        geometria_roteiro: '?SVO?GEO',
        atualizado_por: gestorSvo.id,
      });
      await trx('deslocamentos_svo_roteiro_etapas').insert({
        deslocamento_id: deslocSvo.id,
        ordem_id: ordemSvo.id,
        tipo: 'COLETA',
        sequencia: 1,
        endereco: 'Rua Coleta SVO',
        latitude: -10.95,
        longitude: -37.08,
        realizada_em: t1,
        realizada_por: motSvo1.usuarioId,
      });
      await trx('deslocamentos_svo_roteiro_versoes').insert({
        deslocamento_id: deslocSvo.id,
        versao: 1,
        autor_id: gestorSvo.id,
        justificativa: 'Roteiro SVO inicial',
        snapshot: {
          deslocamentoId: deslocSvo.id,
          origemDados: 'PLANEJAMENTO',
          versao: 1,
          metodo: 'OSRM',
          distanciaMetros: 4200,
          geometria: '?SVO?GEO',
          roteiro: {
            origem: { endereco: 'Sede SVO', coordenadas: { latitude: -10.9, longitude: -37.05 } },
            destinoFinal: { endereco: 'Sede SVO', coordenadas: { latitude: -10.9, longitude: -37.05 } },
            retornarOrigem: true,
            etapas: [
              {
                ordemId: ordemSvo.id,
                tipo: 'COLETA',
                sequencia: 1,
                endereco: 'Rua Coleta SVO',
                coordenadas: { latitude: -10.95, longitude: -37.08 },
                realizadaEm: null,
                realizadaPor: null,
              },
            ],
          },
        },
      });
    });
    await schema('checkpoints_gps').insert({
      operacao: 'SVO',
      deslocamento_svo_id: deslocSvo.id,
      ordem_svo_id: ordemSvo.id,
      versao_roteiro_svo: 1,
      etapa: 'CHEGADA',
      origem: 'GPS',
      latitude: -10.955555,
      longitude: -37.088888,
      precisao_metros: 12,
      autor_id: motSvo1.usuarioId,
      capturado_em: t1,
    });

    // Confirma colisão real de IDs (ADM id === SVO id) sem mistura de dados.
    expect(viagemAdm.id).toBe(ordemSvo.id);

    // 3. Matriz de perfis, unidade, motorista próprio/alheio e cabeçalhos no-store.
    const urlAdm = `/api/viagens/administrativas/${viagemAdm.id}/historico-geografico`;
    const urlSvo = `/api/viagens/svo/${ordemSvo.id}/historico-geografico`;

    expect((await request(app).get(urlAdm)).status).toBe(401);
    expect((await request(app).get(urlSvo)).status).toBe(401);
    for (const negado of [
      gestorB.token,
      gestorSvo.token,
      motFrota2.token,
      motSvo1.token,
      solicitante.token,
      integranteSvo.token,
    ]) {
      expect((await request(app).get(urlAdm).set('Authorization', negado)).status).toBe(403);
    }
    for (const negado of [
      gestorA.token,
      gestorSvoSemVinculo.token,
      motFrota1.token,
      motSvo2.token,
      solicitante.token,
      integranteSvo.token,
    ]) {
      expect((await request(app).get(urlSvo).set('Authorization', negado)).status).toBe(403);
    }
    // Motorista pode consultar, mas nunca exportar.
    expect((await request(app).get(`${urlAdm}/exportacao`).set('Authorization', motFrota1.token)).status).toBe(403);
    expect((await request(app).get(`${urlSvo}/exportacao`).set('Authorization', motSvo1.token)).status).toBe(403);
    expect((await request(app).get(`${urlAdm}/exportacao`).set('Authorization', gestorB.token)).status).toBe(403);

    // Params inválidos -> 400 estrito
    expect((await request(app).get('/api/viagens/administrativas/abc/historico-geografico').set('Authorization', admin.token)).status).toBe(400);
    expect((await request(app).get(`${urlAdm}?limite=101`).set('Authorization', admin.token)).status).toBe(400);
    expect((await request(app).get(`${urlAdm}?invalido=1`).set('Authorization', admin.token)).status).toBe(400);

    // 4. Paginação ADM com limite=2 atravessando empate exato de microssegundos (5 evidências -> 3 páginas, zero duplicatas).
    const coletadas: Array<{ id: string; tipo: string }> = [];
    let cursor: string | null = null;
    let primeiroCursorAdm: string | null = null;
    for (let pagina = 0; pagina < 5; pagina += 1) {
      const qs: string = cursor ? `?limite=2&cursor=${encodeURIComponent(cursor)}` : '?limite=2';
      const res: request.Response = await request(app).get(`${urlAdm}${qs}`).set('Authorization', motFrota1.token);
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(res.headers['cache-control']).toBe('no-store');
      expect(res.body.operacao).toBe('ADMINISTRATIVA');
      expect(res.body.id).toBe(viagemAdm.id);
      expect(res.body.versaoUtilizada).toBe(2);
      expect(res.body.roteiroOriginal).toMatchObject({
        versao: 1,
        origemDados: 'PLANEJAMENTO',
        metodo: 'OSRM',
        geometriaPlanejada: '?ABC?DEF',
      });
      expect(res.body.alteracoes).toHaveLength(1);
      expect(res.body.alteracoes[0]).toMatchObject({
        versao: 2,
        metodo: 'HAVERSINE_APROXIMADO',
        geometriaPlanejada: null,
      });
      expect(JSON.stringify(res.body)).not.toContain('Justificativa privada');
      expect(JSON.stringify(res.body)).not.toContain('Motivo interno privado');
      expect(JSON.stringify(res.body)).not.toContain('PII');
      coletadas.push(...res.body.evidencias);
      if (pagina === 0) primeiroCursorAdm = res.body.proximoCursor;
      cursor = res.body.proximoCursor;
      if (!cursor) break;
    }

    expect(coletadas).toHaveLength(5);
    expect(new Set(coletadas.map((e) => e.id)).size).toBe(5);
    expect(coletadas.map((e) => e.tipo)).toEqual([
      'CHECKPOINT',
      'PONTO_PERIODICO',
      'CHECKPOINT',
      'LACUNA',
      'CHECKPOINT',
    ]);
    // Cursor ADM não pode ser reutilizado em SVO mesmo com ID coincidente!
    expect(primeiroCursorAdm).toBeTruthy();
    const reusoCruzado = await request(app)
      .get(`${urlSvo}?cursor=${encodeURIComponent(primeiroCursorAdm!)}`)
      .set('Authorization', admin.token);
    expect(reusoCruzado.status).toBe(400);
    expect(reusoCruzado.body.codigo).toBe('HISTORICO_CURSOR_INVALIDO');

    // SVO devolve apenas seus próprios dados (nunca os da ADM #1!) e cruza realizadaEm vivo de deslocamentos_svo_roteiro_etapas
    const resSvo = await request(app).get(urlSvo).set('Authorization', gestorSvo.token);
    expect(resSvo.status, JSON.stringify(resSvo.body)).toBe(200);
    expect(resSvo.headers['cache-control']).toBe('no-store');
    expect(resSvo.body.operacao).toBe('SVO');
    expect(resSvo.body.deslocamentoId).toBe(deslocSvo.id);
    const etapaColetaSvo = resSvo.body.roteiroOriginal.pontos.find(
      (p: { tipo: string; ordemSvoId?: number }) => p.tipo === 'COLETA' && p.ordemSvoId === ordemSvo.id,
    );
    expect(etapaColetaSvo?.realizadaEm).toBe(t1.toISOString());
    expect(resSvo.body.evidencias).toHaveLength(1);
    expect(resSvo.body.evidencias[0]).toMatchObject({
      tipo: 'CHECKPOINT',
      marco: 'CHEGADA',
      origem: 'GPS',
      versaoRoteiro: 1,
      ordemSvoId: ordemSvo.id,
      coordenadas: { latitude: -10.955555, longitude: -37.088888 },
    });
    expect(JSON.stringify(resSvo.body)).not.toContain('-10.912345');

    // Parada REALIZADA na v2 não é atribuída retroativamente à v1; parada NAO_REALIZADA mantém realizadaEm=null (nunca copia decidido_em!).
    const admCompleto = await request(app).get(`${urlAdm}?limite=20`).set('Authorization', gestorA.token);
    expect(admCompleto.status).toBe(200);
    const pontosRoteiroV1 = admCompleto.body.roteiroOriginal.pontos as Array<{
      paradaId?: number | null;
      estado?: string | null;
      realizadaEm?: string | null;
    }>;
    const pontosRoteiroV2 = admCompleto.body.alteracoes[0].pontos as Array<{
      paradaId?: number | null;
      estado?: string | null;
      realizadaEm?: string | null;
    }>;
    // Checkpoint da parada 1 foi gravado na v2: v1 conserva o plano original (PENDENTE), v2 exibe REALIZADA com t1.
    expect(pontosRoteiroV1.find((p) => p.paradaId === parada1Id)).toMatchObject({
      estado: 'PENDENTE',
      realizadaEm: null,
    });
    expect(pontosRoteiroV2.find((p) => p.paradaId === parada1Id)).toMatchObject({
      estado: 'REALIZADA',
      realizadaEm: t1.toISOString(),
    });
    // Parada 2 foi decidida NAO_REALIZADA antes da v2 e preservada na v2, sempre com realizadaEm nulo.
    expect(pontosRoteiroV1.find((p) => p.paradaId === parada2Id)).toMatchObject({
      estado: 'NAO_REALIZADA',
      realizadaEm: null,
    });
    expect(pontosRoteiroV2.find((p) => p.paradaId === parada2Id)).toMatchObject({
      estado: 'NAO_REALIZADA',
      realizadaEm: null,
    });

    // 5. Exportação CSV + auditoria atômica na mesma transação (preservando paradaId, ordemSvoId, baixaPrecisao e ocorridoEm).
    const exp = await request(app).get(`${urlAdm}/exportacao`).set('Authorization', gestorA.token);
    expect(exp.status).toBe(200);
    expect(exp.headers['cache-control']).toBe('no-store');
    expect(exp.headers['content-type']).toContain('text/csv; charset=utf-8');
    expect(exp.headers['content-disposition']).toBe(
      `attachment; filename="historico-administrativa-${viagemAdm.id}.csv"`,
    );
    expect(exp.text).toContain('Parada ID;Ordem SVO ID;Baixa precisão;Ocorrido em (ISO 8601)');
    expect(exp.text).toContain(`;${parada1Id};;SIM;`);
    expect(exp.text).toContain(`;REGISTRO_ADMINISTRATIVO;2;;;NAO;${t4.toISOString()};`);
    expect(exp.text).toContain('-10,912345;-37,054321');
    expect(exp.text).toContain('SINAL_PERDIDO');
    expect(exp.text).not.toContain('Motorista Frota Um PII');
    expect(exp.text).not.toContain('Solicitante PII');
    const expSvo = await request(app).get(`${urlSvo}/exportacao`).set('Authorization', gestorSvo.token);
    expect(expSvo.status).toBe(200);
    expect(expSvo.text).toContain(`;1;;${ordemSvo.id};NAO;`);
    const auditoriaExp = await schema('auditorias')
      .where({
        usuario_id: gestorA.id,
        modulo: 'RELATORIOS',
        acao: `EXPORTOU_HISTORICO_GEOGRAFICO operacao=ADMINISTRATIVA registro=${viagemAdm.id} linhas=5`,
      })
      .first();
    expect(auditoriaExp).toBeDefined();

    // 6. Revogação entre página 1 e página 2 e antes de nova exportação.
    await schema('gestores_unidades')
      .where({ usuario_id: gestorA.id, unidade_id: unidadeAdmA })
      .del();
    const pag2Revogada = await request(app)
      .get(`${urlAdm}?cursor=${encodeURIComponent(primeiroCursorAdm!)}`)
      .set('Authorization', gestorA.token);
    expect(pag2Revogada.status).toBe(403);
    const expRevogada = await request(app)
      .get(`${urlAdm}/exportacao`)
      .set('Authorization', gestorA.token);
    expect(expRevogada.status).toBe(403);
    const totalAuditoriasGestorA = await schema('auditorias')
      .where({ usuario_id: gestorA.id, modulo: 'RELATORIOS' })
      .count<{ count: string }[]>('*')
      .first();
    expect(Number(totalAuditoriasGestorA?.count)).toBe(1);
    // Restaura vínculo de gestorA
    await schema('gestores_unidades').insert({ usuario_id: gestorA.id, unidade_id: unidadeAdmA });
  });

  it('exige encerramento físico efetivo em ADM, SVO e legado, bloqueando consulta e exportação sem auditoria', async () => {
    const agora = new Date();
    const antes = new Date(agora.getTime() - 600_000);
    const contarAuditoriasExportacao = async () => {
      const row = await schema('auditorias')
        .whereLike('acao', 'EXPORTOU_HISTORICO_GEOGRAFICO %')
        .count<{ count: string }[]>('*')
        .first();
      return Number(row?.count ?? 0);
    };

    // 1. Viagem ADM em andamento com checkpoint preexistente -> bloqueada (409) para consulta e exportação
    const [solAtiva] = await schema('solicitacoes_viagem')
      .insert({
        solicitante_id: solicitante.id,
        unidade_id: unidadeAdmA,
        origem: 'Sede',
        destino: 'Unidade',
        finalidade: 'Teste ativa',
        data_saida_desejada: antes,
        status: 'AGENDADA',
      })
      .returning('id');
    const [viagemAtiva] = await schema('viagens_frota')
      .insert({
        solicitacao_id: solAtiva.id,
        veiculo_id: veiculoAdmId,
        motorista_id: motFrota1.motoristaId,
        status: 'EM_ANDAMENTO',
        data_hora_efetiva_saida: antes,
        km_inicial: 1100,
      })
      .returning('id');
    await schema('checkpoints_gps').insert({
      operacao: 'ADMINISTRATIVA',
      viagem_frota_id: viagemAtiva.id,
      etapa: 'SAIDA',
      origem: 'GPS',
      latitude: -10.901111,
      longitude: -37.041111,
      precisao_metros: 10,
      autor_id: motFrota1.usuarioId,
      capturado_em: antes,
    });
    const audAntesBloqueios = await contarAuditoriasExportacao();
    const resAtiva = await request(app)
      .get(`/api/viagens/administrativas/${viagemAtiva.id}/historico-geografico`)
      .set('Authorization', admin.token);
    expect(resAtiva.status).toBe(409);
    expect(resAtiva.body.codigo).toBe('HISTORICO_OPERACAO_NAO_ENCERRADA');
    expect(JSON.stringify(resAtiva.body)).not.toContain('-10.901111');
    const expAtiva = await request(app)
      .get(`/api/viagens/administrativas/${viagemAtiva.id}/historico-geografico/exportacao`)
      .set('Authorization', admin.token);
    expect(expAtiva.status).toBe(409);
    expect(expAtiva.body.codigo).toBe('HISTORICO_OPERACAO_NAO_ENCERRADA');

    // 2. Viagem ADM cancelada ANTES da saída, cancelada APÓS saída SEM encerramento (com checkpoint)
    //    e cancelada APÓS saída COM encerramento físico efetivo (saída + chegada + odômetro coerente).
    const [solCancAntes, solCancSemEnc, solCancComEnc] = await schema('solicitacoes_viagem')
      .insert([
        {
          solicitante_id: solicitante.id,
          unidade_id: unidadeAdmA,
          origem: 'Sede',
          destino: 'Unidade',
          finalidade: 'Teste cancelada antes',
          data_saida_desejada: antes,
          status: 'CANCELADA',
        },
        {
          solicitante_id: solicitante.id,
          unidade_id: unidadeAdmA,
          origem: 'Sede',
          destino: 'Unidade',
          finalidade: 'Teste cancelada após saída sem encerramento',
          data_saida_desejada: antes,
          status: 'CANCELADA',
        },
        {
          solicitante_id: solicitante.id,
          unidade_id: unidadeAdmA,
          origem: 'Sede',
          destino: 'Unidade',
          finalidade: 'Teste cancelada após saída com encerramento válido',
          data_saida_desejada: antes,
          status: 'CANCELADA',
        },
      ])
      .returning('id');

    const [viagemCancAntes] = await schema('viagens_frota')
      .insert({
        solicitacao_id: solCancAntes.id,
        veiculo_id: veiculoAdmId,
        motorista_id: motFrota1.motoristaId,
        status: 'CANCELADA',
      })
      .returning('id');
    const resCancAntes = await request(app)
      .get(`/api/viagens/administrativas/${viagemCancAntes.id}/historico-geografico`)
      .set('Authorization', admin.token);
    expect(resCancAntes.status).toBe(409);
    expect(resCancAntes.body.codigo).toBe('HISTORICO_OPERACAO_NAO_ENCERRADA');

    const [viagemCancSemEnc] = await schema('viagens_frota')
      .insert({
        solicitacao_id: solCancSemEnc.id,
        veiculo_id: veiculoAdmId,
        motorista_id: motFrota1.motoristaId,
        status: 'CANCELADA',
        data_hora_efetiva_saida: antes,
        km_inicial: 1110,
      })
      .returning('id');
    await schema('checkpoints_gps').insert({
      operacao: 'ADMINISTRATIVA',
      viagem_frota_id: viagemCancSemEnc.id,
      etapa: 'SAIDA',
      origem: 'GPS',
      latitude: -10.902222,
      longitude: -37.042222,
      precisao_metros: 10,
      autor_id: motFrota1.usuarioId,
      capturado_em: antes,
    });
    // Autorização continua precedendo revelação do estado operacional
    expect(
      (await request(app).get(`/api/viagens/administrativas/${viagemCancSemEnc.id}/historico-geografico`).set('Authorization', gestorB.token)).status,
    ).toBe(403);
    const resCancSemEnc = await request(app)
      .get(`/api/viagens/administrativas/${viagemCancSemEnc.id}/historico-geografico`)
      .set('Authorization', admin.token);
    expect(resCancSemEnc.status).toBe(409);
    expect(resCancSemEnc.body.codigo).toBe('HISTORICO_OPERACAO_NAO_ENCERRADA');
    expect(JSON.stringify(resCancSemEnc.body)).not.toContain('-10.902222');
    const expCancSemEnc = await request(app)
      .get(`/api/viagens/administrativas/${viagemCancSemEnc.id}/historico-geografico/exportacao`)
      .set('Authorization', admin.token);
    expect(expCancSemEnc.status).toBe(409);
    expect(expCancSemEnc.body.codigo).toBe('HISTORICO_OPERACAO_NAO_ENCERRADA');

    // ADM cancelada após saída COM encerramento físico efetivo (chegada >= saída e km_final >= km_inicial) -> permitida!
    const [viagemCancComEnc] = await schema('viagens_frota')
      .insert({
        solicitacao_id: solCancComEnc.id,
        veiculo_id: veiculoAdmId,
        motorista_id: motFrota1.motoristaId,
        status: 'CANCELADA',
        data_hora_efetiva_saida: antes,
        data_hora_efetiva_chegada: agora,
        km_inicial: 1120,
        km_final: 1135,
      })
      .returning('id');
    await schema('checkpoints_gps').insert({
      operacao: 'ADMINISTRATIVA',
      viagem_frota_id: viagemCancComEnc.id,
      etapa: 'SAIDA',
      origem: 'GPS',
      latitude: -10.903333,
      longitude: -37.043333,
      precisao_metros: 11,
      autor_id: motFrota1.usuarioId,
      capturado_em: antes,
    });
    expect(
      (await request(app).get(`/api/viagens/administrativas/${viagemCancComEnc.id}/historico-geografico`).set('Authorization', gestorB.token)).status,
    ).toBe(403);
    const resCancComEnc = await request(app)
      .get(`/api/viagens/administrativas/${viagemCancComEnc.id}/historico-geografico`)
      .set('Authorization', gestorA.token);
    expect(resCancComEnc.status, JSON.stringify(resCancComEnc.body)).toBe(200);
    expect(resCancComEnc.body.estadoEvidencias).toBe('DISPONIVEL');
    expect(resCancComEnc.body.evidencias).toHaveLength(1);
    expect(resCancComEnc.body.evidencias[0].coordenadas).toEqual({
      latitude: -10.903333,
      longitude: -37.043333,
    });

    // 3. SVO: Ordem 1 CONCLUIDA mas deslocamento físico compartilhado ainda EM_CURSO com Ordem 2 -> NEGADO (409)!
    const [s1, s2] = await schema('solicitacoes_svo')
      .insert([
        { registrante_id: gestorSvo.id, dados_solicitante: 'S1', local_ocorrencia: 'L1', status: 'CONCLUIDA' },
        { registrante_id: gestorSvo.id, dados_solicitante: 'S2', local_ocorrencia: 'L2', status: 'EM_ANDAMENTO' },
      ])
      .returning('id');
    const [o1, o2] = await schema('ordens_svo')
      .insert([
        {
          solicitacao_id: s1.id,
          status: 'CONCLUIDA',
          veiculo_id: veiculoSvoId,
          motorista_id: motSvo1.motoristaId,
          data_hora_chamado: antes,
          data_hora_saida: antes,
          data_hora_conclusao: agora,
          km_inicial: 2100,
          km_final: 2110,
        },
        {
          solicitacao_id: s2.id,
          status: 'EM_DESLOCAMENTO',
          veiculo_id: veiculoSvoId,
          motorista_id: motSvo1.motoristaId,
          data_hora_chamado: antes,
          data_hora_saida: antes,
          km_inicial: 2100,
        },
      ])
      .returning('id');
    const [dsEmCurso] = await schema('deslocamentos_svo')
      .insert({
        veiculo_id: veiculoSvoId,
        motorista_id: motSvo1.motoristaId,
        status: 'EM_CURSO',
        data_hora_saida: antes,
        km_inicial: 2100,
        iniciado_por: motSvo1.usuarioId,
      })
      .returning('id');
    await schema('deslocamentos_svo_ordens').insert([
      { deslocamento_svo_id: dsEmCurso.id, ordem_svo_id: o1.id, vinculado_por: gestorSvo.id },
      { deslocamento_svo_id: dsEmCurso.id, ordem_svo_id: o2.id, vinculado_por: gestorSvo.id },
    ]);
    await schema('checkpoints_gps').insert({
      operacao: 'SVO',
      deslocamento_svo_id: dsEmCurso.id,
      ordem_svo_id: o1.id,
      etapa: 'CHEGADA',
      origem: 'GPS',
      latitude: -10.904444,
      longitude: -37.044444,
      precisao_metros: 10,
      autor_id: motSvo1.usuarioId,
      capturado_em: antes,
    });
    const resSvoAtivo = await request(app)
      .get(`/api/viagens/svo/${o1.id}/historico-geografico`)
      .set('Authorization', gestorSvo.token);
    expect(resSvoAtivo.status).toBe(409);
    expect(resSvoAtivo.body.codigo).toBe('HISTORICO_OPERACAO_NAO_ENCERRADA');
    const expSvoAtivo = await request(app)
      .get(`/api/viagens/svo/${o1.id}/historico-geografico/exportacao`)
      .set('Authorization', gestorSvo.token);
    expect(expSvoAtivo.status).toBe(409);
    expect(expSvoAtivo.body.codigo).toBe('HISTORICO_OPERACAO_NAO_ENCERRADA');

    // 4. SVO: deslocamento CANCELADO após saída sem encerramento físico -> bloqueado (409);
    //    deslocamento CONCLUIDO fisicamente com ordem CANCELADA -> permitido (200)!
    const [sCancSemFis, sCancComFis] = await schema('solicitacoes_svo')
      .insert([
        { registrante_id: gestorSvo.id, dados_solicitante: 'SC1', local_ocorrencia: 'LC1', status: 'CANCELADA' },
        { registrante_id: gestorSvo.id, dados_solicitante: 'SC2', local_ocorrencia: 'LC2', status: 'CANCELADA' },
      ])
      .returning('id');
    const [oCancSemFis, oCancComFis] = await schema('ordens_svo')
      .insert([
        {
          solicitacao_id: sCancSemFis.id,
          status: 'CANCELADA',
          veiculo_id: veiculoSvoId,
          motorista_id: motSvo1.motoristaId,
          data_hora_chamado: antes,
          data_hora_saida: antes,
          km_inicial: 2150,
        },
        {
          solicitacao_id: sCancComFis.id,
          status: 'CANCELADA',
          veiculo_id: veiculoSvoId,
          motorista_id: motSvo1.motoristaId,
          data_hora_chamado: antes,
          data_hora_saida: antes,
          data_hora_conclusao: agora,
          km_inicial: 2160,
          km_final: 2170,
        },
      ])
      .returning('id');
    const [dsCancSemFis] = await schema('deslocamentos_svo')
      .insert({
        veiculo_id: veiculoSvoId,
        motorista_id: motSvo1.motoristaId,
        status: 'CANCELADO',
        data_hora_saida: antes,
        km_inicial: 2150,
        iniciado_por: motSvo1.usuarioId,
      })
      .returning('id');
    await schema('deslocamentos_svo_ordens').insert({
      deslocamento_svo_id: dsCancSemFis.id,
      ordem_svo_id: oCancSemFis.id,
      vinculado_por: gestorSvo.id,
    });
    await schema('checkpoints_gps').insert({
      operacao: 'SVO',
      deslocamento_svo_id: dsCancSemFis.id,
      etapa: 'SAIDA',
      origem: 'GPS',
      latitude: -10.905555,
      longitude: -37.045555,
      precisao_metros: 12,
      autor_id: motSvo1.usuarioId,
      capturado_em: antes,
    });
    const resDsCanc = await request(app)
      .get(`/api/viagens/svo/${oCancSemFis.id}/historico-geografico`)
      .set('Authorization', gestorSvo.token);
    expect(resDsCanc.status).toBe(409);
    expect(resDsCanc.body.codigo).toBe('HISTORICO_OPERACAO_NAO_ENCERRADA');
    expect(JSON.stringify(resDsCanc.body)).not.toContain('-10.905555');
    const expDsCanc = await request(app)
      .get(`/api/viagens/svo/${oCancSemFis.id}/historico-geografico/exportacao`)
      .set('Authorization', gestorSvo.token);
    expect(expDsCanc.status).toBe(409);
    expect(expDsCanc.body.codigo).toBe('HISTORICO_OPERACAO_NAO_ENCERRADA');

    const [dsConcluidoOrdCanc] = await schema('deslocamentos_svo')
      .insert({
        veiculo_id: veiculoSvoId,
        motorista_id: motSvo1.motoristaId,
        status: 'CONCLUIDO',
        data_hora_saida: antes,
        data_hora_conclusao: agora,
        km_inicial: 2160,
        km_final: 2170,
        iniciado_por: motSvo1.usuarioId,
        finalizado_por: motSvo1.usuarioId,
      })
      .returning('id');
    await schema('deslocamentos_svo_ordens').insert({
      deslocamento_svo_id: dsConcluidoOrdCanc.id,
      ordem_svo_id: oCancComFis.id,
      vinculado_por: gestorSvo.id,
    });
    await schema('checkpoints_gps').insert({
      operacao: 'SVO',
      deslocamento_svo_id: dsConcluidoOrdCanc.id,
      etapa: 'SAIDA',
      origem: 'GPS',
      latitude: -10.906666,
      longitude: -37.046666,
      precisao_metros: 10,
      autor_id: motSvo1.usuarioId,
      capturado_em: antes,
    });
    const resDsConc = await request(app)
      .get(`/api/viagens/svo/${oCancComFis.id}/historico-geografico`)
      .set('Authorization', gestorSvo.token);
    expect(resDsConc.status, JSON.stringify(resDsConc.body)).toBe(200);
    expect(resDsConc.body.deslocamentoId).toBe(dsConcluidoOrdCanc.id);
    expect(resDsConc.body.estadoEvidencias).toBe('DISPONIVEL');
    expect(resDsConc.body.evidencias).toHaveLength(1);

    // 5. Ordem SVO legada sem deslocamento físico:
    //    cancelada após saída sem encerramento -> 409; concluída com horários coerentes -> 200 SEM_DADOS sem fabricar GPS.
    const [sLegSemEnc, sLeg] = await schema('solicitacoes_svo')
      .insert([
        { registrante_id: gestorSvo.id, dados_solicitante: 'LegadoSemEnc', local_ocorrencia: 'Local', status: 'CANCELADA' },
        { registrante_id: gestorSvo.id, dados_solicitante: 'Legado', local_ocorrencia: 'Local', status: 'CONCLUIDA' },
      ])
      .returning('id');
    const [oLegSemEnc, oLeg] = await schema('ordens_svo')
      .insert([
        {
          solicitacao_id: sLegSemEnc.id,
          status: 'CANCELADA',
          veiculo_id: veiculoSvoId,
          motorista_id: motSvo1.motoristaId,
          data_hora_chamado: antes,
          data_hora_saida: antes,
          km_inicial: 2190,
        },
        {
          solicitacao_id: sLeg.id,
          status: 'CONCLUIDA',
          veiculo_id: veiculoSvoId,
          motorista_id: motSvo1.motoristaId,
          data_hora_chamado: antes,
          data_hora_saida: antes,
          data_hora_conclusao: agora,
          km_inicial: 2200,
          km_final: 2215,
        },
      ])
      .returning('id');
    const resLegSemEnc = await request(app)
      .get(`/api/viagens/svo/${oLegSemEnc.id}/historico-geografico`)
      .set('Authorization', gestorSvo.token);
    expect(resLegSemEnc.status).toBe(409);
    expect(resLegSemEnc.body.codigo).toBe('HISTORICO_OPERACAO_NAO_ENCERRADA');

    const resLeg = await request(app)
      .get(`/api/viagens/svo/${oLeg.id}/historico-geografico`)
      .set('Authorization', gestorSvo.token);
    expect(resLeg.status).toBe(200);
    expect(resLeg.body).toMatchObject({
      estadoEvidencias: 'SEM_DADOS',
      deslocamentoId: null,
      evidencias: [],
      segmentos: [],
      proximoCursor: null,
    });
    const expLeg = await request(app)
      .get(`/api/viagens/svo/${oLeg.id}/historico-geografico/exportacao`)
      .set('Authorization', gestorSvo.token);
    expect(expLeg.status).toBe(409);
    expect(expLeg.body.codigo).toBe('HISTORICO_SEM_EVIDENCIAS');

    // Nenhuma exportação negada gerou auditoria de exportação bem-sucedida!
    expect(await contarAuditoriasExportacao()).toBe(audAntesBloqueios);

    // Exportação autorizada na ADM cancelada com encerramento físico válido grava exatamente 1 auditoria.
    const expCancValida = await request(app)
      .get(`/api/viagens/administrativas/${viagemCancComEnc.id}/historico-geografico/exportacao`)
      .set('Authorization', gestorA.token);
    expect(expCancValida.status).toBe(200);
    expect(expCancValida.text).toContain('-10,903333;-37,043333');
    expect(await contarAuditoriasExportacao()).toBe(audAntesBloqueios + 1);
  });

  it('preserva continuidade da classificação de segmentos entre páginas (limite 1 e 2), empates, lacunas e checkpoints', async () => {
    const baseMs = Date.now() - 3_600_000;
    const t = (segundos: number) => new Date(baseMs + segundos * 1000);

    const [solPag] = await schema('solicitacoes_viagem')
      .insert({
        solicitante_id: solicitante.id,
        unidade_id: unidadeAdmA,
        origem: 'Sede FSPH',
        destino: 'Posto Coleta',
        finalidade: 'Teste continuidade paginação',
        data_saida_desejada: t(0),
        status: 'CONCLUIDA',
      })
      .returning('id');
    let paradaPagId = 0;
    await schema.transaction(async (trx) => {
      const [parada] = await trx('solicitacoes_viagem_paradas')
        .insert({
          solicitacao_id: solPag.id,
          ordem: 1,
          endereco: 'Parada Intermediária Paginação',
          latitude: -10.9125,
          longitude: -37.0525,
        })
        .returning('id');
      paradaPagId = parada.id;
      await trx('solicitacoes_viagem_roteiro_versoes').insert({
        solicitacao_id: solPag.id,
        versao: 1,
        justificativa: 'Roteiro inicial paginação',
        autor_id: gestorA.id,
        retornar_origem: false,
        origem: 'Sede FSPH',
        origem_lat: -10.91,
        origem_lng: -37.05,
        destino: 'Posto Coleta',
        destino_lat: -10.92,
        destino_lng: -37.06,
        distancia_estimada_metros: 4000,
        metodo_calculo_distancia: 'OSRM',
        geometria_roteiro: '?ABC?DEF',
        snapshot_paradas: '[]',
      });
    });
    const [viagemPag] = await schema('viagens_frota')
      .insert({
        solicitacao_id: solPag.id,
        veiculo_id: veiculoAdmId,
        motorista_id: motFrota1.motoristaId,
        status: 'EM_ANDAMENTO',
        data_hora_efetiva_saida: t(0),
        km_inicial: 4000,
        versao_roteiro_aprovada: 1,
      })
      .returning('id');
    await schema('viagens_frota').where({ id: viagemPag.id }).update({ versao_roteiro_inicio: 1 });
    await schema('solicitacoes_viagem_paradas').where({ id: paradaPagId }).update({
      estado: 'REALIZADA',
      decidido_em: t(45),
      decidido_por: motFrota1.usuarioId,
    });

    await schema('checkpoints_gps').insert([
      {
        operacao: 'ADMINISTRATIVA',
        viagem_frota_id: viagemPag.id,
        versao_roteiro: 1,
        etapa: 'SAIDA',
        origem: 'GPS',
        latitude: -10.910000,
        longitude: -37.050000,
        precisao_metros: 8,
        autor_id: motFrota1.usuarioId,
        capturado_em: t(0),
      },
      {
        operacao: 'ADMINISTRATIVA',
        viagem_frota_id: viagemPag.id,
        parada_id: paradaPagId,
        versao_roteiro: 1,
        etapa: 'PARADA',
        origem: 'GPS',
        latitude: -10.912500,
        longitude: -37.052500,
        precisao_metros: 9,
        autor_id: motFrota1.usuarioId,
        capturado_em: t(45),
      },
    ]);
    await schema('viagens_frota').where({ id: viagemPag.id }).update({
      status: 'CONCLUIDA',
      data_hora_efetiva_chegada: t(600),
      km_final: 4020,
    });

    const [lotePag] = await schema('lotes_percurso_gps')
      .insert({
        viagem_frota_id: viagemPag.id,
        chave: randomUUID(),
        motorista_id: motFrota1.usuarioId,
        hash_conteudo: Buffer.alloc(32, 0xc),
      })
      .returning('id');
    const geracaoPag = randomUUID();
    await schema('pontos_percurso_gps').insert([
      {
        operacao: 'ADMINISTRATIVA',
        viagem_frota_id: viagemPag.id,
        tipo: 'PONTO',
        latitude: -10.911000,
        longitude: -37.051000,
        precisao_metros: 10,
        capturado_em: t(10),
        lote_id: lotePag.id,
        geracao: geracaoPag,
        sequencia: 1,
      },
      {
        operacao: 'ADMINISTRATIVA',
        viagem_frota_id: viagemPag.id,
        tipo: 'PONTO',
        latitude: -10.912000,
        longitude: -37.052000,
        precisao_metros: 10,
        capturado_em: t(40),
        lote_id: lotePag.id,
        geracao: geracaoPag,
        sequencia: 2,
      },
      {
        operacao: 'ADMINISTRATIVA',
        viagem_frota_id: viagemPag.id,
        tipo: 'PONTO',
        latitude: -10.913000,
        longitude: -37.053000,
        precisao_metros: 11,
        capturado_em: t(70),
        lote_id: lotePag.id,
        geracao: geracaoPag,
        sequencia: 3,
      },
      {
        // Empate exato de timestamp com o ponto anterior (t(70))
        operacao: 'ADMINISTRATIVA',
        viagem_frota_id: viagemPag.id,
        tipo: 'PONTO',
        latitude: -10.913100,
        longitude: -37.053100,
        precisao_metros: 11,
        capturado_em: t(70),
        lote_id: lotePag.id,
        geracao: geracaoPag,
        sequencia: 4,
      },
      {
        // Intervalo excedido (180s > 60s) na fronteira entre páginas
        operacao: 'ADMINISTRATIVA',
        viagem_frota_id: viagemPag.id,
        tipo: 'PONTO',
        latitude: -10.915000,
        longitude: -37.055000,
        precisao_metros: 12,
        capturado_em: t(250),
        lote_id: lotePag.id,
        geracao: geracaoPag,
        sequencia: 5,
      },
      {
        // Lacuna explícita registrada interrompendo ligação entre t(250) e t(330)
        operacao: 'ADMINISTRATIVA',
        viagem_frota_id: viagemPag.id,
        tipo: 'LACUNA',
        capturado_em: t(320),
        lacuna_inicio_em: t(260),
        lacuna_fim_em: t(320),
        lacuna_motivo: 'SINAL_PERDIDO',
        lote_id: lotePag.id,
        geracao: geracaoPag,
        sequencia: 6,
      },
      {
        operacao: 'ADMINISTRATIVA',
        viagem_frota_id: viagemPag.id,
        tipo: 'PONTO',
        latitude: -10.916000,
        longitude: -37.056000,
        precisao_metros: 10,
        capturado_em: t(330),
        lote_id: lotePag.id,
        geracao: geracaoPag,
        sequencia: 7,
      },
      {
        operacao: 'ADMINISTRATIVA',
        viagem_frota_id: viagemPag.id,
        tipo: 'PONTO',
        latitude: -10.917000,
        longitude: -37.057000,
        precisao_metros: 10,
        capturado_em: t(360),
        lote_id: lotePag.id,
        geracao: geracaoPag,
        sequencia: 8,
      },
    ]);

    const urlPag = `/api/viagens/administrativas/${viagemPag.id}/historico-geografico`;
    const coletarPaginado = async (limite: number) => {
      const evidencias: Array<{ id: string; tipo: string }> = [];
      const segmentos: Array<Record<string, unknown>> = [];
      let cursor: string | null = null;
      let primeiroCursor: string | null = null;
      for (let i = 0; i < 30; i += 1) {
        const qs: string = cursor
          ? `?limite=${limite}&cursor=${encodeURIComponent(cursor)}`
          : `?limite=${limite}`;
        const res = await request(app).get(`${urlPag}${qs}`).set('Authorization', gestorA.token);
        expect(res.status, JSON.stringify(res.body)).toBe(200);
        evidencias.push(...res.body.evidencias);
        segmentos.push(...res.body.segmentos);
        cursor = (res.body.proximoCursor as string | null) ?? null;
        if (!primeiroCursor && cursor) primeiroCursor = cursor;
        if (!cursor) break;
      }
      expect(cursor).toBeNull();
      return { evidencias, segmentos, primeiroCursor };
    };

    const continuidadeAnterior = process.env.CAPTURA_PERIODICA_GPS_CONTINUIDADE_SEGUNDOS;
    const homologacaoAnterior = process.env.CAPTURA_PERIODICA_GPS_PARAMETROS_HOMOLOGADOS;
    try {
      // 1. Continuidade configurada em 60s
      process.env.CAPTURA_PERIODICA_GPS_CONTINUIDADE_SEGUNDOS = '60';
      const completo = await request(app).get(`${urlPag}?limite=100`).set('Authorization', gestorA.token);
      expect(completo.status).toBe(200);
      expect(completo.body.evidencias).toHaveLength(10);
      expect(completo.body.segmentos).toHaveLength(8);
      expect(completo.body.segmentos.map((s: { classificacao: string; motivo?: string }) => s.motivo ?? s.classificacao)).toEqual([
        // Checkpoints GPS entram na continuidade antes e depois das amostras periódicas.
        'LIGACAO_VISUAL',
        'LIGACAO_VISUAL',
        'LIGACAO_VISUAL',
        'LIGACAO_VISUAL',
        'LIGACAO_VISUAL',
        'INTERVALO_EXCEDIDO',
        'SINAL_PERDIDO',
        'LIGACAO_VISUAL',
      ]);
      for (const seg of completo.body.segmentos) {
        expect(seg.provaDePresenca).toBe(false);
      }

      const pag1 = await coletarPaginado(1);
      expect(pag1.evidencias).toEqual(completo.body.evidencias);
      expect(pag1.segmentos).toEqual(completo.body.segmentos);
      expect(new Set(pag1.evidencias.map((e) => e.id)).size).toBe(10);

      const pag2 = await coletarPaginado(2);
      expect(pag2.evidencias).toEqual(completo.body.evidencias);
      expect(pag2.segmentos).toEqual(completo.body.segmentos);

      // 2. Parâmetros sem homologação: a continuidade é indeterminada.
      delete process.env.CAPTURA_PERIODICA_GPS_CONTINUIDADE_SEGUNDOS;
      process.env.CAPTURA_PERIODICA_GPS_PARAMETROS_HOMOLOGADOS = 'false';
      const semContCompleto = await request(app).get(`${urlPag}?limite=100`).set('Authorization', gestorA.token);
      expect(semContCompleto.status).toBe(200);
      expect(
        semContCompleto.body.segmentos.every(
          (s: { classificacao: string; provaDePresenca: boolean }) =>
            s.classificacao === 'LACUNA' && s.provaDePresenca === false,
        ),
      ).toBe(true);
      expect(
        semContCompleto.body.segmentos.map((s: { motivo: string }) => s.motivo),
      ).toEqual([
        'CONTINUIDADE_INDETERMINADA',
        'CONTINUIDADE_INDETERMINADA',
        'CONTINUIDADE_INDETERMINADA',
        'CONTINUIDADE_INDETERMINADA',
        'CONTINUIDADE_INDETERMINADA',
        'CONTINUIDADE_INDETERMINADA',
        'SINAL_PERDIDO',
        'CONTINUIDADE_INDETERMINADA',
      ]);

      const semContPag1 = await coletarPaginado(1);
      expect(semContPag1.evidencias).toEqual(semContCompleto.body.evidencias);
      expect(semContPag1.segmentos).toEqual(semContCompleto.body.segmentos);

      const semContPag2 = await coletarPaginado(2);
      expect(semContPag2.evidencias).toEqual(semContCompleto.body.evidencias);
      expect(semContPag2.segmentos).toEqual(semContCompleto.body.segmentos);

      // 3. Cursor de outro registro da mesma operação é rejeitado (400) e revogação de usuário entre páginas nega leitura (403)
      expect(pag1.primeiroCursor).toBeTruthy();
      const outroRegistro = await request(app)
        .get(`/api/viagens/administrativas/${viagemPag.id + 999}/historico-geografico?cursor=${encodeURIComponent(pag1.primeiroCursor!)}`)
        .set('Authorization', gestorA.token);
      expect(outroRegistro.status).toBe(400);
      expect(outroRegistro.body.codigo).toBe('HISTORICO_CURSOR_INVALIDO');

      await schema('usuarios').where({ id: gestorA.id }).update({ ativo: false });
      const pagUsuarioInativo = await request(app)
        .get(`${urlPag}?limite=1&cursor=${encodeURIComponent(pag1.primeiroCursor!)}`)
        .set('Authorization', gestorA.token);
      expect(pagUsuarioInativo.status).toBe(403);
      await schema('usuarios').where({ id: gestorA.id }).update({ ativo: true });
    } finally {
      if (continuidadeAnterior === undefined) {
        delete process.env.CAPTURA_PERIODICA_GPS_CONTINUIDADE_SEGUNDOS;
      } else {
        process.env.CAPTURA_PERIODICA_GPS_CONTINUIDADE_SEGUNDOS = continuidadeAnterior;
      }
      if (homologacaoAnterior === undefined) {
        delete process.env.CAPTURA_PERIODICA_GPS_PARAMETROS_HOMOLOGADOS;
      } else {
        process.env.CAPTURA_PERIODICA_GPS_PARAMETROS_HOMOLOGADOS = homologacaoAnterior;
      }
    }
  });

  it('prova que retenção SCRUM-295 (90d e 12m) elimina acesso na consulta, paginação e exportação', async () => {
    const { rows: [datas] } = await schema.raw<{ rows: [{ antiga: Date; fim_antiga: Date }] }>(
      "SELECT now() - interval '13 months' AS antiga, now() - interval '13 months' + interval '30 minutes' AS fim_antiga",
    );
    const [solAnt] = await schema('solicitacoes_viagem')
      .insert({
        solicitante_id: solicitante.id,
        unidade_id: unidadeAdmA,
        origem: 'Sede',
        destino: 'Interior',
        finalidade: 'Retenção QA',
        data_saida_desejada: datas.antiga,
        status: 'CONCLUIDA',
      })
      .returning('id');
    const [viagemAnt] = await schema('viagens_frota')
      .insert({
        solicitacao_id: solAnt.id,
        veiculo_id: veiculoAdmId,
        motorista_id: motFrota1.motoristaId,
        status: 'CONCLUIDA',
        data_hora_efetiva_saida: datas.antiga,
        data_hora_efetiva_chegada: datas.fim_antiga,
        km_inicial: 3000,
        km_final: 3050,
      })
      .returning('id');

    await schema('checkpoints_gps').insert({
      operacao: 'ADMINISTRATIVA',
      viagem_frota_id: viagemAnt.id,
      etapa: 'SAIDA',
      origem: 'GPS',
      latitude: -10.888888,
      longitude: -37.111111,
      precisao_metros: 10,
      autor_id: motFrota1.usuarioId,
      capturado_em: datas.antiga,
    });
    const [loteAnt] = await schema('lotes_percurso_gps')
      .insert({
        viagem_frota_id: viagemAnt.id,
        chave: randomUUID(),
        motorista_id: motFrota1.usuarioId,
        hash_conteudo: Buffer.alloc(32, 0xb),
      })
      .returning('id');
    const geracaoAnt = randomUUID();
    await schema('pontos_percurso_gps').insert([
      {
        operacao: 'ADMINISTRATIVA',
        viagem_frota_id: viagemAnt.id,
        tipo: 'PONTO',
        latitude: -10.889999,
        longitude: -37.112222,
        precisao_metros: 12,
        capturado_em: new Date(datas.antiga.getTime() + 60_000),
        lote_id: loteAnt.id,
        geracao: geracaoAnt,
        sequencia: 1,
      },
      {
        operacao: 'ADMINISTRATIVA',
        viagem_frota_id: viagemAnt.id,
        tipo: 'PONTO',
        latitude: -10.890111,
        longitude: -37.113333,
        precisao_metros: 12,
        capturado_em: new Date(datas.antiga.getTime() + 120_000),
        lote_id: loteAnt.id,
        geracao: geracaoAnt,
        sequencia: 2,
      },
    ]);

    const url = `/api/viagens/administrativas/${viagemAnt.id}/historico-geografico`;

    // Segunda viagem antiga com checkpoint sob preservação legal (deve sobreviver ao expurgo de 12 meses!)
    const [solPres] = await schema('solicitacoes_viagem')
      .insert({
        solicitante_id: solicitante.id,
        unidade_id: unidadeAdmA,
        origem: 'Sede',
        destino: 'Preservação Legal',
        finalidade: 'Preservação QA',
        data_saida_desejada: datas.antiga,
        status: 'CONCLUIDA',
      })
      .returning('id');
    const [viagemPres] = await schema('viagens_frota')
      .insert({
        solicitacao_id: solPres.id,
        veiculo_id: veiculoAdmId,
        motorista_id: motFrota1.motoristaId,
        status: 'CONCLUIDA',
        data_hora_efetiva_saida: datas.antiga,
        data_hora_efetiva_chegada: datas.fim_antiga,
        km_inicial: 3100,
        km_final: 3125,
      })
      .returning('id');
    await schema('checkpoints_gps').insert({
      operacao: 'ADMINISTRATIVA',
      viagem_frota_id: viagemPres.id,
      etapa: 'SAIDA',
      origem: 'GPS',
      latitude: -10.877777,
      longitude: -37.122222,
      precisao_metros: 9,
      autor_id: motFrota1.usuarioId,
      capturado_em: datas.antiga,
      preservacao_legal: true,
    });

    const continuidadeAnterior = process.env.CAPTURA_PERIODICA_GPS_CONTINUIDADE_SEGUNDOS;
    try {
      process.env.CAPTURA_PERIODICA_GPS_CONTINUIDADE_SEGUNDOS = '120';

      // Antes do expurgo: 3 evidências, captura cursor na página 1 (limite=1) e na página 2 (apontando para ponto periódico).
      const antesExpurgoPag1 = await request(app).get(`${url}?limite=1`).set('Authorization', gestorA.token);
      expect(antesExpurgoPag1.status).toBe(200);
      expect(antesExpurgoPag1.body.estadoEvidencias).toBe('DISPONIVEL');
      expect(antesExpurgoPag1.body.proximoCursor).toBeTruthy();
      const cursorSalvo = antesExpurgoPag1.body.proximoCursor as string;

      const antesExpurgoPag2 = await request(app)
        .get(`${url}?limite=1&cursor=${encodeURIComponent(cursorSalvo)}`)
        .set('Authorization', gestorA.token);
      expect(antesExpurgoPag2.status).toBe(200);
      expect(antesExpurgoPag2.body.proximoCursor).toBeTruthy();
      const cursorPonto1 = antesExpurgoPag2.body.proximoCursor as string;

      // 1) Expurgo de 90 dias (pontos intermediários): checkpoints preservados, pontos eliminados,
      //    e reutilização de cursor anterior NÃO reconstrói pontos nem emite ligação visual!
      const exp90 = await executarRetencaoDadosFase3(
        job,
        { politica: 'gps_intermediarios', aplicar: true, limite: 50, lotes: 5, motivo: 'RETENCAO_QA_293', executorId: admin.id },
        flagsRetencao,
        true,
      );
      expect(exp90.lotes.reduce((s, l) => s + l.tratados, 0)).toBeGreaterThanOrEqual(2);

      const apos90 = await request(app).get(url).set('Authorization', gestorA.token);
      expect(apos90.status).toBe(200);
      expect(apos90.body.estadoEvidencias).toBe('DISPONIVEL');
      expect(apos90.body.estadoRetencao).toMatchObject({
        checkpoints: 'DISPONIVEL',
        pontosIntermediarios: 'DESCARTADO_RETENCAO',
        permiteEstimativaDeLacuna: false,
      });
      expect(apos90.body.evidencias).toHaveLength(1);
      expect(apos90.body.evidencias[0].tipo).toBe('CHECKPOINT');
      expect(apos90.body.segmentos).toEqual([]);
      expect(JSON.stringify(apos90.body)).not.toContain('-10.889999');

      // Reuso do cursor anterior após descarte dos intermediários: zero pontos reconstruídos e zero segmentos!
      const apos90ComCursor = await request(app)
        .get(`${url}?limite=1&cursor=${encodeURIComponent(cursorPonto1)}`)
        .set('Authorization', gestorA.token);
      expect(apos90ComCursor.status).toBe(200);
      expect(apos90ComCursor.body.estadoRetencao.permiteEstimativaDeLacuna).toBe(false);
      expect(apos90ComCursor.body.evidencias).toEqual([]);
      expect(apos90ComCursor.body.segmentos).toEqual([]);
      expect(apos90ComCursor.body.proximoCursor).toBeNull();
      expect(JSON.stringify(apos90ComCursor.body)).not.toContain('-10.890111');

      // 2) Expurgo de 12 meses (checkpoints): elimina acesso na página 1, no cursor já emitido E na exportação (410 sem auditoria),
      //    enquanto o checkpoint com preservacao_legal=true permanece acessível!
      const auditoriasAntes = await schema('auditorias')
        .whereLike('acao', `EXPORTOU_HISTORICO_GEOGRAFICO operacao=ADMINISTRATIVA registro=${viagemAnt.id} %`)
        .count<{ count: string }[]>('*')
        .first();

      const exp12m = await executarRetencaoDadosFase3(
        job,
        { politica: 'gps_checkpoints', aplicar: true, limite: 50, lotes: 5, motivo: 'RETENCAO_QA_293', executorId: admin.id },
        flagsRetencao,
        true,
      );
      expect(exp12m.lotes.reduce((s, l) => s + l.tratados, 0)).toBeGreaterThanOrEqual(1);

      const apos12m = await request(app).get(url).set('Authorization', gestorA.token);
      expect(apos12m.status).toBe(200);
      expect(apos12m.body).toMatchObject({
        estadoEvidencias: 'DESCARTADO',
        evidencias: [],
        segmentos: [],
        proximoCursor: null,
      });
      expect(JSON.stringify(apos12m.body)).not.toContain('-10.888888');

      const preservadaApos12m = await request(app)
        .get(`/api/viagens/administrativas/${viagemPres.id}/historico-geografico`)
        .set('Authorization', gestorA.token);
      expect(preservadaApos12m.status).toBe(200);
      expect(preservadaApos12m.body.estadoEvidencias).toBe('DISPONIVEL');
      expect(preservadaApos12m.body.evidencias).toHaveLength(1);
      expect(preservadaApos12m.body.evidencias[0].coordenadas).toEqual({
        latitude: -10.877777,
        longitude: -37.122222,
      });

      // Cursor salvo antes do expurgo também não recupera nenhum ponto!
      const comCursorAntigo = await request(app)
        .get(`${url}?cursor=${encodeURIComponent(cursorSalvo)}`)
        .set('Authorization', gestorA.token);
      expect(comCursorAntigo.status).toBe(200);
      expect(comCursorAntigo.body).toMatchObject({
        estadoEvidencias: 'DESCARTADO',
        evidencias: [],
        segmentos: [],
        proximoCursor: null,
      });

      // Exportação bloqueada com 410 e sem gravar auditoria de exportação!
      const expBloqueada = await request(app)
        .get(`${url}/exportacao`)
        .set('Authorization', gestorA.token);
      expect(expBloqueada.status).toBe(410);
      expect(expBloqueada.body.codigo).toBe('HISTORICO_EVIDENCIAS_DESCARTADAS');

      const auditoriasDepois = await schema('auditorias')
        .whereLike('acao', `EXPORTOU_HISTORICO_GEOGRAFICO operacao=ADMINISTRATIVA registro=${viagemAnt.id} %`)
        .count<{ count: string }[]>('*')
        .first();
      expect(Number(auditoriasDepois?.count)).toBe(Number(auditoriasAntes?.count));

      // 3) Coerência quando somente gps_checkpoints foi descartado sem descarte de gps_intermediarios:
      //    pontosIntermediarios='DISPONIVEL' exibe os pontos ainda vigentes, mas permiteEstimativaDeLacuna=false.
      const [solSoCp] = await schema('solicitacoes_viagem')
        .insert({
          solicitante_id: solicitante.id,
          unidade_id: unidadeAdmA,
          origem: 'Sede',
          destino: 'Checkpoint Descartado',
          finalidade: 'Coerência retenção QA',
          data_saida_desejada: datas.antiga,
          status: 'CONCLUIDA',
        })
        .returning('id');
      const [viagemSoCp] = await schema('viagens_frota')
        .insert({
          solicitacao_id: solSoCp.id,
          veiculo_id: veiculoAdmId,
          motorista_id: motFrota1.motoristaId,
          status: 'CONCLUIDA',
          data_hora_efetiva_saida: datas.antiga,
          data_hora_efetiva_chegada: datas.fim_antiga,
          km_inicial: 3200,
          km_final: 3220,
        })
        .returning('id');
      await schema('checkpoints_gps').insert({
        operacao: 'ADMINISTRATIVA',
        viagem_frota_id: viagemSoCp.id,
        etapa: 'SAIDA',
        origem: 'GPS',
        latitude: -10.866666,
        longitude: -37.133333,
        precisao_metros: 10,
        autor_id: motFrota1.usuarioId,
        capturado_em: datas.antiga,
      });
      const [loteSoCp] = await schema('lotes_percurso_gps')
        .insert({
          viagem_frota_id: viagemSoCp.id,
          chave: randomUUID(),
          motorista_id: motFrota1.usuarioId,
          hash_conteudo: Buffer.alloc(32, 0xd),
        })
        .returning('id');
      await schema('pontos_percurso_gps').insert({
        operacao: 'ADMINISTRATIVA',
        viagem_frota_id: viagemSoCp.id,
        tipo: 'PONTO',
        latitude: -10.867777,
        longitude: -37.134444,
        precisao_metros: 11,
        capturado_em: new Date(datas.antiga.getTime() + 60_000),
        lote_id: loteSoCp.id,
        geracao: randomUUID(),
        sequencia: 1,
      });

      await executarRetencaoDadosFase3(
        job,
        { politica: 'gps_checkpoints', aplicar: true, limite: 50, lotes: 5, motivo: 'RETENCAO_QA_293', executorId: admin.id },
        flagsRetencao,
        true,
      );
      const resSoCp = await request(app)
        .get(`/api/viagens/administrativas/${viagemSoCp.id}/historico-geografico`)
        .set('Authorization', gestorA.token);
      expect(resSoCp.status).toBe(200);
      expect(resSoCp.body.estadoEvidencias).toBe('DISPONIVEL');
      expect(resSoCp.body.estadoRetencao).toMatchObject({
        checkpoints: 'DESCARTADO_RETENCAO',
        pontosIntermediarios: 'DISPONIVEL',
        permiteEstimativaDeLacuna: false,
      });
      expect(resSoCp.body.evidencias).toHaveLength(1);
      expect(resSoCp.body.evidencias[0].tipo).toBe('PONTO_PERIODICO');
      expect(resSoCp.body.segmentos).toEqual([]);
    } finally {
      if (continuidadeAnterior === undefined) {
        delete process.env.CAPTURA_PERIODICA_GPS_CONTINUIDADE_SEGUNDOS;
      } else {
        process.env.CAPTURA_PERIODICA_GPS_CONTINUIDADE_SEGUNDOS = continuidadeAnterior;
      }
    }
  });

  it('atribui execução histórica fielmente por versão/local em ADM e SVO, separa legado/descarte e preserva contrato DTO #251', async () => {
    const base = Date.now() - 3_600_000;
    const t0 = new Date(base);
    const t1 = new Date(base + 120_000);
    const t2 = new Date(base + 240_000);
    const t3 = new Date(base + 360_000);
    const t4 = new Date(base + 480_000);

    // 1) ADM: v1 planeja P no Endereço A; antes da execução, v2 altera P (mesmo ID estável!) para Endereço B;
    //    motorista realiza P na v2 -> v1 conserva A como plano (PENDENTE, realizadaEm=null) e v2 indica REALIZADA em B.
    const [solAdmTroca] = await schema('solicitacoes_viagem')
      .insert({
        solicitante_id: solicitante.id,
        unidade_id: unidadeAdmA,
        origem: 'Sede FSPH',
        destino: 'LACEN',
        finalidade: 'Troca de endereço ADM v1->v2',
        data_saida_desejada: t0,
        status: 'AGENDADA',
      })
      .returning('id');
    let paradaTrocaId = 0;
    await schema.transaction(async (trx) => {
      const [p] = await trx('solicitacoes_viagem_paradas')
        .insert({
          solicitacao_id: solAdmTroca.id,
          ordem: 1,
          endereco: 'Endereço A (plano original v1)',
          latitude: -10.911,
          longitude: -37.051,
          estado: 'PENDENTE',
        })
        .returning('id');
      paradaTrocaId = p.id;
      await trx('solicitacoes_viagem_roteiro_versoes').insert({
        solicitacao_id: solAdmTroca.id,
        versao: 1,
        justificativa: 'Plano v1',
        autor_id: gestorA.id,
        retornar_origem: false,
        origem: 'Sede FSPH',
        origem_lat: -10.91,
        origem_lng: -37.05,
        destino: 'LACEN',
        destino_lat: -10.93,
        destino_lng: -37.07,
        distancia_estimada_metros: 4100,
        metodo_calculo_distancia: 'OSRM',
        geometria_roteiro: '?V1?GEO',
        snapshot_paradas: '[]',
      });
    });
    const [viagemTroca] = await schema('viagens_frota')
      .insert({
        solicitacao_id: solAdmTroca.id,
        veiculo_id: veiculoAdmId,
        motorista_id: motFrota1.motoristaId,
        status: 'EM_ANDAMENTO',
        data_hora_efetiva_saida: t0,
        km_inicial: 5000,
        versao_roteiro_aprovada: 1,
      })
      .returning('id');
    await schema('viagens_frota').where({ id: viagemTroca.id }).update({ versao_roteiro_inicio: 1 });

    // Gestor altera parada (mesmo ID estável) para Endereço B e publica v2 ANTES da realização.
    await schema.transaction(async (trx) => {
      await trx('solicitacoes_viagem_paradas')
        .where({ id: paradaTrocaId })
        .update({
          endereco: 'Endereço B (revisão v2)',
          latitude: -10.922,
          longitude: -37.062,
        });
      await trx('solicitacoes_viagem_roteiro_versoes').insert({
        solicitacao_id: solAdmTroca.id,
        versao: 2,
        justificativa: 'Alteração de endereço antes da visita',
        autor_id: gestorA.id,
        retornar_origem: false,
        origem: 'Sede FSPH',
        origem_lat: -10.91,
        origem_lng: -37.05,
        destino: 'LACEN',
        destino_lat: -10.93,
        destino_lng: -37.07,
        distancia_estimada_metros: 4500,
        metodo_calculo_distancia: 'OSRM',
        geometria_roteiro: '?V2?GEO',
        viagem_frota_id: viagemTroca.id,
        snapshot_paradas: '[]',
      });
    });

    // Motorista realiza P na v2 (Endereço B) com checkpoint na v2.
    await schema('solicitacoes_viagem_paradas')
      .where({ id: paradaTrocaId })
      .update({
        estado: 'REALIZADA',
        decidido_em: t2,
        decidido_por: motFrota1.usuarioId,
      });
    await schema('checkpoints_gps').insert({
      operacao: 'ADMINISTRATIVA',
      viagem_frota_id: viagemTroca.id,
      parada_id: paradaTrocaId,
      versao_roteiro: 2,
      etapa: 'PARADA',
      origem: 'GPS',
      latitude: -10.922,
      longitude: -37.062,
      precisao_metros: 8,
      autor_id: motFrota1.usuarioId,
      capturado_em: t2,
    });
    await schema('viagens_frota').where({ id: viagemTroca.id }).update({
      status: 'CONCLUIDA',
      data_hora_efetiva_chegada: t4,
      km_final: 5015,
    });

    const resTroca = await request(app)
      .get(`/api/viagens/administrativas/${viagemTroca.id}/historico-geografico`)
      .set('Authorization', gestorA.token);
    expect(resTroca.status, JSON.stringify(resTroca.body)).toBe(200);
    // Contrato DTO compatível com #251 / SCRUM-294
    expect(() => detalheHistoricoSchema.parse(resTroca.body)).not.toThrow();
    const pV1Troca = resTroca.body.roteiroOriginal.pontos.find((p: { paradaId?: number }) => p.paradaId === paradaTrocaId);
    const pV2Troca = resTroca.body.alteracoes[0].pontos.find((p: { paradaId?: number }) => p.paradaId === paradaTrocaId);
    expect(pV1Troca).toMatchObject({
      endereco: 'Endereço A (plano original v1)',
      estado: 'PENDENTE',
      realizadaEm: null,
    });
    expect(pV2Troca).toMatchObject({
      endereco: 'Endereço B (revisão v2)',
      estado: 'REALIZADA',
      realizadaEm: t2.toISOString(),
    });
    expect(resTroca.body.evidencias).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          tipo: 'CHECKPOINT',
          marco: 'PARADA',
          paradaId: paradaTrocaId,
          versaoRoteiro: 2,
        }),
      ]),
    );
    expect(resTroca.body.execucaoEtapas).toEqual([
      {
        tipo: 'PARADA',
        paradaId: paradaTrocaId,
        estadoOperacional: 'REALIZADA',
        realizadaEm: t2.toISOString(),
        versaoExecucao: 2,
        vinculoExecucao: 'CHECKPOINT',
      },
    ]);

    // 2) ADM: parada P1 realizada na v1 e P2 marcada NAO_REALIZADA na v1 ANTES da publicação da v2,
    //    que preserva P1 e P2 imutavelmente e altera P3 (C -> D, depois NAO_REALIZADA na v2).
    const [solAdmV1Dec] = await schema('solicitacoes_viagem')
      .insert({
        solicitante_id: solicitante.id,
        unidade_id: unidadeAdmA,
        origem: 'Sede FSPH',
        destino: 'HEMOSE',
        finalidade: 'Parada decidida na v1 preservada na v2',
        data_saida_desejada: t0,
        status: 'AGENDADA',
      })
      .returning('id');
    let p1V1 = 0;
    let p2V1 = 0;
    let p3V1 = 0;
    await schema.transaction(async (trx) => {
      const [a, b, c] = await trx('solicitacoes_viagem_paradas')
        .insert([
          { solicitacao_id: solAdmV1Dec.id, ordem: 1, endereco: 'Local P1 v1', latitude: -10.912, longitude: -37.052, estado: 'PENDENTE' },
          { solicitacao_id: solAdmV1Dec.id, ordem: 2, endereco: 'Local P2 v1', latitude: -10.914, longitude: -37.054, estado: 'PENDENTE' },
          { solicitacao_id: solAdmV1Dec.id, ordem: 3, endereco: 'Local P3 antigo v1', latitude: -10.916, longitude: -37.056, estado: 'PENDENTE' },
        ])
        .returning('id');
      p1V1 = a.id;
      p2V1 = b.id;
      p3V1 = c.id;
      await trx('solicitacoes_viagem_roteiro_versoes').insert({
        solicitacao_id: solAdmV1Dec.id,
        versao: 1,
        justificativa: 'Plano inicial v1',
        autor_id: gestorA.id,
        retornar_origem: false,
        origem: 'Sede FSPH',
        origem_lat: -10.91,
        origem_lng: -37.05,
        destino: 'HEMOSE',
        destino_lat: -10.93,
        destino_lng: -37.07,
        distancia_estimada_metros: 5000,
        metodo_calculo_distancia: 'HAVERSINE_APROXIMADO',
        snapshot_paradas: '[]',
      });
    });
    const [viagemV1Dec] = await schema('viagens_frota')
      .insert({
        solicitacao_id: solAdmV1Dec.id,
        veiculo_id: veiculoAdmId,
        motorista_id: motFrota1.motoristaId,
        status: 'EM_ANDAMENTO',
        data_hora_efetiva_saida: t0,
        km_inicial: 5100,
        versao_roteiro_aprovada: 1,
      })
      .returning('id');
    await schema('viagens_frota').where({ id: viagemV1Dec.id }).update({ versao_roteiro_inicio: 1 });

    // P1 realizada na v1 (checkpoint versao_roteiro=1) e P2 NAO_REALIZADA na v1.
    await schema('solicitacoes_viagem_paradas').where({ id: p1V1 }).update({
      estado: 'REALIZADA',
      decidido_em: t1,
      decidido_por: motFrota1.usuarioId,
    });
    await schema('checkpoints_gps').insert({
      operacao: 'ADMINISTRATIVA',
      viagem_frota_id: viagemV1Dec.id,
      parada_id: p1V1,
      versao_roteiro: 1,
      etapa: 'PARADA',
      origem: 'GPS',
      latitude: -10.912,
      longitude: -37.052,
      precisao_metros: 7,
      autor_id: motFrota1.usuarioId,
      capturado_em: t1,
    });
    await schema('solicitacoes_viagem_paradas').where({ id: p2V1 }).update({
      estado: 'NAO_REALIZADA',
      decidido_em: t2,
      decidido_por: motFrota1.usuarioId,
      justificativa_decisao: 'Unidade sem recebimento na v1',
    });

    // Publica v2 preservando P1/P2 decididas e alterando P3 (ainda PENDENTE) para novo endereço D.
    await schema.transaction(async (trx) => {
      await trx('solicitacoes_viagem_paradas').where({ id: p3V1 }).update({
        endereco: 'Local P3 revisado v2',
        latitude: -10.925,
        longitude: -37.065,
      });
      await trx('solicitacoes_viagem_roteiro_versoes').insert({
        solicitacao_id: solAdmV1Dec.id,
        versao: 2,
        justificativa: 'Revisão v2 preservando P1/P2',
        autor_id: gestorA.id,
        retornar_origem: false,
        origem: 'Sede FSPH',
        origem_lat: -10.91,
        origem_lng: -37.05,
        destino: 'HEMOSE',
        destino_lat: -10.93,
        destino_lng: -37.07,
        distancia_estimada_metros: 5400,
        metodo_calculo_distancia: 'HAVERSINE_APROXIMADO',
        viagem_frota_id: viagemV1Dec.id,
        snapshot_paradas: '[]',
      });
    });
    // P3 marcada NAO_REALIZADA na v2.
    await schema('solicitacoes_viagem_paradas').where({ id: p3V1 }).update({
      estado: 'NAO_REALIZADA',
      decidido_em: t3,
      decidido_por: motFrota1.usuarioId,
      justificativa_decisao: 'Portão fechado na v2',
    });
    await schema('viagens_frota').where({ id: viagemV1Dec.id }).update({
      status: 'CONCLUIDA',
      data_hora_efetiva_chegada: t4,
      km_final: 5120,
    });

    const resV1Dec = await request(app)
      .get(`/api/viagens/administrativas/${viagemV1Dec.id}/historico-geografico`)
      .set('Authorization', gestorA.token);
    expect(resV1Dec.status, JSON.stringify(resV1Dec.body)).toBe(200);
    expect(() => detalheHistoricoSchema.parse(resV1Dec.body)).not.toThrow();
    const v1Pts = resV1Dec.body.roteiroOriginal.pontos as Array<{ paradaId?: number; endereco: string; estado?: string; realizadaEm?: string | null }>;
    const v2Pts = resV1Dec.body.alteracoes[0].pontos as Array<{ paradaId?: number; endereco: string; estado?: string; realizadaEm?: string | null }>;
    // P1 realizada na v1 permanece REALIZADA na v1 e preservada na v2; versaoExecucao = 1 (não empurrada para a final!).
    expect(v1Pts.find((p) => p.paradaId === p1V1)).toMatchObject({ endereco: 'Local P1 v1', estado: 'REALIZADA', realizadaEm: t1.toISOString() });
    expect(v2Pts.find((p) => p.paradaId === p1V1)).toMatchObject({ endereco: 'Local P1 v1', estado: 'REALIZADA', realizadaEm: t1.toISOString() });
    // P2 NAO_REALIZADA na v1 permanece com realizadaEm nulo na v1 e na v2.
    expect(v1Pts.find((p) => p.paradaId === p2V1)).toMatchObject({ endereco: 'Local P2 v1', estado: 'NAO_REALIZADA', realizadaEm: null });
    expect(v2Pts.find((p) => p.paradaId === p2V1)).toMatchObject({ endereco: 'Local P2 v1', estado: 'NAO_REALIZADA', realizadaEm: null });
    // P3 alterada de v1 -> v2 e marcada NAO_REALIZADA na v2: v1 conserva endereço antigo como PENDENTE; v2 marca NAO_REALIZADA com realizadaEm nulo.
    expect(v1Pts.find((p) => p.paradaId === p3V1)).toMatchObject({ endereco: 'Local P3 antigo v1', estado: 'PENDENTE', realizadaEm: null });
    expect(v2Pts.find((p) => p.paradaId === p3V1)).toMatchObject({ endereco: 'Local P3 revisado v2', estado: 'NAO_REALIZADA', realizadaEm: null });
    expect(resV1Dec.body.execucaoEtapas).toEqual([
      { tipo: 'PARADA', paradaId: p1V1, estadoOperacional: 'REALIZADA', realizadaEm: t1.toISOString(), versaoExecucao: 1, vinculoExecucao: 'CHECKPOINT' },
      { tipo: 'PARADA', paradaId: p2V1, estadoOperacional: 'NAO_REALIZADA', realizadaEm: null, versaoExecucao: 1, vinculoExecucao: 'SNAPSHOT' },
      { tipo: 'PARADA', paradaId: p3V1, estadoOperacional: 'NAO_REALIZADA', realizadaEm: null, versaoExecucao: 2, vinculoExecucao: 'SNAPSHOT' },
    ]);
    // Motivo auditável de NAO_REALIZADA permanece íntegro na base.
    const p2Db = await schema('solicitacoes_viagem_paradas').where({ id: p2V1 }).first('justificativa_decisao');
    expect(p2Db.justificativa_decisao).toBe('Unidade sem recebimento na v1');

    // 3) SVO: mesma ordem/tipo com mudança autorizada de localização antes da execução, mantendo COLETA e ENTREGA distintas.
    //    COLETA da ordem é alterada de Local A (v1) -> Local B (v2) e realizada em v2;
    //    ENTREGA da mesma ordem já tem local próprio e é realizada em v2 após a coleta (sem misturar com COLETA).
    const [solSvoRev] = await schema('solicitacoes_svo')
      .insert({
        registrante_id: gestorSvo.id,
        dados_solicitante: 'SVO revisão local',
        local_ocorrencia: 'Hospital Local B SVO',
        status: 'CONCLUIDA',
        confirmado_por: gestorSvo.id,
        confirmado_em: t0,
      })
      .returning('id');
    const [ordSvoRev] = await schema('ordens_svo')
      .insert({
        solicitacao_id: solSvoRev.id,
        status: 'CONCLUIDA',
        veiculo_id: veiculoSvoId,
        motorista_id: motSvo1.motoristaId,
        data_hora_chamado: t0,
        data_hora_saida: t0,
        data_hora_conclusao: t4,
        km_inicial: 5200,
        km_final: 5225,
      })
      .returning('id');
    const [dsSvoRev] = await schema('deslocamentos_svo')
      .insert({
        veiculo_id: veiculoSvoId,
        motorista_id: motSvo1.motoristaId,
        status: 'CONCLUIDO',
        data_hora_saida: t0,
        data_hora_conclusao: t4,
        km_inicial: 5200,
        km_final: 5225,
        iniciado_por: motSvo1.usuarioId,
        finalizado_por: motSvo1.usuarioId,
      })
      .returning('id');
    await schema('deslocamentos_svo_ordens').insert({
      deslocamento_svo_id: dsSvoRev.id,
      ordem_svo_id: ordSvoRev.id,
      vinculado_por: gestorSvo.id,
    });
    await schema.transaction(async (trx) => {
      await trx('deslocamentos_svo_roteiros').insert({
        deslocamento_id: dsSvoRev.id,
        versao: 1,
        origem_endereco: 'Sede SVO',
        origem_lat: -10.9,
        origem_lng: -37.05,
        destino_final_endereco: 'Sede SVO',
        destino_final_lat: -10.9,
        destino_final_lng: -37.05,
        retornar_origem: true,
        distancia_estimada_metros: 4000,
        metodo_calculo_distancia: 'OSRM',
        geometria_roteiro: '?SVO1',
        atualizado_por: gestorSvo.id,
      });
      await trx('deslocamentos_svo_roteiro_versoes').insert({
        deslocamento_id: dsSvoRev.id,
        versao: 1,
        autor_id: gestorSvo.id,
        justificativa: 'Roteiro SVO v1',
        snapshot: {
          deslocamentoId: dsSvoRev.id,
          origemDados: 'PLANEJAMENTO',
          versao: 1,
          metodo: 'OSRM',
          distanciaMetros: 4000,
          geometria: '?SVO1',
          roteiro: {
            origem: { endereco: 'Sede SVO', coordenadas: { latitude: -10.9, longitude: -37.05 } },
            destinoFinal: { endereco: 'Sede SVO', coordenadas: { latitude: -10.9, longitude: -37.05 } },
            retornarOrigem: true,
            etapas: [
              {
                ordemId: ordSvoRev.id,
                tipo: 'COLETA',
                sequencia: 1,
                endereco: 'Hospital Local A SVO (antigo v1)',
                coordenadas: { latitude: -10.941, longitude: -37.081 },
                realizadaEm: null,
              },
              {
                ordemId: ordSvoRev.id,
                tipo: 'ENTREGA',
                sequencia: 2,
                endereco: 'SVO Sede Entrega',
                coordenadas: { latitude: -10.9, longitude: -37.05 },
                realizadaEm: null,
              },
            ],
          },
        },
      });
      // Publica v2 alterando endereço de COLETA para Local B antes da execução.
      await trx('deslocamentos_svo_roteiro_versoes').insert({
        deslocamento_id: dsSvoRev.id,
        versao: 2,
        autor_id: gestorSvo.id,
        justificativa: 'Correção autorizada do endereço de coleta',
        snapshot: {
          deslocamentoId: dsSvoRev.id,
          origemDados: 'PLANEJAMENTO',
          versao: 2,
          metodo: 'OSRM',
          distanciaMetros: 4800,
          geometria: '?SVO2',
          roteiro: {
            origem: { endereco: 'Sede SVO', coordenadas: { latitude: -10.9, longitude: -37.05 } },
            destinoFinal: { endereco: 'Sede SVO', coordenadas: { latitude: -10.9, longitude: -37.05 } },
            retornarOrigem: true,
            etapas: [
              {
                ordemId: ordSvoRev.id,
                tipo: 'COLETA',
                sequencia: 1,
                endereco: 'Hospital Local B SVO (revisado v2)',
                coordenadas: { latitude: -10.955, longitude: -37.095 },
                realizadaEm: null,
              },
              {
                ordemId: ordSvoRev.id,
                tipo: 'ENTREGA',
                sequencia: 2,
                endereco: 'SVO Sede Entrega',
                coordenadas: { latitude: -10.9, longitude: -37.05 },
                realizadaEm: null,
              },
            ],
          },
        },
      });
      await trx('deslocamentos_svo_roteiros').where({ deslocamento_id: dsSvoRev.id }).update({ versao: 2 });
      await trx('deslocamentos_svo_roteiro_etapas').insert([
        {
          deslocamento_id: dsSvoRev.id,
          ordem_id: ordSvoRev.id,
          tipo: 'COLETA',
          sequencia: 1,
          endereco: 'Hospital Local B SVO (revisado v2)',
          latitude: -10.955,
          longitude: -37.095,
          realizada_em: t2,
          realizada_por: motSvo1.usuarioId,
        },
        {
          deslocamento_id: dsSvoRev.id,
          ordem_id: ordSvoRev.id,
          tipo: 'ENTREGA',
          sequencia: 2,
          endereco: 'SVO Sede Entrega',
          latitude: -10.9,
          longitude: -37.05,
          realizada_em: t3,
          realizada_por: motSvo1.usuarioId,
        },
      ]);
    });
    await schema('checkpoints_gps').insert([
      {
        operacao: 'SVO',
        deslocamento_svo_id: dsSvoRev.id,
        ordem_svo_id: ordSvoRev.id,
        versao_roteiro_svo: 2,
        etapa: 'CHEGADA',
        origem: 'GPS',
        latitude: -10.955,
        longitude: -37.095,
        precisao_metros: 9,
        autor_id: motSvo1.usuarioId,
        capturado_em: t2,
      },
      {
        operacao: 'SVO',
        deslocamento_svo_id: dsSvoRev.id,
        ordem_svo_id: ordSvoRev.id,
        versao_roteiro_svo: 2,
        etapa: 'ENTREGA',
        origem: 'GPS',
        latitude: -10.9,
        longitude: -37.05,
        precisao_metros: 8,
        autor_id: motSvo1.usuarioId,
        capturado_em: t3,
      },
    ]);

    const resSvoRev = await request(app)
      .get(`/api/viagens/svo/${ordSvoRev.id}/historico-geografico`)
      .set('Authorization', gestorSvo.token);
    expect(resSvoRev.status, JSON.stringify(resSvoRev.body)).toBe(200);
    expect(() => detalheHistoricoSchema.parse(resSvoRev.body)).not.toThrow();
    const svoV1Coleta = resSvoRev.body.roteiroOriginal.pontos.find((p: { tipo: string; ordemSvoId?: number }) => p.tipo === 'COLETA' && p.ordemSvoId === ordSvoRev.id);
    const svoV1Entrega = resSvoRev.body.roteiroOriginal.pontos.find((p: { tipo: string; ordemSvoId?: number }) => p.tipo === 'ENTREGA' && p.ordemSvoId === ordSvoRev.id);
    const svoV2Coleta = resSvoRev.body.alteracoes[0].pontos.find((p: { tipo: string; ordemSvoId?: number }) => p.tipo === 'COLETA' && p.ordemSvoId === ordSvoRev.id);
    const svoV2Entrega = resSvoRev.body.alteracoes[0].pontos.find((p: { tipo: string; ordemSvoId?: number }) => p.tipo === 'ENTREGA' && p.ordemSvoId === ordSvoRev.id);
    // v1 não afirma realização no antigo endereço nem mistura coleta/entrega.
    expect(svoV1Coleta).toMatchObject({ endereco: 'Hospital Local A SVO (antigo v1)', realizadaEm: null });
    expect(svoV1Entrega).toMatchObject({ endereco: 'SVO Sede Entrega', realizadaEm: null });
    // v2 apresenta realização distinta para COLETA (t2) e ENTREGA (t3).
    expect(svoV2Coleta).toMatchObject({ endereco: 'Hospital Local B SVO (revisado v2)', realizadaEm: t2.toISOString() });
    expect(svoV2Entrega).toMatchObject({ endereco: 'SVO Sede Entrega', realizadaEm: t3.toISOString() });
    expect(resSvoRev.body.execucaoEtapas).toEqual([
      { tipo: 'COLETA', ordemSvoId: ordSvoRev.id, estadoOperacional: 'REALIZADA', realizadaEm: t2.toISOString(), versaoExecucao: 2, vinculoExecucao: 'CHECKPOINT' },
      { tipo: 'ENTREGA', ordemSvoId: ordSvoRev.id, estadoOperacional: 'REALIZADA', realizadaEm: t3.toISOString(), versaoExecucao: 2, vinculoExecucao: 'CHECKPOINT' },
    ]);

    // 4) Registro com evidências descartadas por retenção e versões múltiplas sem vínculo comprobatório:
    //    não inventa versão, endereço de execução ou GPS; separa plano (snapshots) e estado operacional conhecido (execucaoEtapas).
    const { rows: [datasAnt] } = await schema.raw<{ rows: [{ antiga: Date; fim_antiga: Date }] }>(
      "SELECT CURRENT_TIMESTAMP - interval '14 months' AS antiga, CURRENT_TIMESTAMP - interval '14 months' + interval '30 minutes' AS fim_antiga",
    );
    const [solDesc] = await schema('solicitacoes_viagem')
      .insert({
        solicitante_id: solicitante.id,
        unidade_id: unidadeAdmA,
        origem: 'Sede',
        destino: 'Unidade Retenção',
        finalidade: 'Teste atribuição após descarte 12m',
        data_saida_desejada: datasAnt.antiga,
        status: 'AGENDADA',
      })
      .returning('id');
    let pDescId = 0;
    await schema.transaction(async (trx) => {
      const [p] = await trx('solicitacoes_viagem_paradas')
        .insert({
          solicitacao_id: solDesc.id,
          ordem: 1,
          endereco: 'Parada Retenção Mesmo Endereço',
          latitude: -10.933,
          longitude: -37.073,
          estado: 'PENDENTE',
        })
        .returning('id');
      pDescId = p.id;
      await trx('solicitacoes_viagem_roteiro_versoes').insert({
        solicitacao_id: solDesc.id,
        versao: 1,
        justificativa: 'Plano retenção v1',
        autor_id: gestorA.id,
        retornar_origem: false,
        origem: 'Sede',
        origem_lat: -10.91,
        origem_lng: -37.05,
        destino: 'Unidade Retenção',
        destino_lat: -10.94,
        destino_lng: -37.08,
        distancia_estimada_metros: 3000,
        metodo_calculo_distancia: 'HAVERSINE_APROXIMADO',
        snapshot_paradas: '[]',
      });
    });
    const [viagemDesc] = await schema('viagens_frota')
      .insert({
        solicitacao_id: solDesc.id,
        veiculo_id: veiculoAdmId,
        motorista_id: motFrota1.motoristaId,
        status: 'EM_ANDAMENTO',
        data_hora_efetiva_saida: datasAnt.antiga,
        km_inicial: 5300,
        versao_roteiro_aprovada: 1,
      })
      .returning('id');
    await schema('viagens_frota').where({ id: viagemDesc.id }).update({ versao_roteiro_inicio: 1 });
    await schema('solicitacoes_viagem_roteiro_versoes').insert({
      solicitacao_id: solDesc.id,
      versao: 2,
      justificativa: 'Revisão v2 mantendo mesma parada pendente',
      autor_id: gestorA.id,
      retornar_origem: true,
      origem: 'Sede',
      origem_lat: -10.91,
      origem_lng: -37.05,
      destino: 'Unidade Retenção',
      destino_lat: -10.94,
      destino_lng: -37.08,
      distancia_estimada_metros: 3500,
      metodo_calculo_distancia: 'HAVERSINE_APROXIMADO',
      viagem_frota_id: viagemDesc.id,
      snapshot_paradas: '[]',
    });
    // Parada realizada na viagem antiga (decidido_em anterior ao clock atual dos snapshots de teste -> sem checkpoint após descarte, versão fica indeterminada!)
    await schema('solicitacoes_viagem_paradas').where({ id: pDescId }).update({
      estado: 'REALIZADA',
      decidido_em: datasAnt.antiga,
      decidido_por: motFrota1.usuarioId,
    });
    await schema('checkpoints_gps').insert({
      operacao: 'ADMINISTRATIVA',
      viagem_frota_id: viagemDesc.id,
      parada_id: pDescId,
      versao_roteiro: 2,
      etapa: 'PARADA',
      origem: 'GPS',
      latitude: -10.933,
      longitude: -37.073,
      precisao_metros: 10,
      autor_id: motFrota1.usuarioId,
      capturado_em: datasAnt.antiga,
    });
    await schema('viagens_frota').where({ id: viagemDesc.id }).update({
      status: 'CONCLUIDA',
      data_hora_efetiva_chegada: datasAnt.fim_antiga,
      km_final: 5320,
    });

    await executarRetencaoDadosFase3(
      job,
      { politica: 'gps_checkpoints', aplicar: true, limite: 50, lotes: 5, motivo: 'RETENCAO_QA_ATRIB_293', executorId: admin.id },
      flagsRetencao,
      true,
    );

    const resDesc = await request(app)
      .get(`/api/viagens/administrativas/${viagemDesc.id}/historico-geografico`)
      .set('Authorization', gestorA.token);
    expect(resDesc.status, JSON.stringify(resDesc.body)).toBe(200);
    expect(() => detalheHistoricoSchema.parse(resDesc.body)).not.toThrow();
    expect(resDesc.body).toMatchObject({
      estadoEvidencias: 'DESCARTADO',
      evidencias: [],
      segmentos: [],
      proximoCursor: null,
    });
    // Sem checkpoint disponível e sem vínculo inequívoco entre v1 e v2, nenhuma versão inventa execução no snapshot:
    expect(resDesc.body.roteiroOriginal.pontos.find((p: { paradaId?: number }) => p.paradaId === pDescId)).toMatchObject({
      estado: 'PENDENTE',
      realizadaEm: null,
    });
    expect(resDesc.body.alteracoes[0].pontos.find((p: { paradaId?: number }) => p.paradaId === pDescId)).toMatchObject({
      estado: 'PENDENTE',
      realizadaEm: null,
    });
    // Enquanto execucaoEtapas distingue explicitamente o estado operacional conhecido da versão de execução indeterminada!
    expect(resDesc.body.execucaoEtapas).toEqual([
      {
        tipo: 'PARADA',
        paradaId: pDescId,
        estadoOperacional: 'REALIZADA',
        realizadaEm: datasAnt.antiga.toISOString(),
        versaoExecucao: null,
        vinculoExecucao: 'INDETERMINADO',
      },
    ]);

    // 5) SVO com descarte de localização por retenção (local_descartado_em) e múltiplas versões sem checkpoint:
    //    não inventa versão, endereço de execução nem GPS, mantendo separação entre plano descartado e execução operacional.
    const [solSvoDesc] = await schema('solicitacoes_svo')
      .insert({
        registrante_id: gestorSvo.id,
        dados_solicitante: 'SVO descarte local',
        local_ocorrencia: '[DESCARTADO POR RETENÇÃO]',
        status: 'CONCLUIDA',
        confirmado_por: gestorSvo.id,
        confirmado_em: datasAnt.antiga,
      })
      .returning('id');
    const [ordSvoDesc] = await schema('ordens_svo')
      .insert({
        solicitacao_id: solSvoDesc.id,
        status: 'CONCLUIDA',
        veiculo_id: veiculoSvoId,
        motorista_id: motSvo1.motoristaId,
        data_hora_chamado: datasAnt.antiga,
        data_hora_saida: datasAnt.antiga,
        data_hora_conclusao: datasAnt.fim_antiga,
        km_inicial: 5400,
        km_final: 5415,
      })
      .returning('id');
    const [dsSvoDesc] = await schema('deslocamentos_svo')
      .insert({
        veiculo_id: veiculoSvoId,
        motorista_id: motSvo1.motoristaId,
        status: 'CONCLUIDO',
        data_hora_saida: datasAnt.antiga,
        data_hora_conclusao: datasAnt.fim_antiga,
        km_inicial: 5400,
        km_final: 5415,
        iniciado_por: motSvo1.usuarioId,
        finalizado_por: motSvo1.usuarioId,
      })
      .returning('id');
    await schema('deslocamentos_svo_ordens').insert({
      deslocamento_svo_id: dsSvoDesc.id,
      ordem_svo_id: ordSvoDesc.id,
      vinculado_por: gestorSvo.id,
    });
    await schema.transaction(async (trx) => {
      await trx('deslocamentos_svo_roteiros').insert({
        deslocamento_id: dsSvoDesc.id,
        versao: 1,
        origem_endereco: 'Local descartado conforme retenção',
        destino_final_endereco: 'Local descartado conforme retenção',
        retornar_origem: false,
        metodo_calculo_distancia: 'INDISPONIVEL',
        atualizado_por: gestorSvo.id,
      });
      const snapDesc = (versao: number) => ({
        deslocamentoId: dsSvoDesc.id,
        origemDados: 'PLANEJAMENTO',
        versao,
        estadoLocal: 'DESCARTADO_RETENCAO',
        metodo: 'INDISPONIVEL',
        roteiro: {
          origem: { endereco: 'Local descartado conforme retenção', coordenadas: null },
          destinoFinal: { endereco: 'Local descartado conforme retenção', coordenadas: null },
          retornarOrigem: false,
          etapas: [
            {
              ordemId: ordSvoDesc.id,
              tipo: 'COLETA',
              sequencia: 1,
              endereco: 'Local descartado conforme retenção',
              coordenadas: null,
              realizadaEm: null,
              estadoLocal: 'DESCARTADO_RETENCAO',
            },
          ],
        },
      });
      await trx('deslocamentos_svo_roteiro_versoes').insert([
        { deslocamento_id: dsSvoDesc.id, versao: 1, autor_id: gestorSvo.id, justificativa: 'v1 descartada', snapshot: snapDesc(1) },
        { deslocamento_id: dsSvoDesc.id, versao: 2, autor_id: gestorSvo.id, justificativa: 'v2 descartada', snapshot: snapDesc(2) },
      ]);
      await trx('deslocamentos_svo_roteiros').where({ deslocamento_id: dsSvoDesc.id }).update({ versao: 2 });
      await trx('deslocamentos_svo_roteiro_etapas').insert({
        deslocamento_id: dsSvoDesc.id,
        ordem_id: ordSvoDesc.id,
        tipo: 'COLETA',
        sequencia: 1,
        endereco: 'Local descartado conforme retenção',
        realizada_em: datasAnt.antiga,
        realizada_por: motSvo1.usuarioId,
      });
    });
    await schema.transaction(async (trx) => {
      await trx.raw('ALTER TABLE deslocamentos_svo_roteiros DISABLE TRIGGER USER');
      await trx('deslocamentos_svo_roteiros').where({ deslocamento_id: dsSvoDesc.id }).update({ local_descartado_em: trx.raw('now()') });
      await trx.raw('ALTER TABLE deslocamentos_svo_roteiros ENABLE TRIGGER USER');
    });

    const resSvoDesc = await request(app)
      .get(`/api/viagens/svo/${ordSvoDesc.id}/historico-geografico`)
      .set('Authorization', gestorSvo.token);
    expect(resSvoDesc.status, JSON.stringify(resSvoDesc.body)).toBe(200);
    expect(() => detalheHistoricoSchema.parse(resSvoDesc.body)).not.toThrow();
    expect(resSvoDesc.body.estadoEvidencias).toBe('SEM_DADOS');
    expect(resSvoDesc.body.roteiroOriginal.pontos.find((p: { tipo: string }) => p.tipo === 'COLETA')).toMatchObject({
      coordenadas: null,
      realizadaEm: null,
      estadoLocal: 'DESCARTADO_RETENCAO',
    });
    expect(resSvoDesc.body.alteracoes[0].pontos.find((p: { tipo: string }) => p.tipo === 'COLETA')).toMatchObject({
      coordenadas: null,
      realizadaEm: null,
      estadoLocal: 'DESCARTADO_RETENCAO',
    });
    expect(resSvoDesc.body.execucaoEtapas).toEqual([
      {
        tipo: 'COLETA',
        ordemSvoId: ordSvoDesc.id,
        estadoOperacional: 'REALIZADA',
        realizadaEm: datasAnt.antiga.toISOString(),
        versaoExecucao: null,
        vinculoExecucao: 'INDETERMINADO',
        estadoLocal: 'DESCARTADO_RETENCAO',
      },
    ]);
  });
});
