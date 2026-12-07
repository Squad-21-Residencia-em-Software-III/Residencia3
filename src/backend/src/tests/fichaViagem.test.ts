import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { PERFIS, type Perfil } from '../constants/perfis';
import type { ViagemDetalhada } from '../models/viagemModel';
import { textoDoPdf } from './pdfHelper';

// SCRUM-398: ficha individual da viagem em PDF. Dados sintéticos.
const motoristaVinculado = vi.fn();
vi.mock('../config/database', () => ({
  db: vi.fn(() => ({ where: () => ({ first: motoristaVinculado }) })),
}));
vi.mock('../services/authService', () => ({ authService: { usuarioDoToken: vi.fn() } }));
vi.mock('../models/classesAcessoModel', async () => {
  const { criarClassesAcessoMock } = await import('./helpers/rbacCatalogoTeste.js');
  const { authService: auth } = await import('../services/authService.js');
  return { classesAcessoModel: criarClassesAcessoMock(auth) };
});
vi.mock('../models/unidadeModel', () => ({ unidadeModel: { estaAssociadoPorNome: vi.fn() } }));
vi.mock('../models/viagemModel', () => ({
  viagemModel: {
    buscarPorId: vi.fn(),
    buscarComplementoFichaSvo: vi.fn(),
  },
}));
vi.mock('../models/roteiroAdministrativoModel', () => ({
  roteiroAdministrativoModel: { listarParadasPorSolicitacao: vi.fn(async () => []) },
}));
vi.mock('../models/auditoriaModel', async (original) => ({
  ...(await original<typeof import('../models/auditoriaModel')>()),
  auditoriaModel: { registrar: vi.fn() },
}));

import { app } from '../app';
import { auditoriaModel } from '../models/auditoriaModel';
import { roteiroAdministrativoModel } from '../models/roteiroAdministrativoModel';
import { unidadeModel } from '../models/unidadeModel';
import { viagemModel } from '../models/viagemModel';
import { authService } from '../services/authService';
import { fichaViagemService } from '../services/fichaViagemService';

const autenticarComo = (perfil: Perfil, id = 1) =>
  vi.mocked(authService.usuarioDoToken).mockResolvedValue({ id, perfil } as Awaited<ReturnType<typeof authService.usuarioDoToken>>);

const viagemAdm: ViagemDetalhada = {
  id: 42, solicitacao_id: 9, tipo_operacao: 'ADMINISTRATIVA', origem: 'Sede FSPH - Aracaju', destino: 'Hospital São José',
  finalidade: 'Entrega de insumos de laboratório', solicitante_nome: 'Ana Solicitante',
  inicio_previsto: new Date('2026-12-10T11:00:00Z'), fim_previsto: new Date('2026-12-10T15:00:00Z'),
  veiculo_id: 1, veiculo_modelo: 'Spin', veiculo_placa: 'ABC1D23', motorista_id: 3, motorista_nome: 'Bruno Motorista',
  equipe_id: null, liberada_em: null, capacidade_utilizada: null, km_inicial: 1000, km_final: 1085.5,
  data_hora_efetiva_saida: new Date('2026-12-10T11:05:00Z'), data_hora_efetiva_chegada: new Date('2026-12-10T14:40:00Z'),
  status: 'CONCLUIDA',
};
const ordemSvo: ViagemDetalhada = {
  ...viagemAdm, id: 42, tipo_operacao: 'SVO', origem: null, finalidade: null, destino: 'Rua das Flores, 10',
  solicitante_nome: 'Registro SVO', equipe_id: 5, capacidade_utilizada: 3, km_inicial: null, km_final: null,
  data_hora_efetiva_saida: null, data_hora_efetiva_chegada: null, status: 'AGENDADA',
};

const token = 'Bearer token-teste';

beforeEach(() => {
  vi.clearAllMocks();
  motoristaVinculado.mockResolvedValue({ id: 3 });
  vi.mocked(unidadeModel.estaAssociadoPorNome).mockResolvedValue(true);
  vi.mocked(roteiroAdministrativoModel.listarParadasPorSolicitacao).mockResolvedValue([]);
  vi.mocked(viagemModel.buscarComplementoFichaSvo).mockResolvedValue({
    equipeNome: null,
    integrantesNomes: [],
    capacidadeMaximaCorpos: null,
    lotacaoCabine: null,
    deslocamentoId: null,
  });
});

describe('GET /api/viagens/administrativas/:id/ficha', () => {
  it('devolve PDF válido com os dados da viagem, cabeçalhos de download e auditoria', async () => {
    autenticarComo(PERFIS.GESTOR_FROTA, 7);
    vi.mocked(viagemModel.buscarPorId).mockResolvedValue(viagemAdm);
    vi.mocked(roteiroAdministrativoModel.listarParadasPorSolicitacao).mockResolvedValue([
      { ordem: 1, endereco: 'Posto de Saúde Centro', estado: 'REALIZADA' },
    ] as never);

    const resposta = await request(app).get('/api/viagens/administrativas/42/ficha').set('Authorization', token)
      .buffer(true).parse((res, cb) => { const partes: Buffer[] = []; res.on('data', (c: Buffer) => partes.push(c)); res.on('end', () => cb(null, Buffer.concat(partes))); });

    expect(resposta.status).toBe(200);
    expect(resposta.headers['content-type']).toBe('application/pdf');
    expect(resposta.headers['content-disposition']).toMatch(/^attachment; filename="ficha-viagem-administrativa-42-\d{4}-\d{2}-\d{2}\.pdf"$/);
    expect(resposta.headers['cache-control']).toBe('no-store');
    expect(resposta.headers['x-content-type-options']).toBe('nosniff');
    const pdf = resposta.body as Buffer;
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');

    const texto = textoDoPdf(pdf);
    for (const esperado of ['Ficha da viagem administrativa nº 42', 'Concluída', 'Ana Solicitante', 'Sede FSPH - Aracaju',
      'Posto de Saúde Centro (realizada)', 'Hospital São José', 'Entrega de insumos de laboratório', '10/12/2026 08:00',
      '10/12/2026 08:05', 'ABC1D23 - Spin', 'Bruno Motorista', '1.000 km', '1.085,5 km', '85,5 km']) {
      expect(texto).toContain(esperado);
    }
    expect(texto).not.toContain('Ocupantes');
    // Ficha de um registro: sem o cabeçalho dos relatórios gerenciais
    expect(texto).not.toContain('Relatório de');
    expect(texto).not.toContain('Período');
    expect(texto).not.toContain('Total de registros');
    expect(viagemModel.buscarPorId).toHaveBeenCalledWith('ADMINISTRATIVA', 42);
    expect(auditoriaModel.registrar).toHaveBeenCalledWith({
      usuario_id: 7, acao: 'EXPORTOU_FICHA_VIAGEM tipo=ADMINISTRATIVA id=42 formato=pdf', modulo: 'VIAGENS',
    });
  });

  it('exige autenticação', async () => {
    const resposta = await request(app).get('/api/viagens/administrativas/42/ficha');
    expect(resposta.status).toBe(401);
    expect(viagemModel.buscarPorId).not.toHaveBeenCalled();
  });

  it('recusa perfil sem acesso a viagens', async () => {
    autenticarComo(PERFIS.SOLICITANTE);
    const resposta = await request(app).get('/api/viagens/administrativas/42/ficha').set('Authorization', token);
    expect(resposta.status).toBe(403);
    expect(viagemModel.buscarPorId).not.toHaveBeenCalled();
  });

  it('bloqueia Gestor SVO sem associação à unidade SVO na rota de ficha SVO', async () => {
    autenticarComo(PERFIS.GESTOR_SVO, 12);
    vi.mocked(unidadeModel.estaAssociadoPorNome).mockResolvedValue(false);
    const resposta = await request(app).get('/api/viagens/svo/42/ficha').set('Authorization', token);
    expect(resposta.status).toBe(403);
    expect(viagemModel.buscarPorId).not.toHaveBeenCalled();
  });

  it('permite exportação de viagem histórica cancelada para perfil autorizado', async () => {
    autenticarComo(PERFIS.ADMINISTRADOR, 1);
    vi.mocked(viagemModel.buscarPorId).mockResolvedValue({ ...viagemAdm, status: 'CANCELADA' });
    const resposta = await request(app).get('/api/viagens/administrativas/42/ficha').set('Authorization', token)
      .buffer(true).parse((res, cb) => { const partes: Buffer[] = []; res.on('data', (c: Buffer) => partes.push(c)); res.on('end', () => cb(null, Buffer.concat(partes))); });
    expect(resposta.status).toBe(200);
    expect(textoDoPdf(resposta.body as Buffer)).toContain('Cancelada');
  });

  it.each(['0', 'abc', '1e3', '-1'])('rejeita id inválido %s', async (id) => {
    autenticarComo(PERFIS.ADMINISTRADOR);
    const resposta = await request(app).get(`/api/viagens/administrativas/${id}/ficha`).set('Authorization', token);
    expect(resposta.status).toBe(400);
    expect(viagemModel.buscarPorId).not.toHaveBeenCalled();
  });

  it('responde 404 para viagem inexistente, sem auditar', async () => {
    autenticarComo(PERFIS.ADMINISTRADOR);
    vi.mocked(viagemModel.buscarPorId).mockResolvedValue(undefined);
    const resposta = await request(app).get('/api/viagens/administrativas/999/ficha').set('Authorization', token);
    expect(resposta.status).toBe(404);
    expect(auditoriaModel.registrar).not.toHaveBeenCalled();
  });
});

describe('fichaViagemService.exportar (escopo)', () => {
  it('Gestor de Frota não exporta ordem SVO, nem consulta o registro', async () => {
    autenticarComo(PERFIS.GESTOR_FROTA, 3);
    await expect(fichaViagemService.exportar('SVO', 42, { id: 3, perfil: PERFIS.GESTOR_FROTA })).rejects.toMatchObject({ statusCode: 403 });
    expect(viagemModel.buscarPorId).not.toHaveBeenCalled();
  });

  it('Gestor SVO não exporta viagem administrativa', async () => {
    autenticarComo(PERFIS.GESTOR_SVO, 4);
    await expect(fichaViagemService.exportar('ADMINISTRATIVA', 42, { id: 4, perfil: PERFIS.GESTOR_SVO })).rejects.toMatchObject({ statusCode: 403 });
  });

  it('motorista exporta só a própria viagem; a de outro titular responde como inexistente', async () => {
    autenticarComo(PERFIS.MOTORISTA_FROTA, 5);
    vi.mocked(viagemModel.buscarPorId).mockResolvedValue(viagemAdm);
    await expect(fichaViagemService.exportar('ADMINISTRATIVA', 42, { id: 5, perfil: PERFIS.MOTORISTA_FROTA })).resolves.toMatchObject({ contentType: 'application/pdf' });

    motoristaVinculado.mockResolvedValue(undefined);
    autenticarComo(PERFIS.MOTORISTA_FROTA, 99);
    await expect(fichaViagemService.exportar('ADMINISTRATIVA', 42, { id: 99, perfil: PERFIS.MOTORISTA_FROTA })).rejects.toMatchObject({ statusCode: 404 });
    autenticarComo(PERFIS.MOTORISTA_FROTA, 5);
    await expect(fichaViagemService.exportar('SVO', 42, { id: 5, perfil: PERFIS.MOTORISTA_FROTA })).rejects.toMatchObject({ statusCode: 403 });
  });

  it('o mesmo id em SVO diferencia capacidade utilizada de corpos, lotação da cabine, equipe e deslocamento sem usar Ocupantes', async () => {
    autenticarComo(PERFIS.ADMINISTRADOR, 1);
    vi.mocked(viagemModel.buscarPorId).mockResolvedValue({
      ...ordemSvo,
      solicitacao_id: null as unknown as number,
      solicitante_nome: null,
    });
    vi.mocked(viagemModel.buscarComplementoFichaSvo).mockResolvedValue({
      equipeNome: 'Equipe Plantão A',
      integrantesNomes: ['Carla Integrante', 'Diego Técnico'],
      capacidadeMaximaCorpos: 4,
      lotacaoCabine: 3,
      deslocamentoId: 77,
    });
    const arquivo = await fichaViagemService.exportar('SVO', 42, { id: 1, perfil: PERFIS.ADMINISTRADOR });

    expect(viagemModel.buscarPorId).toHaveBeenCalledWith('SVO', 42);
    expect(roteiroAdministrativoModel.listarParadasPorSolicitacao).not.toHaveBeenCalled();
    expect(arquivo.nomeArquivo).toMatch(/^ficha-ordem-svo-42-/);
    const texto = textoDoPdf(arquivo.conteudo);
    expect(texto).toContain('Ficha da ordem SVO nº 42');
    expect(texto).toContain('Local da ocorrência');
    expect(texto).toContain('Agendada');
    expect(texto).toContain('Deslocamento físico');
    expect(texto).toContain('nº 77');
    expect(texto).toContain('Equipe Plantão A (nº 5)');
    expect(texto).toContain('Carla Integrante, Diego Técnico');
    expect(texto).toContain('Lotação da cabine');
    expect(texto).toContain('3 lugares (inclui motorista)');
    expect(texto).toContain('Capacidade utilizada (corpos na ordem)');
    expect(texto).toContain('3 corpos');
    expect(texto).toContain('Capacidade do veículo (corpos)');
    expect(texto).toContain('Até 4 corpos');
    expect(texto).toContain('Não registrado');
    expect(texto).not.toContain('Ocupantes');
    expect(texto).not.toContain('Finalidade');
    expect(texto).not.toContain('null');
    expect(texto).not.toContain('Distância percorrida');
  });

  it('texto longo e acentuado não é cortado: segue em linhas de continuação', async () => {
    const finalidade = Array.from({ length: 140 }, (_, i) => `missão${i}`).join(' ');
    vi.mocked(viagemModel.buscarPorId).mockResolvedValue({ ...viagemAdm, finalidade });
    const arquivo = await fichaViagemService.exportar('ADMINISTRATIVA', 42, { id: 1, perfil: PERFIS.ADMINISTRADOR });
    const texto = textoDoPdf(arquivo.conteudo).replace(/\s+/g, ' ');
    expect(texto).toContain('Finalidade (continuação)');
    expect(texto).toContain('missão0');
    expect(texto).toContain('missão139');
    expect(texto).not.toContain('…');
  });
});
