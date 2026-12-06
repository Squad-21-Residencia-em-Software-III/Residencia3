import { auditarReatribuicao } from './auditoriaReatribuicao';
import type { Knex } from 'knex';
import { authService } from './authService';
import { travarAgendaSvo } from './agendaSvoService';
import { usuarioModel } from '../models/usuarioModel';
import { manterVinculosNaTransicao } from './transicaoPerfilUsuario';
import { db } from '../config/database';
import { AppError } from '../errors/AppError';
import { auditoriaModel, MODULOS_AUDITORIA } from '../models/auditoriaModel';
import {
  classesAcessoModel,
  type AtorRBAC,
  type ConcessaoRBAC,
  type EstadoClasseAcesso,
  type OperacaoRBAC,
  type AlcanceRBAC,
  type PerfilAcessoRBAC,
} from '../models/classesAcessoModel';
import type {
  AtribuicaoClasseAcessoInput, AtualizarClasseAcessoInput, CriarClasseAcessoInput,
  DelegacaoClasseAcessoInput, DuplicarClasseAcessoInput, FiltrosClassesAcesso,
  PaginacaoImpactoClasseAcesso,
} from '../validators/classesAcessoSchemas';

const ADMIN_ORIGINAL = 'ADMINISTRADOR';
const ATRIBUICAO_LEGADA_RESTRITA = 'ATRIBUICAO_DELEGADA_INDISPONIVEL';
const AVISO_SENSIVEL = 'A permissão não substitui finalidade institucional, escopo, vínculos operacionais, retenção, mascaramento ou auditoria.';

interface SessaoAdministrativa { id: number; token: string }

interface AtorComConcessoes extends AtorRBAC {
  administradorOriginal: boolean;
  concessoes: ConcessaoRBAC[];
}
interface ContextoTransacional {
  ator: AtorComConcessoes;
  perfis: Map<number, PerfilAcessoRBAC>;
  usuarios: Map<number, Awaited<ReturnType<typeof classesAcessoModel.bloquearUsuarios>>[number]>;
}

function chave(c: Pick<ConcessaoRBAC, 'codigo' | 'operacao' | 'alcance'>): string {
  return c.codigo + '|' + c.operacao + '|' + c.alcance;
}

export function concessoesDentroDaAutoridade(
  autoridade: { administradorOriginal: boolean; concessoes: ConcessaoRBAC[] },
  pretendidas: Array<Pick<ConcessaoRBAC, 'codigo' | 'operacao' | 'alcance'>>,
): boolean {
  if (autoridade.administradorOriginal) return true;
  const permitidas = new Set(autoridade.concessoes
    .filter((c) => !c.bloqueada && !c.reservada)
    .map(chave));
  return pretendidas.every((c) => permitidas.has(chave(c)));
}

function global(c: Pick<ConcessaoRBAC, 'operacao' | 'alcance'>): boolean {
  return c.operacao === 'GLOBAL' && c.alcance === 'GLOBAL';
}

function podeExecutar(ator: AtorComConcessoes, capacidade: string): boolean {
  return ator.administradorOriginal || ator.concessoes.some((c) =>
    c.codigo === 'classes.' + capacidade && global(c) && !c.bloqueada);
}

function logarNegacao(atorId: number, operacao: string): void {
  console.warn(JSON.stringify({
    timestamp: new Date().toISOString(), level: 'WARN',
    codigo: 'RBAC_ADMIN_NEGADO', ator_id: atorId, operacao,
  }));
}

function exigirCapacidade(ator: AtorComConcessoes, capacidade: string): void {
  if (podeExecutar(ator, capacidade)) return;
  logarNegacao(ator.id, 'classes.' + capacidade);
  throw new AppError('Você não tem autoridade para executar esta operação administrativa', 403, 'RBAC_ADMIN_NEGADO');
}

async function carregarAtor(id: number, conn: Knex | Knex.Transaction): Promise<AtorComConcessoes> {
  const ator = await classesAcessoModel.buscarAtor(id, conn);
  if (!ator || !ator.ativo || ator.perfilLegado !== ator.codigoLegado) throw new AppError('Usuário não autorizado', 403);
  if (ator.estadoClasse !== 'ATIVO') throw new AppError('A classe do usuário não está ativa', 403);
  return {
    ...ator,
    administradorOriginal: ator.codigoLegado === ADMIN_ORIGINAL,
    concessoes: await classesAcessoModel.buscarConcessoes(ator.perfilAcessoId, conn),
  };
}

async function carregarAtorDaSessao(sessao: SessaoAdministrativa, trx: Knex.Transaction) {
  // A escrita já bloqueou a conta, e a leitura usa o mesmo snapshot.
  const { usuario } = await authService.sessaoDeCaptura(sessao.token, trx, false);
  if (usuario.id !== sessao.id) throw new AppError('Usuário não autorizado', 401);
  return carregarAtor(sessao.id, trx);
}

function conflito(mensagem: string, codigo = 'CONFLITO_RBAC'): AppError {
  return new AppError(mensagem, 409, codigo);
}

async function prepararTransacao(
  sessao: SessaoAdministrativa,
  capacidade: string,
  perfisAlvo: number[],
  usuariosAlvo: number[],
  trx: Knex.Transaction,
  invalidarClasse?: number,
): Promise<ContextoTransacional> {
  const actorId = sessao.id;
  const atorInicial = await classesAcessoModel.buscarUsuario(actorId, trx);
  if (!atorInicial) throw new AppError('Usuário não autorizado', 401);
  const usuariosIniciais = new Map<number, Awaited<ReturnType<typeof classesAcessoModel.bloquearUsuarios>>[number]>();

  for (const id of [...new Set(usuariosAlvo)]) {
    const usuario = await classesAcessoModel.buscarUsuario(id, trx);
    if (!usuario) throw new AppError('Usuário não encontrado', 404);
    usuariosIniciais.set(id, usuario);
  }

  const idsDePerfil = [
    atorInicial.perfil_acesso_id, ...perfisAlvo,
    ...[...usuariosIniciais.values()].map((usuario) => usuario.perfil_acesso_id),
  ];
  const perfisBloqueados = await classesAcessoModel.bloquearPerfis(idsDePerfil, trx);
  const perfis = new Map(perfisBloqueados.map((perfil) => [perfil.id, perfil]));
  const membros = invalidarClasse === undefined ? [] :
    await trx('usuarios').where({ perfil_acesso_id: invalidarClasse }).pluck<number[]>('id');
  const usuariosBloqueados = await classesAcessoModel.bloquearUsuarios([actorId, ...usuariosAlvo, ...membros], trx);
  const usuarios = new Map(usuariosBloqueados.map((usuario) => [Number(usuario.id), {
    ...usuario, id: Number(usuario.id), perfil_acesso_id: Number(usuario.perfil_acesso_id),
  }]));

  const ator = await carregarAtorDaSessao(sessao, trx);
  if (ator.perfilAcessoId !== atorInicial.perfil_acesso_id) {
    throw conflito('A autoridade do ator mudou durante a operação. Recarregue os dados e tente novamente.');
  }
  exigirCapacidade(ator, capacidade);

  for (const [id, inicial] of usuariosIniciais) {
    const atual = usuarios.get(id);
    if (!atual) throw new AppError('Usuário não encontrado', 404);
    if (atual.perfil_acesso_id !== inicial.perfil_acesso_id) {
      throw conflito('A classe do usuário mudou durante a operação. Recarregue os dados e tente novamente.', 'ASSOCIACAO_DESATUALIZADA');
    }
  }
  if (!perfis.has(ator.perfilAcessoId)) throw new AppError('Classe do ator não encontrada', 403);
  for (const id of perfisAlvo) if (!perfis.has(id)) throw new AppError('Classe não encontrada', 404);
  return { ator, perfis, usuarios };
}

function ordenar(concessoes: ConcessaoRBAC[]): ConcessaoRBAC[] {
  return [...concessoes].sort((a, b) => chave(a).localeCompare(chave(b)));
}

function concessoesIguais(a: ConcessaoRBAC[], b: ConcessaoRBAC[]): boolean {
  const chavesA = a.map(chave).sort();
  const chavesB = b.map(chave).sort();
  return chavesA.length === chavesB.length && chavesA.every((item, i) => item === chavesB[i]);
}

function formatarClasse(classe: PerfilAcessoRBAC, concessoes: ConcessaoRBAC[], vinculados = 0) {
  return {
    id: classe.id,
    codigo_legado: classe.codigo_legado,
    nome: classe.nome,
    descricao: classe.descricao,
    estado: classe.estado,
    protegida: classe.codigo_legado === ADMIN_ORIGINAL,
    personalizada: classe.codigo_legado === null,
    versao_permissoes: classe.versao_permissoes,
    criado_em: classe.criado_em,
    atualizado_em: classe.atualizado_em,
    usuarios_vinculados: vinculados,
    concessoes: ordenar(concessoes).map(({ codigo, operacao, alcance, sensivel, reservada, bloqueada }) => ({
      codigo, operacao, alcance, sensivel, reservada, bloqueada,
      ...(sensivel ? { aviso: AVISO_SENSIVEL } : {}),
    })),
  };
}

function porModulo(concessoes: ConcessaoRBAC[], modulo: string): ConcessaoRBAC[] {
  return concessoes.filter((c) => c.modulo === modulo);
}

function perfilDentroDaAutoridade(ator: AtorComConcessoes, concessoes: Array<Pick<ConcessaoRBAC, 'codigo' | 'operacao' | 'alcance'>>): boolean {
  return ator.administradorOriginal || (
    concessoes.every((c) => global(c)) && concessoesDentroDaAutoridade(ator, concessoes)
  );
}

function exigirPerfilDentroDaAutoridade(ator: AtorComConcessoes, classe: PerfilAcessoRBAC, concessoes: ConcessaoRBAC[]): void {
  if ((ator.administradorOriginal || classe.codigo_legado === null) && perfilDentroDaAutoridade(ator, concessoes)) return;
  logarNegacao(ator.id, 'classe.fora_da_autoridade');
  throw new AppError('Classe não encontrada', 404);
}

function validarConcessoes(
  ator: AtorComConcessoes,
  solicitadas: Array<{ codigo: string; operacao: OperacaoRBAC; alcance: AlcanceRBAC }>,
  catalogo: Awaited<ReturnType<typeof classesAcessoModel.buscarCatalogo>>,
): Array<ConcessaoRBAC & { permissao_id: number }> {
  const porChave = new Map<string, (typeof catalogo)[number]>();
  for (const permissao of catalogo) {
    for (const escopo of permissao.escopos) {
      porChave.set(permissao.codigo + '|' + escopo.operacao + '|' + escopo.alcance, permissao);
    }
  }
  return solicitadas.map((solicitada) => {
    const permissao = porChave.get(chave(solicitada));
    if (!permissao) throw new AppError('Capacidade ou escopo não existe no catálogo vigente', 422, 'CONCESSAO_INVALIDA');
    if (permissao.bloqueada) throw new AppError('Esta capacidade está bloqueada até a integração da SCRUM-418', 409, 'CAPACIDADE_BLOQUEADA');
    if (permissao.reservada) throw new AppError('Esta capacidade é reservada e não pode ser concedida por esta API', 403, 'CAPACIDADE_RESERVADA');
    if (permissao.modulo === 'classes') {
      throw new AppError('Capacidades administrativas devem ser concedidas pelo endpoint explícito de delegação', 422, 'USE_DELEGACAO_EXPLICITA');
    }
    const concessao: ConcessaoRBAC & { permissao_id: number } = {
      permissao_id: permissao.id, codigo: permissao.codigo, modulo: permissao.modulo,
      operacao: solicitada.operacao, alcance: solicitada.alcance,
      sensivel: permissao.sensivel, reservada: permissao.reservada, bloqueada: permissao.bloqueada,
    };
    if (!perfilDentroDaAutoridade(ator, [concessao])) {
      logarNegacao(ator.id, 'concessao.acima_da_autoridade');
      throw new AppError('A concessão excede a autoridade efetiva do ator', 403, 'AUTORIDADE_INSUFICIENTE');
    }
    return concessao;
  });
}

function paraBanco(concessoes: Array<ConcessaoRBAC & { permissao_id: number }>) {
  return concessoes.map(({ permissao_id, operacao, alcance }) => ({ permissao_id, operacao, alcance }));
}

function snapshot(classe: PerfilAcessoRBAC, concessoes: ConcessaoRBAC[]) {
  return {
    id: classe.id, codigo_legado: classe.codigo_legado, nome: classe.nome, descricao: classe.descricao,
    estado: classe.estado, versao_permissoes: classe.versao_permissoes,
    concessoes: ordenar(concessoes).map(({ codigo, operacao, alcance }) => ({ codigo, operacao, alcance })),
  };
}

function diferenca(antes: ConcessaoRBAC[], depois: ConcessaoRBAC[]) {
  const antesSet = new Set(antes.map(chave));
  const depoisSet = new Set(depois.map(chave));
  const projetar = (c: ConcessaoRBAC) => ({ codigo: c.codigo, operacao: c.operacao, alcance: c.alcance });
  return {
    adicionadas: depois.filter((c) => !antesSet.has(chave(c))).map(projetar),
    removidas: antes.filter((c) => !depoisSet.has(chave(c))).map(projetar),
  };
}

async function auditar(
  trx: Knex.Transaction, ator: AtorComConcessoes, acao: string, detalhes: Record<string, unknown>,
): Promise<void> {
  await auditoriaModel.registrar({
    usuario_id: ator.id, acao, modulo: MODULOS_AUDITORIA.USUARIOS,
    detalhes_rbac: {
      ator: { id: ator.id, nome: ator.nome, perfil_acesso_id: ator.perfilAcessoId },
      ...detalhes,
    },
  }, trx);
}

async function respostaClasse(classe: PerfilAcessoRBAC, concessoes: ConcessaoRBAC[], conn: Knex | Knex.Transaction) {
  const vinculados = await classesAcessoModel.contarUsuariosVinculados(classe.id, conn);
  return formatarClasse(classe, concessoes, vinculados);
}
async function transacionar<T>(operacao: (trx: Knex.Transaction) => Promise<T>): Promise<T> {
  try {
    return await db.transaction(operacao);
  } catch (erro) {
    if (erro instanceof AppError) throw erro;
    const codigo = typeof erro === 'object' && erro !== null && 'code' in erro ? String(erro.code) : '';
    if (codigo === '23505') throw new AppError('Já existe uma classe com este nome ou uma concessão duplicada', 409, 'NOME_OU_CONCESSAO_DUPLICADA');
    if (codigo === '23503') throw conflito('A classe ou concessão não está mais disponível');
    if (codigo === '23514') throw conflito('A operação foi bloqueada por uma proteção de integridade ou segurança');
    if (codigo === '40001') throw conflito('A operação concorreu com outra alteração. Recarregue os dados e tente novamente.', 'CONFLITO_SERIALIZACAO');
    throw erro;
  }
}

export const classesAcessoService = {
  async catalogo(sessao: SessaoAdministrativa) {
    return db.transaction(async (trx) => {
      const ator = await carregarAtorDaSessao(sessao, trx);
      exigirCapacidade(ator, 'consultar_catalogo');
      const catalogo = await classesAcessoModel.buscarCatalogo(trx);
      return {
        permissoes: catalogo.map((p) => ({
          codigo: p.codigo, modulo: p.modulo, nome: p.nome, descricao: p.descricao,
          sensivel: p.sensivel, reservada: p.reservada, bloqueada: p.bloqueada,

          ...(p.sensivel ? { aviso: AVISO_SENSIVEL } : {}),
          escopos: p.escopos.map((escopo) => {
            const elegivel = !p.bloqueada && !p.reservada && p.modulo !== 'classes' &&
              perfilDentroDaAutoridade(ator, [{
                codigo: p.codigo, operacao: escopo.operacao, alcance: escopo.alcance,

              }]);
            return {
              ...escopo, elegivel,
              ...(!elegivel ? { motivo: p.bloqueada ? 'BLOQUEADA_PARA_SCRUM_418' :
                p.reservada ? 'RESERVADA' : p.modulo === 'classes' ? 'DELEGACAO_EXIGE_ENDPOINT_EXPLICITO' :
                  'FORA_DA_AUTORIDADE_DO_ATOR' } : {}),
            };
          }),
          ...(p.codigo === 'classes.atribuir' ? {
            disponivelParaOAtor: ator.administradorOriginal,
            ...(!ator.administradorOriginal ? { motivo_indisponibilidade: ATRIBUICAO_LEGADA_RESTRITA } : {}),
          } : {}),
          delegavelPeloAdministradorOriginal: ator.administradorOriginal &&
            p.modulo === 'classes' && !p.reservada && !p.bloqueada && p.codigo !== 'classes.delegar',
        })),
      };
    }, { isolationLevel: 'repeatable read', readOnly: true });
  },

  async listar(sessao: SessaoAdministrativa, filtros: FiltrosClassesAcesso) {
    return db.transaction(async (trx) => {
      const ator = await carregarAtorDaSessao(sessao, trx);
      exigirCapacidade(ator, 'consultar');
      const { dados, total } = await classesAcessoModel.listar(filtros, trx);
      const porClasse = await classesAcessoModel.buscarConcessoesPorPerfis(dados.map((c) => c.id), trx);
      return {
        dados: dados.map((classe) => {
          const grants = porClasse.get(classe.id) ?? [];
          const visivel = (ator.administradorOriginal || classe.codigo_legado === null) && perfilDentroDaAutoridade(ator, grants);
          const original = classe.codigo_legado === ADMIN_ORIGINAL;
          return {
            id: classe.id, codigo_legado: classe.codigo_legado, nome: classe.nome,
            estado: classe.estado, protegida: original, personalizada: classe.codigo_legado === null,
            ...(visivel ? {
              versao_permissoes: classe.versao_permissoes,
              criado_em: classe.criado_em,
              atualizado_em: classe.atualizado_em,
            } : {}),
            ...(visivel ? { usuarios_vinculados: classe.usuarios_vinculados ?? 0 } : {}),
            concessoes_visiveis: visivel,
            acoes: {
              consultar: visivel,
              editar: !original && classe.estado === 'ATIVO' && visivel && podeExecutar(ator, 'editar'),
              renomear: original && ator.administradorOriginal,
              duplicar: classe.estado === 'ATIVO' && visivel && podeExecutar(ator, 'duplicar'),
              arquivar: !original && classe.estado !== 'ARQUIVADO' && (classe.usuarios_vinculados ?? 0) === 0 && visivel && podeExecutar(ator, 'arquivar'),
              atribuir: classe.estado === 'ATIVO' && classe.codigo_legado !== null && ator.administradorOriginal,
              administrar_delegacao: !original && classe.estado === 'ATIVO' && ator.administradorOriginal,
            },
          };
        }),
        paginacao: { pagina: filtros.pagina, limite: filtros.limite, total, totalPaginas: Math.ceil(total / filtros.limite) },
      };
    }, { isolationLevel: 'repeatable read', readOnly: true });
  },

  async buscar(sessao: SessaoAdministrativa, id: number) {
    return db.transaction(async (trx) => {
      const ator = await carregarAtorDaSessao(sessao, trx);
      exigirCapacidade(ator, 'consultar');
      const classe = await classesAcessoModel.buscarPerfil(id, trx);
      if (!classe) throw new AppError('Classe não encontrada', 404);
      const grants = await classesAcessoModel.buscarConcessoes(id, trx);
      exigirPerfilDentroDaAutoridade(ator, classe, grants);
      return { classe: await respostaClasse(classe, grants, trx) };
    }, { isolationLevel: 'repeatable read', readOnly: true });
  },

  async impacto(sessao: SessaoAdministrativa, id: number, paginacao: PaginacaoImpactoClasseAcesso) {
    return db.transaction(async (trx) => {
      const ator = await carregarAtorDaSessao(sessao, trx);
      exigirCapacidade(ator, 'consultar');
      const classe = await classesAcessoModel.buscarPerfil(id, trx);
      if (!classe) throw new AppError('Classe não encontrada', 404);
      exigirPerfilDentroDaAutoridade(ator, classe, await classesAcessoModel.buscarConcessoes(id, trx));
      const resultado = await classesAcessoModel.listarUsuariosVinculados(id, paginacao.pagina, paginacao.limite, trx);
      return {
        classe: { id: classe.id, nome: classe.nome, estado: classe.estado },
        usuarios: resultado.dados,
        paginacao: {
          pagina: paginacao.pagina, limite: paginacao.limite, total: resultado.total,
          totalPaginas: Math.ceil(resultado.total / paginacao.limite),
        },
      };
    }, { isolationLevel: 'repeatable read', readOnly: true });
  },

  async criar(sessao: SessaoAdministrativa, dados: CriarClasseAcessoInput) {
    return transacionar(async (trx) => {
      const { ator } = await prepararTransacao(sessao, 'criar', [], [], trx);
      const catalogo = await classesAcessoModel.buscarCatalogo(trx);
      const concessoes = validarConcessoes(ator, dados.concessoes ?? [], catalogo);
      const classe = await classesAcessoModel.criarPerfil({ nome: dados.nome, descricao: dados.descricao ?? '' }, trx);
      await classesAcessoModel.inserirConcessoes(classe.id, paraBanco(concessoes), trx);
      await auditar(trx, ator, 'CRIAR_CLASSE_ACESSO', {
        classe: snapshot(classe, concessoes),
        concessoes: { antes: [], depois: concessoes.map(({ codigo, operacao, alcance }) => ({ codigo, operacao, alcance })) },
      });
      return { classe: formatarClasse(classe, concessoes, 0) };
    });
  },

  async duplicar(sessao: SessaoAdministrativa, origemId: number, dados: DuplicarClasseAcessoInput) {
    return transacionar(async (trx) => {
      const { ator, perfis } = await prepararTransacao(sessao, 'duplicar', [origemId], [], trx);
      const origem = perfis.get(origemId)!;
      if (origem.estado !== 'ATIVO') throw conflito('Somente classes ativas podem ser duplicadas');
      const antes = await classesAcessoModel.buscarConcessoes(origemId, trx);
      exigirPerfilDentroDaAutoridade(ator, origem, antes);
      const omitidas = antes.filter((c) => c.modulo === 'classes' || c.reservada || c.bloqueada);
      const copiadas = antes.filter((c) => c.modulo !== 'classes' && !c.reservada && !c.bloqueada);
      if (!concessoesDentroDaAutoridade(ator, copiadas)) throw new AppError('A configuração excede a autoridade efetiva do ator', 403, 'AUTORIDADE_INSUFICIENTE');

      const classe = await classesAcessoModel.criarPerfil({
        nome: dados.nome, descricao: dados.descricao ?? origem.descricao,
      }, trx);
      await classesAcessoModel.inserirConcessoes(classe.id, paraBanco(copiadas), trx);
      const capacidadesOmitidas = omitidas.map(({ codigo, operacao, alcance, reservada, bloqueada }) => ({
        codigo, operacao, alcance,
        motivo: reservada ? 'RESERVADA' : bloqueada ? 'BLOQUEADA' : 'DELEGACAO_EXIGE_ENDPOINT_EXPLICITO',
      }));
      await auditar(trx, ator, 'DUPLICAR_CLASSE_ACESSO', {
        classe: snapshot(classe, copiadas),
        origem: { id: origem.id, codigo_legado: origem.codigo_legado, nome: origem.nome },
        capacidades_omitidas: capacidadesOmitidas,
      });
      return { classe: formatarClasse(classe, copiadas, 0), capacidades_omitidas: capacidadesOmitidas };
    });
  },

  async atualizar(sessao: SessaoAdministrativa, id: number, dados: AtualizarClasseAcessoInput) {
    return transacionar(async (trx) => {
      const { ator, perfis } = await prepararTransacao(sessao, 'editar', [id], [], trx, dados.concessoes !== undefined ? id : undefined);
      const classe = perfis.get(id)!;
      const antes = await classesAcessoModel.buscarConcessoes(id, trx);
      if (classe.codigo_legado === ADMIN_ORIGINAL) {
        if (!ator.administradorOriginal) throw new AppError('Classe não encontrada', 404);
        if (dados.descricao !== undefined || dados.concessoes !== undefined ||
            dados.versaoEsperada !== undefined || dados.nome === undefined) {
          throw new AppError('A classe Administrador original permite somente renomear a apresentação', 422, 'CLASSE_PROTEGIDA');
        }
        if (dados.nome === classe.nome) return { classe: await respostaClasse(classe, antes, trx), sessoes_revogadas: 0 };
        const atualizada = await classesAcessoModel.atualizarPerfil(id, { nome: dados.nome }, trx);
        await auditar(trx, ator, 'RENOMEAR_ADMINISTRADOR_ORIGINAL', {
          classe: { id, codigo_legado: ADMIN_ORIGINAL, nome_antes: classe.nome, nome_depois: dados.nome },
        });
        return { classe: await respostaClasse(atualizada!, antes, trx), sessoes_revogadas: 0 };
      }

      if (classe.estado !== 'ATIVO') throw conflito('Somente classes ativas podem ser editadas');
      if (!ator.administradorOriginal && id === ator.perfilAcessoId && dados.concessoes !== undefined) {
        throw new AppError('Você não pode alterar as concessões da própria classe', 403, 'AUTOELEVACAO_BLOQUEADA');
      }
      exigirPerfilDentroDaAutoridade(ator, classe, antes);
      if (dados.concessoes !== undefined && dados.versaoEsperada !== classe.versao_permissoes) {
        throw conflito('A classe foi alterada por outra operação. Recarregue os dados antes de editar.', 'VERSAO_DESATUALIZADA');
      }

      const normaisAntes = antes.filter((c) => c.modulo !== 'classes');
      const catalogo = dados.concessoes === undefined ? [] : await classesAcessoModel.buscarCatalogo(trx);
      const normaisDepois = dados.concessoes === undefined
        ? normaisAntes : validarConcessoes(ator, dados.concessoes, catalogo);
      const permissoesMudaram = dados.concessoes !== undefined && !concessoesIguais(normaisAntes, normaisDepois);
      const nomeMudou = dados.nome !== undefined && dados.nome !== classe.nome;
      const descricaoMudou = dados.descricao !== undefined && dados.descricao !== classe.descricao;
      if (!permissoesMudaram && !nomeMudou && !descricaoMudou) {
        return { classe: await respostaClasse(classe, antes, trx), sessoes_revogadas: 0 };
      }

      const alteracoes: Partial<Pick<PerfilAcessoRBAC, 'nome' | 'descricao' | 'atualizado_em'>> = {};
      if (nomeMudou) alteracoes.nome = dados.nome;
      if (descricaoMudou) alteracoes.descricao = dados.descricao;
      if (nomeMudou || descricaoMudou) alteracoes.atualizado_em = trx.fn.now() as unknown as Date;
      let atualizada = classe;
      if (Object.keys(alteracoes).length) atualizada = (await classesAcessoModel.atualizarPerfil(id, alteracoes, trx))!;

      let sessoesRevogadas = 0;
      let usuariosSessoesInvalidadas: Array<{ id: number; nome: string }> = [];
      let depois = antes;
      if (permissoesMudaram) {
        const invalidacao = await classesAcessoModel.incrementarVersaoEInvalidarUsuarios(id, trx);
        sessoesRevogadas = invalidacao.quantidade;
        usuariosSessoesInvalidadas = invalidacao.usuarios;
        await classesAcessoModel.substituirConcessoesOperacionais(id, paraBanco(normaisDepois), trx);
        depois = [...antes.filter((c) => c.modulo === 'classes'), ...normaisDepois];
        atualizada = (await classesAcessoModel.buscarPerfil(id, trx))!;
      }
      const mudancas = diferenca(normaisAntes, normaisDepois);
      await auditar(trx, ator, 'EDITAR_CLASSE_ACESSO', {
        classe: snapshot(atualizada, depois),
        antes: snapshot(classe, antes),
        depois: snapshot(atualizada, depois),
        concessoes: mudancas,
        sessoes_revogadas: sessoesRevogadas,
        usuarios_sessoes_invalidadas: usuariosSessoesInvalidadas,
      });
      return {
        classe: await respostaClasse(atualizada, depois, trx),
        sessoes_revogadas: sessoesRevogadas,
      };
    });
  },

  async alterarEstado(sessao: SessaoAdministrativa, id: number, estado: EstadoClasseAcesso) {
    return transacionar(async (trx) => {
      const { ator, perfis } = await prepararTransacao(sessao, 'arquivar', [id], [], trx);
      const classe = perfis.get(id)!;
      if (classe.codigo_legado === ADMIN_ORIGINAL) throw new AppError('A classe Administrador original não pode ser desativada ou arquivada', 422, 'CLASSE_PROTEGIDA');
      const grants = await classesAcessoModel.buscarConcessoes(id, trx);
      exigirPerfilDentroDaAutoridade(ator, classe, grants);
      if (classe.estado === 'ARQUIVADO' && estado !== 'ARQUIVADO') throw conflito('Uma classe arquivada não pode ser reativada');
      if (classe.estado === estado) return { classe: await respostaClasse(classe, grants, trx) };

      const vinculados = await classesAcessoModel.listarUsuariosVinculados(id, 1, 20, trx);
      if (vinculados.total > 0) {
        throw new AppError(
          'Não é possível desativar ou arquivar esta classe enquanto houver usuários vinculados. Reatribua os usuários primeiro.',
          409, 'CLASSE_EM_USO',
          {
            quantidade: vinculados.total, usuarios: vinculados.dados,
            paginacao: { pagina: 1, limite: 20, total: vinculados.total, totalPaginas: Math.ceil(vinculados.total / 20) },
          },
        );
      }
      const atualizada = await classesAcessoModel.atualizarPerfil(id, {
        estado, atualizado_em: trx.fn.now() as unknown as Date,
      }, trx);
      await auditar(trx, ator, { ATIVO: 'REATIVAR_CLASSE_ACESSO', DESATIVADO: 'DESATIVAR_CLASSE_ACESSO', ARQUIVADO: 'ARQUIVAR_CLASSE_ACESSO' }[estado], {
        antes: snapshot(classe, grants), depois: snapshot(atualizada!, grants),
      });
      return { classe: await respostaClasse(atualizada!, grants, trx) };
    });
  },

  async atribuir(sessao: SessaoAdministrativa, usuarioId: number, dados: AtribuicaoClasseAcessoInput) {
    return transacionar(async (trx) => {
      await travarAgendaSvo(trx);
      await usuarioModel.travarAdministracao(trx);
      const { ator, perfis, usuarios } = await prepararTransacao(
        sessao, 'atribuir', [dados.perfil_acesso_id], [usuarioId], trx,
      );
      const usuario = usuarios.get(usuarioId)!;
      if (usuario.removido_em) throw new AppError('Esta conta foi removida definitivamente', 409, 'USUARIO_REMOVIDO');
      const origem = perfis.get(usuario.perfil_acesso_id);
      const destino = perfis.get(dados.perfil_acesso_id)!;
      if (!origem || destino.estado !== 'ATIVO') throw new AppError('A classe de destino precisa estar ativa', 409, 'CLASSE_INATIVA');
      if (!ator.administradorOriginal && origem.id !== destino.id) {
        logarNegacao(ator.id, 'classes.atribuir');
        throw new AppError(
          'A reatribuição delegada está indisponível durante a compatibilidade legada',
          403, ATRIBUICAO_LEGADA_RESTRITA,
        );
      }
      const grantsOrigem = await classesAcessoModel.buscarConcessoes(origem.id, trx);
      const grantsDestino = await classesAcessoModel.buscarConcessoes(destino.id, trx);
      exigirPerfilDentroDaAutoridade(ator, origem, grantsOrigem);
      exigirPerfilDentroDaAutoridade(ator, destino, grantsDestino);

      if (usuarioId === ator.id) throw new AppError('Você não pode alterar a própria classe de acesso', 422, 'AUTO_REATRIBUICAO');
      if (!destino.codigo_legado) {
        throw new AppError(
          'A atribuição de classes personalizadas permanece bloqueada enquanto a autorização legada estiver ativa; a SCRUM-418 deve remover esta barreira coordenadamente.',
          409, 'COMPATIBILIDADE_LEGADA_ATIVA',
        );
      }
      if (origem.id === destino.id) {
        return { usuario: { id: usuario.id, nome: usuario.nome, perfil: usuario.perfil, perfil_acesso_id: destino.id, versao_autorizacao: usuario.versao_autorizacao }, classe: { id: destino.id, nome: destino.nome } };
      }
      if (!origem.codigo_legado) throw conflito('A classe de origem não é compatível com a transição legada');
      await manterVinculosNaTransicao(trx, usuarioId, origem.codigo_legado, destino.codigo_legado);
      const atualizado = await classesAcessoModel.reatribuirUsuario(usuarioId, destino.codigo_legado, destino.id, trx);
      if (!atualizado) throw new AppError('Usuário não encontrado', 404);
      await auditarReatribuicao(trx, { id: ator.id, nome: ator.nome, perfil_acesso_id: ator.perfilAcessoId },
        atualizado, origem.id);
      return {
        usuario: {
          id: atualizado.id, nome: atualizado.nome, perfil: atualizado.perfil,
          perfil_acesso_id: atualizado.perfil_acesso_id,
          versao_autorizacao: atualizado.versao_autorizacao,
        },
        classe: { id: destino.id, nome: destino.nome },
      };
    });
  },

  async definirDelegacao(sessao: SessaoAdministrativa, id: number, dados: DelegacaoClasseAcessoInput) {
    return transacionar(async (trx) => {
      const { ator, perfis } = await prepararTransacao(sessao, 'editar', [id], [], trx, id);
      if (!ator.administradorOriginal) {
        logarNegacao(ator.id, 'classes.delegar');
        throw new AppError('Somente o Administrador original pode conceder ou revogar administração delegada', 403, 'DELEGACAO_RESERVADA');
      }
      const classe = perfis.get(id)!;
      if (classe.codigo_legado === ADMIN_ORIGINAL) throw new AppError('A delegação não pode alterar o Administrador original', 422, 'CLASSE_PROTEGIDA');
      if (classe.estado !== 'ATIVO') throw conflito('A delegação só pode ser alterada em uma classe ativa');
      if (dados.versaoEsperada !== classe.versao_permissoes) {
        throw conflito('A classe foi alterada por outra operação. Recarregue os dados antes de editar.', 'VERSAO_DESATUALIZADA');
      }

      const catalogo = await classesAcessoModel.buscarCatalogo(trx);
      const porCodigo = new Map(catalogo.map((permissao) => [permissao.codigo, permissao]));
      const concessoes = dados.capacidades.map((codigo) => {
        const permissao = porCodigo.get(codigo);
        if (!permissao || permissao.modulo !== 'classes') throw new AppError('Capacidade administrativa inexistente no catálogo', 422, 'CONCESSAO_INVALIDA');
        if (permissao.bloqueada || permissao.reservada) {
          throw new AppError('Esta capacidade administrativa é reservada ou bloqueada', 403, 'CAPACIDADE_RESERVADA');
        }
        if (!permissao.escopos.some((escopo) => escopo.operacao === 'GLOBAL' && escopo.alcance === 'GLOBAL')) {
          throw new AppError('A capacidade administrativa não possui o escopo GLOBAL/GLOBAL esperado', 409, 'CATALOGO_INCOMPATIVEL');
        }
        return {
          permissao_id: permissao.id, codigo: permissao.codigo, modulo: permissao.modulo,
          operacao: 'GLOBAL' as const, alcance: 'GLOBAL' as const,
          sensivel: permissao.sensivel, reservada: permissao.reservada, bloqueada: permissao.bloqueada,
        };
      });

      const antes = await classesAcessoModel.buscarConcessoes(id, trx);
      const delegacaoAntes = porModulo(antes, 'classes');
      if (concessoesIguais(delegacaoAntes, concessoes)) {
        return { classe: await respostaClasse(classe, antes, trx), sessoes_revogadas: 0 };
      }
      const invalidacao = await classesAcessoModel.incrementarVersaoEInvalidarUsuarios(id, trx);
      const sessoesRevogadas = invalidacao.quantidade;
      await classesAcessoModel.substituirDelegacao(id, paraBanco(concessoes), trx);
      const depois = [...antes.filter((grant) => grant.modulo !== 'classes'), ...concessoes];
      const atualizada = (await classesAcessoModel.buscarPerfil(id, trx))!;
      await auditar(trx, ator, 'ALTERAR_DELEGACAO_CLASSES', {
        classe: snapshot(atualizada, depois),
        antes: snapshot(classe, antes),
        depois: snapshot(atualizada, depois),
        delegacao: diferenca(delegacaoAntes, concessoes),
        sessoes_revogadas: sessoesRevogadas,
        usuarios_sessoes_invalidadas: invalidacao.usuarios,
      });
      return { classe: await respostaClasse(atualizada, depois, trx), sessoes_revogadas: sessoesRevogadas };
    });
  },
};
