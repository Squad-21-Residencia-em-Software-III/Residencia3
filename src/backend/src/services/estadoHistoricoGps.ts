import type { Knex } from 'knex';

interface EstadoGps {
  estado: 'DESCARTADO_RETENCAO' | 'DISPONIVEL' | 'NAO_REGISTRADO';
  disponiveis: number;
  descartadoEm: Date | null;
}

function estadoGps(n: string, descartadoEm: Date | null): EstadoGps {
  const disponiveis = Number(n);
  return {
    estado: descartadoEm ? 'DESCARTADO_RETENCAO' : disponiveis > 0 ? 'DISPONIVEL' : 'NAO_REGISTRADO',
    disponiveis,
    descartadoEm,
  };
}

/** Chamar após validar o acesso ao registro na consulta ou exportação do histórico. */
export async function consultarEstadoHistoricoGps(
  db: Knex, operacao: 'ADMINISTRATIVA' | 'SVO', operacaoId: number,
) {
  const coluna = operacao === 'ADMINISTRATIVA' ? 'viagem_frota_id' : 'deslocamento_svo_id';
  const { rows: [dados] } = await db.raw<{ rows: [{
    pontos: string; lacunas: string; checkpoints: string; pontos_em: Date | null; checkpoints_em: Date | null;
  }] }>(`
    SELECT p.pontos, p.lacunas,
      (SELECT count(*) FROM public.checkpoints_gps WHERE ?? = ?) AS checkpoints,
      h.pontos_em, h.checkpoints_em
    FROM (
      SELECT count(*) FILTER (WHERE tipo = 'PONTO') AS pontos, count(*) FILTER (WHERE tipo = 'LACUNA') AS lacunas
      FROM public.pontos_percurso_gps WHERE ?? = ?
    ) p
    CROSS JOIN (
      SELECT min(descartado_em) FILTER (WHERE politica = 'gps_intermediarios') AS pontos_em,
        min(descartado_em) FILTER (WHERE politica = 'gps_checkpoints') AS checkpoints_em
      FROM public.retencao_fase3_historico WHERE operacao = ? AND operacao_id = ?
    ) h
  `, [coluna, operacaoId, coluna, operacaoId, operacao, operacaoId]);
  return {
    pontos: estadoGps(dados.pontos, dados.pontos_em),
    checkpoints: estadoGps(dados.checkpoints, dados.checkpoints_em),
    lacunasRegistradas: Number(dados.lacunas),
    // Após iniciar o descarte, nunca estimar segmentos a partir dos pontos remanescentes.
    permiteEstimativaDeLacuna: dados.pontos_em === null && dados.checkpoints_em === null,
  };
}
