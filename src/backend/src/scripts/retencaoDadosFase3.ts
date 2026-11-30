import knex, { type Knex } from 'knex';

async function executar(): Promise<void> {
  const { executarRetencaoDadosFase3, lerArgumentosRetencaoDados } = await import('../services/retencaoDadosFase3.js');
  const { criarConfigKnex } = require('../../knexfile') as {
    criarConfigKnex: (origem: NodeJS.ProcessEnv) => Knex.Config;
  };
  const args = lerArgumentosRetencaoDados(process.argv.slice(2));
  const origem = { ...process.env, DB_ROLE: 'app' };
  const { POSTGRES_RETENCAO_FASE3_USER: usuario, POSTGRES_RETENCAO_FASE3_PASSWORD: senha } = process.env;
  const credencialDedicada = args.aplicar || Boolean(usuario || senha);
  if (credencialDedicada) {
    if (!usuario || !senha || usuario === process.env.POSTGRES_APP_USER) {
      throw new Error('Credenciais dedicadas da retenção são obrigatórias');
    }
    Object.assign(origem, { POSTGRES_APP_USER: usuario, POSTGRES_APP_PASSWORD: senha });
  }
  const db = knex({
    ...criarConfigKnex(origem),
    // O driver pode incluir comandos e dados do registro na falha.
    log: { warn: () => {}, error: () => {}, deprecate: () => {}, debug: () => {} },
  });
  try {
    const { lotes } = await executarRetencaoDadosFase3(db, args, undefined, credencialDedicada);
    for (const lote of lotes) {
      console.info(JSON.stringify({ evento: 'retencao_dados_fase3', ...lote }));
    }
  } finally {
    await db.destroy();
  }
}

executar().catch(() => {
  console.error(JSON.stringify({ evento: 'retencao_dados_fase3', erro: 'EXECUCAO_FALHOU' }));
  process.exitCode = 1;
});
