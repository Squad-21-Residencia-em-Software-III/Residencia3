import { beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';

// Os serviços destas suítes são simulados; os registros consultados pelo controle de frota também.
vi.mock('../config/database', () => ({ db: Object.assign(
  () => ({ where: () => ({ first: async () => ({ veiculo_id: 1, tipo_frota: 'ADMINISTRATIVA' }) }) }),
  { transaction: (executar: (trx: unknown) => unknown) =>
      executar(() => ({ where: () => ({ forUpdate: () => ({ first: async () => ({ id: 1 }) }) }) })) },
) }));

// Matriz de acesso (docs/matriz-de-acesso.md) validada contra o app real: autenticação,
// autorizar(...) e exigirAssociacaoSvo. Os services são substituídos por stubs que sempre
// respondem, para que só a camada de permissão decida o resultado.
const { stubDeService, associadoAoSvo } = vi.hoisted(() => ({
  stubDeService: () =>
    new Proxy<Record<string, () => Promise<unknown>>>(
      {},
      {
        get: (_alvo, chave) => (typeof chave === 'string' && chave !== 'then' ? async () => ({}) : undefined),
      }
    ),
  associadoAoSvo: { valor: true },
}));

vi.mock('../services/authService', () => ({ authService: { usuarioDoToken: vi.fn() } }));
vi.mock('../models/classesAcessoModel', () => ({
  classesAcessoModel: {
    buscarAtor: async () => {
      const { id, perfil, ativo } = await authService.usuarioDoToken('token-teste');
      return { id, ativo, estadoClasse: 'ATIVO', codigoLegado: perfil, perfilAcessoId: id };
    },
    buscarConcessoes: async () => {
      const { perfil } = await authService.usuarioDoToken('token-teste');
      const documento = { codigo: 'documentos.consultar_vencimentos', operacao: 'ADM', alcance: 'OPERACAO' };
      const veiculosSvo = ['veiculos.disponiveis', 'veiculos.ocupacao'].map((codigo) => ({
        codigo, operacao: 'SVO', alcance: perfil === 'ADMINISTRADOR' ? 'OPERACAO' : 'UNIDADES',
      }));
      const criarAdm = { codigo: 'veiculos.criar', operacao: 'ADM', alcance: 'OPERACAO' };
      const criarSvo = { ...veiculosSvo[0], codigo: criarAdm.codigo };
      const abastecimentosAdm = { codigo: 'abastecimentos.consultar', operacao: 'ADM', alcance: 'OPERACAO' };
      const manutencaoAdm = { ...abastecimentosAdm, codigo: 'manutencoes.consultar' };
      const manutencaoSvo = { ...manutencaoAdm, operacao: 'SVO' };
      const abastecimentosSvo = { ...abastecimentosAdm, operacao: 'SVO' };
      const unidades = { codigo: 'unidades.consultar', operacao: 'GLOBAL', alcance: 'GLOBAL' };
      const unidadesAdmin = ['unidades.consultar_gestores', 'unidades.consultar_localizacao', 'unidades.consultar_historico',
          'unidades.editar_localizacao', 'unidades.associar_gestor', 'unidades.remover_gestor']
        .map((codigo) => ({ ...unidades, codigo }));
      const legadas = perfil === 'ADMINISTRADOR' ? [
        { codigo: 'usuarios.consultar', operacao: 'GLOBAL', alcance: 'GLOBAL' },
        documento, criarAdm, criarSvo, ...veiculosSvo, abastecimentosAdm, abastecimentosSvo, manutencaoAdm, manutencaoSvo, unidades, ...unidadesAdmin,
        { codigo: 'notificacoes.consultar_metricas', operacao: 'GLOBAL', alcance: 'GLOBAL', reservada: true, bloqueada: false },
        { codigo: 'auditoria.consultar', operacao: 'GLOBAL', alcance: 'GLOBAL', reservada: false, bloqueada: false },
      ] : perfil === 'GESTOR_FROTA' ? [documento, criarAdm, abastecimentosAdm, manutencaoAdm, unidades]
        : perfil === 'GESTOR_SVO' ? [criarSvo, ...veiculosSvo, unidades]
        : perfil === 'MOTORISTA_FROTA' ? [{ ...abastecimentosAdm, alcance: 'VINCULADO' }, unidades]
        : perfil === 'MOTORISTA_SVO' ? [{ ...abastecimentosSvo, alcance: 'VINCULADO' }, unidades]
        : perfil === 'SOLICITANTE' ? [unidades]
        : [];
      return [...legadas, ...['notificacoes.consultar', 'notificacoes.marcar_lidas', 'notificacoes.assinar_push', 'notificacoes.cancelar_push',
        'notificacoes.consultar_push', 'notificacoes.consultar_preferencias', 'notificacoes.editar_preferencias']
        .map((codigo) => ({ codigo, operacao: 'GLOBAL', alcance: 'PROPRIO' }))];
    },
  },
}));
vi.mock('../models/unidadeModel', () => ({
  unidadeModel: { estaAssociadoPorNome: vi.fn(async () => associadoAoSvo.valor) },
}));
vi.mock('../services/abastecimentoService', () => ({ abastecimentoService: stubDeService() }));
vi.mock('../services/auditoriaService', () => ({ auditoriaService: stubDeService() }));
vi.mock('../services/dashboardService', () => ({ dashboardService: stubDeService() }));
vi.mock('../services/disponibilidadeService', () => ({ disponibilidadeService: stubDeService() }));
vi.mock('../services/documentoService', () => ({ documentoService: stubDeService() }));
vi.mock('../services/manutencaoService', () => ({ manutencaoService: stubDeService() }));
vi.mock('../services/motoristaService', () => ({ motoristaService: stubDeService() }));
vi.mock('../services/multaService', () => ({ multaService: stubDeService() }));
vi.mock('../services/notificacaoService', () => ({ notificacaoService: stubDeService(), escopoDosAvisos: async () => ({}) }));
vi.mock('../services/solicitacaoSvoService', () => ({ solicitacaoSvoService: stubDeService() }));
vi.mock('../services/triagemExternaSvoService', () => ({
  triagemExternaSvoService: stubDeService(),
  verificacaoTriagemSchema: { parse: (v: unknown) => v },
}));
vi.mock('../services/solicitacaoViagemService', () => ({ solicitacaoViagemService: stubDeService() }));
vi.mock('../services/unidadeService', () => ({ unidadeService: stubDeService() }));
vi.mock('../services/usuarioService', () => ({ usuarioService: stubDeService() }));
vi.mock('../services/veiculoService', async (importOriginal) => {
  const { veiculoService } = await importOriginal<typeof import('../services/veiculoService')>();
  return { veiculoService: { criar: veiculoService.criar, listar: stubDeService().listar,
    listarSvoDisponiveis: stubDeService().listarSvoDisponiveis, listarOcupacaoSvo: stubDeService().listarOcupacaoSvo,
    atualizar: stubDeService().atualizar } };
});
vi.mock('../services/viagemService', () => ({ viagemService: stubDeService() }));
vi.mock('../services/historicoGeograficoService', () => ({
  historicoGeograficoService: {
    consultar: async () => ({}),
    exportar: async () => ({
      nomeArquivo: 'historico-administrativa-1.csv',
      contentType: 'text/csv; charset=utf-8',
      conteudo: Buffer.from(''),
    }),
  },
}));
vi.mock('../services/pushService', () => ({ pushService: stubDeService() }));
vi.mock('../services/metricasNotificacoes', () => ({ metricasNotificacoes: stubDeService() }));

import { PERFIS, type Perfil } from '../constants/perfis';
import { AppError } from '../errors/AppError';
import { app } from '../app';
import { authService } from '../services/authService';

const { ADMINISTRADOR: A, SOLICITANTE: S, GESTOR_FROTA: GF, GESTOR_SVO: GS, MOTORISTA_FROTA: MF, MOTORISTA_SVO: MS, INTEGRANTE_SVO: IS } =
  PERFIS;
const TODOS: Perfil[] = [A, S, GF, GS, MF, MS, IS];

type Metodo = 'get' | 'post' | 'put' | 'patch' | 'delete';
// [método, rota, perfis permitidos, exige associação à unidade SVO para o Gestor SVO]
type Regra = [Metodo, string, Perfil[], boolean?];

const MATRIZ: Regra[] = [
  ['get', '/api/auth/me', TODOS],
  ['patch', '/api/auth/senha', TODOS],

  ['get', '/api/usuarios/perfis', [A]],
  ['get', '/api/usuarios', [A]],
  ['post', '/api/usuarios', [A]],
  ['get', '/api/usuarios/1', [A]],
  ['get', '/api/usuarios/1/elegibilidade-remocao', [A]],
  ['patch', '/api/usuarios/1', [A]],
  ['patch', '/api/usuarios/1/senha', [A]],
  ['delete', '/api/usuarios/1', [A]],

  ['get', '/api/veiculos/svo/disponiveis', [A, GS], true],
  ['get', '/api/veiculos/svo/ocupacao', [A, GS], true],
  ['get', '/api/veiculos', [A, GF, GS, MF, MS], true],
  ['post', '/api/veiculos', [A, GF, GS], true],
  ['put', '/api/veiculos/1', [A, GF, GS], true],

  ['post', '/api/abastecimentos', [A, GF, MF, MS]],
  ['get', '/api/abastecimentos', [A, GF, MF, MS]],
  ['get', '/api/abastecimentos/veiculo/1', [A, GF, MF, MS]],

  ['get', '/api/solicitacoes-viagem', [A, GF]],
  ['get', '/api/solicitacoes-viagem/minhas', TODOS],
  ['post', '/api/solicitacoes-viagem', [A, S, GF, GS]],
  ['get', '/api/solicitacoes-viagem/1/disponibilidade', [A, GF]],
  ['patch', '/api/solicitacoes-viagem/1/aprovar', [A, GF]],
  ['patch', '/api/solicitacoes-viagem/1/recusar', [A, GF]],
  ['delete', '/api/solicitacoes-viagem/1', [A, S, GF, GS]],

  ['post', '/api/manutencoes', [A, GF]],
  ['get', '/api/manutencoes', [A, GF]],
  ['get', '/api/manutencoes/veiculo/1', [A, GF]],
  ['put', '/api/manutencoes/1', [A, GF]],
  ['patch', '/api/manutencoes/1/status', [A, GF]],
  ['delete', '/api/manutencoes/1', [A, GF]],

  ['get', '/api/documentos/vencimentos', [A, GF]],

  ['get', '/api/multas', [A, GF]],
  ['post', '/api/multas', [A, GF]],
  ['put', '/api/multas/1', [A, GF]],
  ['delete', '/api/multas/1', [A, GF]],

  ['get', '/api/viagens/coletas-svo/minhas', [IS]],
  ['get', '/api/viagens/minhas', [GS]],
  ['get', '/api/viagens/ordens-svo/pendentes', [A, GS], true],
  ['get', '/api/viagens/ordens-svo/1/designacoes', [A, GS], true],
  ['post', '/api/viagens/ordens-svo/1/reprogramar', [A, GS], true],
  ['patch', '/api/viagens/ordens-svo/1/chegar-local', [MS]],
  ['patch', '/api/viagens/administrativas/1/reprogramar', [A, GF]],
  ['get', '/api/viagens/administrativas/1/historico-geografico', [A, GF, MF]],
  ['get', '/api/viagens/administrativas/1/historico-geografico/exportacao', [A, GF]],
  ['get', '/api/viagens/svo/1/historico-geografico', [A, GS, MS], true],
  ['get', '/api/viagens/svo/1/historico-geografico/exportacao', [A, GS], true],
  ['get', '/api/viagens', [A, GF, GS, MF, MS], true],
  ['post', '/api/viagens', [A, GF, GS], true],
  ['patch', '/api/viagens/1/iniciar', [A, GF, GS, MF, MS], true],
  ['patch', '/api/viagens/1/finalizar', [A, GF, GS, MF, MS], true],
  ['patch', '/api/viagens/1/cancelar', [A, GF, GS], true],

  ['get', '/api/motoristas/me', TODOS],
  ['get', '/api/motoristas', [A, GF, GS], true],
  // SCRUM-308: escrita de CNH (atrás de MOTORISTAS_ESCRITA_ATIVA; desligada responde 404 só aos permitidos)
  ['get', '/api/motoristas/usuarios-elegiveis', [A, GF, GS], true],
  ['get', '/api/motoristas/1', [A, GF, GS], true],
  ['post', '/api/motoristas', [A, GF, GS], true],
  ['patch', '/api/motoristas/1', [A, GF, GS], true],
  // SCRUM-310: conferências da CNH (atrás de CONFERENCIA_CNH_ATIVA)
  ['get', '/api/motoristas/1/conferencias', [A, GF, GS], true],
  ['post', '/api/motoristas/1/conferencias', [A, GF, GS], true],

  ['get', '/api/unidades', [A, S, GF, GS, MF, MS]],
  ['get', '/api/unidades/gestores', [A]],
  ['post', '/api/unidades/1/gestores', [A]],
  ['delete', '/api/unidades/1/gestores/2', [A]],

  ['get', '/api/dashboard', [A, GF, GS], true],

  ['get', '/api/solicitacoes-svo', [A, GS], true],
  ['get', '/api/solicitacoes-svo/1', [A, GS], true],
  ['get', '/api/solicitacoes-svo/1/detalhes-externos', [A, GS], true],
  ['post', '/api/solicitacoes-svo/1/detalhes-externos/revelar', [A, GS], true],
  ['post', '/api/solicitacoes-svo', [A, GS], true],
  ['patch', '/api/solicitacoes-svo/1/confirmar', [A, GS], true],
  ['post', '/api/solicitacoes-svo/1/recuperacao-acesso/emitir', [A, GS], true],
  ['delete', '/api/solicitacoes-svo/1', [A, GS], true],

  ['get', '/api/auditorias', [A]],

  // Alertas no aparelho (SCRUM-237): todos os perfis, sempre sobre o próprio usuário
  ['get', '/api/notificacoes/vapid-public-key', TODOS],
  ['post', '/api/notificacoes/subscribe', TODOS],
  ['post', '/api/notificacoes/subscribe/status', TODOS],
  ['delete', '/api/notificacoes/unsubscribe', TODOS],
  ['get', '/api/notificacoes/preferencias', TODOS],
  ['patch', '/api/notificacoes/preferencias/VIAGENS', TODOS],
  ['get', '/api/notificacoes/metricas', [A]],
  ['get', '/api/notificacoes', TODOS],
  ['get', '/api/notificacoes/contador', TODOS],
  ['patch', '/api/notificacoes/1/lida', TODOS],
  ['patch', '/api/notificacoes/ler-todas', TODOS],
  ['patch', '/api/notificacoes/referencia/lida', TODOS],
];

const chamar = (metodo: Metodo, rota: string, token?: string) => {
  const req = request(app)[metodo](rota).set('Origin', 'http://localhost:5173');
  return token ? req.set('Authorization', `Bearer ${token}`).send({}) : req.send({});
};

const autenticarComo = (perfil: Perfil, ativo = true) =>
  vi.mocked(authService.usuarioDoToken).mockImplementation(async () => {
    if (!ativo) throw new AppError('Usuário inativo. Procure o administrador do sistema.', 403);
    return { id: 7, nome: 'Teste', email: 't@exemplo.com', perfil, tipo_usuario: perfil, ativo } as never;
  });

beforeEach(() => {
  vi.clearAllMocks();
  associadoAoSvo.valor = true;
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

describe('Matriz de acesso: sem autenticação', () => {
  it.each(MATRIZ.map(([metodo, rota]) => [metodo.toUpperCase(), rota, metodo] as const))(
    '%s %s exige token (401)',
    async (_m, rota, metodo) => {
      const res = await chamar(metodo, rota);

      expect(res.status).toBe(401);
    }
  );
});

describe('Matriz de acesso: perfis', () => {
  const casos = MATRIZ.flatMap(([metodo, rota, permitidos]) =>
    TODOS.map((perfil) => [metodo.toUpperCase(), rota, perfil, permitidos.includes(perfil), metodo] as const)
  );

  it.each(casos)('%s %s como %s → permitido: %s', async (_m, rota, perfil, permitido, metodo) => {
    autenticarComo(perfil);

    const res = await chamar(metodo, rota, 'token');

    if (permitido) {
      expect([401, 403]).not.toContain(res.status);
    } else {
      expect(res.status).toBe(403);
    }
  });
});

describe('Matriz de acesso: Gestor SVO e a unidade SVO', () => {
  const rotasSvo = MATRIZ.filter(([, , permitidos, exigeSvo]) => exigeSvo && permitidos.includes(GS));
  const rotasSemExigencia = MATRIZ.filter(([, , permitidos, exigeSvo]) => !exigeSvo && permitidos.includes(GS));

  it.each(rotasSvo.map(([m, r]) => [m.toUpperCase(), r, m] as const))(
    '%s %s recusa o Gestor SVO não associado à unidade SVO',
    async (_m, rota, metodo) => {
      autenticarComo(GS);
      associadoAoSvo.valor = false;

      const res = await chamar(metodo, rota, 'token');

      expect(res.status).toBe(403);
      expect(res.body.erro).toBe('Você não está associado à unidade SVO');
    }
  );

  it.each(rotasSemExigencia.map(([m, r]) => [m.toUpperCase(), r, m] as const))(
    '%s %s não depende da associação SVO',
    async (_m, rota, metodo) => {
      autenticarComo(GS);
      associadoAoSvo.valor = false;

      const res = await chamar(metodo, rota, 'token');

      expect(res.body.erro).not.toBe('Você não está associado à unidade SVO');
    }
  );

  it('não exige associação dos demais perfis', async () => {
    associadoAoSvo.valor = false;
    for (const perfil of [A, GF]) {
      autenticarComo(perfil);
      const res = await chamar('get', '/api/veiculos', 'token');
      expect([401, 403]).not.toContain(res.status);
    }
  });
});

describe('Matriz de acesso: usuário inativo', () => {
  it.each([A, GF, MF])('o %s inativo recebe 403 mesmo em rota permitida ao perfil', async (perfil) => {
    autenticarComo(perfil, false);

    const res = await chamar('get', '/api/viagens', 'token');

    expect(res.status).toBe(403);
  });
});
