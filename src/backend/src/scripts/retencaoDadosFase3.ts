import { db } from '../config/database';
import {
  executarRetencaoDadosFase3,
  lerArgumentosRetencaoDados,
} from '../services/retencaoDadosFase3';

async function executar(): Promise<void> {
  const args = lerArgumentosRetencaoDados(process.argv.slice(2));
  const { lotes } = await executarRetencaoDadosFase3(db, args);
  // Registra apenas contagens agregadas: nunca PII, endereço ou coordenadas.
  for (const lote of lotes) {
    console.info(JSON.stringify({ evento: 'retencao_dados_fase3', ...lote }));
  }
}

executar()
  .finally(() => db.destroy())
  .catch((erro: unknown) => {
    const mensagem = erro instanceof Error ? erro.message : 'Erro desconhecido';
    console.error(`Falha na rotina de retenção de dados: ${mensagem}`);
    process.exitCode = 1;
  });
