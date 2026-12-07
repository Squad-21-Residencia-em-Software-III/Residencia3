import type { Knex } from 'knex';
import { auditoriaModel, MODULOS_AUDITORIA } from '../models/auditoriaModel';
import { classesAcessoModel } from '../models/classesAcessoModel';

type Conta = { id: number; nome: string; perfil_acesso_id: number };

export async function auditarReatribuicao(
  trx: Knex.Transaction, ator: Conta, usuario: Conta & { versao_autorizacao: number }, origemId: number,
) {
  async function retratar(id: number) {
    const classe = await classesAcessoModel.buscarPerfil(id, trx);
    if (!classe) throw new Error('Classe ausente na auditoria da reatribuição');
    const concessoes = (await classesAcessoModel.buscarConcessoes(id, trx))
      .map(({ codigo, operacao, alcance }) => ({ codigo, operacao, alcance }));
    return { ...classe, concessoes };
  }
  const antes = await retratar(origemId);
  const depois = await retratar(usuario.perfil_acesso_id);
  await auditoriaModel.registrar({
    usuario_id: ator.id, acao: 'REATRIBUIR_CLASSE_USUARIO', modulo: MODULOS_AUDITORIA.USUARIOS,
    detalhes_rbac: {
      ator: { id: ator.id, nome: ator.nome, perfil_acesso_id: ator.perfil_acesso_id },
      usuario: { id: usuario.id, nome: usuario.nome },
      classe_antes: antes, classe_depois: depois,
      concessoes: { antes: antes.concessoes, depois: depois.concessoes },
      versao_autorizacao: usuario.versao_autorizacao, versao_sessao_preservada: true,
    },
  }, trx);
}
