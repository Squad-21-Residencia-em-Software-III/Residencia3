# Paradas e Versões de Roteiro Administrativo (SCRUM-280)

## 1. Objetivo

Modela no PostgreSQL as paradas intermediárias ordenadas (até 8 paradas, conforme Q13/Q14), o retorno opcional à origem (Q15), a proteção de paradas já decididas (Q17) e o histórico imutável de revisões de roteiro administrativo (`SCRUM-280`), integrando-se diretamente às regras da `SCRUM-281` e ao editor da `SCRUM-282`.

## 2. Alterações de Schema (`20261129020000_scrum_280_paradas_versoes_roteiro_adm.js`)

1. **`solicitacoes_viagem` (+2 colunas):**
   - `retornar_origem BOOLEAN NOT NULL DEFAULT false`
   - `versao_roteiro INTEGER NOT NULL DEFAULT 1` (`CHECK: >= 1`)
2. **`solicitacoes_viagem_paradas`:**
   - `ordem` (`1..8`, única por solicitação), `endereco` (`VARCHAR(255)`), `latitude`/`longitude` (par opcional finito), `estado` (`PENDENTE` | `REALIZADA` | `NAO_REALIZADA`), `decidido_em`, `decidido_por`, `justificativa_decisao`.
   - Trigger `trg_proteger_parada_decidida_adm` impede remover ou alterar `ordem`, `endereco`, `latitude` e `longitude` de paradas cujo `estado <> 'PENDENTE'`.
3. **`solicitacoes_viagem_roteiro_versoes` (append-only):**
   - `solicitacao_id`, `versao` (`UNIQUE (solicitacao_id, versao)`), `justificativa`, `autor_id`, `retornar_origem`, `snapshot_paradas` (`JSONB` array), `criado_em`.
   - Em `provisionar-usuario-app.cjs`, `UPDATE` e `DELETE` são revogados para a role de aplicação.

## 3. Validação

- Validação em PostgreSQL real: `npm --prefix src/backend run db:validar-paradas-roteiro-adm`.
