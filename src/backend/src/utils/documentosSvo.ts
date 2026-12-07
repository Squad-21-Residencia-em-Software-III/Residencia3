/**
 * Normalização, validação matemática (formato + dígitos verificadores), formatação e
 * mascaramento de CPF, CNPJ (numérico legado e alfanumérico vigente desde jul/2026,
 * conforme IN RFB nº 2.229/2024) e documento genérico do falecido.
 *
 * A validação é exclusivamente sintática/matemática (módulo 11): não consulta a
 * Receita Federal nem certifica situação cadastral ou autenticidade de identidade.
 */

const PESOS_CNPJ_DV1 = [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2] as const;
const PESOS_CNPJ_DV2 = [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2] as const;

/** Remove somente pontuação/espaços padrão de máscara de CPF, preservando zeros iniciais e letras indevidas. */
export function normalizarCpf(valor: string): string {
  return valor.replace(/[.\-\s]/g, '');
}

/** Valida formato e dígitos verificadores de CPF. Não afirma nem confirma identidade. */
export function cpfValido(valor: string): boolean {
  const cpf = normalizarCpf(valor);
  if (!/^\d{11}$/.test(cpf) || /^(\d)\1{10}$/.test(cpf)) return false;
  const digitos = [...cpf].map(Number);
  const verificador = (quantidade: number): number => {
    let soma = 0;
    for (let i = 0; i < quantidade; i += 1) soma += (digitos[i] ?? 0) * (quantidade + 1 - i);
    const resto = (soma * 10) % 11;
    return resto === 10 ? 0 : resto;
  };
  return verificador(9) === digitos[9] && verificador(10) === digitos[10];
}

/**
 * Remove somente separadores padrão de CNPJ (`.`, `-`, `/` e espaços) e converte letras
 * ASCII (`a-z`) para maiúsculas, sem expandir caracteres Unicode especiais nem descartar
 * caracteres inválidos silenciosamente. Preserva zeros iniciais.
 */
export function normalizarCnpj(valor: string): string {
  return valor
    .replace(/[.\-/\s]/g, '')
    .replace(/[a-z]/g, (caractere) => caractere.toUpperCase());
}

/**
 * Valida formato e dígitos verificadores de CNPJ numérico (legado) ou alfanumérico
 * (IN RFB nº 2.229/2024: 12 posições `[0-9A-Z]` + 2 dígitos verificadores `[0-9]`,
 * valor decimal `charCodeAt(0) - 48` no módulo 11).
 * Não consulta bases externas nem certifica situação cadastral.
 */
export function cnpjValido(valor: string): boolean {
  const cnpj = normalizarCnpj(valor);
  if (!/^[0-9A-Z]{12}[0-9]{2}$/.test(cnpj)) return false;
  if (/^(\d)\1{13}$/.test(cnpj) || /^0{12}/.test(cnpj)) return false;

  const calcularDv = (base: string, pesos: readonly number[]): number => {
    let soma = 0;
    for (let i = 0; i < pesos.length; i += 1) {
      soma += (base.charCodeAt(i) - 48) * pesos[i]!;
    }
    const resto = soma % 11;
    return resto < 2 ? 0 : 11 - resto;
  };

  const dv1 = calcularDv(cnpj.slice(0, 12), PESOS_CNPJ_DV1);
  if (dv1 !== Number(cnpj[12])) return false;

  const dv2 = calcularDv(cnpj.slice(0, 12) + String(dv1), PESOS_CNPJ_DV2);
  return dv2 === Number(cnpj[13]);
}

/** Formata CPF canônico de 11 dígitos como `000.000.000-00`. */
export function formatarCpf(cpfCanonico: string): string {
  const cpf = normalizarCpf(cpfCanonico);
  if (cpf.length !== 11) return cpf;
  return `${cpf.slice(0, 3)}.${cpf.slice(3, 6)}.${cpf.slice(6, 9)}-${cpf.slice(9)}`;
}

/** Formata CNPJ canônico de 14 caracteres como `XX.XXX.XXX/XXXX-DD`. */
export function formatarCnpj(cnpjCanonico: string): string {
  const cnpj = normalizarCnpj(cnpjCanonico);
  if (cnpj.length !== 14) return cnpj;
  return `${cnpj.slice(0, 2)}.${cnpj.slice(2, 5)}.${cnpj.slice(5, 8)}/${cnpj.slice(8, 12)}-${cnpj.slice(12)}`;
}

/** Mascara CPF no padrão LGPD `***.456.789-**` (oculta primeiros 3 dígitos e dígitos verificadores). */
export function mascararCpf(cpfCanonico: string): string {
  const cpf = normalizarCpf(cpfCanonico);
  if (cpf.length !== 11) return '***.***.***-**';
  return `***.${cpf.slice(3, 6)}.${cpf.slice(6, 9)}-**`;
}

/** Mascara CNPJ como `**.***.XXX/XXXX-**` (oculta os 5 primeiros caracteres da raiz e os 2 DVs). */
export function mascararCnpj(cnpjCanonico: string): string {
  const cnpj = normalizarCnpj(cnpjCanonico);
  if (cnpj.length !== 14) return '**.***.***/****-**';
  return `**.***.${cnpj.slice(5, 8)}/${cnpj.slice(8, 12)}-**`;
}

/** Mascara documento genérico (ex.: CPF, RG ou prontuário do falecido) sem devolver o valor integral. */
export function mascararDocumentoGenerico(documento: string): string {
  const limpo = documento.trim();
  if (!limpo) return '';
  if (cpfValido(limpo)) return mascararCpf(limpo);
  if (cnpjValido(limpo)) return mascararCnpj(limpo);
  if (limpo.length <= 4) return '*'.repeat(Math.max(4, limpo.length));
  if (limpo.length <= 8) return `${'*'.repeat(limpo.length - 2)}${limpo.slice(-2)}`;
  const ocultos = Math.min(8, limpo.length - 4);
  return `${limpo.slice(0, 2)}${'*'.repeat(ocultos)}${limpo.slice(-2)}`;
}
