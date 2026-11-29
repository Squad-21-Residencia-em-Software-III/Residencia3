// V1: separadores aceitos para CNH. Congelar a lista para a migration que a referencia.
// Espaços da gramática ECMAScript (inclui NBSP, figure space e BOM), ponto e hífen ASCII.
const SEPARADORES = [
  0x0009, 0x000a, 0x000b, 0x000c, 0x000d, 0x0020, 0x002d, 0x002e, 0x00a0, 0x1680,
  0x2000, 0x2001, 0x2002, 0x2003, 0x2004, 0x2005, 0x2006, 0x2007, 0x2008, 0x2009, 0x200a,
  0x2028, 0x2029, 0x202f, 0x205f, 0x3000, 0xfeff,
];
const separadoresJs = new RegExp('[' + SEPARADORES.map((ponto) => '\\u' + hexadecimal(ponto)).join('') + ']', 'g');
const separadoresSql = "U&'" + SEPARADORES.map((ponto) => '\\' + hexadecimal(ponto)).join('') + "'";

function hexadecimal(ponto) {
  return ponto.toString(16).padStart(4, '0');
}

function normalizarCnh(valor) {
  return valor.replace(separadoresJs, '');
}

// A coluna é fornecida pelo código. Os valores da consulta permanecem parametrizados.
function sqlCnhCanonica(coluna = 'numero_cnh') {
  return 'translate(' + coluna + ', ' + separadoresSql + ", '') COLLATE \"C\"";
}

function sqlFinalCnh(coluna) {
  const canonica = sqlCnhCanonica(coluna);
  return "CASE WHEN " + canonica + " ~ '^[0-9]{11}$' THEN right(" + canonica + ", 4) ELSE '' END";
}

module.exports = { normalizarCnh, sqlCnhCanonica, sqlFinalCnh };
