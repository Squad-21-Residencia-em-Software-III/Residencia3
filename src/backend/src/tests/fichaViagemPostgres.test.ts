import { randomBytes } from 'node:crypto';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { app } from '../app';
import { db } from '../config/database';
import { env } from '../config/env';
import { PERFIS, type Perfil } from '../constants/perfis';
import { viagemModel } from '../models/viagemModel';
import { textoDoPdf } from './pdfHelper';

// SCRUM-398: validação integrada em PostgreSQL descartável com role de mínimo privilégio (DB_ROLE=app).
const habilitado = process.env.FICHA_VIAGEM_POSTGRES_TESTS === '1';
const nonce = () => randomBytes(4).toString('hex');

async function criarUsuario(perfil: Perfil, nome: string) {
  const chave = nonce();
  const [u] = await db('usuarios')
    .insert({
      nome,
      email: `${chave}@testes.invalid`,
      senha: 'hash-de-teste',
      tipo_usuario: perfil.startsWith('MOTORISTA_') ? 'MOTORISTA' : perfil,
      perfil,
    })
    .returning('*');

  const agora = Math.floor(Date.now() / 1000);
  const token = jwt.sign(
    { typ: 'access', perfil, sv: u.versao_sessao, sessao_exp: agora + 3600 },
    env.jwtSecret,
    {
      algorithm: 'HS256',
      issuer: 'fsph-frotas-api',
      audience: 'fsph-frotas-web',
      subject: String(u.id),
      expiresIn: 1800,
    },
  );
  return { ...u, token: `Bearer ${token}` };
}

describe.skipIf(!habilitado)('SCRUM-398: ficha individual SVO e complemento em PostgreSQL (role restrita)', () => {
  const sufixo = nonce();
  let gestorSvoAssociado: Awaited<ReturnType<typeof criarUsuario>>;
  let gestorSvoSemUnidade: Awaited<ReturnType<typeof criarUsuario>>;
  let motorista1Usuario: Awaited<ReturnType<typeof criarUsuario>>;
  let motorista2Usuario: Awaited<ReturnType<typeof criarUsuario>>;
  let integranteAtivo: Awaited<ReturnType<typeof criarUsuario>>;
  let integranteRevogado: Awaited<ReturnType<typeof criarUsuario>>;
  let integranteOutraOrdem: Awaited<ReturnType<typeof criarUsuario>>;

  let unidadeSvoId: number;
  let veiculoId: number;
  let motorista1Id: number;
  let equipe1Id: number;
  let equipe2Id: number;
  let deslocamentoId: number;
  let ordem1Id: number;
  let ordem2Id: number;

  beforeAll(async () => {
    [
      gestorSvoAssociado,
      gestorSvoSemUnidade,
      motorista1Usuario,
      motorista2Usuario,
      integranteAtivo,
      integranteRevogado,
      integranteOutraOrdem,
    ] = await Promise.all([
      criarUsuario(PERFIS.GESTOR_SVO, `Gestor SVO ${sufixo}`),
      criarUsuario(PERFIS.GESTOR_SVO, `Gestor Sem Unidade ${sufixo}`),
      criarUsuario(PERFIS.MOTORISTA_SVO, `Motorista Um ${sufixo}`),
      criarUsuario(PERFIS.MOTORISTA_SVO, `Motorista Dois ${sufixo}`),
      criarUsuario(PERFIS.INTEGRANTE_SVO, `Integrante Ativo ${sufixo}`),
      criarUsuario(PERFIS.INTEGRANTE_SVO, `Integrante Revogado ${sufixo}`),
      criarUsuario(PERFIS.INTEGRANTE_SVO, `Integrante Outra Ordem ${sufixo}`),
    ]);

    const unidadeExistente = await db('unidades').where({ nome: 'SVO' }).first<{ id: number }>('id');
    if (unidadeExistente) {
      unidadeSvoId = unidadeExistente.id;
    } else {
      const [unidade] = await db('unidades')
        .insert({ nome: 'SVO', sigla: 'SVO', ativa: true })
        .returning('id');
      unidadeSvoId = unidade.id;
    }
    await db('gestores_unidades').insert({ usuario_id: gestorSvoAssociado.id, unidade_id: unidadeSvoId });

    const [veiculo] = await db('veiculos')
      .insert({
        placa: `SVO${sufixo.slice(0, 4).toUpperCase()}`,
        modelo: 'Chevrolet S10 SVO',
        tipo_frota: 'SVO',
        capacidade_maxima: 4,
        lotacao_cabine: 3,
        status: 'EM_USO',
      })
      .returning('id');
    veiculoId = veiculo.id;

    const [mot1] = await db('motoristas')
      .insert({
        usuario_id: motorista1Usuario.id,
        numero_cnh: `1111111${Math.floor(1000 + Math.random() * 8999)}`.slice(0, 11),
        categoria_cnh: 'B',
        validade_cnh: '2099-12-31',
        tipo_motorista: 'SVO',
        status: 'EM_VIAGEM',
      })
      .returning('id');
    motorista1Id = mot1.id;

    await db('motoristas')
      .insert({
        usuario_id: motorista2Usuario.id,
        numero_cnh: `2222222${Math.floor(1000 + Math.random() * 8999)}`.slice(0, 11),
        categoria_cnh: 'B',
        validade_cnh: '2099-12-31',
        tipo_motorista: 'SVO',
        status: 'DISPONIVEL',
      });

    const [eq1] = await db('equipes_svo').insert({ nome_equipe: `Equipe Alpha ${sufixo}` }).returning('id');
    const [eq2] = await db('equipes_svo').insert({ nome_equipe: `Equipe Beta ${sufixo}` }).returning('id');
    equipe1Id = eq1.id;
    equipe2Id = eq2.id;

    const [sol1] = await db('solicitacoes_svo')
      .insert({
        canal_origem: 'INTERNA',
        registrante_id: gestorSvoAssociado.id,
        dados_solicitante: `Contato Interno ${sufixo}`,
        local_ocorrencia: `Rua Alfa, 100 - ${sufixo}`,
        destino: 'Sede SVO',
        status: 'EM_ANDAMENTO',
      })
      .returning('id');

    const [sol2] = await db('solicitacoes_svo')
      .insert({
        canal_origem: 'INTERNA',
        registrante_id: gestorSvoAssociado.id,
        dados_solicitante: `Contato Sigiloso ${sufixo}`,
        local_ocorrencia: `Rua Beta Sigilosa, 200 - ${sufixo}`,
        destino: 'Sede SVO',
        status: 'EM_ANDAMENTO',
      })
      .returning('id');

    const inicio = new Date('2026-12-10T12:00:00Z');
    const fim = new Date('2026-12-10T15:00:00Z');

    const [ord1] = await db('ordens_svo')
      .insert({
        solicitacao_id: sol1.id,
        veiculo_id: veiculoId,
        motorista_id: motorista1Id,
        equipe_id: equipe1Id,
        capacidade_utilizada: 2,
        inicio_previsto: inicio,
        fim_previsto: fim,
        status: 'EM_DESLOCAMENTO',
      })
      .returning('id');
    ordem1Id = ord1.id;

    const [ord2] = await db('ordens_svo')
      .insert({
        solicitacao_id: sol2.id,
        veiculo_id: veiculoId,
        motorista_id: motorista1Id,
        equipe_id: equipe2Id,
        capacidade_utilizada: 1,
        inicio_previsto: inicio,
        fim_previsto: fim,
        status: 'ALOCADA',
      })
      .returning('id');
    ordem2Id = ord2.id;

    await db('ordens_svo_integrantes').insert([
      { ordem_id: ordem1Id, equipe_id: equipe1Id, usuario_id: integranteAtivo.id, designado_por: gestorSvoAssociado.id },
      {
        ordem_id: ordem1Id,
        equipe_id: equipe1Id,
        usuario_id: integranteRevogado.id,
        designado_por: gestorSvoAssociado.id,
        designado_em: new Date('2026-12-10T11:00:00Z'),
        revogado_em: new Date('2026-12-10T11:30:00Z'),
        revogado_por: gestorSvoAssociado.id,
      },
      { ordem_id: ordem2Id, equipe_id: equipe2Id, usuario_id: integranteOutraOrdem.id, designado_por: gestorSvoAssociado.id },
    ]);

    const [desl] = await db('deslocamentos_svo')
      .insert({
        veiculo_id: veiculoId,
        motorista_id: motorista1Id,
        iniciado_por: motorista1Usuario.id,
        km_inicial: 4500,
        status: 'EM_CURSO',
      })
      .returning('id');
    deslocamentoId = desl.id;

    await db('deslocamentos_svo_ordens').insert([
      { deslocamento_svo_id: deslocamentoId, ordem_svo_id: ordem1Id, vinculado_por: gestorSvoAssociado.id },
      { deslocamento_svo_id: deslocamentoId, ordem_svo_id: ordem2Id, vinculado_por: gestorSvoAssociado.id },
    ]);
  });

  afterAll(async () => {
    await db.destroy();
  });

  it('buscarComplementoFichaSvo retorna equipe, integrantes ativos (sem revogados), capacidade, lotação e deslocamento isolados por ordem', async () => {
    const comp1 = await viagemModel.buscarComplementoFichaSvo(ordem1Id, veiculoId, equipe1Id);
    expect(comp1.equipeNome).toBe(`Equipe Alpha ${sufixo}`);
    expect(comp1.integrantesNomes).toEqual([`Integrante Ativo ${sufixo}`]);
    expect(comp1.integrantesNomes).not.toContain(`Integrante Revogado ${sufixo}`);
    expect(comp1.integrantesNomes).not.toContain(`Integrante Outra Ordem ${sufixo}`);
    expect(comp1.capacidadeMaximaCorpos).toBe(4);
    expect(comp1.lotacaoCabine).toBe(3);
    expect(comp1.deslocamentoId).toBe(deslocamentoId);

    const comp2 = await viagemModel.buscarComplementoFichaSvo(ordem2Id, veiculoId, equipe2Id);
    expect(comp2.equipeNome).toBe(`Equipe Beta ${sufixo}`);
    expect(comp2.integrantesNomes).toEqual([`Integrante Outra Ordem ${sufixo}`]);
    expect(comp2.integrantesNomes).not.toContain(`Integrante Ativo ${sufixo}`);
  });

  it('exportação autorizada da ordem 1 respeita isolamento entre ordens, proteção de dados externos e bloqueios de acesso', async () => {
    const resp = await request(app)
      .get(`/api/viagens/svo/${ordem1Id}/ficha`)
      .set('Authorization', gestorSvoAssociado.token)
      .buffer(true)
      .parse((res, cb) => {
        const partes: Buffer[] = [];
        res.on('data', (c: Buffer) => partes.push(c));
        res.on('end', () => cb(null, Buffer.concat(partes)));
      });

    expect(resp.status).toBe(200);
    const texto = textoDoPdf(resp.body as Buffer);
    expect(texto).toContain(`Equipe Alpha ${sufixo}`);
    expect(texto).toContain(`Integrante Ativo ${sufixo}`);
    expect(texto).toContain('2 corpos');
    expect(texto).toContain('Até 4 corpos');
    expect(texto).toContain('3 lugares (inclui motorista)');
    expect(texto).toContain(`nº ${deslocamentoId}`);

    // Não vaza dados da outra ordem do mesmo deslocamento nem dados pessoais (SCRUM-411)
    expect(texto).not.toContain(`Equipe Beta ${sufixo}`);
    expect(texto).not.toContain(`Integrante Outra Ordem ${sufixo}`);
    expect(texto).not.toContain(`Integrante Revogado ${sufixo}`);
    expect(texto).not.toContain(`Rua Beta Sigilosa, 200 - ${sufixo}`);
    expect(texto).not.toContain(`Contato Interno ${sufixo}`);
    expect(texto).not.toContain('Ocupantes');

    // Motorista titular exporta; outro motorista recebe 404; Gestor SVO sem unidade recebe 403
    const respMotoristaTitular = await request(app)
      .get(`/api/viagens/svo/${ordem1Id}/ficha`)
      .set('Authorization', motorista1Usuario.token);
    expect(respMotoristaTitular.status).toBe(200);

    const respOutroMotorista = await request(app)
      .get(`/api/viagens/svo/${ordem1Id}/ficha`)
      .set('Authorization', motorista2Usuario.token);
    expect(respOutroMotorista.status).toBe(404);

    const respSemUnidade = await request(app)
      .get(`/api/viagens/svo/${ordem1Id}/ficha`)
      .set('Authorization', gestorSvoSemUnidade.token);
    expect(respSemUnidade.status).toBe(403);
  });
});
