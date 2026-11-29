// Inventário somente leitura. As colisões são agrupadas no PostgreSQL e reportadas por IDs.
const { normalizarCnh, sqlCnhCanonica } = require('../database/cnh-canonica.cjs');

const CATEGORIAS_APROVADAS = new Set(['A', 'B', 'C', 'D', 'E', 'AB', 'AC', 'AD', 'AE']);
const VALIDADE_MINIMA = '2000-01-01';
const VALIDADE_MAXIMA = '2099-12-31';
const MIGRACAO_ORIGINAL = '20261128120000_scrum_308_unicidade_cnh_motoristas.js';
const CANONICA_ANTERIOR = "regexp_replace(numero_cnh, '[[:space:].-]', '', 'g')";

function formato(numero, canonico = normalizarCnh(numero)) {
  if (/[^0-9]/.test(canonico)) return 'COM_CARACTERES_NAO_NUMERICOS';
  if (canonico.length !== 11) return 'COMPRIMENTO_DIFERENTE_DE_11';
  if (/^(\d)\1+$/.test(canonico)) return 'DIGITOS_REPETIDOS';
  return canonico === numero ? 'ONZE_DIGITOS' : 'ONZE_DIGITOS_COM_SEPARADORES';
}

function classificarCategoria(valor) {
  const normalizada = valor.trim().toUpperCase();
  if (!CATEGORIAS_APROVADAS.has(normalizada)) return 'REVISAO_NECESSARIA';
  return valor === normalizada ? normalizada : 'PADRONIZAVEL:' + normalizada;
}

const somar = (mapa, chave) => mapa.set(chave, (mapa.get(chave) ?? 0) + 1);

async function inventariar(db, hoje) {
  return db.transaction(async (trx) => {
    const formatos = new Map();
    const categorias = new Map();
    let total = 0;
    let validadeForaDosLimites = 0;
    let vencidas = 0;
    let semUsuario = 0;

    const linhas = await trx('motoristas').select('usuario_id', 'numero_cnh', 'categoria_cnh',
      trx.raw(sqlCnhCanonica() + " AS canonico, to_char(validade_cnh, 'YYYY-MM-DD') AS validade_cnh"),
    );
    for (const linha of linhas) {
      total += 1;
      somar(formatos, formato(linha.numero_cnh, linha.canonico));
      somar(categorias, classificarCategoria(linha.categoria_cnh));
      const validade = linha.validade_cnh;
      if (validade == null || validade < VALIDADE_MINIMA || validade > VALIDADE_MAXIMA || validade.length !== 10) {
        validadeForaDosLimites += 1;
      } else if (validade < hoje) {
        vencidas += 1;
      }

      if (linha.usuario_id == null) semUsuario += 1;
    }

    const agruparCnh = (expressao) => trx('motoristas')
      .select(trx.raw('array_agg(id ORDER BY id) AS ids'))
      .groupByRaw(expressao).havingRaw('count(*) > 1').orderByRaw('min(id)');
    const colisoesCnh = await agruparCnh(sqlCnhCanonica());
    const colisoesUsuario = await trx('motoristas').whereNotNull('usuario_id')
      .select('usuario_id', trx.raw('array_agg(id ORDER BY id) AS ids'))
      .groupBy('usuario_id').havingRaw('count(*) > 1').orderBy('usuario_id');

    const { rows: [{ historico }] } = await trx.raw("SELECT to_regclass('knex_migrations') IS NOT NULL AS historico");
    const originalAplicada = historico && Boolean(await trx('knex_migrations').where({ name: MIGRACAO_ORIGINAL }).first('id'));
    // Em instalação nova, as duas migrations rodam na ordem original. A expressão anterior
    // ainda pode encontrar um grupo adicional conforme o locale do banco.
    const colisoesCnhMigracaoOriginal = originalAplicada ? [] : await agruparCnh(CANONICA_ANTERIOR);

    return {
      total,
      formatos: Object.fromEntries(formatos),
      categorias: Object.fromEntries(categorias),
      validadeForaDosLimites,
      vencidas,
      semUsuario,
      colisoesCnh,
      colisoesUsuario,
      colisoesCnhMigracaoOriginal,
      podeAplicarRestricao: colisoesCnh.length + colisoesUsuario.length + colisoesCnhMigracaoOriginal.length === 0,
    };
  }, { isolationLevel: 'repeatable read', readOnly: true });
}

async function main() {
  const db = require('knex')(require('../knexfile'));
  try {
    const hoje = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date());
    console.log(JSON.stringify(await inventariar(db, hoje), null, 2));
  } finally {
    await db.destroy();
  }
}

if (require.main === module) {
  main().catch((erro) => {
    console.error('Falha no inventário de CNH (' + (erro.code || 'ERRO_INESPERADO') + ').');
    process.exitCode = 1;
  });
}

module.exports = { inventariar, formato, classificarCategoria };
